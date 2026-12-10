const POLL_INTERVAL_MS = 5_000;
const FAILURE_BACKOFF_MS = [5_000, 10_000, 20_000, 30_000] as const;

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
    let delay = POLL_INTERVAL_MS;
    try {
      await reconcileBatch();
      failures = 0;
    } catch (error) {
      reportFailure(error);
      delay = FAILURE_BACKOFF_MS[Math.min(failures, FAILURE_BACKOFF_MS.length - 1)]!;
      failures += 1;
    }
    if (!signal.aborted) await wait(signal, delay);
  }
}
