import {
  attachStorageUpload,
  CapacityFullError,
  claimUploadInitialization,
  createUploadAdmission,
  getDatabaseNow,
  getUploadSessionRecord,
  heartbeatUploadSession,
  listUploadPartReceipts,
  releaseUploadInitialization,
  renewUploadInitialization,
  saveUploadPartReceipt,
  UploadPartConflictError,
  UploadSessionNotFoundError,
  UploadSessionUnavailableError,
  type CreateUploadSessionInput,
  type Database,
  type UploadSessionRecord,
} from '@video-streaming/db';
import type { UploadStorage } from '@video-streaming/storage';

export class UploadApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryable = false) {
    super(message);
  }
}

export interface UploadSessionView {
  video_id: string;
  session_id: string;
  state: string;
  status_url: string;
  expires_at: string;
  declared_size: number;
  part_size: number;
  part_count: number;
}

export interface CreateUploadSessionResult {
  view: UploadSessionView;
  replayed: boolean;
}

export interface UploadDependencies {
  database: Database;
  storage: UploadStorage;
}

function publicView(record: UploadSessionRecord): UploadSessionView {
  return {
    video_id: record.videoId,
    session_id: record.sessionId,
    state: record.state,
    status_url: `/api/v1/upload-sessions/${record.sessionId}`,
    expires_at: record.expiresAt.toISOString(),
    declared_size: record.declaredSize,
    part_size: record.partSize,
    part_count: record.partCount,
  };
}

function translateDatabaseError(error: unknown): never {
  if (error instanceof UploadSessionNotFoundError) throw new UploadApiError(404, 'NOT_FOUND', error.message);
  if (error instanceof UploadSessionUnavailableError) throw new UploadApiError(409, 'INVALID_STATE', error.message);
  if (error instanceof UploadPartConflictError) throw new UploadApiError(422, 'INVALID_PART', error.message);
  if (error instanceof CapacityFullError) throw new UploadApiError(503, 'CAPACITY_FULL', error.message, true);
  throw error;
}

async function requireSession(database: Database, sessionId: string): Promise<UploadSessionRecord> {
  const record = await getUploadSessionRecord(database, sessionId);
  if (!record) throw new UploadApiError(404, 'NOT_FOUND', 'Upload session was not found.');
  return record;
}

async function requireLiveUpload(record: UploadSessionRecord, database: Database): Promise<void> {
  if (record.state !== 'UPLOADING' || !record.storageUploadId) {
    throw new UploadApiError(409, 'INVALID_STATE', 'Upload session is not accepting part operations.');
  }
  if (record.expiresAt.getTime() <= (await getDatabaseNow(database)).getTime()) {
    throw new UploadApiError(410, 'UPLOAD_EXPIRED', 'Upload session has expired.');
  }
}

