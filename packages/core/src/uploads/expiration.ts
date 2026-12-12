import type {
  ExpirationClaim,
  UploadExpirationPhase,
  UploadRecoveryRepository,
  UploadRecoveryStoragePort,
} from './contracts.js';
import { UPLOAD_EXPIRATION_PHASE, UPLOAD_POLICY } from './constants.js';

class ExpirationOwnershipLostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExpirationOwnershipLostError';
  }
}

function requestSignal(signal: AbortSignal): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_POLICY.STORAGE_REQUEST_TIMEOUT_MS)]);
}

function isNoSuchUpload(error: unknown): boolean {
  const value = error as { name?: string; Code?: string };
  return value?.name === 'NoSuchUpload' || value?.Code === 'NoSuchUpload';
}

function isMissingObject(error: unknown): boolean {
  const value = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return value?.name === 'NotFound' || value?.name === 'NoSuchKey' || value?.Code === 'NoSuchKey' || value?.$metadata?.httpStatusCode === 404;
}

async function withExpirationLease<T>(
  repository: UploadRecoveryRepository,
  claim: ExpirationClaim,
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
    void repository.renewExpiration(claim.sessionId, claim.operationToken, UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS)
      .then((owned) => {
        if (!owned) {
          lost = true;
          controller.abort(new ExpirationOwnershipLostError('Expiration ownership was lost.'));
        }
      })
      .catch(() => {
        lost = true;
        controller.abort(new ExpirationOwnershipLostError('Expiration ownership could not be renewed.'));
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

async function revokeMultipartUploads(
  repository: UploadRecoveryRepository,
  storage: UploadRecoveryStoragePort,
  claim: ExpirationClaim,
  signal: AbortSignal,
): Promise<boolean> {
  const active = await storage.listMultipartUploadsForKey({
    bucket: storage.bucket,
    key: claim.sourceKey,
    signal: requestSignal(signal),
  });
  const uploadIds = new Set(active.map((item) => item.uploadId));
  if (claim.storageUploadId) uploadIds.add(claim.storageUploadId);

  for (const uploadId of uploadIds) {
    // Recheck and renew database ownership immediately before each destructive storage abort.
    if (!(await repository.renewExpiration(claim.sessionId, claim.operationToken, UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS))) {
      return false;
    }
    try {
      await storage.abortMultipart({
        bucket: storage.bucket,
        key: claim.sourceKey,
        uploadId,
        signal: requestSignal(signal),
      });
    } catch (error) {
      // NoSuchUpload only clears this ID; finalization still requires empty listing and absent object checks.
      if (!isNoSuchUpload(error)) throw error;
    }
  }

  const remaining = await storage.listMultipartUploadsForKey({
    bucket: storage.bucket,
    key: claim.sourceKey,
    signal: requestSignal(signal),
  });
  if (remaining.length > 0) return false;
  return repository.advanceExpirationPhase(claim.sessionId, claim.operationToken, UPLOAD_EXPIRATION_PHASE.UPLOADS_REVOKED);
}

async function sourceObjectExists(
  storage: UploadRecoveryStoragePort,
  sourceKey: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    await storage.headSource({
      bucket: storage.bucket,
      key: sourceKey,
      signal: requestSignal(signal),
    });
    return true;
  } catch (error) {
    if (isMissingObject(error)) return false;
    throw error;
  }
}

async function verifyAndCleanSource(
  repository: UploadRecoveryRepository,
  storage: UploadRecoveryStoragePort,
  claim: ExpirationClaim,
  signal: AbortSignal,
): Promise<boolean> {
  if (await sourceObjectExists(storage, claim.sourceKey, signal)) {
    // Never delete an object without re-confirming EXPIRING ownership and absence of a queued/completed job.
    if (!(await repository.confirmExpirationSourceDeletable(claim.sessionId, claim.operationToken))) {
      return false;
    }
    await storage.deleteSource({
      bucket: storage.bucket,
      key: claim.sourceKey,
      signal: requestSignal(signal),
    });
    if (await sourceObjectExists(storage, claim.sourceKey, signal)) {
      return false;
    }
  }
  return repository.advanceExpirationPhase(claim.sessionId, claim.operationToken, UPLOAD_EXPIRATION_PHASE.SOURCE_CLEANED);
}

export async function expireUploadSession(
  repository: UploadRecoveryRepository,
  storage: UploadRecoveryStoragePort,
  sessionId: string,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw signal.reason ?? new Error('Upload expiration was canceled.');
  const claim = await repository.claimExpiration(sessionId, UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS);
  if (!claim) return;

  try {
    await withExpirationLease(repository, claim, signal, async (opSignal) => {
      if (claim.terminalCleanup) {
        await revokeMultipartUploads(repository, storage, claim, opSignal);
        return;
      }

      let phase: UploadExpirationPhase = claim.expirationPhase;

      if (phase === UPLOAD_EXPIRATION_PHASE.ABORTING_UPLOADS) {
        if (!(await revokeMultipartUploads(repository, storage, claim, opSignal))) return;
        phase = UPLOAD_EXPIRATION_PHASE.UPLOADS_REVOKED;
      }

      if (phase === UPLOAD_EXPIRATION_PHASE.UPLOADS_REVOKED) {
        if (!(await verifyAndCleanSource(repository, storage, claim, opSignal))) return;
        phase = UPLOAD_EXPIRATION_PHASE.SOURCE_CLEANED;
      }

      if (phase === UPLOAD_EXPIRATION_PHASE.SOURCE_CLEANED) {
        // Re-verify storage right before atomic finalization in case an in-flight create/upload raced earlier checks.
        const remaining = await storage.listMultipartUploadsForKey({
          bucket: storage.bucket,
          key: claim.sourceKey,
          signal: requestSignal(opSignal),
        });
        if (remaining.length > 0) {
          await repository.advanceExpirationPhase(claim.sessionId, claim.operationToken, UPLOAD_EXPIRATION_PHASE.ABORTING_UPLOADS);
          return;
        }
        if (await sourceObjectExists(storage, claim.sourceKey, opSignal)) {
          await repository.advanceExpirationPhase(claim.sessionId, claim.operationToken, UPLOAD_EXPIRATION_PHASE.UPLOADS_REVOKED);
          return;
        }
        await repository.finalizeExpiration(claim.sessionId, claim.operationToken);
      }
    });
  } catch (error) {
    if (error instanceof ExpirationOwnershipLostError) return;
    throw error;
  } finally {
    // Release only this claim token so transient errors/shutdowns do not stall recovery until the lease expires.
    await repository.releaseExpirationLease(claim.sessionId, claim.operationToken).catch(() => false);
  }
}
