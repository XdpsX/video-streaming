import { createHash } from 'node:crypto';
import { UploadDomainError } from './errors.js';
import type {
  CompletionClaim,
  StoredPartReceipt,
  UploadCompletionDependencies,
  UploadSessionRecord,
  VerifiedUploadSource,
  VideoStatusRecord,
} from './contracts.js';
import type { UploadSessionDetails } from '../uploads.js';

const OPERATION_LEASE_SECONDS = 120;
const LEASE_RENEW_INTERVAL_MS = 20_000;
const STORAGE_REQUEST_TIMEOUT_MS = 30_000;
const COMPLETION_OPERATION_TIMEOUT_MS = 10 * 60_000;

class CompletionOwnershipUncertainError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CompletionOwnershipUncertainError';
  }
}

function details(record: UploadSessionRecord): UploadSessionDetails {
  return {
    videoId: record.videoId,
    sessionId: record.sessionId,
    state: record.state,
    expiresAt: record.expiresAt,
    declaredSize: record.declaredSize,
    partSize: record.partSize,
    partCount: record.partCount,
  };
}

function isMissingObject(error: unknown): boolean {
  const value = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return value?.name === 'NotFound' || value?.name === 'NoSuchKey' || value?.Code === 'NoSuchKey' || value?.$metadata?.httpStatusCode === 404;
}

function boundedSignal(signal: AbortSignal, timeoutMs = STORAGE_REQUEST_TIMEOUT_MS): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

function isAmbiguousCompletionFailure(error: unknown, depth = 0): boolean {
  if (error instanceof UploadDomainError) return error.retryable;
  if (!error || typeof error !== 'object' || depth > 2) return false;
  const value = error as {
    name?: string;
    code?: string;
    statusCode?: number;
    $metadata?: { httpStatusCode?: number };
    cause?: unknown;
  };
  if (error instanceof CompletionOwnershipUncertainError ||
    value.name === 'AbortError' || value.name === 'TimeoutError' || value.name === 'NetworkingError' ||
    value.name === 'RequestTimeout' || value.name === 'NoSuchUpload') return true;
  const transientCodes = new Set([
    'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN',
    'ECONNABORTED', '57P01', '08000', '08003', '08006', '40001', '40P01',
  ]);
  if (value.code && (transientCodes.has(value.code) || value.code.startsWith('08'))) return true;
  const status = value.statusCode ?? value.$metadata?.httpStatusCode;
  if (status === 408 || status === 429 || (status !== undefined && status >= 500)) return true;
  return isAmbiguousCompletionFailure(value.cause, depth + 1);
}

function expectedPartSize(claim: CompletionClaim, partNumber: number): number {
  return partNumber < claim.partCount
    ? claim.partSize
    : claim.declaredSize - claim.partSize * (claim.partCount - 1);
}

function validParts(claim: CompletionClaim, parts: StoredPartReceipt[]): boolean {
  if (parts.length !== claim.partCount) return false;
  const ordered = [...parts].sort((left, right) => left.partNumber - right.partNumber);
  return ordered.every((part, index) =>
    part.partNumber === index + 1 &&
    Number.isSafeInteger(part.size) && part.size === expectedPartSize(claim, part.partNumber) &&
    typeof part.etag === 'string' && part.etag.length > 0);
}

export async function hashUploadSource(
  source: AsyncIterable<Uint8Array> & { destroy?: (error?: Error) => void },
  signal: AbortSignal,
  maximumBytes: number,
): Promise<VerifiedUploadSource> {
  const hash = createHash('sha256');
  let size = 0;
  let consumed = false;
  const stop = (): void => {
    const reason = signal.reason;
    source.destroy?.(reason instanceof Error ? reason : new Error('Source verification was canceled.'));
  };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    for await (const chunk of source) {
      if (signal.aborted) throw signal.reason ?? new Error('Source verification was canceled.');
      size += chunk.byteLength;
      if (!Number.isSafeInteger(size) || size > maximumBytes) {
        throw new UploadDomainError('SOURCE_IDENTITY_MISMATCH', 'Assembled source exceeds the permitted upload size.');
      }
      hash.update(chunk);
    }
    consumed = true;
    return { size, sha256: hash.digest('hex') };
  } finally {
    signal.removeEventListener('abort', stop);
    if (!consumed) source.destroy?.();
  }
}

async function verifyStoredSource(
  dependencies: UploadCompletionDependencies,
  claim: CompletionClaim,
  signal: AbortSignal,
): Promise<VerifiedUploadSource> {
  const head = await dependencies.storage.headSource({
    bucket: dependencies.storage.bucket,
    key: claim.sourceKey,
    signal: boundedSignal(signal),
  });
  if (head.contentLength !== claim.declaredSize) {
    throw new UploadDomainError('SOURCE_IDENTITY_MISMATCH', 'Assembled source size does not match the declared upload size.');
  }
  const stream = await dependencies.storage.readSource({
    bucket: dependencies.storage.bucket,
    key: claim.sourceKey,
    signal,
  });
  const source = await hashUploadSource(stream, signal, claim.declaredSize);
  if (source.size !== claim.declaredSize || source.sha256 !== claim.identityDigest) {
    throw new UploadDomainError('SOURCE_IDENTITY_MISMATCH', 'Assembled source SHA-256 does not match the selected file.');
  }
  return source;
}

