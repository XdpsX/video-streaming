/// <reference lib="webworker" />
import { hashBlob } from './hash.js';

type WorkerRequest = { type: 'hash'; file: File; chunkBytes: number } | { type: 'cancel' };
const scope = self as DedicatedWorkerGlobalScope;
let controller: AbortController | undefined;

scope.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  if (event.data.type === 'cancel') {
    controller?.abort();
    return;
  }
  controller?.abort();
  controller = new AbortController();
  const active = controller;
  void hashBlob(event.data.file, {
    signal: active.signal,
    chunkBytes: event.data.chunkBytes,
    onProgress: (loadedBytes, totalBytes) => scope.postMessage({ type: 'progress', loadedBytes, totalBytes }),
  }).then((digest) => {
    if (controller === active) scope.postMessage({ type: 'complete', digest });
  }).catch((error: unknown) => {
    if (controller === active && !(error instanceof Error && error.name === 'AbortError')) {
      scope.postMessage({ type: 'error', error: error instanceof Error ? error.message : 'File hashing failed.' });
    }
  });
});
