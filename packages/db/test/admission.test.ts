import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  AdmissionInvariantError,
  CapacityFullError,
  IdempotencyConflictError,
  claimNextQueuedJob,
  createUploadAdmission,
  migrateLatest,
  type Database,
  type CreateUploadSessionInput,
} from '../src/index.js';
import { createIsolatedDatabase } from './isolated-database.js';

const fingerprint = 'a'.repeat(64);
let database: Database;
let dispose: (() => Promise<void>) | undefined;

before(async () => {
  const isolated = await createIsolatedDatabase();
  database = isolated.database;
  dispose = isolated.dispose;
  await migrateLatest(database);
});

after(async () => {
  await dispose?.();
});

function makeInput(idempotencyKey: string, title = 'Upload admission test'): CreateUploadSessionInput {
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
  const key = `admission-idempotency-${randomUUID()}`;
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
  const keys = Array.from({ length: 12 }, () => `admission-capacity-${randomUUID()}`);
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

test('competing claims transfer one of five owned reservations to the execution slot', async () => {
  const prefix = randomUUID();
  const videoIds = Array.from({ length: 5 }, () => randomUUID());
  const jobIds = videoIds.map(() => randomUUID());
  const occupied = await database('execution_slots').where({ slot_number: 1 }).first();
  assert.equal(occupied?.job_id, null, 'test requires the execution slot to be idle');
  assert.equal(await database('capacity_tokens').whereNotNull('holder_id').count('* as count').first().then((row) => Number(row?.count)), 0);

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
      for (let index = 0; index < jobIds.length; index += 1) {
        await transaction('capacity_tokens').where({ token_number: index + 1 }).update({
          holder_type: 'job',
          holder_id: jobIds[index],
          reserved_at: transaction.raw('clock_timestamp()'),
        });
      }
    });

    const reservationsBefore = await database('capacity_tokens')
      .where({ holder_type: 'job' })
      .select('token_number', 'holder_id')
      .orderBy('token_number');
    assert.equal(reservationsBefore.length, 5);

    const claims = await Promise.all(Array.from({ length: 8 }, () => claimNextQueuedJob(database)));
    const winners = claims.filter((claim) => claim !== null);
    assert.equal(winners.length, 1);
    assert.equal(winners[0]?.attemptNumber, 1);
    const winningReservation = reservationsBefore.find((reservation) => reservation.holder_id === winners[0]?.jobId);
    assert.ok(winningReservation, 'the claimed job must have owned a waiting reservation before claim');
    assert.equal(await database('processing_attempts').whereIn('job_id', jobIds).count('* as count').first().then((row) => Number(row?.count)), 1);
    assert.equal(await database('jobs').whereIn('id', jobIds).where({ state: 'RUNNING' }).count('* as count').first().then((row) => Number(row?.count)), 1);
    assert.equal(await database('capacity_tokens').where({ holder_type: 'job', holder_id: winners[0]?.jobId }).count('* as count').first().then((row) => Number(row?.count)), 0);
    const reservationsAfter = await database('capacity_tokens')
      .where({ holder_type: 'job' })
      .select('token_number', 'holder_id')
      .orderBy('token_number');
    assert.deepEqual(
      reservationsAfter,
      reservationsBefore.filter((reservation) => reservation.holder_id !== winners[0]?.jobId),
      'the four losing queued jobs must retain their original reservations',
    );
    const claimedJob = await database('jobs').where({ id: winners[0]?.jobId }).first();
    const attempt = await database('processing_attempts').where({ id: winners[0]?.attemptId }).first();
    const executionSlot = await database('execution_slots').where({ slot_number: 1 }).first();
    assert.equal(claimedJob?.current_attempt_id, winners[0]?.attemptId);
    assert.equal(claimedJob?.owner_token, winners[0]?.ownerToken);
    assert.equal(attempt?.owner_token, winners[0]?.ownerToken);
    assert.equal(executionSlot?.job_id, winners[0]?.jobId);
    assert.equal(executionSlot?.owner_token, winners[0]?.ownerToken);
    assert.equal(await database('jobs').whereIn('id', jobIds).where({ state: 'QUEUED' }).count('* as count').first().then((row) => Number(row?.count)), 4);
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

test('claim without a reservation rejects without changing durable state', async () => {
  const videoId = randomUUID();
  const jobId = randomUUID();
  assert.equal((await database('execution_slots').where({ slot_number: 1 }).first())?.job_id, null);
  assert.equal(await database('capacity_tokens').whereNotNull('holder_id').count('* as count').first().then((row) => Number(row?.count)), 0);

  await database.transaction(async (transaction) => {
    await transaction('videos').insert({ id: videoId, title: `Unreserved ${videoId}`, state: 'QUEUED' });
    await transaction('jobs').insert({ id: jobId, video_id: videoId, processing_version: 1, state: 'QUEUED' });
  });

  const snapshot = async () => ({
    job: await database('jobs').where({ id: jobId }).first(),
    video: await database('videos').where({ id: videoId }).first(),
    attempts: await database('processing_attempts').where({ job_id: jobId }).orderBy('attempt_number'),
    slot: await database('execution_slots').where({ slot_number: 1 }).first(),
    capacityTokens: await database('capacity_tokens').orderBy('token_number'),
  });

  try {
    const before = await snapshot();
    await assert.rejects(() => claimNextQueuedJob(database), AdmissionInvariantError);
    assert.deepEqual(await snapshot(), before, 'claim rejection must roll back job, video, attempt, slot, and token changes');
  } finally {
    await database.transaction(async (transaction) => {
      await transaction('execution_slots').where({ job_id: jobId }).update({
        job_id: null,
        owner_token: null,
        lease_until: null,
        updated_at: transaction.raw('clock_timestamp()'),
      });
      await transaction('jobs').where({ id: jobId }).update({ current_attempt_id: null });
      await transaction('processing_attempts').where({ job_id: jobId }).delete();
      await transaction('jobs').where({ id: jobId }).delete();
      await transaction('videos').where({ id: videoId }).delete();
    });
  }
});
