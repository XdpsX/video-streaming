import { randomUUID } from 'node:crypto';
import { UPLOAD_ERROR_CODE, UPLOAD_POLICY, UPLOAD_SESSION_STATE } from '@video-streaming/core';
import type { Database } from './index.js';

export interface UploadInitializationClaim {
  sessionId: string;
  operationToken: string;
  sourceKey: string;
  storageUploadId: string | null;
}

export interface UploadSessionRecord {
  sessionId: string;
  videoId: string;
  title: string;
  state: string;
  sourceKey: string;
  storageUploadId: string | null;
  filename: string;
  declaredSize: number;
  partSize: number;
  identityAlgorithm: string;
  identityDigest: string;
  expiresAt: Date;
  partCount: number;
}

export class UploadSessionNotFoundError extends Error {
  readonly code = UPLOAD_ERROR_CODE.NOT_FOUND;
}

export class UploadSessionUnavailableError extends Error {
  readonly code = UPLOAD_ERROR_CODE.INVALID_STATE;
}

export class UploadPartConflictError extends Error {
  readonly code = UPLOAD_ERROR_CODE.INVALID_PART;
}

export class UploadSessionExpiredError extends Error {
  readonly code = UPLOAD_ERROR_CODE.UPLOAD_EXPIRED;
}

export class UploadSourceIdentityError extends Error {
  readonly code = UPLOAD_ERROR_CODE.SOURCE_IDENTITY_MISMATCH;
}


export async function claimUploadInitialization(
  database: Database,
  sessionId: string,
  leaseSeconds: number = UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS,
): Promise<UploadInitializationClaim | null> {
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 1 || leaseSeconds > UPLOAD_POLICY.MAX_OPERATION_LEASE_SECONDS) {
    throw new TypeError(`Upload initialization lease must be between 1 and ${UPLOAD_POLICY.MAX_OPERATION_LEASE_SECONDS} seconds.`);
  }
  return database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session) throw new UploadSessionNotFoundError('Upload session was not found.');
    if (session.state !== UPLOAD_SESSION_STATE.CREATING || !(await transaction('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.CREATING })
      .whereRaw('expires_at > clock_timestamp()').first())) return null;
    const active = await transaction('upload_sessions').where({ id: sessionId })
      .whereRaw('operation_lease_until > clock_timestamp()').first();
    if (active) return null;
    const operationToken = randomUUID();
    const changed = await transaction('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.CREATING }).update({
      operation_token: operationToken,
      operation_lease_until: transaction.raw("clock_timestamp() + (? * interval '1 second')", [leaseSeconds]),
      updated_at: transaction.raw('clock_timestamp()'),
      revision: transaction.raw('revision + 1'),
    });
    if (changed !== 1) return null;
    return {
      sessionId,
      operationToken,
      sourceKey: session.source_key,
      storageUploadId: session.storage_upload_id ?? null,
    };
  });
}

export async function attachStorageUpload(
  database: Database,
  sessionId: string,
  operationToken: string,
  storageUploadId: string,
): Promise<boolean> {
  return database.transaction(async (transaction) => {
    const attached = await transaction('upload_sessions').where({
      id: sessionId,
      state: UPLOAD_SESSION_STATE.CREATING,
      operation_token: operationToken,
    }).whereRaw('operation_lease_until > clock_timestamp() AND expires_at > clock_timestamp()').update({
      storage_upload_id: storageUploadId,
      state: UPLOAD_SESSION_STATE.UPLOADING,
      operation_token: null,
      operation_lease_until: null,
      updated_at: transaction.raw('clock_timestamp()'),
      revision: transaction.raw('revision + 1'),
    });
    return attached === 1;
  });
}

export async function releaseUploadInitialization(
  database: Database,
  sessionId: string,
  operationToken: string,
): Promise<boolean> {
  const released = await database('upload_sessions').where({
    id: sessionId,
    state: UPLOAD_SESSION_STATE.CREATING,
    operation_token: operationToken,
  }).update({
    operation_token: null,
    operation_lease_until: null,
    updated_at: database.raw('clock_timestamp()'),
    revision: database.raw('revision + 1'),
  });
  return released === 1;
}

