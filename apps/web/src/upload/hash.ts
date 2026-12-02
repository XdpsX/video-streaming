import { sha256 } from 'js-sha256';

export interface HashOptions {
  signal?: AbortSignal;
  chunkBytes?: number;
  onProgress?: (loadedBytes: number, totalBytes: number) => void;
}

export async function hashBlob(blob: Blob, options: HashOptions = {}): Promise<string> {
  const chunkBytes = options.chunkBytes ?? 4 * 1024 * 1024;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > 16 * 1024 * 1024) {
    throw new TypeError('Hash chunk size must be between 1 byte and 16 MiB.');
  }
  const hash = sha256.create();
  let loadedBytes = 0;
  while (loadedBytes < blob.size) {
    if (options.signal?.aborted) throw new DOMException('Hashing was cancelled.', 'AbortError');
    const end = Math.min(loadedBytes + chunkBytes, blob.size);
    const bytes = new Uint8Array(await blob.slice(loadedBytes, end).arrayBuffer());
    hash.update(bytes);
    loadedBytes = end;
    options.onProgress?.(loadedBytes, blob.size);
  }
  if (options.signal?.aborted) throw new DOMException('Hashing was cancelled.', 'AbortError');
  return hash.hex();
}

export function hashFile(file: File, signal: AbortSignal, onProgress: (loadedBytes: number, totalBytes: number) => void): Promise<string> {
  if (signal.aborted) return Promise.reject(new DOMException('Hashing was cancelled.', 'AbortError'));
  const worker = new Worker(new URL('./hash.worker.ts', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      signal.removeEventListener('abort', abort);
      worker.terminate();
    };
    const abort = (): void => {
      worker.postMessage({ type: 'cancel' });
      cleanup();
      reject(new DOMException('Hashing was cancelled.', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.addEventListener('message', (event: MessageEvent<{ type: string; loadedBytes?: number; totalBytes?: number; digest?: string; error?: string }>) => {
      if (event.data.type === 'progress') onProgress(event.data.loadedBytes ?? 0, event.data.totalBytes ?? file.size);
      if (event.data.type === 'complete' && event.data.digest) {
        cleanup();
        resolve(event.data.digest);
      }
      if (event.data.type === 'error') {
        cleanup();
        reject(new Error(event.data.error ?? 'File hashing failed.'));
      }
    });
    worker.addEventListener('error', (event) => {
      cleanup();
      reject(new Error(event.message || 'Hash worker failed.'));
    }, { once: true });
    worker.postMessage({ type: 'hash', file, chunkBytes: 4 * 1024 * 1024 });
  });
}
