import assert from 'node:assert/strict';
import process from 'node:process';
import { URL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createDatabase, claimNextQueuedJob, recoverStoppedAttempt, claimDueRetry } from '@video-streaming/db';
import { createStorage } from '@video-streaming/storage';
import { runMediaProcess } from '@video-streaming/media';
import { runMediaJob } from '../../apps/worker/src/media-job-runner.ts';

const url = new URL(process.env.DATABASE_URL);
url.searchParams.set('options', '-c search_path=' + process.env.TEST_SCHEMA);
const db = createDatabase(url.toString());
const storage = createStorage();
const shutdown = new globalThis.AbortController();
process.once('SIGTERM', () => shutdown.abort(new Error('test shutdown')));
try {
  let claim;
  if (process.env.STOPPED_ATTEMPT) {
    assert.equal(await recoverStoppedAttempt(db, process.env.STOPPED_ATTEMPT), 'RETRY_WAIT');
    const deadline = Date.now() + 15000;
    while (!claim && Date.now() < deadline) {
      claim = await claimDueRetry(db, process.env.STOPPED_ATTEMPT);
      if (!claim) await delay(100);
    }
  } else {
    claim = await claimNextQueuedJob(db);
  }
  assert.ok(claim);
  await runMediaJob(db, storage, claim, process.env.TEST_WORKSPACE, shutdown.signal, async ({ file, signal }) => {
    await runMediaProcess('ffmpeg', [
      '-nostdin', '-v', 'error', '-stream_loop', '-1', '-re', '-i', file,
      '-progress', 'pipe:1', '-f', 'null', '-',
    ], {
      signal, timeoutMs: 60000, stdoutLimit: 65536, stderrLimit: 4096,
      onSpawn(child) {
        child.stdout.once('data', () => process.stdout.write(JSON.stringify({ ...claim, child: child.pid }) + '\n'));
      },
    });
  });
} catch (error) {
  if (!shutdown.signal.aborted) throw error;
} finally {
  storage.destroy();
  await db.destroy();
}