export async function renewUploadInitialization(
  database: Database,
  sessionId: string,
  operationToken: string,
  leaseSeconds: number = UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS,
): Promise<{ storageUploadId: string | null } | null> {
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 1 || leaseSeconds > UPLOAD_POLICY.MAX_OPERATION_LEASE_SECONDS) {
    throw new TypeError(`Upload initialization lease must be between 1 and ${UPLOAD_POLICY.MAX_OPERATION_LEASE_SECONDS} seconds.`);
  }
  return database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session || session.state !== UPLOAD_SESSION_STATE.CREATING || session.operation_token !== operationToken) return null;
    const renewed = await transaction('upload_sessions').where({
      id: sessionId,
      state: UPLOAD_SESSION_STATE.CREATING,
      operation_token: operationToken,
    }).whereRaw('operation_lease_until > clock_timestamp() AND expires_at > clock_timestamp()').update({
      operation_lease_until: transaction.raw("clock_timestamp() + (? * interval '1 second')", [leaseSeconds]),
      updated_at: transaction.raw('clock_timestamp()'),
      revision: transaction.raw('revision + 1'),
    });
    return renewed === 1 ? { storageUploadId: session.storage_upload_id ?? null } : null;
  });
}

export async function ownsUploadInitialization(
  database: Database,
  sessionId: string,
  operationToken: string,
): Promise<boolean> {
  return Boolean(await database('upload_sessions').where({
    id: sessionId,
    state: UPLOAD_SESSION_STATE.CREATING,
    operation_token: operationToken,
  }).whereRaw('operation_lease_until > clock_timestamp()').first());
}

export async function getUploadSessionRecord(database: Database, sessionId: string): Promise<UploadSessionRecord | null> {
  const row = await database('upload_sessions as s')
    .join('videos as v', 'v.id', 's.video_id')
    .where('s.id', sessionId)
    .select(
      's.id as session_id', 's.video_id', 'v.title', 's.state', 's.source_key', 's.storage_upload_id',
      's.client_filename', 's.declared_size', 's.part_size', 's.identity_algorithm', 's.identity_digest', 's.expires_at',
    ).first();
  if (!row) return null;
  const declaredSize = Number(row.declared_size);
  const partSize = Number(row.part_size);
  return {
    sessionId: row.session_id,
    videoId: row.video_id,
    title: row.title,
    state: row.state,
    sourceKey: row.source_key,
    storageUploadId: row.storage_upload_id ?? null,
    filename: row.client_filename,
    declaredSize,
    partSize,
    identityAlgorithm: row.identity_algorithm,
    identityDigest: row.identity_digest,
    expiresAt: new Date(row.expires_at),
    partCount: Math.ceil(declaredSize / partSize),
  };
}

export async function getDatabaseNow(database: Database): Promise<Date> {
  const result = await database.raw('SELECT clock_timestamp() AS now');
  return new Date(result.rows[0].now);
}

export async function recordPartUrlRights(
  database: Database,
  sessionId: string,
  maxLifetimeSeconds: number = UPLOAD_POLICY.MAX_PART_URL_LIFETIME_SECONDS,
): Promise<{ expiresAt: Date; now: Date; uploadRightsUntil: Date } | null> {
  if (!Number.isInteger(maxLifetimeSeconds) || maxLifetimeSeconds < 1 || maxLifetimeSeconds > UPLOAD_POLICY.MAX_PART_URL_LIFETIME_SECONDS) {
    throw new TypeError(`Part URL lifetime must be between 1 and ${UPLOAD_POLICY.MAX_PART_URL_LIFETIME_SECONDS} seconds.`);
  }
  const result = await database.raw(`
    UPDATE upload_sessions
    SET
      upload_rights_until = GREATEST(
        COALESCE(upload_rights_until, '-infinity'::timestamptz),
        LEAST(expires_at, clock_timestamp() + (? * interval '1 second'))
      ),
      updated_at = clock_timestamp(),
      revision = revision + 1
    WHERE id = ?
      AND state = ?
      AND expires_at > clock_timestamp()
    RETURNING expires_at, clock_timestamp() AS now, upload_rights_until
  `, [maxLifetimeSeconds, sessionId, UPLOAD_SESSION_STATE.UPLOADING]);
  const row = result.rows[0] as { expires_at: string; now: string; upload_rights_until: string } | undefined;
  if (!row) return null;
  return {
    expiresAt: new Date(row.expires_at),
    now: new Date(row.now),
    uploadRightsUntil: new Date(row.upload_rights_until),
  };
}

export async function listUploadPartReceipts(
  database: Database,
  sessionId: string,
): Promise<Array<{ partNumber: number; etag: string; size: number }>> {
  const rows = await database('upload_parts').where({ session_id: sessionId }).orderBy('part_number')
    .select('part_number', 'etag', 'size');
  return rows.map((row) => ({ partNumber: Number(row.part_number), etag: row.etag, size: Number(row.size) }));
}

