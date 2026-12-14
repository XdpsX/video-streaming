import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { claimNextQueuedJob, migrateLatest, type Database } from '../src/index.js';
import { createIsolatedDatabase } from './isolated-database.js';
import {
  claimDueRetry, failProcessingAttempt, readProcessingAttempt, recoverStoppedAttempt, renewProcessingLease,
} from '../src/processing-jobs.js';

async function setup(t: TestContext) {
  const isolated = await createIsolatedDatabase();
  t.after(() => isolated.dispose());
  const db = isolated.database;
  await migrateLatest(db);
  for (const token of [1, 2]) {
    const video = randomUUID();
    const job = randomUUID();
    await db('videos').insert({ id: video, state: 'QUEUED', title: 'Processing' });
    await db('jobs').insert({ id: job, video_id: video, processing_version: 1, state: 'QUEUED' });
    await db('capacity_tokens').where({ token_number: token }).update({
      holder_id: job, holder_type: 'job', reserved_at: db.fn.now(),
    });
  }
  return db;
}

async function checkLease(db: Database) {
  const result = await db.raw(`select j.lease_until = s.lease_until and
    j.lease_until > clock_timestamp() and j.owner_token = s.owner_token as synchronized
    from execution_slots s join jobs j on j.id = s.job_id`);
  assert.equal(result.rows[0]?.synchronized, true);
}

test('competing claims create one attempt with exactly the same database deadline on job and slot', async t => {
  const db = await setup(t);
  const connections = new Set<number>();
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const compete = () => db.transaction(async tx => {
    connections.add((await tx.raw('select pg_backend_pid() as pid')).rows[0].pid);
    if (connections.size === 2) release();
    await ready;
    return claimNextQueuedJob(tx);
  });
  const claims = await Promise.all([compete(), compete()]).finally(release);
  assert.equal(connections.size, 2);
  assert.equal(claims.filter(Boolean).length, 1);
  await checkLease(db);
});

test('terminal failure rolls back the attempt and job if the video cannot transition', async t => {
  const db = await setup(t);
  const owner = await claimNextQueuedJob(db);
  assert.ok(owner);
  await db('videos').where({ id: owner.videoId }).update({ state: 'QUEUED' });
  await assert.rejects(failProcessingAttempt(db, owner, invalid), /processing video/);
  const current = await readProcessingAttempt(db, owner.attemptId);
  assert.equal(current?.ownerToken, owner.ownerToken);
  assert.equal(current?.errorCode, null);
  await checkLease(db);
});

const retry = { code: 'MEDIA_TIMEOUT', retryable: true };
const invalid = { code: 'MEDIA_UNSUPPORTED', retryable: false };

test('lost responses, retained capacity, racing retries and third failure preserve a single logical job', async t => {
  const db = await setup(t);
  const id = randomUUID();
  await claimNextQueuedJob(db, 30, id); // Discard the result as if the response were lost.
  const saved = await readProcessingAttempt(db, id);
  assert.ok(saved?.ownerToken);
  let owner = { jobId: saved.jobId, attemptId: id, ownerToken: saved.ownerToken };
  for (const [number, delay] of [[2, 5], [3, 20]] as const) {
    assert.equal(await failProcessingAttempt(db, owner, retry), 'RETRY_WAIT');
    const previous = await readProcessingAttempt(db, owner.attemptId);
    assert.ok(previous);
    assert.equal(previous.ownerToken, null);
    assert.equal(previous.attemptState, 'RETRY_WAIT');
    const timing = await db.raw(`select extract(epoch from j.next_attempt_at - a.finished_at) as seconds
      from jobs j join processing_attempts a on a.id = j.current_attempt_id where j.id = ?`, [owner.jobId]);
    assert.ok(Number(timing.rows[0].seconds) >= delay && Number(timing.rows[0].seconds) < delay + 5);
    assert.equal((await db('execution_slots').first()).owner_token, owner.ownerToken);
    assert.equal(await renewProcessingLease(db, owner), false);
    assert.equal(await failProcessingAttempt(db, owner, invalid), null);
    assert.equal(await claimNextQueuedJob(db), null);
    assert.equal(await claimDueRetry(db, owner.attemptId), null);
    await db('jobs').where({ id: owner.jobId }).update({ next_attempt_at: db.fn.now() });
    const ids = [randomUUID(), randomUUID()];
    await Promise.all(ids.map(attempt => claimDueRetry(db, owner.attemptId, attempt)));
    const snapshots = await Promise.all(ids.map(attempt => readProcessingAttempt(db, attempt)));
    assert.equal(snapshots.filter(Boolean).length, 1);
    const winner = snapshots.findIndex(Boolean);
    const next = snapshots[winner];
    assert.ok(next);
    assert.equal(next.jobId, owner.jobId);
    assert.equal(next.attemptNumber, number);
    assert.ok(next.ownerToken && next.ownerToken !== owner.ownerToken);
    assert.equal(await renewProcessingLease(db, owner), false);
    assert.equal(await failProcessingAttempt(db, owner, invalid), null);
    assert.equal(await recoverStoppedAttempt(db, owner.attemptId), null);
    owner = { jobId: next.jobId, attemptId: ids[winner]!, ownerToken: next.ownerToken };
    await checkLease(db);
  }
  assert.equal(await failProcessingAttempt(db, owner, retry), 'FAILED');
  assert.equal(await failProcessingAttempt(db, owner, retry), null);
  assert.equal((await readProcessingAttempt(db, owner.attemptId))?.jobState, 'FAILED');
  assert.equal((await db('videos').where({ id: saved.videoId }).first()).state, 'FAILED');
  assert.equal((await db('execution_slots').first()).job_id, null);
  assert.equal((await db('processing_attempts').where({ job_id: owner.jobId })).length, 3);
  assert.equal((await db('jobs').where({ state: 'QUEUED' })).length, 1);
  assert.ok(await claimNextQueuedJob(db));
});

test('only an expired, stopped attempt can be abandoned and terminal input frees the slot', async t => {
  const db = await setup(t);
  const claim = await claimNextQueuedJob(db);
  assert.ok(claim);
  assert.equal(await renewProcessingLease(db, { ...claim, ownerToken: randomUUID() }), false);
  assert.deepEqual(await Promise.all([
    renewProcessingLease(db, claim), recoverStoppedAttempt(db, claim.attemptId),
  ]), [true, null]);
  await checkLease(db);
  const past = db.raw("clock_timestamp() - interval '1 second'");
  await db('jobs').where({ id: claim.jobId }).update({ lease_until: past });
  await db('execution_slots').where({ job_id: claim.jobId }).update({ lease_until: past });
  assert.equal(await claimNextQueuedJob(db), null);
  assert.equal(await claimDueRetry(db, claim.attemptId), null);
  assert.equal(await failProcessingAttempt(db, claim, invalid), null);
  assert.deepEqual(await Promise.all([
    renewProcessingLease(db, claim), recoverStoppedAttempt(db, claim.attemptId),
  ]), [false, 'RETRY_WAIT']);
  assert.equal((await readProcessingAttempt(db, claim.attemptId))?.attemptState, 'ABANDONED');
  await db('jobs').where({ id: claim.jobId }).update({ next_attempt_at: db.fn.now() });
  const next = await claimDueRetry(db, claim.attemptId);
  assert.ok(next);
  assert.equal(await failProcessingAttempt(db, next, invalid), 'FAILED');
  assert.equal((await db('videos').where({ id: claim.videoId }).first()).error_code, invalid.code);
  assert.equal((await db('execution_slots').first()).job_id, null);
});
