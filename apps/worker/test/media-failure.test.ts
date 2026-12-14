import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { claimNextQueuedJob, migrateLatest } from '@video-streaming/db';
import { MediaInputError, MediaInspectionError } from '@video-streaming/media';
import { createIsolatedDatabase } from '../../../packages/db/test/isolated-database.js';
import { ProcessingFailureOutcomeError, runMediaJob } from '../src/media-job-runner.js';
import type { UploadStorage } from '@video-streaming/storage';

for (const scenario of ['configuration', 'timeout', 'input and cleanup', 'cleanup alone', 'failure persistence', 'diagnostic failure']) {
  test(scenario + ' keeps the correct failure in PostgreSQL', async t => {
    const isolated = await createIsolatedDatabase();
    t.after(() => isolated.dispose());
    const db = isolated.database;
    await migrateLatest(db);
    const root = await mkdtemp(path.join(tmpdir(), 'media-failure-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const video = randomUUID(), job = randomUUID(), session = randomUUID();
    const bytes = Buffer.from('source');
    await db('videos').insert({ id: video, title: 'Failure', state: 'QUEUED' });
    await db('jobs').insert({ id: job, video_id: video, state: 'QUEUED', processing_version: 1 });
    await db('upload_sessions').insert({
      id: session, video_id: video, state: 'COMPLETED', create_request_key: session,
      source_key: session, client_filename: 'source.mp4', declared_size: bytes.length,
      part_size: 8388608, identity_algorithm: 'sha256',
      identity_digest: createHash('sha256').update(bytes).digest('hex'),
      expires_at: db.raw("clock_timestamp() + interval '1 day'"),
    });
    await db('capacity_tokens').where({ token_number: 1 }).update({
      holder_id: job, holder_type: 'job', reserved_at: db.fn.now(),
    });
    const claim = await claimNextQueuedJob(db);
    assert.ok(claim);
    if (scenario === 'failure persistence' || scenario === 'diagnostic failure') {
      await db.raw("CREATE FUNCTION reject_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected persistence failure'; END $$");
      await db.raw('CREATE TRIGGER reject_failure BEFORE UPDATE ON processing_attempts FOR EACH ROW EXECUTE FUNCTION reject_failure()');
    }
    const original = scenario === 'configuration'
      ? new MediaInspectionError('MEDIA_TOOL_UNAVAILABLE', 'binary unavailable', { cause: new Error('EACCES') })
      : scenario === 'timeout'
        ? new MediaInspectionError('MEDIA_TIMEOUT', 'timed out')
        : new MediaInputError('MEDIA_UNSUPPORTED', 'bad input');
    const cleanup = new Error('cleanup permission denied');
    const diagnostics: unknown[] = [];
    const diagnosticError = new Error('diagnostic query unavailable');
    let rejectReconciliation = false;
    if (scenario === 'diagnostic failure') {
      const originalRaw = db.raw.bind(db);
      Object.defineProperty(db, 'raw', {
        configurable: true,
        value: (...args: unknown[]) => {
          if (rejectReconciliation) throw diagnosticError;
          return Reflect.apply(originalRaw, db, args);
        },
      });
    }
    const storage = {
      bucket: 'test', headSource: async () => ({ contentLength: bytes.length }),
      readSource: async () => Readable.from([bytes]),
    } as unknown as UploadStorage;
    const result = runMediaJob(db, storage, claim, root, new AbortController().signal,
      async () => {}, {
        reportCleanupFailure: (workspace, error) => {
          assert.ok(workspace.startsWith(root + path.sep));
          diagnostics.push(error);
          throw new Error('logger failed');
        },
        inspect: async () => {
          if (scenario === 'cleanup alone') return {
            width: 16, height: 16, durationSeconds: 1, hasAudio: false,
            audioCodec: null, videoStreamIndex: 0, audioStreamIndex: null,
          };
          throw original;
        },
        removeWorkspace: async workspace => {
          await rm(workspace, { recursive: true, force: true });
          if (scenario.includes('cleanup')) throw cleanup;
        },
      });
    if (scenario === 'diagnostic failure') rejectReconciliation = true;
    const observed = await result.catch(error => error);
    const diagnostic = await describeFailure(observed, async () => {
      const [job, video, attempt, slot] = await Promise.all([
        db('jobs').where({ id: claim.jobId }).first(),
        db('videos').where({ id: claim.videoId }).first(),
        db('processing_attempts').where({ id: claim.attemptId }).first(),
        db('execution_slots').where({ slot_number: 1 }).first(),
      ]);
      return {
        job: job && { id: job.id, state: job.state, lastErrorCode: job.last_error_code },
        video: video && { id: video.id, state: video.state, errorCode: video.error_code },
        attempt: attempt && { id: attempt.id, state: attempt.state, errorCode: attempt.error_code },
        slot: slot && { jobId: slot.job_id, ownerToken: slot.owner_token },
      };
    });
    if (scenario === 'failure persistence' || scenario === 'diagnostic failure') {
      assert.ok(observed instanceof ProcessingFailureOutcomeError, diagnostic);
      assert.equal(observed.processingError, original, diagnostic);
      assert.equal(observed.cause, original, diagnostic);
      assert.equal(observed.failureCode, original.code, diagnostic);
      assert.match(String((observed.recordingError as Error)?.message), /injected persistence failure/, diagnostic);
      assert.ok(observed.errors.includes(original), diagnostic);
      assert.ok(observed.errors.includes(observed.recordingError), diagnostic);
      assert.equal(observed.jobId, claim.jobId, diagnostic);
      assert.equal(observed.attemptId, claim.attemptId, diagnostic);
      assert.equal(observed.transition, 'UNCERTAIN', diagnostic);
      if (scenario === 'diagnostic failure') assert.equal(observed.reconciliationError, diagnosticError, diagnostic);
      else {
        assert.equal(observed.reconciliationError, undefined, diagnostic);
        assert.equal(observed.snapshot?.jobState, 'RUNNING', diagnostic);
        assert.equal(observed.snapshot?.attemptState, 'RUNNING', diagnostic);
      }
      const job = await db('jobs').where({ id: claim.jobId }).first();
      const video = await db('videos').where({ id: claim.videoId }).first();
      const attempt = await db('processing_attempts').where({ id: claim.attemptId }).first();
      const slot = await db('execution_slots').where({ slot_number: 1 }).first();
      assert.equal(job.state, 'RUNNING');
      assert.equal(video.state, 'PROCESSING');
      assert.equal(attempt.state, 'RUNNING');
      assert.equal(slot.job_id, claim.jobId);
      return;
    }
    const expectedProcessingError = scenario === 'cleanup alone' ? cleanup : original;
    assert.ok(observed instanceof ProcessingFailureOutcomeError, diagnostic);
    assert.equal(observed.processingError, expectedProcessingError, diagnostic);
    assert.deepEqual(diagnostics, scenario.includes('cleanup') ? [cleanup] : []);
    const saved = await db('jobs').where({ id: job }).first();
    const expectedCode = scenario === 'cleanup alone' ? 'PROCESSING_INTERRUPTED' : original.code;
    const retry = scenario === 'timeout' || scenario === 'cleanup alone';
    assert.equal(observed.failureCode, expectedCode, diagnostic);
    assert.equal(observed.transition, retry ? 'RETRY_WAIT' : 'FAILED', diagnostic);
    assert.equal(saved.last_error_code, expectedCode);
    assert.equal(saved.state, retry ? 'RETRY_WAIT' : 'FAILED');
    const attempt = await db('processing_attempts').where({ id: claim.attemptId }).first();
    assert.equal(attempt.error_code, expectedCode);
    assert.equal(attempt.state, saved.state);
    assert.equal((await db('execution_slots').first()).job_id, retry ? job : null);
  });
}

async function describeFailure(error: unknown, readSnapshot: () => Promise<unknown>): Promise<string> {
  const describeError = (value: unknown, depth = 0): unknown => {
    if (!(value instanceof Error)) return value;
    const coded = value as Error & { code?: unknown };
    return {
      name: value.name,
      message: value.message,
      ...(coded.code === undefined ? {} : { code: coded.code }),
      ...(depth < 3 && 'cause' in value ? { cause: describeError(value.cause, depth + 1) } : {}),
      ...(value instanceof AggregateError ? { errors: [...value.errors].map(item => describeError(item, depth + 1)) } : {}),
      ...('processingError' in value ? { processingError: describeError(value.processingError, depth + 1) } : {}),
      ...('recordingError' in value ? { recordingError: describeError(value.recordingError, depth + 1) } : {}),
      ...('reconciliationError' in value ? { reconciliationError: describeError(value.reconciliationError, depth + 1) } : {}),
      ...('failureCode' in value ? { failureCode: value.failureCode } : {}),
      ...('transition' in value ? { transition: value.transition } : {}),
    };
  };
  try {
    return JSON.stringify({ error: describeError(error), snapshot: await readSnapshot() });
  } catch (diagnosticError) {
    return JSON.stringify({ error: describeError(error), diagnosticError: describeError(diagnosticError) });
  }
}