async function withLease<T>(
  dependencies: UploadCompletionDependencies,
  claim: CompletionClaim,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const operationSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(COMPLETION_OPERATION_TIMEOUT_MS)]);
  let renewing = false;
  let lost = false;
  const timer = setInterval(() => {
    if (renewing || lost) return;
    renewing = true;
    void dependencies.repository.renewCompletion(claim.sessionId, claim.operationToken, OPERATION_LEASE_SECONDS)
      .then((owned) => {
        if (!owned) {
          lost = true;
          controller.abort(new CompletionOwnershipUncertainError('Completion ownership was lost.'));
        }
      })
      .catch(() => {
        lost = true;
        controller.abort(new CompletionOwnershipUncertainError('Completion ownership could not be renewed.'));
      })
      .finally(() => { renewing = false; });
  }, LEASE_RENEW_INTERVAL_MS);
  timer.unref?.();
  try {
    const result = await operation(operationSignal);
    if (lost || operationSignal.aborted) throw operationSignal.reason;
    return result;
  } catch (error) {
    if (operationSignal.aborted) throw operationSignal.reason ?? error;
    throw error;
  } finally {
    clearInterval(timer);
  }
}

async function tryVerifyExistingSource(
  dependencies: UploadCompletionDependencies,
  claim: CompletionClaim,
  signal: AbortSignal,
): Promise<VerifiedUploadSource | null> {
  try {
    return await verifyStoredSource(dependencies, claim, signal);
  } catch (error) {
    if (isMissingObject(error)) return null;
    throw error;
  }
}

async function reconcileClaim(dependencies: UploadCompletionDependencies, claim: CompletionClaim): Promise<void> {
  await withLease(dependencies, claim, async (signal) => {
    let source = await tryVerifyExistingSource(dependencies, claim, signal);
    if (!source) {
      const parts = await dependencies.storage.listParts({
        bucket: dependencies.storage.bucket,
        key: claim.sourceKey,
        uploadId: claim.storageUploadId,
        signal: boundedSignal(signal),
      });
      if (!validParts(claim, parts)) {
        if (await dependencies.repository.resumeUploadAfterMissingParts(claim.sessionId, claim.operationToken)) {
          throw new UploadDomainError('PARTS_INCOMPLETE', 'One or more stored parts are missing or have an invalid size. Upload the missing parts and try again.');
        }
        return;
      }
      const reconciled = await dependencies.repository.reconcileCompletionParts(claim.sessionId, claim.operationToken, parts);
      if (!reconciled) return;
      try {
        await dependencies.storage.completeMultipart({
          bucket: dependencies.storage.bucket,
          key: claim.sourceKey,
          uploadId: claim.storageUploadId,
          parts: [...parts].sort((left, right) => left.partNumber - right.partNumber),
          signal: boundedSignal(signal),
        });
      } catch (error) {
        if (!isAmbiguousCompletionFailure(error)) throw error;
        // An ambiguous response may follow a successful assembly; inspect the deterministic object.
      }
      source = await tryVerifyExistingSource(dependencies, claim, signal);
      if (!source) return;
    }

    const finalized = await dependencies.repository.finalizeCompletion(claim.sessionId, claim.operationToken, source);
    if (!finalized) return;
  }).catch(async (error: unknown) => {
    if (error instanceof UploadDomainError && error.code === 'SOURCE_IDENTITY_MISMATCH') {
      if (await dependencies.repository.failCompletion(claim.sessionId, claim.operationToken)) throw error;
      return;
    }
    if (error instanceof UploadDomainError && error.code === 'PARTS_INCOMPLETE') throw error;
    if (isAmbiguousCompletionFailure(error)) return;
    throw error;
  });
}

export async function completeUpload(
  dependencies: UploadCompletionDependencies,
  sessionId: string,
): Promise<UploadSessionDetails> {
  await dependencies.repository.beginCompletion(sessionId);
  const claim = await dependencies.repository.claimCompletion(sessionId, OPERATION_LEASE_SECONDS);
  if (claim) await reconcileClaim(dependencies, claim);
  const current = await dependencies.repository.getSessionRecord(sessionId);
  if (!current) throw new UploadDomainError('NOT_FOUND', 'Upload session was not found.');
  return details(current);
}

export async function getVideoStatus(
  dependencies: Pick<UploadCompletionDependencies, 'repository'>,
  videoId: string,
): Promise<VideoStatusRecord> {
  const status = await dependencies.repository.getVideoStatus(videoId);
  if (!status) throw new UploadDomainError('NOT_FOUND', 'Video was not found.');
  return status;
}
