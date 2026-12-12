import type { UploadRepository, UploadSessionRecord, UploadStoragePort } from './contracts.js';
import { UPLOAD_POLICY, UPLOAD_SOURCE_CONTENT_TYPE } from './constants.js';

export async function initializeUploadSession(
  repository: UploadRepository,
  storage: UploadStoragePort,
  sessionId: string,
  signal?: AbortSignal,
): Promise<UploadSessionRecord | null> {
  // Persist one lease owner before making storage calls.
  const claim = await repository.claimInitialization(sessionId, UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS);
  if (!claim) return repository.getSessionRecord(sessionId);

  const requestSignal = () => signal
    ? AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_POLICY.STORAGE_REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(UPLOAD_POLICY.STORAGE_REQUEST_TIMEOUT_MS);
  let existing: Array<{ uploadId: string; initiatedAt: Date | undefined }> = [];
  let uploadId = claim.storageUploadId;
  try {
    // Storage requests stay outside database transactions; the lease protects later attachment.
    await storage.ensureBucket(requestSignal());
    if (!claim.storageUploadId) {
      existing = await storage.listMultipartUploadsForKey({
        bucket: storage.bucket,
        key: claim.sourceKey,
        signal: requestSignal(),
      });
    }
    if (!uploadId) {
      if (existing.length > 0) {
        existing.sort((left, right) => (left.initiatedAt?.getTime() ?? 0) - (right.initiatedAt?.getTime() ?? 0) || left.uploadId.localeCompare(right.uploadId));
        uploadId = existing[0]!.uploadId;
        for (const orphan of existing.slice(1)) {
          const owner = await repository.renewInitialization(sessionId, claim.operationToken, UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS);
          if (!owner) return repository.getSessionRecord(sessionId);
          if (owner.storageUploadId === orphan.uploadId) continue;
          await storage.abortMultipart({ bucket: storage.bucket, key: claim.sourceKey, uploadId: orphan.uploadId, signal: requestSignal() });
        }
      } else {
        // A lease that expired during storage listing must not authorize a late multipart create.
        const owner = await repository.renewInitialization(sessionId, claim.operationToken, UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS);
        if (!owner) return repository.getSessionRecord(sessionId);
        const created = await storage.createMultipart({
          bucket: storage.bucket,
          key: claim.sourceKey,
          contentType: UPLOAD_SOURCE_CONTENT_TYPE,
          signal: requestSignal(),
        });
        uploadId = created.uploadId;
      }
    }
    if (!uploadId) throw new Error('Storage initialization did not produce a multipart upload ID.');
    if (signal?.aborted) throw signal.reason ?? new Error('Upload initialization was canceled.');
    // The operation token prevents a stale initializer from attaching its upload.
    await repository.attachStorageUpload(sessionId, claim.operationToken, uploadId);
    return repository.getSessionRecord(sessionId);
  } catch (error) {
    await repository.releaseInitialization(sessionId, claim.operationToken).catch(() => false);
    throw error;
  }
}
