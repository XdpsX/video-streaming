import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runUploadRecoveryLoop } from '../src/upload-recovery.js';

test('worker backs off after batch failures and exits after the active batch is aborted', async () => {
  const controller = new AbortController();
  const delays: number[] = [];
  const errors: unknown[] = [];
  let calls = 0;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((callback: Parameters<typeof setTimeout>[0], delay?: number) => {
    delays.push(Number(delay));
    callback();
    return 0 as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  try {
    await runUploadRecoveryLoop(async () => {
      calls += 1;
      if (calls <= 4) throw new Error(`failure-${calls}`);
      controller.abort(new Error('test shutdown'));
    }, controller.signal, (error) => errors.push(error));
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }

  assert.equal(calls, 5);
  assert.equal(errors.length, 4);
  assert.deepEqual(delays, [5_000, 10_000, 20_000, 30_000]);
});

test('shutdown waits until the active recovery batch settles', async () => {
  const controller = new AbortController();
  let finishBatch!: () => void;
  let batchSettled = false;
  const loop = runUploadRecoveryLoop(() => new Promise<void>((resolve) => {
    finishBatch = () => { batchSettled = true; resolve(); };
  }), controller.signal, () => assert.fail('unexpected batch failure'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  controller.abort(new Error('test shutdown'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(batchSettled, false);
  finishBatch();
  await loop;
  assert.equal(batchSettled, true);
});
