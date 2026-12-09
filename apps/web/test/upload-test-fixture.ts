import type { TestContext } from 'node:test';
import { putPart, uploadApi } from '../src/upload/api.js';
import { hashBlob, type hashFile } from '../src/upload/hash.js';
import { completeUpload, resumeUpload, upload } from '../src/upload/controller.js';
import { loadDraft, saveDraft, type UploadDraft } from '../src/upload/persistence.js';

export type UploadTestOverrides = {
  hash?: typeof hashFile;
  loadDraft?: typeof loadDraft;
  saveDraft?: typeof saveDraft;
  api?: Partial<typeof uploadApi>;
  putPart?: typeof putPart;
};

type WorkerResult =
  | { type: 'progress'; loadedBytes: number; totalBytes: number }
  | { type: 'complete'; digest: string }
  | { type: 'error'; error: string };

class HashWorkerDouble {
  private readonly controller = new AbortController();
  private readonly listeners = new Set<EventListenerOrEventListenerObject>();

  constructor(private readonly hash: NonNullable<UploadTestOverrides['hash']>) {}

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (type === 'message') this.listeners.add(listener);
  }

  postMessage(message: { type: string; file?: File }): void {
    if (message.type === 'cancel') {
      this.controller.abort();
      return;
    }
    if (!message.file) return;
    void this.hash(message.file, this.controller.signal, (loadedBytes, totalBytes) => {
      this.dispatch({ type: 'progress', loadedBytes, totalBytes });
    }).then((digest) => {
      if (!this.controller.signal.aborted) this.dispatch({ type: 'complete', digest });
    }).catch((error: unknown) => {
      if (!this.controller.signal.aborted) this.dispatch({ type: 'error', error: error instanceof Error ? error.message : 'Hash failed.' });
    });
  }

  terminate(): void {
    this.controller.abort();
  }

  private dispatch(data: WorkerResult): void {
    const event = new MessageEvent('message', { data });
    for (const listener of this.listeners) {
      if (typeof listener === 'function') listener(event);
      else listener.handleEvent(event);
    }
  }
}

export function mockUploadController(t: TestContext, overrides: UploadTestOverrides) {
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    writable: true,
    value: class extends HashWorkerDouble {
      constructor() { super(overrides.hash ?? (async (file) => hashBlob(file))); }
    },
  });
  t.after(() => {
    if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });

  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const drafts = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem(key: string) {
        const draft = overrides.loadDraft?.();
        return draft ? JSON.stringify(draft) : drafts.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        const draft = JSON.parse(value) as UploadDraft;
        overrides.saveDraft?.(draft);
        drafts.set(key, value);
      },
      removeItem(key: string) { drafts.delete(key); },
      clear() { drafts.clear(); },
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  const api = overrides.api ?? {};
  const unexpected = (method: string): never => { throw new Error(`Unexpected uploadApi.${method} call.`); };
  t.mock.method(uploadApi, 'createSession', api.createSession ?? (() => unexpected('createSession')));
  t.mock.method(uploadApi, 'getSession', api.getSession ?? (() => unexpected('getSession')));
  t.mock.method(uploadApi, 'getParts', api.getParts ?? (() => unexpected('getParts')));
  t.mock.method(uploadApi, 'getPartUrls', api.getPartUrls ?? (() => unexpected('getPartUrls')));
  t.mock.method(uploadApi, 'reportReceipt', api.reportReceipt ?? (() => unexpected('reportReceipt')));
  t.mock.method(uploadApi, 'heartbeat', api.heartbeat ?? (() => unexpected('heartbeat')));
  t.mock.method(uploadApi, 'completeSession', api.completeSession ?? (() => unexpected('completeSession')));
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('https://storage.invalid/')) throw new Error(`Unexpected fetch: ${url}`);
    const result = await (overrides.putPart ?? (async () => ({ etag: '"fixture-etag"' })))(
      url,
      init?.body as Blob,
      Object.fromEntries(new Headers(init?.headers).entries()),
      init?.signal ?? new AbortController().signal,
    );
    return new Response(null, { status: 200, headers: { ETag: result.etag } });
  });

  return { upload, resume: resumeUpload, complete: completeUpload };
}
