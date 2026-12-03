export function abortIfNeeded(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Upload was paused.', 'AbortError');
}

export function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    abortIfNeeded(signal);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    const abort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Upload was paused.', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
