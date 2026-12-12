import { UPLOAD_POLICY } from '@video-streaming/core';

function wait(signal: AbortSignal, milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    const timer: { current?: ReturnType<typeof setTimeout> } = {};
    const cancel = (): void => {
      if (timer.current) clearTimeout(timer.current);
      signal.removeEventListener('abort', cancel);
      resolve();
    };
    signal.addEventListener('abort', cancel, { once: true });
    timer.current = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, milliseconds);
    if (signal.aborted) cancel();
  });
}

export async function runUploadRecoveryLoop(
  reconcileBatch: () => Promise<void>,
  signal: AbortSignal,
  reportFailure: (error: unknown) => void,
): Promise<void> {
  let failures = 0;
  while (!signal.aborted) {
    let delay: number = UPLOAD_POLICY.RECOVERY_POLL_INTERVAL_MS;
    try {
      await reconcileBatch();
      failures = 0;
    } catch (error) {
      reportFailure(error);
      delay = UPLOAD_POLICY.RECOVERY_FAILURE_BACKOFF_MS[Math.min(failures, UPLOAD_POLICY.RECOVERY_FAILURE_BACKOFF_MS.length - 1)]!;
      failures += 1;
    }
    if (!signal.aborted) await wait(signal, delay);
  }
}
