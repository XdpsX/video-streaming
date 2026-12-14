import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createUploadRecoveryService } from '@video-streaming/core';
import { claimNextQueuedJob, createUploadAdmission, createUploadRepository, migrateLatest, renewProcessingLease, failProcessingAttempt } from '@video-streaming/db';
import { createStorage } from '@video-streaming/storage';
import { createIsolatedDatabase } from '../../../packages/db/test/isolated-database.js';
import { ProcessingFailureOutcomeError, runMediaJob } from '../src/media-job-runner.js';
import { runUploadRecoveryLoop } from '../src/upload-recovery.js';

test('storage source reaches inspection under a live lease, abort cleans workspace and invalid input releases capacity', async t => {
  const isolated = await createIsolatedDatabase();
  t.after(() => isolated.dispose());
  const db = isolated.database;
  await migrateLatest(db);
  const storage = createStorage();
  t.after(() => storage.destroy());
  await storage.ensureBucket();
  const root = await mkdtemp(path.join(tmpdir(), 'runner-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = path.join(root, 'fixture.mp4');
  const ffmpeg = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1',
    '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', output], { encoding: 'utf8' });
  assert.ifError(ffmpeg.error);
  assert.equal(ffmpeg.status, 0, ffmpeg.stderr);
  const bytes = await readFile(output);
  const seed = async (body: Buffer, digest = createHash('sha256').update(body).digest('hex')) => {
    const id = randomUUID(), video = randomUUID(), key = 'runner-tests/' + id;
    t.after(() => storage.deleteSource({ bucket: storage.bucket, key }));
    const { uploadId } = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'video/mp4' });
    const url = await storage.signPart({ bucket: storage.bucket, key, uploadId, partNumber: 1, expiresInSeconds: 120 });
    const response = await fetch(url, { method: 'PUT', body: new Uint8Array(body) });
    assert.equal(response.ok, true);
    const etag = response.headers.get('etag');
    assert.ok(etag);
    await storage.completeMultipart({ bucket: storage.bucket, key, uploadId, parts: [{ partNumber: 1, etag }] });
    await db('videos').insert({ id: video, title: 'Runner', state: 'QUEUED', source_key: key });
    await db('upload_sessions').insert({
      id, video_id: video, create_request_key: id, state: 'COMPLETED', source_key: key,
      client_filename: 'input.mp4', declared_size: body.length, part_size: 8388608,
      identity_algorithm: 'sha256', identity_digest: digest,
      expires_at: db.raw("clock_timestamp() + interval '1 day'"),
    });
    await db('jobs').insert({ id: randomUUID(), video_id: video, state: 'QUEUED', processing_version: 1 });
    const token = await db('capacity_tokens').whereNull('holder_id').first();
    await db('capacity_tokens').where({ token_number: token.token_number }).update({
      holder_type: 'job', holder_id: (await db('jobs').where({ video_id: video }).first()).id, reserved_at: db.fn.now(),
    });
    return { key, video };
  };

  const valid = await seed(bytes);
  const claim = await claimNextQueuedJob(db);
  assert.ok(claim);
  const admitted = await createUploadAdmission(db, {
    idempotencyKey: randomUUID(), title: 'Concurrent recovery', filename: 'input.mp4',
    declaredSize: 1024, identityAlgorithm: 'sha256', identityDigest: 'a'.repeat(64),
  });
  const recoveryKey = `sources/${admitted.sessionId}/source`;
  t.after(async () => {
    const uploads = await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key: recoveryKey });
    for (const upload of uploads) await storage.abortMultipart({ bucket: storage.bucket, key: recoveryKey, uploadId: upload.uploadId });
  });
  const shutdown = new AbortController();
  await assert.rejects(runMediaJob(db, storage, claim, root, shutdown.signal, async input => {
    assert.ok(input.inspection.width > 0);
    assert.equal((await db('videos').where({ id: valid.video }).first()).published_attempt_id, null);
    const recoveryShutdown = new AbortController();
    const recovery = createUploadRecoveryService({ repository: createUploadRepository(db), storage });
    const loop = runUploadRecoveryLoop(async () => {
      await recovery.reconcileBatch({ signal: recoveryShutdown.signal });
      recoveryShutdown.abort();
    }, recoveryShutdown.signal, error => { throw error; });
    await loop;
    const session = await db('upload_sessions').where({ id: admitted.sessionId }).first();
    assert.equal(session.state, 'UPLOADING');
    assert.ok(session.storage_upload_id);
    assert.equal((await db('execution_slots').first()).job_id, claim.jobId);
    await new Promise(resolve => setTimeout(resolve, 5500));
    const job = await db('jobs').where({ id: claim.jobId }).first();
    assert.equal(job.state, 'RUNNING');
    assert.ok(new Date(job.lease_until).getTime() > Date.now() + 24000);
    shutdown.abort(new Error('test shutdown'));
  }), error => error instanceof ProcessingFailureOutcomeError &&
    error.processingError instanceof Error && error.processingError.message === 'test shutdown' &&
    error.transition === 'RETRY_WAIT');
  assert.equal((await db('jobs').where({ id: claim.jobId }).first()).state, 'RETRY_WAIT');
  // Simulate terminal disposition after shutdown so the next source can be tested.
  await db('jobs').where({ id: claim.jobId }).update({ state: 'FAILED' });
  await db('execution_slots').update({ job_id: null, owner_token: null, lease_until: null });
  for (const [body, digest] of [[bytes, 'a'.repeat(64)], [Buffer.from('invalid mp4'), undefined]] as const) {
    const invalid = await seed(body, digest);
    const next = await claimNextQueuedJob(db);
    assert.ok(next);
    await assert.rejects(runMediaJob(db, storage, next, root, new AbortController().signal, async () => {
      assert.fail('invalid source must not reach encoder');
    }), error => {
      assert.ok(error instanceof ProcessingFailureOutcomeError);
      const processingError = error.processingError;
      assert.ok(processingError instanceof Error);
      assert.ok(processingError.name === 'SourceIntegrityError' || processingError.message.includes('SHA-256') ||
        ('code' in processingError && processingError.code === 'MEDIA_UNSUPPORTED'), processingError.stack);
      return true;
    });
    assert.equal((await db('videos').where({ id: invalid.video }).first()).state, 'FAILED');
    assert.equal((await db('execution_slots').first()).job_id, null);
    await storage.headSource({ bucket: storage.bucket, key: invalid.key });
  }
  const excess = await seed(bytes);
  const excessiveClaim = await claimNextQueuedJob(db);
  assert.ok(excessiveClaim);
  // Real HEAD remains valid while a deliberately substituted body grows during download.
  const growingBody = { ...storage, readSource: async () => Readable.from([bytes, Buffer.from('extra')]) };
  await assert.rejects(runMediaJob(db, growingBody, excessiveClaim, root, new AbortController().signal,
    async () => assert.fail('overflow must fail before inspection')),
  error => error instanceof ProcessingFailureOutcomeError &&
    error.processingError instanceof Error && error.processingError.message.includes('exceeds declared size'));
  assert.equal((await db('videos').where({ id: excess.video }).first()).state, 'FAILED');
  assert.deepEqual(await readdir(root), ['fixture.mp4']);

  // Exercise the real runner in a separate guarded worker, not just a detached child.
  const restartedSource = await seed(bytes);
  const oldWorkspace = new Set<string>();
  function startWorker(stoppedAttempt = '') {
    const worker = spawn('sh', ['infra/worker-entrypoint.sh', process.execPath, '--import', 'tsx',
      'tests/media/runner-worker.mjs'], {
      cwd: path.resolve(import.meta.dirname, '../../..'),
      env: { ...process.env, TEST_SCHEMA: isolated.schemaName, TEST_WORKSPACE: root,
        STOPPED_ATTEMPT: stoppedAttempt },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const closed = once(worker, 'close');
    const lines = createInterface({ input: worker.stdout });
    let readinessTimer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      readinessTimer = setTimeout(() => reject(new Error('worker readiness deadline exceeded')), 25000);
    });
    const ready = Promise.race([
      once(lines, 'line').then(([line]) => JSON.parse(String(line)) as {
        jobId: string; videoId: string; attemptId: string; ownerToken: string; child: number; attemptNumber: number;
      }),
      closed.then(() => { throw new Error('guarded worker exited before media became active'); }),
      deadline,
    ]).finally(() => clearTimeout(readinessTimer));
    // Keep teardown bounded even if an assertion fails before readiness.
    t.after(async () => { worker.kill('SIGKILL'); await closed; lines.close(); });
    return { worker, closed, ready };
  }
  function alive(pid: number) {
    try { process.kill(pid, 0); return true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
      throw error;
    }
  }
  function guardStatus() {
    const check = spawnSync('sh', ['infra/worker-entrypoint.sh', 'true'], {
      cwd: path.resolve(import.meta.dirname, '../../..'), timeout: 3000,
    });
    assert.ifError(check.error);
    return check.status;
  }
  const first = startWorker();
  const original = await first.ready;
  t.after(() => { if (alive(original.child)) process.kill(original.child, 'SIGKILL'); });
  assert.equal(original.videoId, restartedSource.video);
  assert.equal(original.attemptNumber, 1);
  assert.equal(guardStatus(), 75);
  for (const dir of await readdir(root)) if (dir.startsWith(original.attemptId)) oldWorkspace.add(dir);
  assert.equal(oldWorkspace.size, 1);
  process.kill(original.child, 'SIGSTOP');
  first.worker.kill('SIGKILL');
  assert.deepEqual(await first.closed, [null, 'SIGKILL']);
  assert.ok(alive(original.child), 'old FFmpeg still exists after worker death');
  // Force expiry to avoid a 30-second sleep. Lease expiry alone must not bypass the guard.
  const expired = db.raw("clock_timestamp() - interval '1 second'");
  await db('jobs').where({ id: original.jobId }).update({ lease_until: expired });
  await db('execution_slots').where({ job_id: original.jobId }).update({ lease_until: expired });
  assert.equal(guardStatus(), 75, 'live orphan blocks replacement even after lease expiry');
  assert.equal((await db('jobs').where({ id: original.jobId }).first()).attempt_count, 1);
  process.kill(original.child, 'SIGKILL');
  for (let i = 0; i < 200 && alive(original.child); i++) await delay(20);
  assert.equal(alive(original.child), false, 'init reaps the old child before takeover');
  assert.equal(guardStatus(), 0);
  const replacement = startWorker(original.attemptId);
  const current = await replacement.ready;
  t.after(() => { if (alive(current.child)) process.kill(current.child, 'SIGKILL'); });
  assert.equal(current.jobId, original.jobId);
  assert.equal(current.attemptNumber, 2);
  assert.notEqual(current.attemptId, original.attemptId);
  assert.notEqual(current.ownerToken, original.ownerToken);
  assert.ok(alive(current.child));
  assert.equal(alive(original.child), false);
  assert.equal((await db('processing_attempts').where({ id: original.attemptId }).first()).state, 'ABANDONED');
  assert.equal(await renewProcessingLease(db, original), false);
  assert.equal(await failProcessingAttempt(db, original, { code: 'STALE_WRITE', retryable: false }), null);
  const running = await db('jobs').where({ id: current.jobId }).first();
  assert.equal(running.current_attempt_id, current.attemptId);
  assert.equal(running.state, 'RUNNING');
  assert.equal((await db('execution_slots').first()).owner_token, current.ownerToken);
  assert.equal((await db('videos').where({ id: current.videoId }).first()).published_attempt_id, null);
  assert.equal((await db('jobs').where({ video_id: current.videoId })).length, 1);
  replacement.worker.kill('SIGTERM');
  assert.deepEqual(await replacement.closed, [0, null]);
  assert.equal(alive(current.child), false);
  assert.equal((await db('jobs').where({ id: current.jobId }).first()).state, 'RETRY_WAIT');
  // A killed process cannot execute finally. Its directory remains isolated for later cleanup.
  assert.deepEqual((await readdir(root)).sort(), ['fixture.mp4', ...oldWorkspace].sort());
});

