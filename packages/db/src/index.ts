import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import knex, { type Knex } from 'knex';

export {
  attachStorageUpload,
  claimUploadInitialization,
  getDatabaseNow,
  getUploadSessionRecord,
  heartbeatUploadSession,
  listUploadPartReceipts,
  ownsUploadInitialization,
  reconcileUploadPartReceipts,
  releaseUploadInitialization,
  renewUploadInitialization,
  saveUploadPartReceipt,
  UploadPartConflictError,
  UploadSessionNotFoundError,
  UploadSessionUnavailableError,
  UploadSessionExpiredError,
  UploadSourceIdentityError,
  type UploadInitializationClaim,
  type UploadSessionRecord,
} from './upload-sessions.js';
export {
  beginUploadCompletion,
  claimUploadCompletion,
  failUploadCompletion,
  finalizeUploadCompletion,
  getVideoStatusRecord,
  reconcileUploadCompletionParts,
  renewUploadCompletion,
  resumeUploadAfterMissingParts,
  type UploadCompletionClaim,
} from './upload-completion.js';
export { createUploadRepository } from './upload-repository.js';
export { listUploadRecoveryCandidates } from './upload-recovery.js';

export type Database = Knex;

export function createDatabase(connectionString = process.env.DATABASE_URL): Database {
  if (!connectionString) throw new Error('DATABASE_URL is required.');

  return knex({
    client: 'pg',
    connection: {
      connectionString,
      connectionTimeoutMillis: 1_000,
      query_timeout: 1_000,
    },
    pool: { min: 0, max: 5, acquireTimeoutMillis: 1_000 },
  });
}

export async function migrateLatest(database: Database): Promise<string[]> {
  const directory = fileURLToPath(new URL('../migrations', import.meta.url));
  const result = await database.migrate.latest({
    directory,
    loadExtensions: ['.mjs'],
    extension: 'mjs',
    tableName: 'knex_migrations',
  });
  const [batch, migrations] = result as [number, string[]];
  return migrations.map((migration: string) => `${batch}:${migration}`);
}

export interface CreateUploadSessionInput {
  idempotencyKey: string;
  title: string;
  filename: string;
  declaredSize: number;
  identityAlgorithm: 'sha256';
  identityDigest: string;
}

export interface UploadSessionResult {
  videoId: string;
  sessionId: string;
  replayed: boolean;
}

export async function findUploadAdmission(
  database: Database,
  input: CreateUploadSessionInput,
): Promise<UploadSessionResult | null> {
  validateAdmissionInput(input);
  const expectedFingerprint = fingerprint(input);
  const existing = await database('idempotency_records').where({ request_key: input.idempotencyKey }).first();
  if (!existing) return null;
  if (existing.request_fingerprint.trim() !== expectedFingerprint) {
    throw new IdempotencyConflictError('The key is already bound to a different request payload.');
  }
  if (!existing.video_id || !existing.session_id) return null;
  return { videoId: existing.video_id, sessionId: existing.session_id, replayed: true };
}

export class InputValidationError extends Error {}

export class IdempotencyConflictError extends Error {
  readonly code = 'IDEMPOTENCY_CONFLICT';
}

export class CapacityFullError extends Error {
  readonly code = 'CAPACITY_FULL';
}

export class AdmissionInvariantError extends Error {
  readonly code = 'ADMISSION_INVARIANT';
}

