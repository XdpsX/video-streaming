import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { ProcessingLeaseLostError, withProcessingLease } from '../src/processing-lease.js';

test('an unconfirmed initial lease prevents work', async () => {
  const work = async () => assert.fail('must not start');
  await assert.rejects(withProcessingLease(async () => false, new AbortController().signal, work), ProcessingLeaseLostError);
});

for (const outcome of ['refused', 'disconnected', 'stalled']) {
  test('waits for cleanup after heartbeat is ' + outcome, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0;
    let cleaned = false;
    let cancelled = false;
    let release!: () => void;
    const cleanup = new Promise<void>(resolve => { release = resolve; });
    const result = withProcessingLease(async () => {
      if (++calls === 1) return true;
      if (outcome === 'stalled') return new Promise<boolean>(() => {});
      if (outcome === 'disconnected') throw new Error('DB unavailable');
      return false;
    }, new AbortController().signal, async signal => {
      signal.addEventListener('abort', () => { cancelled = true; });
      await cleanup;
      cleaned = true;
    });
    const rejection = assert.rejects(result, error => {
      assert.equal(cleaned, true);
      return error instanceof ProcessingLeaseLostError;
    });
    await setImmediate();
    t.mock.timers.tick(5000);
    await setImmediate();
    if (outcome === 'stalled') {
      assert.equal(cancelled, false);
      t.mock.timers.tick(25001);
    }
    assert.equal(cancelled, true);
    assert.equal(calls, 2);
    release();
    await rejection;
  });
}
