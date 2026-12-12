import { UploadDomainError } from './uploads/errors.js';
import { createUploadCompletionService } from './uploads/completion.js';
import { initializeUploadSession } from './uploads/initialization.js';
import { UPLOAD_ERROR_CODE, UPLOAD_POLICY, UPLOAD_SESSION_STATE } from './uploads/constants.js';
import type {
  CreateUploadSessionInput,
  UploadCompletionDependencies,
  UploadSessionRecord,
  StorageCapacity,
  UploadRepository,
  UploadSessionState,
  VideoStatusRecord,
} from './uploads/contracts.js';

export interface UploadSessionDetails {
  videoId: string;
  sessionId: string;
  state: UploadSessionState;
  expiresAt: Date;
  declaredSize: number;
  partSize: number;
  partCount: number;
}

export interface CreateUploadSessionResult extends UploadSessionDetails {
  replayed: boolean;
}

function sessionDetails(record: UploadSessionRecord): UploadSessionDetails {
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

async function requireSession(repository: UploadRepository, sessionId: string): Promise<UploadSessionRecord> {
  const record = await repository.getSessionRecord(sessionId);
  if (!record) throw new UploadDomainError(UPLOAD_ERROR_CODE.NOT_FOUND, 'Upload session was not found.');
  return record;
}

async function requireLiveUpload(record: UploadSessionRecord, repository: UploadRepository): Promise<void> {
  if (record.state !== UPLOAD_SESSION_STATE.UPLOADING || !record.storageUploadId) {
    throw new UploadDomainError(UPLOAD_ERROR_CODE.INVALID_STATE, 'Upload session is not accepting part operations.');
  }
  if (record.expiresAt.getTime() <= (await repository.getDatabaseNow()).getTime()) {
    throw new UploadDomainError(UPLOAD_ERROR_CODE.UPLOAD_EXPIRED, 'Upload session has expired.');
  }
}

async function findReplayOrRequireCapacity(
  repository: UploadRepository,
  capacity: StorageCapacity,
  input: CreateUploadSessionInput,
) {
  const replay = await repository.findAdmission(input);
  if (replay) return replay;

  let availableBytes: number;
  try {
    availableBytes = await capacity.availableBytes();
  } catch {
    const concurrentReplay = await repository.findAdmission(input);
    if (concurrentReplay) return concurrentReplay;
    throw new UploadDomainError(UPLOAD_ERROR_CODE.STORAGE_UNAVAILABLE, 'Storage volume free space could not be verified.', true);
  }
  if (!Number.isFinite(availableBytes) || availableBytes < UPLOAD_POLICY.MIN_STORAGE_HEADROOM_GIB * 1024 ** 3) {
    const concurrentReplay = await repository.findAdmission(input);
    if (concurrentReplay) return concurrentReplay;
    throw new UploadDomainError(UPLOAD_ERROR_CODE.STORAGE_UNAVAILABLE, `At least ${UPLOAD_POLICY.MIN_STORAGE_HEADROOM_GIB} GiB of free storage volume space is required for intake.`, true);
  }
  return null;
}

export interface UploadService {
  createSession(input: CreateUploadSessionInput): Promise<CreateUploadSessionResult>;
  getSession(sessionId: string): Promise<UploadSessionDetails>;
  createPartUrls(sessionId: string, partNumbers: number[]): Promise<{ parts: Array<{ part_number: number; method: 'PUT'; url: string; required_headers: Record<string, string>; expires_at: string }> }>;
  getParts(sessionId: string): Promise<{ parts: Array<{ part_number: number; etag: string; size: number; confirmed: boolean }>; missing_part_numbers: number[] }>;
  reportPartReceipt(sessionId: string, partNumber: number, etag: string, size: number): Promise<{ part_number: number; etag: string; size: number; confirmed: true }>;
  heartbeat(sessionId: string): Promise<{ session_id: string; last_activity_at: string; expires_at: string }>;
  complete(sessionId: string, signal?: AbortSignal): Promise<UploadSessionDetails>;
  getVideoStatus(videoId: string): Promise<VideoStatusRecord>;
}

export function createUploadService(
  dependencies: UploadCompletionDependencies & { capacity: StorageCapacity },
): UploadService {
  const { repository, storage, capacity } = dependencies;
  const completion = createUploadCompletionService({ repository, storage });

  return {
    async createSession(input) {
      const replay = await findReplayOrRequireCapacity(repository, capacity, input);
      // Reserve the session in PostgreSQL before creating its storage upload.
      const admission = replay ?? await repository.createAdmission(input);
      let record: UploadSessionRecord | null;
      try {
        record = await initializeUploadSession(repository, storage, admission.sessionId);
      } catch (error) {
        if (error instanceof UploadDomainError) throw error;
        throw new UploadDomainError(UPLOAD_ERROR_CODE.STORAGE_UNAVAILABLE, 'Storage initialization is pending; retry this request with the same idempotency key.', true);
      }
  if (!record) throw new UploadDomainError(UPLOAD_ERROR_CODE.NOT_FOUND, 'Upload session was not found.');
      return { ...sessionDetails(record), replayed: admission.replayed };
    },

    async getSession(sessionId) {
      return sessionDetails(await requireSession(repository, sessionId));
    },

    async createPartUrls(sessionId, partNumbers) {
      const record = await requireSession(repository, sessionId);
      await requireLiveUpload(record, repository);
      if (!Array.isArray(partNumbers) || partNumbers.length < 1 || partNumbers.length > UPLOAD_POLICY.MAX_PART_URLS_PER_REQUEST ||
        partNumbers.some((number) => !Number.isInteger(number) || number < 1 || number > record.partCount) ||
        new Set(partNumbers).size !== partNumbers.length) {
        throw new UploadDomainError(UPLOAD_ERROR_CODE.INVALID_PART, `Request 1 to ${UPLOAD_POLICY.MAX_PART_URLS_PER_REQUEST} distinct, in-range part numbers.`);
      }
      const rightsWindow = await repository.recordPartUrlRights(sessionId, UPLOAD_POLICY.MAX_PART_URL_LIFETIME_SECONDS);
      if (!rightsWindow) {
        const latest = await repository.getSessionRecord(sessionId);
        if (latest && latest.state !== UPLOAD_SESSION_STATE.UPLOADING) {
          throw new UploadDomainError(UPLOAD_ERROR_CODE.INVALID_STATE, 'Upload session is not accepting part operations.');
        }
        throw new UploadDomainError(UPLOAD_ERROR_CODE.UPLOAD_EXPIRED, 'Upload session has expired.');
      }
      const remainingSeconds = Math.floor((rightsWindow.expiresAt.getTime() - rightsWindow.now.getTime()) / 1000);
      if (remainingSeconds < 1) throw new UploadDomainError(UPLOAD_ERROR_CODE.UPLOAD_EXPIRED, 'Upload session has expired.');
      const lifetime = Math.min(UPLOAD_POLICY.MAX_PART_URL_LIFETIME_SECONDS, remainingSeconds);
      const expiresAt = new Date(rightsWindow.now.getTime() + lifetime * 1000).toISOString();
      const parts = await Promise.all(partNumbers.map(async (partNumber) => ({
        part_number: partNumber,
        method: 'PUT' as const,
        url: await storage.signPart({
          bucket: storage.bucket,
          key: record.sourceKey,
          uploadId: record.storageUploadId!,
          partNumber,
          expiresInSeconds: lifetime,
        }),
        required_headers: {},
        expires_at: expiresAt,
      })));
      return { parts };
    },

    async reportPartReceipt(sessionId, partNumber, etag, size) {
      const record = await requireSession(repository, sessionId);
      await requireLiveUpload(record, repository);
      const actualParts = await storage.listParts({
        bucket: storage.bucket,
        key: record.sourceKey,
        uploadId: record.storageUploadId!,
        signal: AbortSignal.timeout(UPLOAD_POLICY.STORAGE_REQUEST_TIMEOUT_MS),
      });
      const actual = actualParts.find((part) => part.partNumber === partNumber);
      if (!actual || actual.etag !== etag || actual.size !== size) {
        throw new UploadDomainError(UPLOAD_ERROR_CODE.INVALID_PART, 'Reported ETag and size do not match the part currently stored.');
      }
      await repository.savePartReceipt(sessionId, { partNumber, etag, size });
      return { part_number: partNumber, etag, size, confirmed: true };
    },

    async getParts(sessionId) {
      const record = await requireSession(repository, sessionId);
      await requireLiveUpload(record, repository);
      const actualParts = await storage.listParts({ bucket: storage.bucket, key: record.sourceKey, uploadId: record.storageUploadId!, signal: AbortSignal.timeout(UPLOAD_POLICY.STORAGE_REQUEST_TIMEOUT_MS) });
      await repository.reconcilePartReceipts(sessionId, actualParts);
      const receipts = await repository.listPartReceipts(sessionId);
      const byReceipt = new Map(receipts.map((receipt) => [receipt.partNumber, receipt]));
      const valid = new Set<number>();
      const parts = actualParts.map((part) => {
        const expectedSize = part.partNumber < record.partCount
          ? record.partSize
          : record.declaredSize - record.partSize * (record.partCount - 1);
        const receipt = byReceipt.get(part.partNumber);
        const confirmed = part.size === expectedSize && receipt?.etag === part.etag && receipt.size === part.size;
        if (part.size === expectedSize) valid.add(part.partNumber);
        return { part_number: part.partNumber, etag: part.etag, size: part.size, confirmed };
      });
      const missing_part_numbers = Array.from({ length: record.partCount }, (_, index) => index + 1).filter((partNumber) => !valid.has(partNumber));
      return { parts, missing_part_numbers };
    },

    async heartbeat(sessionId) {
      const record = await requireSession(repository, sessionId);
      if (record.state !== UPLOAD_SESSION_STATE.UPLOADING) throw new UploadDomainError(UPLOAD_ERROR_CODE.INVALID_STATE, `Only ${UPLOAD_SESSION_STATE.UPLOADING} sessions can be renewed.`);
      const expiresAt = await repository.heartbeatSession(sessionId);
      if (!expiresAt) throw new UploadDomainError(UPLOAD_ERROR_CODE.UPLOAD_EXPIRED, 'Upload session has expired.');
      const lastActivity = await repository.getDatabaseNow();
      return { session_id: sessionId, last_activity_at: lastActivity.toISOString(), expires_at: expiresAt.toISOString() };
    },

    complete: completion.complete,
    getVideoStatus: completion.getVideoStatus,
  };
}