function fingerprint(input: CreateUploadSessionInput): string {
  const canonical = JSON.stringify([
    input.title,
    input.filename,
    input.declaredSize,
    input.identityAlgorithm,
    input.identityDigest,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

function validateAdmissionInput(input: CreateUploadSessionInput): void {
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200) {
    throw new InputValidationError('Idempotency key must contain 1–200 characters.');
  }
  if (!input.title.trim() || input.title.length > 120) {
    throw new InputValidationError('Title must contain 1–120 characters.');
  }
  if (!input.filename.trim() || input.filename.length > 255) {
    throw new InputValidationError('Filename must contain 1–255 characters.');
  }
  if (!Number.isSafeInteger(input.declaredSize) || input.declaredSize < 1 || input.declaredSize > 500_000_000) {
    throw new InputValidationError('Declared size must be between 1 and 500,000,000 bytes.');
  }
  if (input.identityAlgorithm !== 'sha256' || !/^[a-f0-9]{64}$/.test(input.identityDigest)) {
    throw new InputValidationError('File identity must be a lowercase SHA-256 digest.');
  }
}

export async function createUploadAdmission(
  database: Database,
  input: CreateUploadSessionInput,
): Promise<UploadSessionResult> {
  validateAdmissionInput(input);
  const requestFingerprint = fingerprint(input);

  return database.transaction(async (transaction) => {
    await transaction('idempotency_records')
      .insert({ request_key: input.idempotencyKey, request_fingerprint: requestFingerprint })
      .onConflict('request_key')
      .ignore();

    const existing = await transaction('idempotency_records')
      .where({ request_key: input.idempotencyKey })
      .forUpdate()
      .first();
    if (!existing) throw new AdmissionInvariantError('Idempotency row disappeared inside its transaction.');
    if (existing.request_fingerprint.trim() !== requestFingerprint) throw new IdempotencyConflictError('The key is already bound to a different request payload.');

    if (existing.video_id && existing.session_id) {
      return {
        videoId: existing.video_id,
        sessionId: existing.session_id,
        replayed: true,
      };
    }

    const token = await transaction('capacity_tokens')
      .select('token_number')
      .whereNull('holder_type')
      .orderBy('token_number')
      .forUpdate()
      .first();
    if (!token) throw new CapacityFullError('All five waiting-capacity tokens are reserved.');

    const videoId = randomUUID();
    const sessionId = randomUUID();
    const sourceKey = `sources/${sessionId}/source`;
    await transaction('videos').insert({ id: videoId, title: input.title, state: 'UPLOADING', source_key: sourceKey });
    await transaction('upload_sessions').insert({
      id: sessionId,
      video_id: videoId,
      create_request_key: input.idempotencyKey,
      state: 'CREATING',
      source_key: sourceKey,
      client_filename: input.filename,
      declared_size: input.declaredSize,
      part_size: 16_777_216,
      identity_algorithm: input.identityAlgorithm,
      identity_digest: input.identityDigest,
      last_activity_at: transaction.raw('clock_timestamp()'),
      expires_at: transaction.raw("clock_timestamp() + interval '24 hours'"),
    });
    await transaction('capacity_tokens')
      .where({ token_number: token.token_number })
      .update({ holder_type: 'session', holder_id: sessionId, reserved_at: transaction.raw('clock_timestamp()') });
    await transaction('idempotency_records')
      .where({ request_key: input.idempotencyKey })
      .update({ video_id: videoId, session_id: sessionId });

    return { videoId, sessionId, replayed: false };
  });
}

export async function transferReservationToJob(
  database: Database,
  sessionId: string,
  jobId: string,
): Promise<void> {
  await database.transaction(async (transaction) => {
    const reservation = await transaction('capacity_tokens')
      .select('token_number')
      .where({ holder_type: 'session', holder_id: sessionId })
      .forUpdate()
      .first();
    if (!reservation) throw new AdmissionInvariantError('Upload session does not own a waiting-capacity token.');
    const moved = await transaction('capacity_tokens')
      .where({ token_number: reservation.token_number, holder_type: 'session', holder_id: sessionId })
      .update({ holder_type: 'job', holder_id: jobId, reserved_at: transaction.raw('clock_timestamp()') });
    if (moved !== 1) throw new AdmissionInvariantError('Waiting-capacity token ownership changed during transfer.');
  });
}

export interface ClaimedJob {
  jobId: string;
  videoId: string;
  attemptId: string;
  attemptNumber: number;
  ownerToken: string;
}

export async function claimNextQueuedJob(
  database: Database,
  leaseSeconds = 30,
): Promise<ClaimedJob | null> {
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 1 || leaseSeconds > 300) {
    throw new InputValidationError('Execution lease must be between 1 and 300 seconds.');
  }

  return database.transaction(async (transaction) => {
    const slot = await transaction('execution_slots').where({ slot_number: 1 }).forUpdate().first();
    if (!slot) throw new AdmissionInvariantError('The singleton execution slot was not seeded.');
    if (slot.job_id) return null;

    const job = await transaction('jobs')
      .where({ state: 'QUEUED' })
      .whereRaw('attempt_count < max_attempts')
      .orderBy('created_at')
      .orderBy('id')
      .forUpdate()
      .skipLocked()
      .first();
    if (!job) return null;

    const attemptNumber = Number(job.attempt_count) + 1;
    const attemptId = randomUUID();
    const ownerToken = randomUUID();
    await transaction('processing_attempts').insert({
      id: attemptId,
      job_id: job.id,
      attempt_number: attemptNumber,
      state: 'RUNNING',
      owner_token: ownerToken,
    });
    const changedJob = await transaction('jobs').where({ id: job.id, state: 'QUEUED' }).update({
      state: 'RUNNING',
      attempt_count: attemptNumber,
      current_attempt_id: attemptId,
      owner_token: ownerToken,
      lease_until: transaction.raw('clock_timestamp() + (? * interval \'1 second\')', [leaseSeconds]),
      updated_at: transaction.raw('clock_timestamp()'),
      revision: transaction.raw('revision + 1'),
    });
    const changedVideo = await transaction('videos').where({ id: job.video_id, state: 'QUEUED' }).update({
      state: 'PROCESSING',
      updated_at: transaction.raw('clock_timestamp()'),
      revision: transaction.raw('revision + 1'),
    });
    const changedSlot = await transaction('execution_slots').where({ slot_number: 1, job_id: null }).update({
      job_id: job.id,
      owner_token: ownerToken,
      lease_until: transaction.raw('clock_timestamp() + (? * interval \'1 second\')', [leaseSeconds]),
      updated_at: transaction.raw('clock_timestamp()'),
    });
    const releasedReservation = await transaction('capacity_tokens')
      .where({ holder_type: 'job', holder_id: job.id })
      .update({ holder_type: null, holder_id: null, reserved_at: null });
    if (changedJob !== 1 || changedVideo !== 1 || changedSlot !== 1 || releasedReservation !== 1) {
      throw new AdmissionInvariantError('Job, video, execution slot, and waiting reservation must claim atomically.');
    }

    return {
      jobId: job.id,
      videoId: job.video_id,
      attemptId,
      attemptNumber,
      ownerToken,
    };
  });
}
