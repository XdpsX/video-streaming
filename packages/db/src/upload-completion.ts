import { randomUUID } from 'node:crypto';
import { UPLOAD_ERROR_CODE, UPLOAD_POLICY, UPLOAD_SESSION_STATE, VIDEO_STATE, type VideoStatusRecord } from '@video-streaming/core';
import type { Database } from './index.js';
import { UploadSessionExpiredError, UploadSessionNotFoundError, UploadSessionUnavailableError, UploadSourceIdentityError } from './upload-sessions.js';

function assertOperationLease(leaseSeconds: number, operation: string): void {
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 1 || leaseSeconds > UPLOAD_POLICY.MAX_OPERATION_LEASE_SECONDS) {
    throw new TypeError(`${operation} lease must be between 1 and ${UPLOAD_POLICY.MAX_OPERATION_LEASE_SECONDS} seconds.`);
  }
}

export async function beginUploadCompletion(database: Database, sessionId: string): Promise<void> {
  await database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session) throw new UploadSessionNotFoundError('Upload session was not found.');
    if (session.state === UPLOAD_SESSION_STATE.COMPLETED || session.state === UPLOAD_SESSION_STATE.COMPLETING) return;
    if (session.state !== UPLOAD_SESSION_STATE.UPLOADING) throw new UploadSessionUnavailableError('Upload session cannot be completed in its current state.');
    const changed = await transaction('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.UPLOADING })
      .whereRaw('expires_at > clock_timestamp()').update({
        state: UPLOAD_SESSION_STATE.COMPLETING,
        updated_at: transaction.raw('clock_timestamp()'),
        revision: transaction.raw('revision + 1'),
      });
    if (changed !== 1) throw new UploadSessionExpiredError('Upload session has expired and cannot be completed.');
  });
}

export interface UploadCompletionClaim {
  sessionId: string;
  videoId: string;
  operationToken: string;
  sourceKey: string;
  storageUploadId: string;
  declaredSize: number;
  partSize: number;
  partCount: number;
  identityDigest: string;
}

export async function claimUploadCompletion(
  database: Database,
  sessionId: string,
  leaseSeconds: number = UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS,
): Promise<UploadCompletionClaim | null> {
  assertOperationLease(leaseSeconds, 'Upload completion');
  return database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session) throw new UploadSessionNotFoundError('Upload session was not found.');
    if (session.state !== UPLOAD_SESSION_STATE.COMPLETING || !session.storage_upload_id) return null;
    if (await transaction('upload_sessions').where({ id: sessionId })
      .whereRaw('operation_lease_until > clock_timestamp()').first()) return null;
    const operationToken = randomUUID();
    const changed = await transaction('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.COMPLETING })
      .where((query) => query.whereNull('operation_lease_until').orWhereRaw('operation_lease_until <= clock_timestamp()'))
      .update({
        operation_token: operationToken,
        operation_lease_until: transaction.raw("clock_timestamp() + (? * interval '1 second')", [leaseSeconds]),
        updated_at: transaction.raw('clock_timestamp()'),
        revision: transaction.raw('revision + 1'),
      });
    if (changed !== 1) return null;
    const declaredSize = Number(session.declared_size);
    const partSize = Number(session.part_size);
    return {
      sessionId,
      videoId: session.video_id,
      operationToken,
      sourceKey: session.source_key,
      storageUploadId: session.storage_upload_id,
      declaredSize,
      partSize,
      partCount: Math.ceil(declaredSize / partSize),
      identityDigest: session.identity_digest,
    };
  });
}

export async function renewUploadCompletion(
  database: Database,
  sessionId: string,
  operationToken: string,
  leaseSeconds: number = UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS,
): Promise<boolean> {
  assertOperationLease(leaseSeconds, 'Upload completion');
  const renewed = await database('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.COMPLETING, operation_token: operationToken })
    .whereRaw('operation_lease_until > clock_timestamp()').update({
      operation_lease_until: database.raw("clock_timestamp() + (? * interval '1 second')", [leaseSeconds]),
      updated_at: database.raw('clock_timestamp()'),
      revision: database.raw('revision + 1'),
    });
  return renewed === 1;
}

async function ownsCompletion(transaction: Database, sessionId: string, operationToken: string): Promise<boolean> {
  return Boolean(await transaction('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.COMPLETING, operation_token: operationToken })
    .whereRaw('operation_lease_until > clock_timestamp()').first());
}

export async function reconcileUploadCompletionParts(
  database: Database,
  sessionId: string,
  operationToken: string,
  parts: Array<{ partNumber: number; etag: string; size: number }>,
): Promise<boolean> {
  return database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session || !(await ownsCompletion(transaction, sessionId, operationToken))) return false;
    await transaction('upload_parts').where({ session_id: sessionId }).delete();
    if (parts.length) {
      await transaction('upload_parts').insert(parts.map((part) => ({
        session_id: sessionId,
        part_number: part.partNumber,
        etag: part.etag,
        size: part.size,
      })));
    }
    return true;
  });
}

