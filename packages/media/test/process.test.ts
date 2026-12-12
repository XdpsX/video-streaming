import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { runMediaProcess, type MediaProcessOptions } from '../src/process.js';

const limits = { timeoutMs: 5000, stderrLimit: 64, stdoutLimit: 4096 };

test('captures bounded stdout for machine-readable output', async () => {
  const result = await runMediaProcess(process.execPath, ['-e', "process.stdout.write(JSON.stringify({ streams: [] }))"], limits);
  assert.deepEqual(JSON.parse(result.stdout), { streams: [] });
  assert.equal(result.code, 0);
});

test('retains only the stderr tail after the child closes', async () => {
  const result = await runMediaProcess(process.execPath, ['-e', "process.stderr.write('123456789')"], { ...limits, stderrLimit: 4 });
  assert.equal(result.stderr, '6789');
  assert.equal(result.code, 0);
});

test('rejects timeouts outside the Node timer range', () => {
  assert.throws(() => runMediaProcess(process.execPath, [], { ...limits, timeoutMs: 2_147_483_648 }), TypeError);
});

test('rejects output that exceeds its configured bound after the child closes', async () => {
  await assert.rejects(runMediaProcess(process.execPath, ['-e', "process.stdout.write('12345'); setInterval(() => {}, 1000)"], { ...limits, timeoutMs: 5000, stdoutLimit: 4 }), { name: 'MediaProcessOutputLimitError' });
});

test('rejects with the original frozen error when the spawn observer throws', async () => {
  const callbackError = Object.freeze(new Error('observer failed'));
  await assert.rejects(
    runMediaProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...limits, onSpawn: () => { throw callbackError; } }),
    (error: Error) => error === callbackError,
  );
});

test('timeout waits for a SIGTERM-ignoring Linux child to exit', { skip: process.platform !== 'linux' }, async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const script = "process.on('SIGTERM', () => {}); process.kill(process.ppid, 'SIGUSR1'); setInterval(() => {}, 1000)";
  await withLinuxChild(script, { ...limits, timeoutMs: 100 }, async (child, pid, beforeDeadline) => {
    context.mock.timers.tick(100);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.doesNotThrow(() => process.kill(pid, 0), 'child must still be alive after SIGTERM');
    context.mock.timers.tick(999);
    assert.doesNotThrow(() => process.kill(pid, 0), 'child must remain alive before SIGKILL escalation');
    context.mock.timers.tick(1);
    await beforeDeadline(assert.rejects(child, { name: 'MediaProcessTimeoutError' }));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  });
});

test('cancellation waits for a SIGTERM-ignoring Linux child to exit', { skip: process.platform !== 'linux' }, async () => {
  const script = "process.on('SIGTERM', () => {}); process.kill(process.ppid, 'SIGUSR1'); setInterval(() => {}, 1000)";
  const controller = new AbortController();
  await withLinuxChild(script, { ...limits, signal: controller.signal }, async (child, pid, beforeDeadline) => {
    setTimeout(() => controller.abort(), 100);
    await beforeDeadline(assert.rejects(child, { name: 'AbortError' }));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  });
});

async function withLinuxChild(
  script: string,
  options: MediaProcessOptions,
  run: (child: Promise<Awaited<ReturnType<typeof runMediaProcess>>>, pid: number, beforeDeadline: <T>(promise: Promise<T>) => Promise<T>) => Promise<void>,
): Promise<void> {
  const ready = new Promise<void>((resolve) => process.once('SIGUSR1', resolve));
  let childHandle: ChildProcess | undefined;
  const child = runMediaProcess(process.execPath, ['-e', script], { ...options, onSpawn: (spawned) => { childHandle = spawned; } });
  const watchdog = new Worker("const { parentPort } = require('node:worker_threads'); setTimeout(() => parentPort.postMessage('deadline'), 15000)", { eval: true });
  let deadlineReached = false;
  const deadline = new Promise<void>((resolve) => watchdog.once('message', () => { deadlineReached = true; resolve(); }));
  const beforeDeadline = <T>(promise: Promise<T>): Promise<T> => Promise.race([
    promise,
    deadline.then(() => { throw new Error('Linux child-process test exceeded its real-time deadline'); }),
  ]);
  try {
    await beforeDeadline(Promise.race([
      ready,
      child.then(() => { throw new Error('child exited before ready'); }, (error: Error) => { throw error; }),
    ]));
    const pid = childHandle?.pid ?? 0;
    assert.ok(pid > 0, 'ready child PID must be available from its process handle');
    await beforeDeadline(run(child, pid, beforeDeadline));
  } finally {
    childHandle?.kill('SIGKILL');
    await Promise.race([child.then(() => undefined, () => undefined), deadline]);
    if (!deadlineReached) await Promise.race([watchdog.terminate(), deadline]);
    else void watchdog.terminate();
  }
}

test('cancellation stops the child', async () => {
  const controller = new AbortController();
  const result = runMediaProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...limits, signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(result, { name: 'AbortError' });
});
