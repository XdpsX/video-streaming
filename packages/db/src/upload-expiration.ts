import { randomUUID } from 'node:crypto';
import { UPLOAD_EXPIRATION_PHASE, UPLOAD_POLICY, UPLOAD_SESSION_STATE, VIDEO_STATE, type ExpirationClaim, type UploadExpirationPhase } from '@video-streaming/core';
import type { Database } from './index.js';

function assertExpirationLease(leaseSeconds: number): void {
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 1 || leaseSeconds > UPLOAD_POLICY.MAX_OPERATION_LEASE_SECONDS) {
    throw new TypeError(`Upload expiration lease must be between 1 and ${UPLOAD_POLICY.MAX_OPERATION_LEASE_SECONDS} seconds.`);
  }
}

const expirationPhases = new Set<UploadExpirationPhase>(Object.values(UPLOAD_EXPIRATION_PHASE));

function parsePhase(value: unknown): UploadExpirationPhase {
  if (typeof value === 'string' && expirationPhases.has(value as UploadExpirationPhase)) {
    return value as UploadExpirationPhase;
  }
  return UPLOAD_EXPIRATION_PHASE.ABORTING_UPLOADS;
}

export async function claimUploadExpiration(
  database: Database,
  sessionId: string,
  leaseSeconds: number = UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS,
): Promise<ExpirationClaim | null> {
  assertExpirationLease(leaseSeconds);
  return database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session) return null;

    const terminalCleanup = session.state === UPLOAD_SESSION_STATE.EXPIRED;
    if (session.state !== UPLOAD_SESSION_STATE.CREATING && session.state !== UPLOAD_SESSION_STATE.UPLOADING && session.state !== UPLOAD_SESSION_STATE.EXPIRING && !terminalCleanup) {
      return null;
    }

    const activeLease = await transaction('upload_sessions')
      .where({ id: sessionId })
      .whereRaw('operation_lease_until > clock_timestamp()')
      .first();
    if (activeLease) return null;

    if (!terminalCleanup && (session.state === UPLOAD_SESSION_STATE.CREATING || session.state === UPLOAD_SESSION_STATE.UPLOADING)) {
      const expired = await transaction('upload_sessions')
        .where({ id: sessionId })
        .whereRaw('expires_at <= clock_timestamp()')
        .first();
      if (!expired) return null;
    }

    const operationToken = randomUUID();
    const nextPhase = terminalCleanup ? UPLOAD_EXPIRATION_PHASE.ABORTING_UPLOADS : parsePhase(session.expiration_phase);
    const changed = await transaction('upload_sessions')
      .where({ id: sessionId, state: session.state })
      .where((query) => query.whereNull('operation_lease_until').orWhereRaw('operation_lease_until <= clock_timestamp()'))
      .update({
        ...(terminalCleanup ? {} : { state: UPLOAD_SESSION_STATE.EXPIRING }),
        expiration_phase: nextPhase,
        operation_token: operationToken,
        operation_lease_until: transaction.raw("clock_timestamp() + (? * interval '1 second')", [leaseSeconds]),
        updated_at: transaction.raw('clock_timestamp()'),
        revision: transaction.raw('revision + 1'),
      });
    if (changed !== 1) return null;

    return {
      sessionId,
      videoId: session.video_id,
      operationToken,
      sourceKey: session.source_key,
      storageUploadId: session.storage_upload_id ?? null,
      expirationPhase: nextPhase,
      uploadRightsUntil: session.upload_rights_until ? new Date(session.upload_rights_until) : null,
      expiresAt: new Date(session.expires_at),
      terminalCleanup,
    };
  });
}

export async function renewUploadExpiration(
  database: Database,
  sessionId: string,
  operationToken: string,
  leaseSeconds: number = UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS,
): Promise<boolean> {
  assertExpirationLease(leaseSeconds);
  const renewed = await database('upload_sessions')
    .where({ id: sessionId, operation_token: operationToken })
    .whereIn('state', [UPLOAD_SESSION_STATE.EXPIRING, UPLOAD_SESSION_STATE.EXPIRED])
    .whereRaw('operation_lease_until > clock_timestamp()')
    .update({
      operation_lease_until: database.raw("clock_timestamp() + (? * interval '1 second')", [leaseSeconds]),
      updated_at: database.raw('clock_timestamp()'),
      revision: database.raw('revision + 1'),
    });
  return renewed === 1;
}

export async function advanceUploadExpirationPhase(
  database: Database,
  sessionId: string,
  operationToken: string,
  phase: UploadExpirationPhase,
): Promise<boolean> {
  const updated = await database('upload_sessions')
    .where({ id: sessionId, operation_token: operationToken })
    .whereIn('state', [UPLOAD_SESSION_STATE.EXPIRING, UPLOAD_SESSION_STATE.EXPIRED])
    .whereRaw('operation_lease_until > clock_timestamp()')
    .update({
      expiration_phase: phase,
      updated_at: database.raw('clock_timestamp()'),
      revision: database.raw('revision + 1'),
    });
  return updated === 1;
}

