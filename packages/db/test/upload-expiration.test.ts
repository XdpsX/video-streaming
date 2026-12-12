import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';
import knex from 'knex';
import {
  advanceUploadExpirationPhase,
  beginUploadCompletion,
  claimUploadExpiration,
  confirmExpirationSourceDeletable,
  createUploadAdmission,
  finalizeUploadExpiration,
  heartbeatUploadSession,
  migrateLatest,
  renewUploadExpiration,
  UploadSessionUnavailableError,
  type CreateUploadSessionInput,
  type Database,
} from '../src/index.js';
import { createIsolatedDatabase } from './isolated-database.js';

let database: Database;
let secondConnection: Database;
let dispose: (() => Promise<void>) | undefined;

function createSchemaPool(schemaName: string): Database {
  const connectionString = process.env.DB_HOST_URL ?? process.env.DATABASE_URL;
  assert.ok(connectionString);
  return knex({
    client: 'pg',
    connection: {
      connectionString,
      options: `-c search_path=${schemaName}`,
      connectionTimeoutMillis: 3_000,
      query_timeout: 10_000,
    },
    pool: { min: 1, max: 3, acquireTimeoutMillis: 3_000 },
  });
}

before(async () => {
  const isolated = await createIsolatedDatabase();
  database = isolated.database;
  dispose = isolated.dispose;
  await migrateLatest(database);
  secondConnection = createSchemaPool(isolated.schemaName);
});

afterEach(async () => {
  await database('capacity_tokens').update({ holder_type: null, holder_id: null, reserved_at: null });
  await database('idempotency_records').delete();
  await database('jobs').delete();
  await database('upload_parts').delete();
  await database('upload_sessions').delete();
  await database('videos').delete();
});

after(async () => {
  await secondConnection?.destroy();
  await dispose?.();
});

function admissionInput(key: string): CreateUploadSessionInput {
  return {
    idempotencyKey: key,
    title: 'Expiration race test',
    filename: 'fixture.mp4',
    declaredSize: 4_096,
    identityAlgorithm: 'sha256',
    identityDigest: 'c'.repeat(64),
  };
}

test('heartbeat versus expiration on separate connections has one winner and cannot revive EXPIRING', async () => {
  const admitted = await createUploadAdmission(database, admissionInput(`exp-hb-${randomUUID()}`));
  await database('upload_sessions').where({ id: admitted.sessionId }).update({
    state: 'UPLOADING',
    storage_upload_id: 'upload-hb-race',
    created_at: database.raw("clock_timestamp() - interval '25 hours'"),
    expires_at: database.raw("clock_timestamp() - interval '1 hour'"),
  });
  const beforeExpiry = new Date((await database('upload_sessions').where({ id: admitted.sessionId }).first()).expires_at).getTime();

  let lockHeld!: () => void;
  const locked = new Promise<void>((resolve) => { lockHeld = resolve; });
  let releaseLock!: () => void;
  const proceed = new Promise<void>((resolve) => { releaseLock = resolve; });

  const winner = database.transaction(async (tx) => {
    await tx('upload_sessions').where({ id: admitted.sessionId }).forUpdate().first();
    lockHeld();
    await proceed;
    return claimUploadExpiration(tx, admitted.sessionId, 120);
  });

  await locked;
  const lateHeartbeat = secondConnection.transaction(async (tx) => heartbeatUploadSession(tx, admitted.sessionId));
  await new Promise((resolve) => setTimeout(resolve, 50));
  releaseLock();

  const [claim, heartbeatResult] = await Promise.all([winner, lateHeartbeat]);
  assert.ok(claim);
  assert.equal(heartbeatResult, null);

  const row = await database('upload_sessions').where({ id: admitted.sessionId }).first();
  assert.equal(row?.state, 'EXPIRING');
  assert.equal(new Date(row?.expires_at).getTime(), beforeExpiry);
  assert.equal(await heartbeatUploadSession(secondConnection, admitted.sessionId), null);
});

