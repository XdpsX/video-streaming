import { performance } from 'node:perf_hooks';
import { UPLOAD_POLICY } from '@video-streaming/core';

const heartbeatMs = 5_000;
const leaseMs = UPLOAD_POLICY.DEFAULT_EXECUTION_LEASE_SECONDS * 1_000;

export class ProcessingLeaseLostError extends Error {
  constructor(cause?: unknown) {
    super('Processing lease could not be confirmed', { cause });
    this.name = 'ProcessingLeaseLostError';
  }
}

/** Bind renew to one job, attempt and owner. Work must settle only after child cleanup. */
export async function withProcessingLease<T>(
  renew: () => Promise<boolean>,
  shutdown: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  shutdown.throwIfAborted();
  const lost = new AbortController();
  const signal = AbortSignal.any([shutdown, lost.signal]);
  let next: NodeJS.Timeout | undefined;
  let deadline: NodeJS.Timeout | undefined;
  let finished = false;
  const expire = () => lost.abort(new ProcessingLeaseLostError());

  function armDeadline(remaining: number) {
    clearTimeout(deadline);
    deadline = setTimeout(expire, remaining);
  }

  async function heartbeat() {
    if (finished || signal.aborted) return;
    // Count the round trip against the new lease. Keep the old deadline
    // armed while waiting, including when PostgreSQL stops responding.
    const started = performance.now();
    try {
      const accepted = await renew();
      if (finished || signal.aborted) return;
      const remaining = leaseMs - (performance.now() - started);
      if (!accepted || remaining <= 0) return expire();
      armDeadline(remaining);
      next = setTimeout(() => { void heartbeat(); }, heartbeatMs);
    } catch (error) {
      if (!finished) lost.abort(new ProcessingLeaseLostError(error));
    }
  }

  let notifyAbort!: () => void;
  const aborted = new Promise<void>(resolve => { notifyAbort = resolve; });
  signal.addEventListener('abort', notifyAbort, { once: true });
  try {
    armDeadline(leaseMs);
    await Promise.race([heartbeat(), aborted]);
    signal.throwIfAborted();
    const result = await work(signal);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', notifyAbort);
    finished = true;
    clearTimeout(next);
    clearTimeout(deadline);
  }
}
