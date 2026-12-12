import { spawn, type ChildProcess } from 'node:child_process';

export interface MediaProcessOptions {
  timeoutMs: number;
  stderrLimit: number;
  stdoutLimit: number;
  signal?: AbortSignal;
  onSpawn?: (child: ChildProcess) => void;
}

export interface MediaProcessResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  stdout: string;
}

const MAX_TIMEOUT_MS = 2_147_483_647;

/** Wait for close, not merely a signal, before another attempt may start. */
export function runMediaProcess(command: string, args: string[], options: MediaProcessOptions): Promise<MediaProcessResult> {
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0 || options.timeoutMs > MAX_TIMEOUT_MS || !Number.isSafeInteger(options.stderrLimit) || options.stderrLimit < 0 || !Number.isSafeInteger(options.stdoutLimit) || options.stdoutLimit < 0) {
    throw new TypeError('Invalid media process limits');
  }
  if (options.signal?.aborted) return Promise.reject(new DOMException('Media process cancelled', 'AbortError'));

  return new Promise((resolve, reject) => {
    // Compose opens fd 3 before starting Node. Keep the same flock alive even
    // if the worker is killed before its media child leaves the PID namespace.
    const guard = process.env.MEDIA_WORKER_LOCK === '1' ? 3 : 'ignore';
    const child = spawn(command, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe', guard] });
    let tail = Buffer.alloc(0);
    let output = Buffer.alloc(0);
    let failure: Error | undefined;
    let escalation: NodeJS.Timeout | undefined;
    const stop = (error: Error) => {
      if (failure) return;
      failure = error;
      child.kill('SIGTERM');
      escalation = setTimeout(() => child.kill('SIGKILL'), 1000);
    };
    const onAbort = () => stop(new DOMException('Media process cancelled', 'AbortError'));
    const timeout = setTimeout(() => {
      const error = new Error('Media process timed out');
      error.name = 'MediaProcessTimeoutError';
      stop(error);
    }, options.timeoutMs);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr!.on('data', (chunk: Buffer) => {
      tail = Buffer.concat([tail, chunk]).subarray(-options.stderrLimit || undefined);
      if (options.stderrLimit === 0) tail = Buffer.alloc(0);
    });
    child.stdout!.on('data', (chunk: Buffer) => {
      if (failure) return;
      if (output.length + chunk.length > options.stdoutLimit) {
        const error = new Error('Media process stdout exceeded its limit');
        error.name = 'MediaProcessOutputLimitError';
        stop(error);
        return;
      }
      output = Buffer.concat([output, chunk]);
    });
    child.on('error', (error) => { failure ??= error; });
    child.on('close', (code, signal) => {
      clearTimeout(timeout);
      if (escalation) clearTimeout(escalation);
      options.signal?.removeEventListener('abort', onAbort);
      if (failure) reject(failure);
      else resolve({ code, signal, stderr: tail.toString('utf8'), stdout: output.toString('utf8') });
    });
    try {
      options.onSpawn?.(child);
    } catch (error) {
      stop(error instanceof Error ? error : new Error('Media process spawn observer failed'));
    }
  });
}
