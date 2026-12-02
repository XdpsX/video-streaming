import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  CapacityFullError,
  IdempotencyConflictError,
  claimNextQueuedJob,
  createDatabase,
  createUploadAdmission,
  migrateLatest,
  type CreateUploadSessionInput,
} from '../src/index.js';

const connection = process.env.DB_HOST_URL ?? process.env.DATABASE_URL;
if (!connection) throw new Error('Set DB_HOST_URL to the local PostgreSQL endpoint before running these tests.');
const database = createDatabase(connection);
const fingerprint = 'a'.repeat(64);

before(async () => {
  await migrateLatest(database);
});

after(async () => {
  await database.destroy();
});

function makeInput(idempotencyKey: string, title = 'M1 database test'): CreateUploadSessionInput {
  return {
    idempotencyKey,
    title,
    filename: 'fixture.mp4',
    declaredSize: 1024,
    identityAlgorithm: 'sha256',
    identityDigest: fingerprint,
  };
}

async function cleanAdmissionRows(keys: string[]): Promise<void> {
  const records = await database('idempotency_records').whereIn('request_key', keys).select('session_id', 'video_id');
  const sessionIds = records.map((row) => row.session_id).filter(Boolean);
  const videoIds = records.map((row) => row.video_id).filter(Boolean);
  if (sessionIds.length > 0) {
    await database('capacity_tokens').where({ holder_type: 'session' }).whereIn('holder_id', sessionIds)
      .update({ holder_type: null, holder_id: null, reserved_at: null });
  }
  await database('idempotency_records').whereIn('request_key', keys).delete();
  if (sessionIds.length > 0) {
    await database('upload_parts').whereIn('session_id', sessionIds).delete();
    await database('upload_sessions').whereIn('id', sessionIds).delete();
  }
  if (videoIds.length > 0) await database('videos').whereIn('id', videoIds).delete();
}

test('creation replay returns the same session; a different payload conflicts', async () => {
  const key = `m1-idempotency-${randomUUID()}`;
  try {
    const created = await createUploadAdmission(database, makeInput(key));
    const replay = await createUploadAdmission(database, makeInput(key));
    assert.equal(created.replayed, false);
    assert.equal(replay.replayed, true);
    assert.equal(replay.videoId, created.videoId);
    assert.equal(replay.sessionId, created.sessionId);
    assert.equal(await database('upload_sessions').where({ create_request_key: key }).count('* as count').first().then((row) => Number(row?.count)), 1);
    assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: created.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 1);
    await assert.rejects(() => createUploadAdmission(database, makeInput(key, 'Different title')), IdempotencyConflictError);
  } finally {
    await cleanAdmissionRows([key]);
  }
});

test('concurrent admissions never reserve more than five waiting tokens', async () => {
  const keys = Array.from({ length: 12 }, () => `m1-capacity-${randomUUID()}`);
  try {
    const outcomes = await Promise.allSettled(keys.map((key) => createUploadAdmission(database, makeInput(key))));
    const admitted = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
    assert.equal(admitted.length, 5);
    assert.equal(rejected.length, 7);
    assert.ok(rejected.every((outcome) => outcome.status === 'rejected' && outcome.reason instanceof CapacityFullError));
    assert.equal(await database('capacity_tokens').whereNotNull('holder_id').count('* as count').first().then((row) => Number(row?.count)), 5);
  } finally {
    await cleanAdmissionRows(keys);
  }
});

test('competing claims create one attempt and occupy only the singleton execution slot', async () => {
  const prefix = randomUUID();
  const videoIds = Array.from({ length: 6 }, () => randomUUID());
  const jobIds = videoIds.map(() => randomUUID());
  const occupied = await database('execution_slots').where({ slot_number: 1 }).first();
  assert.equal(occupied?.job_id, null, 'test requires the execution slot to be idle');

  try {
    await database.transaction(async (transaction) => {
      for (let index = 0; index < videoIds.length; index += 1) {
        await transaction('videos').insert({ id: videoIds[index], title: `Claim ${prefix} ${index}`, state: 'QUEUED' });
        await transaction('jobs').insert({
          id: jobIds[index],
          video_id: videoIds[index],
          processing_version: 1,
          state: 'QUEUED',
        });
      }
      await transaction('capacity_tokens').where({ token_number: 1 }).update({
        holder_type: 'job',
        holder_id: jobIds[0],
        reserved_at: transaction.raw('clock_timestamp()'),
      });
    });

    const claims = await Promise.all(Array.from({ length: 8 }, () => claimNextQueuedJob(database)));
    const winners = claims.filter((claim) => claim !== null);
    assert.equal(winners.length, 1);
    assert.equal(winners[0]?.attemptNumber, 1);
    assert.equal(await database('processing_attempts').whereIn('job_id', jobIds).count('* as count').first().then((row) => Number(row?.count)), 1);
    assert.equal(await database('jobs').whereIn('id', jobIds).where({ state: 'RUNNING' }).count('* as count').first().then((row) => Number(row?.count)), 1);
    assert.equal(await database('capacity_tokens').where({ holder_type: 'job', holder_id: winners[0]?.jobId }).count('* as count').first().then((row) => Number(row?.count)), 0);
    assert.equal((await database('execution_slots').where({ slot_number: 1 }).first())?.job_id, winners[0]?.jobId);
  } finally {
    await database.transaction(async (transaction) => {
      await transaction('execution_slots').whereIn('job_id', jobIds).update({
        job_id: null,
        owner_token: null,
        lease_until: null,
        updated_at: transaction.raw('clock_timestamp()'),
      });
      await transaction('capacity_tokens').whereIn('holder_id', jobIds).update({
        holder_type: null,
        holder_id: null,
        reserved_at: null,
      });
      await transaction('jobs').whereIn('id', jobIds).update({ current_attempt_id: null });
      await transaction('processing_attempts').whereIn('job_id', jobIds).delete();
      await transaction('jobs').whereIn('id', jobIds).delete();
      await transaction('videos').whereIn('id', videoIds).delete();
    });
  }
});
