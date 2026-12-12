import { createHash } from 'node:crypto';
import { UploadDomainError } from './errors.js';
import { UPLOAD_ERROR_CODE, UPLOAD_IDENTITY_ALGORITHM, UPLOAD_POLICY } from './constants.js';
import type {
  CompletionClaim,
  StoredPartReceipt,
  UploadCompletionDependencies,
  UploadSessionRecord,
  VerifiedUploadSource,
  VideoStatusRecord,
} from './contracts.js';
import type { UploadSessionDetails } from '../uploads.js';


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

function boundedSignal(signal: AbortSignal, timeoutMs = UPLOAD_POLICY.STORAGE_REQUEST_TIMEOUT_MS): AbortSignal {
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
  const hash = createHash(UPLOAD_IDENTITY_ALGORITHM.SHA256);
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
        throw new UploadDomainError(UPLOAD_ERROR_CODE.SOURCE_IDENTITY_MISMATCH, 'Assembled source exceeds the permitted upload size.');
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
  storage: UploadCompletionDependencies['storage'],
  claim: CompletionClaim,
  signal: AbortSignal,
): Promise<VerifiedUploadSource> {
  const head = await storage.headSource({
    bucket: storage.bucket,
    key: claim.sourceKey,
    signal: boundedSignal(signal),
  });
  if (head.contentLength !== claim.declaredSize) {
    throw new UploadDomainError(UPLOAD_ERROR_CODE.SOURCE_IDENTITY_MISMATCH, 'Assembled source size does not match the declared upload size.');
  }
  const stream = await storage.readSource({
    bucket: storage.bucket,
    key: claim.sourceKey,
    signal,
  });
  const source = await hashUploadSource(stream, signal, claim.declaredSize);
  if (source.size !== claim.declaredSize || source.sha256 !== claim.identityDigest) {
    throw new UploadDomainError(UPLOAD_ERROR_CODE.SOURCE_IDENTITY_MISMATCH, 'Assembled source SHA-256 does not match the selected file.');
  }
  return source;
}

async function withLease<T>(
  repository: UploadCompletionDependencies['repository'],
  claim: CompletionClaim,
  parentSignal: AbortSignal | undefined,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const signals = [controller.signal, AbortSignal.timeout(UPLOAD_POLICY.OPERATION_TIMEOUT_MS)];
  if (parentSignal) signals.push(parentSignal);
  const operationSignal = AbortSignal.any(signals);
  let renewing = false;
  let lost = false;
  const timer = setInterval(() => {
    if (renewing || lost) return;
    renewing = true;
    void repository.renewCompletion(claim.sessionId, claim.operationToken, UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS)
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
  }, UPLOAD_POLICY.LEASE_RENEW_INTERVAL_MS);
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
  storage: UploadCompletionDependencies['storage'],
  claim: CompletionClaim,
  signal: AbortSignal,
): Promise<VerifiedUploadSource | null> {
  try {
    return await verifyStoredSource(storage, claim, signal);
  } catch (error) {
    if (isMissingObject(error)) return null;
    throw error;
  }
}

async function reconcileClaim(
  repository: UploadCompletionDependencies['repository'],
  storage: UploadCompletionDependencies['storage'],
  claim: CompletionClaim,
  signal?: AbortSignal,
): Promise<void> {
  await withLease(repository, claim, signal, async (signal) => {
    let source = await tryVerifyExistingSource(storage, claim, signal);
    if (!source) {
      const parts = await storage.listParts({
        bucket: storage.bucket,
        key: claim.sourceKey,
        uploadId: claim.storageUploadId,
        signal: boundedSignal(signal),
      });
      if (!validParts(claim, parts)) {
        // Return the session to UPLOADING only while this token still owns it, so missing parts can be sent again.
        if (await repository.resumeUploadAfterMissingParts(claim.sessionId, claim.operationToken)) {
          throw new UploadDomainError(UPLOAD_ERROR_CODE.PARTS_INCOMPLETE, 'One or more stored parts are missing or have an invalid size. Upload the missing parts and try again.');
        }
        // A stale owner must stop without changing the current owner's session.
        return;
      }
      const reconciled = await repository.reconcileCompletionParts(claim.sessionId, claim.operationToken, parts);
      // Reconciliation is conditional on the lease token; if it fails, do not complete storage under stale ownership.
      if (!reconciled) return;
      try {
        await storage.completeMultipart({
          bucket: storage.bucket,
          key: claim.sourceKey,
          uploadId: claim.storageUploadId,
          parts: [...parts].sort((left, right) => left.partNumber - right.partNumber),
          signal: boundedSignal(signal),
        });
      } catch (error) {
        if (!isAmbiguousCompletionFailure(error)) throw error;
        // An ambiguous response may follow a successful assembly; inspect the deterministic object.
      }
      source = await tryVerifyExistingSource(storage, claim, signal);
      // Keep completion intent for a later reconciliation when assembly may have succeeded but its object is not visible yet.
      if (!source) return;
    }

    // The adapter atomically saves the verified source, job and reservation transfer under this lease token.
    const finalized = await repository.finalizeCompletion(claim.sessionId, claim.operationToken, source);
    // A failed conditional finalization means this caller cannot claim the session reached COMPLETED.
    if (!finalized) return;
  }).catch(async (error: unknown) => {
    if (signal?.aborted) throw signal.reason ?? error;
    if (error instanceof UploadDomainError && error.code === UPLOAD_ERROR_CODE.SOURCE_IDENTITY_MISMATCH) {
      // Report a terminal mismatch only after the current owner successfully records FAILED.
      if (await repository.failCompletion(claim.sessionId, claim.operationToken)) throw error;
      // Losing ownership is not evidence that the source mismatch was committed.
      return;
    }
    // The session was returned to UPLOADING, so let the caller upload the missing parts again.
    if (error instanceof UploadDomainError && error.code === UPLOAD_ERROR_CODE.PARTS_INCOMPLETE) throw error;
    // Preserve the intent after an ambiguous storage result so a later call can inspect the deterministic object.
    if (isAmbiguousCompletionFailure(error)) return;
    // Surface other failures; the persisted intent can be retried explicitly without treating this call as complete.
    throw error;
  });
}

export function createUploadCompletionService(dependencies: UploadCompletionDependencies) {
  const { repository, storage } = dependencies;
  const reconcile = async (sessionId: string, signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) throw signal.reason ?? new Error('Upload completion recovery was canceled.');
    const claim = await repository.claimCompletion(sessionId, UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS);
    if (claim) await reconcileClaim(repository, storage, claim, signal);
  };

  return {
    async complete(sessionId: string, signal?: AbortSignal): Promise<UploadSessionDetails> {
      if (signal?.aborted) throw signal.reason ?? new Error('Upload completion was canceled.');
      // Persist intent first so a retry can recover after a lost API response.
      await repository.beginCompletion(sessionId);
      // Only the current lease owner may reconcile storage and finalize the source.
      await reconcile(sessionId, signal);
      const current = await repository.getSessionRecord(sessionId);
      if (!current) throw new UploadDomainError(UPLOAD_ERROR_CODE.NOT_FOUND, 'Upload session was not found.');
      return details(current);
    },

    async reconcile(sessionId: string, signal: AbortSignal): Promise<void> {
      await reconcile(sessionId, signal);
    },

    async getVideoStatus(videoId: string): Promise<VideoStatusRecord> {
      const status = await repository.getVideoStatus(videoId);
      if (!status) throw new UploadDomainError(UPLOAD_ERROR_CODE.NOT_FOUND, 'Video was not found.');
      return status;
    },
  };
}