export async function resumeUploadAfterMissingParts(
  database: Database,
  sessionId: string,
  operationToken: string,
): Promise<boolean> {
  const changed = await database('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.COMPLETING, operation_token: operationToken })
    .whereRaw('operation_lease_until > clock_timestamp() AND expires_at > clock_timestamp()').update({
      state: UPLOAD_SESSION_STATE.UPLOADING,
      operation_token: null,
      operation_lease_until: null,
      updated_at: database.raw('clock_timestamp()'),
      revision: database.raw('revision + 1'),
    });
  return changed === 1;
}

export async function failUploadCompletion(
  database: Database,
  sessionId: string,
  operationToken: string,
): Promise<boolean> {
  return database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session || !(await ownsCompletion(transaction, sessionId, operationToken))) return false;
    const failedSession = await transaction('upload_sessions').where({ id: sessionId, state: UPLOAD_SESSION_STATE.COMPLETING, operation_token: operationToken }).update({
      state: UPLOAD_SESSION_STATE.FAILED,
      operation_token: null,
      operation_lease_until: null,
      updated_at: transaction.raw('clock_timestamp()'),
      revision: transaction.raw('revision + 1'),
    });
    const failedVideo = await transaction('videos').where({ id: session.video_id, state: VIDEO_STATE.UPLOADING }).update({
      state: VIDEO_STATE.FAILED,
      error_code: UPLOAD_ERROR_CODE.SOURCE_IDENTITY_MISMATCH,
      updated_at: transaction.raw('clock_timestamp()'),
      revision: transaction.raw('revision + 1'),
    });
    const released = await transaction('capacity_tokens').where({ holder_type: 'session', holder_id: sessionId })
      .update({ holder_type: null, holder_id: null, reserved_at: null });
    if (failedSession !== 1 || failedVideo !== 1 || released !== 1) {
      throw new Error('Terminal upload failure must update its session, video, and reservation atomically.');
    }
    return true;
  });
}

export async function finalizeUploadCompletion(
  database: Database,
  sessionId: string,
  operationToken: string,
  source: { size: number; sha256: string },
): Promise<boolean> {
  return database.transaction(async (transaction) => {
    // Lock and validate the lease owner and source evidence before changing upload metadata or accepting a job.
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session || !(await ownsCompletion(transaction, sessionId, operationToken))) return false;
    if (source.size !== Number(session.declared_size) || source.sha256 !== session.identity_digest) {
      throw new UploadSourceIdentityError('Verified source evidence does not match the upload session identity.');
    }
    const video = await transaction('videos').where({ id: session.video_id }).forUpdate().first();
    if (!video || video.state !== VIDEO_STATE.UPLOADING) throw new Error(`Completion requires its video to remain ${VIDEO_STATE.UPLOADING}.`);
    const existingJob = await transaction('jobs').where({ video_id: session.video_id, processing_version: video.processing_version }).first();
    if (existingJob) throw new Error('A processing job already exists for an uncompleted upload session.');
    const reservation = await transaction('capacity_tokens').where({ holder_type: 'session', holder_id: sessionId }).forUpdate().first();
    if (!reservation) throw new Error('Upload session does not own a waiting-capacity reservation.');

    const jobId = randomUUID();
    // Job creation, state changes and reservation transfer must commit together.
    await transaction('jobs').insert({
      id: jobId,
      video_id: session.video_id,
      processing_version: video.processing_version,
      state: 'QUEUED',
      attempt_count: 0,
      max_attempts: UPLOAD_POLICY.MAX_PROCESSING_ATTEMPTS,
    });
    const completedSession = await transaction('upload_sessions').where({
      id: sessionId,
      state: UPLOAD_SESSION_STATE.COMPLETING,
      operation_token: operationToken,
    }).whereRaw('operation_lease_until > clock_timestamp()').update({
      state: UPLOAD_SESSION_STATE.COMPLETED,
      operation_token: null,
      operation_lease_until: null,
      updated_at: transaction.raw('clock_timestamp()'),
      revision: transaction.raw('revision + 1'),
    });
    const queuedVideo = await transaction('videos').where({ id: session.video_id, state: VIDEO_STATE.UPLOADING }).update({
      state: 'QUEUED',
      updated_at: transaction.raw('clock_timestamp()'),
      revision: transaction.raw('revision + 1'),
    });
    const transferred = await transaction('capacity_tokens').where({
      token_number: reservation.token_number,
      holder_type: 'session',
      holder_id: sessionId,
    }).update({ holder_type: 'job', holder_id: jobId, reserved_at: transaction.raw('clock_timestamp()') });
    // A failed conditional update means an invariant changed; throwing rolls back every metadata change above.
    if (completedSession !== 1 || queuedVideo !== 1 || transferred !== 1) {
      throw new Error('Session, video, job, and waiting reservation must complete atomically.');
    }
    return true;
  });
}

export async function getVideoStatusRecord(
  database: Database,
  videoId: string,
): Promise<{
  videoId: string;
  state: VideoStatusRecord['state'];
  attemptCount: number;
  maxAttempts: number;
  canPlay: boolean;
  error: { code: string; message: string } | null;
} | null> {
  const row = await database('videos as v')
    .leftJoin('jobs as j', function joinCurrentProcessingVersion() {
      this.on('j.video_id', '=', 'v.id').andOn('j.processing_version', '=', 'v.processing_version');
    })
    .where('v.id', videoId)
    .select('v.state', 'v.published_attempt_id', 'v.error_code', 'j.attempt_count', 'j.max_attempts', 'j.last_error_code', 'j.last_error_message')
    .first();
  if (!row) return null;
  return {
    videoId,
    state: row.state,
    attemptCount: Number(row.attempt_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? UPLOAD_POLICY.MAX_PROCESSING_ATTEMPTS),
    canPlay: row.state === VIDEO_STATE.READY && row.published_attempt_id !== null,
    error: row.state === VIDEO_STATE.FAILED
      ? {
        code: row.last_error_code ?? row.error_code ?? 'PROCESSING_FAILED',
        message: row.last_error_message ?? 'Video processing failed.',
      }
      : null,
  };
}

