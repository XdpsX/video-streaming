import { UploadDomainError } from './uploads/errors.js';
import { createUploadCompletionService } from './uploads/completion.js';
import type {
  CreateUploadSessionInput,
  UploadCompletionDependencies,
  UploadSessionRecord,
  StorageCapacity,
  UploadRepository,
  UploadStoragePort,
  UploadSessionState,
  VideoStatusRecord,
} from './uploads/contracts.js';

const MIN_STORAGE_HEADROOM_BYTES = 10 * 1024 ** 3;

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
  if (!record) throw new UploadDomainError('NOT_FOUND', 'Upload session was not found.');
  return record;
}

async function requireLiveUpload(record: UploadSessionRecord, repository: UploadRepository): Promise<void> {
  if (record.state !== 'UPLOADING' || !record.storageUploadId) {
    throw new UploadDomainError('INVALID_STATE', 'Upload session is not accepting part operations.');
  }
  if (record.expiresAt.getTime() <= (await repository.getDatabaseNow()).getTime()) {
    throw new UploadDomainError('UPLOAD_EXPIRED', 'Upload session has expired.');
  }
}

async function initializeUploadSession(
  repository: UploadRepository,
  storage: UploadStoragePort,
  sessionId: string,
): Promise<UploadSessionRecord | null> {
  // Persist one lease owner before making storage calls.
  const claim = await repository.claimInitialization(sessionId, 120);
  if (!claim) return repository.getSessionRecord(sessionId);

  let existing: Array<{ uploadId: string; initiatedAt: Date | undefined }> = [];
  // Storage requests stay outside database transactions; the lease protects later attachment.
  try {
    await storage.ensureBucket(AbortSignal.timeout(30_000));
    if (!claim.storageUploadId) {
      existing = await storage.listMultipartUploadsForKey({
        bucket: storage.bucket,
        key: claim.sourceKey,
        signal: AbortSignal.timeout(30_000),
      });
    }
  } catch (error) {
    await repository.releaseInitialization(sessionId, claim.operationToken).catch(() => false);
    throw error;
  }

  let uploadId = claim.storageUploadId;
  if (!uploadId) {
    if (existing.length > 0) {
      existing.sort((left, right) => (left.initiatedAt?.getTime() ?? 0) - (right.initiatedAt?.getTime() ?? 0) || left.uploadId.localeCompare(right.uploadId));
      uploadId = existing[0]!.uploadId;
      for (const orphan of existing.slice(1)) {
        const owner = await repository.renewInitialization(sessionId, claim.operationToken, 120);
        if (!owner) return repository.getSessionRecord(sessionId);
        if (owner.storageUploadId === orphan.uploadId) continue;
        await storage.abortMultipart({ bucket: storage.bucket, key: claim.sourceKey, uploadId: orphan.uploadId, signal: AbortSignal.timeout(30_000) });
      }
    } else {
      const created = await storage.createMultipart({
        bucket: storage.bucket,
        key: claim.sourceKey,
        contentType: 'application/octet-stream',
        signal: AbortSignal.timeout(30_000),
      });
      uploadId = created.uploadId;
    }
  }
  if (!uploadId) throw new Error('Storage initialization did not produce a multipart upload ID.');
  // The operation token prevents a stale initializer from attaching its upload.
  const attached = await repository.attachStorageUpload(sessionId, claim.operationToken, uploadId);
  if (!attached) return repository.getSessionRecord(sessionId);
  return repository.getSessionRecord(sessionId);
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
    throw new UploadDomainError('STORAGE_UNAVAILABLE', 'Storage volume free space could not be verified.', true);
  }
  if (!Number.isFinite(availableBytes) || availableBytes < MIN_STORAGE_HEADROOM_BYTES) {
    const concurrentReplay = await repository.findAdmission(input);
    if (concurrentReplay) return concurrentReplay;
    throw new UploadDomainError('STORAGE_UNAVAILABLE', 'At least 10 GiB of free storage volume space is required for intake.', true);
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
  complete(sessionId: string): Promise<UploadSessionDetails>;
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
        throw new UploadDomainError('STORAGE_UNAVAILABLE', 'Storage initialization is pending; retry this request with the same idempotency key.', true);
      }
      if (!record) throw new UploadDomainError('NOT_FOUND', 'Upload session was not found.');
      return { ...sessionDetails(record), replayed: admission.replayed };
    },

    async getSession(sessionId) {
      return sessionDetails(await requireSession(repository, sessionId));
    },

    async createPartUrls(sessionId, partNumbers) {
      const record = await requireSession(repository, sessionId);
      await requireLiveUpload(record, repository);
      if (!Array.isArray(partNumbers) || partNumbers.length < 1 || partNumbers.length > 10 ||
        partNumbers.some((number) => !Number.isInteger(number) || number < 1 || number > record.partCount) ||
        new Set(partNumbers).size !== partNumbers.length) {
        throw new UploadDomainError('INVALID_PART', 'Request one to ten distinct, in-range part numbers.');
      }
      const now = await repository.getDatabaseNow();
      const remainingSeconds = Math.floor((record.expiresAt.getTime() - now.getTime()) / 1000);
      if (remainingSeconds < 1) throw new UploadDomainError('UPLOAD_EXPIRED', 'Upload session has expired.');
      const lifetime = Math.min(300, remainingSeconds);
      const expiresAt = new Date(now.getTime() + lifetime * 1000).toISOString();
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
        signal: AbortSignal.timeout(30_000),
      });
      const actual = actualParts.find((part) => part.partNumber === partNumber);
      if (!actual || actual.etag !== etag || actual.size !== size) {
        throw new UploadDomainError('INVALID_PART', 'Reported ETag and size do not match the part currently stored.');
      }
      await repository.savePartReceipt(sessionId, { partNumber, etag, size });
      return { part_number: partNumber, etag, size, confirmed: true };
    },

    async getParts(sessionId) {
      const record = await requireSession(repository, sessionId);
      await requireLiveUpload(record, repository);
      const actualParts = await storage.listParts({ bucket: storage.bucket, key: record.sourceKey, uploadId: record.storageUploadId!, signal: AbortSignal.timeout(30_000) });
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
      if (record.state !== 'UPLOADING') throw new UploadDomainError('INVALID_STATE', 'Only UPLOADING sessions can be renewed.');
      const expiresAt = await repository.heartbeatSession(sessionId);
      if (!expiresAt) throw new UploadDomainError('UPLOAD_EXPIRED', 'Upload session has expired.');
      const lastActivity = await repository.getDatabaseNow();
      return { session_id: sessionId, last_activity_at: lastActivity.toISOString(), expires_at: expiresAt.toISOString() };
    },

    complete: completion.complete,
    getVideoStatus: completion.getVideoStatus,
  };
}
