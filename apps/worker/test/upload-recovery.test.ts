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

test('shutdown cancels the poll wait without starting another batch', async () => {
  const controller = new AbortController();
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleared = false;
  let calls = 0;
  globalThis.setTimeout = ((callback: Parameters<typeof setTimeout>[0], milliseconds?: number) => {
    timer = originalSetTimeout(callback, milliseconds);
    return timer;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((value?: ReturnType<typeof setTimeout>) => {
    if (value === timer) cleared = true;
    originalClearTimeout(value);
  }) as typeof clearTimeout;
  try {
    const loop = runUploadRecoveryLoop(async () => { calls += 1; }, controller.signal, () => assert.fail('unexpected batch failure'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort(new Error('test shutdown during poll wait'));
    await loop;
  } finally {
    if (timer) originalClearTimeout(timer);
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }

  assert.equal(calls, 1);
  assert.equal(cleared, true);
});
