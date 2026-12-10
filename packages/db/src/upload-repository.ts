import {
  attachStorageUpload,
  beginUploadCompletion,
  claimUploadCompletion,
  CapacityFullError,
  createUploadAdmission,
  findUploadAdmission,
  getDatabaseNow,
  getUploadSessionRecord,
  getVideoStatusRecord,
  failUploadCompletion,
  finalizeUploadCompletion,
  heartbeatUploadSession,
  IdempotencyConflictError,
  InputValidationError,
  listUploadPartReceipts,
  listUploadRecoveryCandidates,
  reconcileUploadPartReceipts,
  reconcileUploadCompletionParts,
  releaseUploadInitialization,
  renewUploadInitialization,
  renewUploadCompletion,
  resumeUploadAfterMissingParts,
  saveUploadPartReceipt,
  claimUploadInitialization,
  UploadPartConflictError,
  UploadSessionNotFoundError,
  UploadSessionExpiredError,
  UploadSourceIdentityError,
  UploadSessionUnavailableError,
  type Database,
} from './index.js';
import { UploadDomainError } from '@video-streaming/core';
import type { UploadRecoveryRepository, UploadSessionState } from '@video-streaming/core';

function mapDatabaseError(error: unknown): never {
  if (error instanceof UploadDomainError) throw error;
  if (error instanceof InputValidationError) throw new UploadDomainError('INVALID_REQUEST', error.message);
  if (error instanceof IdempotencyConflictError) throw new UploadDomainError('IDEMPOTENCY_CONFLICT', error.message);
  if (error instanceof CapacityFullError) throw new UploadDomainError('CAPACITY_FULL', error.message, true);
  if (error instanceof UploadSessionNotFoundError) throw new UploadDomainError('NOT_FOUND', error.message);
  if (error instanceof UploadSessionUnavailableError) throw new UploadDomainError('INVALID_STATE', error.message);
  if (error instanceof UploadSessionExpiredError) throw new UploadDomainError('UPLOAD_EXPIRED', error.message);
  if (error instanceof UploadSourceIdentityError) throw new UploadDomainError('SOURCE_IDENTITY_MISMATCH', error.message);
  if (error instanceof UploadPartConflictError) throw new UploadDomainError('INVALID_PART', error.message);
  throw error;
}

async function mapped<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    mapDatabaseError(error);
  }
}

const sessionStates = new Set<UploadSessionState>(['CREATING', 'UPLOADING', 'COMPLETING', 'COMPLETED', 'EXPIRING', 'EXPIRED', 'FAILED']);

export function createUploadRepository(database: Database): UploadRecoveryRepository {
  return {
    async findAdmission(input) {
      return mapped(async () => await findUploadAdmission(database, input));
    },
    async createAdmission(input) {
      return mapped(async () => await createUploadAdmission(database, input));
    },
    async claimInitialization(sessionId, leaseSeconds) {
      return mapped(async () => await claimUploadInitialization(database, sessionId, leaseSeconds));
    },
    async attachStorageUpload(sessionId, operationToken, uploadId) {
      return mapped(async () => await attachStorageUpload(database, sessionId, operationToken, uploadId));
    },
    async releaseInitialization(sessionId, operationToken) {
      return mapped(async () => await releaseUploadInitialization(database, sessionId, operationToken));
    },
    async renewInitialization(sessionId, operationToken, leaseSeconds) {
      return mapped(async () => await renewUploadInitialization(database, sessionId, operationToken, leaseSeconds));
    },
    async getSessionRecord(sessionId) {
      return mapped(async () => {
        const record = await getUploadSessionRecord(database, sessionId);
        if (!record) return null;
        if (!sessionStates.has(record.state as UploadSessionState)) throw new Error(`Unsupported upload session state: ${record.state}`);
        return { ...record, state: record.state as UploadSessionState };
      });
    },
    async getVideoStatus(videoId) {
      return mapped(async () => await getVideoStatusRecord(database, videoId));
    },
    async getDatabaseNow() {
      return mapped(async () => await getDatabaseNow(database));
    },
    async listRecoveryCandidates(limit) {
      return mapped(async () => await listUploadRecoveryCandidates(database, limit));
    },
    async heartbeatSession(sessionId) {
      return mapped(async () => await heartbeatUploadSession(database, sessionId));
    },
    async listPartReceipts(sessionId) {
      return mapped(async () => await listUploadPartReceipts(database, sessionId));
    },
    async reconcilePartReceipts(sessionId, actualParts) {
      return mapped(async () => await reconcileUploadPartReceipts(database, sessionId, actualParts));
    },
    async savePartReceipt(sessionId, receipt) {
      return mapped(async () => await saveUploadPartReceipt(database, sessionId, receipt));
    },
    async beginCompletion(sessionId) {
      return mapped(async () => await beginUploadCompletion(database, sessionId));
    },
    async claimCompletion(sessionId, leaseSeconds) {
      return mapped(async () => await claimUploadCompletion(database, sessionId, leaseSeconds));
    },
    async renewCompletion(sessionId, operationToken, leaseSeconds) {
      return mapped(async () => await renewUploadCompletion(database, sessionId, operationToken, leaseSeconds));
    },
    async reconcileCompletionParts(sessionId, operationToken, parts) {
      return mapped(async () => await reconcileUploadCompletionParts(database, sessionId, operationToken, parts));
    },
    async resumeUploadAfterMissingParts(sessionId, operationToken) {
      return mapped(async () => await resumeUploadAfterMissingParts(database, sessionId, operationToken));
    },
    async failCompletion(sessionId, operationToken) {
      return mapped(async () => await failUploadCompletion(database, sessionId, operationToken));
    },
    async finalizeCompletion(sessionId, operationToken, source) {
      return mapped(async () => await finalizeUploadCompletion(database, sessionId, operationToken, source));
    },
  };
}