export async function initializeUploadSession(
  dependencies: UploadDependencies & { sessionId: string },
): Promise<UploadSessionRecord | null> {
  const { database, storage, sessionId } = dependencies;
  const claim = await claimUploadInitialization(database, sessionId, 120);
  if (!claim) return getUploadSessionRecord(database, sessionId);

  let existing: Array<{ uploadId: string; initiatedAt: Date | undefined }> = [];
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
    await releaseUploadInitialization(database, sessionId, claim.operationToken).catch(() => false);
    throw error;
  }
  let uploadId = claim.storageUploadId;
  if (!uploadId) {
    if (existing.length > 0) {
      existing.sort((left, right) => (left.initiatedAt?.getTime() ?? 0) - (right.initiatedAt?.getTime() ?? 0) || left.uploadId.localeCompare(right.uploadId));
      uploadId = existing[0]!.uploadId;
      if (existing.length > 1) {
        for (const orphan of existing.slice(1)) {
          const owner = await renewUploadInitialization(database, sessionId, claim.operationToken, 120);
          if (!owner) return getUploadSessionRecord(database, sessionId);
          if (owner.storageUploadId === orphan.uploadId) continue;
          await storage.abortMultipart({ bucket: storage.bucket, key: claim.sourceKey, uploadId: orphan.uploadId, signal: AbortSignal.timeout(30_000) });
        }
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
  const attached = await attachStorageUpload(database, sessionId, claim.operationToken, uploadId);
  if (!attached) return getUploadSessionRecord(database, sessionId);
  return getUploadSessionRecord(database, sessionId);
}

export async function createUploadSession(
  dependencies: UploadDependencies & { input: CreateUploadSessionInput },
): Promise<CreateUploadSessionResult> {
  let admission;
  try {
    admission = await createUploadAdmission(dependencies.database, dependencies.input);
  } catch (error) {
    translateDatabaseError(error);
  }
  let record: UploadSessionRecord | null;
  try {
    record = await initializeUploadSession({ ...dependencies, sessionId: admission.sessionId });
  } catch (error) {
    if (error instanceof UploadApiError) throw error;
    throw new UploadApiError(503, 'STORAGE_UNAVAILABLE', 'Storage initialization is pending; retry this request with the same idempotency key.', true);
  }
  if (!record) throw new UploadApiError(404, 'NOT_FOUND', 'Upload session was not found.');
  return { view: publicView(record), replayed: admission.replayed };
}

export async function getUploadSession(dependencies: UploadDependencies & { sessionId: string }): Promise<UploadSessionView> {
  return publicView(await requireSession(dependencies.database, dependencies.sessionId));
}

export async function createPartUrls(
  dependencies: UploadDependencies & { sessionId: string; partNumbers: number[] },
): Promise<{ parts: Array<{ part_number: number; method: 'PUT'; url: string; required_headers: Record<string, string>; expires_at: string }> }> {
  const { database, storage, sessionId, partNumbers } = dependencies;
  const record = await requireSession(database, sessionId);
  await requireLiveUpload(record, database);
  if (!Array.isArray(partNumbers) || partNumbers.length < 1 || partNumbers.length > 10 ||
    partNumbers.some((number) => !Number.isInteger(number) || number < 1 || number > record.partCount) ||
    new Set(partNumbers).size !== partNumbers.length) {
    throw new UploadApiError(422, 'INVALID_PART', 'Request one to ten distinct, in-range part numbers.');
  }
  const now = await getDatabaseNow(database);
  const remainingSeconds = Math.floor((record.expiresAt.getTime() - now.getTime()) / 1000);
  if (remainingSeconds < 1) throw new UploadApiError(410, 'UPLOAD_EXPIRED', 'Upload session has expired.');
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
}

export async function reportPartReceipt(
  dependencies: UploadDependencies & { sessionId: string; partNumber: number; etag: string; size: number },
): Promise<{ part_number: number; etag: string; size: number; confirmed: true }> {
  const { database, storage, sessionId, partNumber, etag, size } = dependencies;
  const record = await requireSession(database, sessionId);
  await requireLiveUpload(record, database);
  const actualParts = await storage.listParts({
    bucket: storage.bucket,
    key: record.sourceKey,
    uploadId: record.storageUploadId!,
    signal: AbortSignal.timeout(30_000),
  });
  const actual = actualParts.find((part) => part.partNumber === partNumber);
  if (!actual || actual.etag !== etag || actual.size !== size) {
    throw new UploadApiError(422, 'INVALID_PART', 'Reported ETag and size do not match the part currently stored.');
  }
  try {
    await saveUploadPartReceipt(database, sessionId, { partNumber, etag, size });
  } catch (error) {
    translateDatabaseError(error);
  }
  return { part_number: partNumber, etag, size, confirmed: true };
}

export async function getUploadParts(
  dependencies: UploadDependencies & { sessionId: string },
): Promise<{ parts: Array<{ part_number: number; etag: string; size: number; confirmed: boolean }>; missing_part_numbers: number[] }> {
  const { database, storage, sessionId } = dependencies;
  const record = await requireSession(database, sessionId);
  await requireLiveUpload(record, database);
  const [actualParts, receipts] = await Promise.all([
    storage.listParts({ bucket: storage.bucket, key: record.sourceKey, uploadId: record.storageUploadId!, signal: AbortSignal.timeout(30_000) }),
    listUploadPartReceipts(database, sessionId),
  ]);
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
}

export async function heartbeat(
  dependencies: UploadDependencies & { sessionId: string },
): Promise<{ session_id: string; last_activity_at: string; expires_at: string }> {
  const { database, sessionId } = dependencies;
  const record = await requireSession(database, sessionId);
  if (record.state !== 'UPLOADING') throw new UploadApiError(409, 'INVALID_STATE', 'Only UPLOADING sessions can be renewed.');
  let expiresAt: Date | null;
  try {
    expiresAt = await heartbeatUploadSession(database, sessionId);
  } catch (error) {
    translateDatabaseError(error);
  }
  if (!expiresAt) throw new UploadApiError(410, 'UPLOAD_EXPIRED', 'Upload session has expired.');
  const lastActivity = await getDatabaseNow(database);
  return { session_id: sessionId, last_activity_at: lastActivity.toISOString(), expires_at: expiresAt.toISOString() };
}