test('completion versus expiration on separate connections allows exactly one winner and never expires COMPLETING', async () => {
  const liveAdmitted = await createUploadAdmission(database, admissionInput(`exp-comp-live-${randomUUID()}`));
  await database('upload_sessions').where({ id: liveAdmitted.sessionId }).update({
    state: 'UPLOADING',
    storage_upload_id: 'upload-comp-live',
  });

  // While UPLOADING is still valid, completion wins and expiration cannot claim even after inactivity elapses.
  let lockHeld!: () => void;
  const locked = new Promise<void>((resolve) => { lockHeld = resolve; });
  let releaseLock!: () => void;
  const proceed = new Promise<void>((resolve) => { releaseLock = resolve; });

  const completionTx = database.transaction(async (tx) => {
    await tx('upload_sessions').where({ id: liveAdmitted.sessionId }).forUpdate().first();
    lockHeld();
    await proceed;
    await beginUploadCompletion(tx, liveAdmitted.sessionId);
    return 'COMPLETED_INTENT';
  });

  await locked;
  const competingExpire = secondConnection.transaction(async (tx) => claimUploadExpiration(tx, liveAdmitted.sessionId, 120));
  await new Promise((resolve) => setTimeout(resolve, 50));
  releaseLock();

  const [compResult, expClaim] = await Promise.all([completionTx, competingExpire]);
  assert.equal(compResult, 'COMPLETED_INTENT');
  assert.equal(expClaim, null);

  // Even if expires_at later passes while COMPLETING, expiration must still reject COMPLETING.
  await database('upload_sessions').where({ id: liveAdmitted.sessionId }).update({
    created_at: database.raw("clock_timestamp() - interval '26 hours'"),
    expires_at: database.raw("clock_timestamp() - interval '1 hour'"),
  });
  assert.equal(await claimUploadExpiration(secondConnection, liveAdmitted.sessionId, 120), null);

  // When an UPLOADING session is already expired, expiration wins and concurrent completion fails.
  const expiredAdmitted = await createUploadAdmission(database, admissionInput(`exp-comp-due-${randomUUID()}`));
  await database('upload_sessions').where({ id: expiredAdmitted.sessionId }).update({
    state: 'UPLOADING',
    storage_upload_id: 'upload-comp-due',
    created_at: database.raw("clock_timestamp() - interval '25 hours'"),
    expires_at: database.raw("clock_timestamp() - interval '1 minute'"),
  });
  const [dueClaim, lateCompletion] = await Promise.all([
    claimUploadExpiration(database, expiredAdmitted.sessionId, 120),
    beginUploadCompletion(secondConnection, expiredAdmitted.sessionId).then(
      () => 'unexpected-success',
      (error: unknown) => error,
    ),
  ]);
  assert.ok(dueClaim);
  assert.ok(lateCompletion instanceof UploadSessionUnavailableError || (lateCompletion instanceof Error && 'code' in lateCompletion));
  assert.equal((await database('upload_sessions').where({ id: expiredAdmitted.sessionId }).first())?.state, 'EXPIRING');
});

test('stale expiration owner cannot advance, delete or release capacity after lease takeover', async () => {
  const admitted = await createUploadAdmission(database, admissionInput(`exp-stale-${randomUUID()}`));
  await database('upload_sessions').where({ id: admitted.sessionId }).update({
    state: 'UPLOADING',
    storage_upload_id: 'upload-stale',
    created_at: database.raw("clock_timestamp() - interval '25 hours'"),
    expires_at: database.raw("clock_timestamp() - interval '1 hour'"),
  });

  const firstOwner = await claimUploadExpiration(database, admitted.sessionId, 120);
  assert.ok(firstOwner);
  assert.equal(firstOwner.expirationPhase, 'ABORTING_UPLOADS');
  assert.equal(await advanceUploadExpirationPhase(database, admitted.sessionId, firstOwner.operationToken, 'UPLOADS_REVOKED'), true);

  // Lease expires and a second owner takes over, preserving UPLOADS_REVOKED progress.
  await database('upload_sessions').where({ id: admitted.sessionId }).update({
    operation_lease_until: database.raw("clock_timestamp() - interval '1 second'"),
  });
  const replacementOwner = await claimUploadExpiration(secondConnection, admitted.sessionId, 120);
  assert.ok(replacementOwner);
  assert.notEqual(replacementOwner.operationToken, firstOwner.operationToken);
  assert.equal(replacementOwner.expirationPhase, 'UPLOADS_REVOKED');

  // Stale owner operations must all fail cleanly.
  assert.equal(await renewUploadExpiration(database, admitted.sessionId, firstOwner.operationToken, 120), false);
  assert.equal(await advanceUploadExpirationPhase(database, admitted.sessionId, firstOwner.operationToken, 'SOURCE_CLEANED'), false);
  assert.equal(await confirmExpirationSourceDeletable(database, admitted.sessionId, firstOwner.operationToken), false);
  assert.equal(await finalizeUploadExpiration(database, admitted.sessionId, firstOwner.operationToken), false);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: admitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 1);

  // Replacement owner cannot finalize before SOURCE_CLEANED, then finalizes atomically once SOURCE_CLEANED.
  assert.equal(await finalizeUploadExpiration(secondConnection, admitted.sessionId, replacementOwner.operationToken), false);
  assert.equal(await advanceUploadExpirationPhase(secondConnection, admitted.sessionId, replacementOwner.operationToken, 'SOURCE_CLEANED'), true);
  assert.equal(await finalizeUploadExpiration(secondConnection, admitted.sessionId, replacementOwner.operationToken), true);

  const session = await database('upload_sessions').where({ id: admitted.sessionId }).first();
  const video = await database('videos').where({ id: admitted.videoId }).first();
  assert.equal(session?.state, 'EXPIRED');
  assert.equal(session?.operation_token, null);
  assert.equal(video?.state, 'EXPIRED');
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: admitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 0);
});

test('EXPIRED session with a replacement storage upload ID remains claimable for late artifact cleanup', async () => {
  const admitted = await createUploadAdmission(database, admissionInput(`late-artifact-claim-${randomUUID()}`));
  await database('upload_sessions').where({ id: admitted.sessionId }).update({
    state: 'EXPIRED',
    storage_upload_id: 'initializer-b-upload',
  });
  await database('capacity_tokens').where({ holder_type: 'session', holder_id: admitted.sessionId })
    .update({ holder_type: null, holder_id: null, reserved_at: null });

  const claim = await claimUploadExpiration(database, admitted.sessionId, 120);

  assert.ok(claim);
  assert.equal(claim.terminalCleanup, true);
  assert.equal(claim.storageUploadId, 'initializer-b-upload');
  assert.equal((await database('upload_sessions').where({ id: admitted.sessionId }).first())?.state, 'EXPIRED');
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: admitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 0);
});