export async function reconcileUploadPartReceipts(
  database: Database,
  sessionId: string,
  actualParts: Array<{ partNumber: number; etag: string; size: number }>,
): Promise<void> {
  await database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session) throw new UploadSessionNotFoundError('Upload session was not found.');
    const live = await transaction('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.UPLOADING })
      .whereRaw('expires_at > clock_timestamp()').first();
    if (!live) {
      throw new UploadSessionUnavailableError('Upload session is not accepting part reconciliation.');
    }

    const count = Math.ceil(Number(session.declared_size) / Number(session.part_size));
    const byNumber = new Map<number, { etag: string; size: number }>();
    for (const part of actualParts) {
      if (!Number.isInteger(part.partNumber) || part.partNumber < 1 || part.partNumber > count || byNumber.has(part.partNumber)) continue;
      const expectedSize = part.partNumber < count
        ? Number(session.part_size)
        : Number(session.declared_size) - Number(session.part_size) * (count - 1);
      if (part.size === expectedSize && part.etag && part.etag.length <= UPLOAD_POLICY.MAX_PART_ETAG_LENGTH) byNumber.set(part.partNumber, { etag: part.etag, size: part.size });
    }

    const receipts = await transaction('upload_parts').where({ session_id: sessionId }).select('part_number', 'etag', 'size');
    const existing = new Map(receipts.map((receipt) => [Number(receipt.part_number), { etag: receipt.etag as string, size: Number(receipt.size) }]));
    for (let partNumber = 1; partNumber <= count; partNumber += 1) {
      const actual = byNumber.get(partNumber);
      const receipt = existing.get(partNumber);
      if (!actual) {
        if (receipt) await transaction('upload_parts').where({ session_id: sessionId, part_number: partNumber }).delete();
      } else if (!receipt) {
        await transaction('upload_parts').insert({ session_id: sessionId, part_number: partNumber, etag: actual.etag, size: actual.size });
      } else if (receipt.etag !== actual.etag || receipt.size !== actual.size) {
        await transaction('upload_parts').where({ session_id: sessionId, part_number: partNumber }).update({
          etag: actual.etag,
          size: actual.size,
          confirmed_at: transaction.raw('clock_timestamp()'),
        });
      }
    }
  });
}

export async function saveUploadPartReceipt(
  database: Database,
  sessionId: string,
  receipt: { partNumber: number; etag: string; size: number },
): Promise<'created' | 'replayed'> {
  return database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session) throw new UploadSessionNotFoundError('Upload session was not found.');
    const live = await transaction('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.UPLOADING })
      .whereRaw('expires_at > clock_timestamp()').first();
    if (!live) throw new UploadSessionUnavailableError('Upload session is not accepting part receipts.');
    const count = Math.ceil(Number(session.declared_size) / Number(session.part_size));
    if (!Number.isInteger(receipt.partNumber) || receipt.partNumber < 1 || receipt.partNumber > count ||
      !receipt.etag || receipt.etag.length > UPLOAD_POLICY.MAX_PART_ETAG_LENGTH || !Number.isSafeInteger(receipt.size) || receipt.size < 1) {
      throw new UploadPartConflictError('Part number, ETag or size is invalid.');
    }
    const expectedSize = receipt.partNumber < count
      ? Number(session.part_size)
      : Number(session.declared_size) - Number(session.part_size) * (count - 1);
    if (receipt.size !== expectedSize) throw new UploadPartConflictError('Part size does not match the server-derived size.');
    const existing = await transaction('upload_parts').where({ session_id: sessionId, part_number: receipt.partNumber }).first();
    if (existing) {
      if (existing.etag === receipt.etag && Number(existing.size) === receipt.size) return 'replayed';
      throw new UploadPartConflictError('A different receipt already exists for this part; reconcile it against storage.');
    }
    await transaction('upload_parts').insert({
      session_id: sessionId,
      part_number: receipt.partNumber,
      etag: receipt.etag,
      size: receipt.size,
    });
    await transaction('upload_sessions').where({ id: sessionId }).update({
      last_activity_at: transaction.raw('clock_timestamp()'),
      updated_at: transaction.raw('clock_timestamp()'),
      revision: transaction.raw('revision + 1'),
    });
    return 'created';
  });
}

export async function heartbeatUploadSession(database: Database, sessionId: string): Promise<Date | null> {
  const result = await database('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.UPLOADING })
    .whereRaw('expires_at > clock_timestamp()')
    .update({
      last_activity_at: database.raw('clock_timestamp()'),
      expires_at: database.raw("clock_timestamp() + (? * interval '1 second')", [UPLOAD_POLICY.SESSION_INACTIVITY_SECONDS]),
      updated_at: database.raw('clock_timestamp()'),
      revision: database.raw('revision + 1'),
    }, ['expires_at']);
  return result[0]?.expires_at ? new Date(result[0].expires_at) : null;
}