export async function confirmExpirationSourceDeletable(
  database: Database,
  sessionId: string,
  operationToken: string,
  leaseSeconds: number = UPLOAD_POLICY.DEFAULT_OPERATION_LEASE_SECONDS,
): Promise<boolean> {
  assertExpirationLease(leaseSeconds);
  return database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session || session.state !== UPLOAD_SESSION_STATE.EXPIRING || session.operation_token !== operationToken) return false;
    const validOwner = await transaction('upload_sessions')
      .where({ id: sessionId, state: UPLOAD_SESSION_STATE.EXPIRING, operation_token: operationToken })
      .whereRaw('operation_lease_until > clock_timestamp()')
      .first();
    if (!validOwner) return false;

    const video = await transaction('videos').where({ id: session.video_id }).forUpdate().first();
    if (!video || video.state !== VIDEO_STATE.UPLOADING) return false;
    const job = await transaction('jobs').where({ video_id: session.video_id }).first();
    if (job) return false;

    const renewed = await transaction('upload_sessions')
      .where({ id: sessionId, state: UPLOAD_SESSION_STATE.EXPIRING, operation_token: operationToken })
      .whereRaw('operation_lease_until > clock_timestamp()')
      .update({
        operation_lease_until: transaction.raw("clock_timestamp() + (? * interval '1 second')", [leaseSeconds]),
        updated_at: transaction.raw('clock_timestamp()'),
        revision: transaction.raw('revision + 1'),
      });
    return renewed === 1;
  });
}

export async function releaseUploadExpirationLease(
  database: Database,
  sessionId: string,
  operationToken: string,
): Promise<boolean> {
  const released = await database('upload_sessions')
    .where({ id: sessionId, operation_token: operationToken })
    .whereIn('state', [UPLOAD_SESSION_STATE.EXPIRING, UPLOAD_SESSION_STATE.EXPIRED])
    .update({
      operation_token: null,
      operation_lease_until: null,
      updated_at: database.raw('clock_timestamp()'),
      revision: database.raw('revision + 1'),
    });
  return released === 1;
}

export async function finalizeUploadExpiration(
  database: Database,
  sessionId: string,
  operationToken: string,
): Promise<boolean> {
  return database.transaction(async (transaction) => {
    const session = await transaction('upload_sessions').where({ id: sessionId }).forUpdate().first();
    if (!session || session.state !== UPLOAD_SESSION_STATE.EXPIRING || session.operation_token !== operationToken) return false;
    if (session.expiration_phase !== UPLOAD_EXPIRATION_PHASE.SOURCE_CLEANED) return false;

    const eligible = await transaction('upload_sessions')
      .where({
        id: sessionId,
        state: UPLOAD_SESSION_STATE.EXPIRING,
        operation_token: operationToken,
        expiration_phase: UPLOAD_EXPIRATION_PHASE.SOURCE_CLEANED,
      })
      .whereRaw('operation_lease_until > clock_timestamp()')
      .whereRaw('expires_at <= clock_timestamp()')
      .whereRaw('(upload_rights_until IS NULL OR upload_rights_until <= clock_timestamp())')
      .first();
    if (!eligible) return false;

    const video = await transaction('videos').where({ id: session.video_id }).forUpdate().first();
    if (!video || video.state !== VIDEO_STATE.UPLOADING) {
      throw new Error('Upload expiration requires its video to remain UPLOADING.');
    }
    const existingJob = await transaction('jobs').where({ video_id: session.video_id }).first();
    if (existingJob) {
      throw new Error('Cannot expire an upload session that already has a processing job.');
    }
    const reservation = await transaction('capacity_tokens')
      .where({ holder_type: 'session', holder_id: sessionId })
      .forUpdate()
      .first();
    if (!reservation) {
      throw new Error('Upload expiration requires a held session capacity reservation.');
    }

    const expiredSession = await transaction('upload_sessions')
      .where({
        id: sessionId,
        state: UPLOAD_SESSION_STATE.EXPIRING,
        operation_token: operationToken,
        expiration_phase: UPLOAD_EXPIRATION_PHASE.SOURCE_CLEANED,
      })
      .whereRaw('operation_lease_until > clock_timestamp()')
      .whereRaw('expires_at <= clock_timestamp()')
      .whereRaw('(upload_rights_until IS NULL OR upload_rights_until <= clock_timestamp())')
      .update({
        state: UPLOAD_SESSION_STATE.EXPIRED,
        operation_token: null,
        operation_lease_until: null,
        updated_at: transaction.raw('clock_timestamp()'),
        revision: transaction.raw('revision + 1'),
      });
    const expiredVideo = await transaction('videos')
      .where({ id: session.video_id, state: VIDEO_STATE.UPLOADING })
      .update({
        state: VIDEO_STATE.EXPIRED,
        updated_at: transaction.raw('clock_timestamp()'),
        revision: transaction.raw('revision + 1'),
      });
    const released = await transaction('capacity_tokens')
      .where({
        token_number: reservation.token_number,
        holder_type: 'session',
        holder_id: sessionId,
      })
      .update({ holder_type: null, holder_id: null, reserved_at: null });

    if (expiredSession !== 1 || expiredVideo !== 1 || released !== 1) {
      throw new Error('Upload expiration must update session, video, and capacity reservation atomically.');
    }
    return true;
  });
}
