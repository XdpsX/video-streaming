import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import process from 'node:process';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const entry = 'infra/worker-entrypoint.sh';
function replacement() {
  const result = spawnSync('sh', [entry, 'true'], { encoding: 'utf8', timeout: 3000 });
  assert.ifError(result.error);
  return result.status;
}

for (const interruption of ['SIGTERM', 'SIGKILL', 'database disconnect']) {
  test(interruption, { timeout: 20000 }, async (t) => {
    const worker = spawn('sh', [entry, 'node', '--import', 'tsx', 'tests/media/worker.mjs'],
      { stdio: ['ignore', 'pipe', 'inherit'] });
    const closed = once(worker, 'close');
    let child;
    t.after(() => {
      worker.kill('SIGKILL');
      if (child && alive(child)) process.kill(child, 'SIGKILL');
    });
    const ready = await Promise.race([
      once(worker.stdout, 'data').then(([line]) => JSON.parse(line.toString())),
      closed.then(() => { throw new Error('Worker exited before FFmpeg produced output'); }),
    ]);
    child = ready.child;
    assert.ok(alive(child));
    assert.equal(replacement(), 75, 'live worker excludes a competing startup');
    if (interruption === 'database disconnect') {
      const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await admin.connect();
      try {
        const { rows } = await admin.query('select pg_terminate_backend($1) as terminated', [ready.backend]);
        assert.equal(rows[0].terminated, true);
      } finally {
        await admin.end();
      }
    } else {
      if (interruption === 'SIGKILL') process.kill(child, 'SIGSTOP');
      worker.kill(interruption);
    }
    if (interruption === 'SIGKILL') {
      assert.deepEqual(await closed, [null, 'SIGKILL']);
      // Keep the PID namespace alive deliberately to model an orphan outliving its owner.
      assert.ok(alive(child));
      assert.equal(replacement(), 75, 'orphan must retain the execution lock');
      process.kill(child, 'SIGKILL');
      for (let i = 0; i < 100 && alive(child); i++) await delay(20);
    } else {
      assert.deepEqual(await closed, [0, null]);
    }
    assert.equal(alive(child), false);
    assert.equal(replacement(), 0, 'a replacement may enter once the old tree is gone');
  });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}
