import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashBlob } from '../src/upload/hash.js';
import { UploadApiError, UploadNetworkError } from '../src/upload/api.js';
import { completionOutcome } from '../src/upload/completion-outcome.js';
import type { UploadDraft } from '../src/upload/persistence.js';
import { mockUploadController, type UploadTestOverrides } from './upload-test-fixture.js';

test('hashBlob computes the SHA-256 digest incrementally', async () => {
  const progress: number[] = [];
  const digest = await hashBlob(new Blob(['hello']), {
    chunkBytes: 2,
    onProgress: (loaded) => progress.push(loaded),
  });
  assert.equal(digest, '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  assert.deepEqual(progress, [2, 4, 5]);
});

test('hashBlob stops after cancellation without reading the next chunk', async () => {
  const controller = new AbortController();
  let completedChunks = 0;
  await assert.rejects(
    hashBlob(new Blob([new Uint8Array(4 * 1024 * 1024)]), {
      signal: controller.signal,
      chunkBytes: 1024 * 1024,
      onProgress: () => {
        completedChunks += 1;
        controller.abort();
      },
    }),
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  );
  assert.equal(completedChunks, 1);
});

test('controller saves the idempotency request before POST and uploads with at most two concurrent PUTs', async (t) => {
  const file = new File([new Uint8Array(33 * 1024 * 1024)], 'clip.mp4', { type: 'video/mp4' });
  let saved: UploadDraft | undefined;
  let activePuts = 0;
  let peakPuts = 0;
  const reported: number[] = [];
  const controller = mockUploadController(t, {
    hash: async () => 'd'.repeat(64),
    loadDraft: () => null,
    saveDraft: (draft) => { saved = draft; },
    api: {
      async createSession(key, payload) {
        assert.ok(saved, 'request key and payload must be persisted before POST');
        assert.equal((saved as { request_key: string }).request_key, key);
        assert.equal((saved as { identity_digest: string }).identity_digest, payload.identity_digest);
        return { video_id: 'video-1', session_id: 'session-1', state: 'UPLOADING', status_url: '/status', expires_at: new Date(Date.now() + 86_400_000).toISOString(), declared_size: file.size, part_size: 16_777_216, part_count: 3 };
      },
      async getSession() { throw new Error('not needed'); },
      async getParts() { return { parts: [], missing_part_numbers: [1, 2, 3] }; },
      async getPartUrls(_sessionId, numbers) {
        return { parts: numbers.map((partNumber) => ({ part_number: partNumber, method: 'PUT' as const, url: `https://storage.invalid/${partNumber}`, required_headers: {}, expires_at: new Date(Date.now() + 60_000).toISOString() })) };
      },
      async reportReceipt(_sessionId, partNumber, etag, size) { reported.push(partNumber); return { part_number: partNumber, etag, size, confirmed: true as const }; },
      async heartbeat() { return { session_id: 'session-1', last_activity_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString() }; },
    },
    async putPart() {
      activePuts += 1;
      peakPuts = Math.max(peakPuts, activePuts);
      await new Promise((resolve) => setTimeout(resolve, 10));
      activePuts -= 1;
      return { etag: '"part-etag"' };
    },
  });
  await controller.upload(file, 'Demo clip', new AbortController().signal);
  assert.ok(peakPuts <= 2);
  assert.deepEqual(reported, [1, 2, 3]);
  assert.equal((saved as { session_id?: string }).session_id, 'session-1');
});

test('a created session with a different declared file size is rejected before storage access', async (t) => {
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4' });
  let storageReads = 0;
  let storagePuts = 0;
  const controller = mockUploadController(t, {
    hash: async () => 'd'.repeat(64),
    loadDraft: () => null,
    saveDraft: () => undefined,
    api: {
      async createSession() {
        return {
          video_id: 'video-1',
          session_id: 'session-1',
          state: 'UPLOADING',
          status_url: '/status',
          expires_at: new Date(Date.now() + 86_400_000).toISOString(),
          declared_size: 2_048,
          part_size: 16_777_216,
          part_count: 1,
        };
      },
      async getSession() { throw new Error('not needed'); },
      async getParts() { storageReads += 1; return { parts: [], missing_part_numbers: [1] }; },
      async getPartUrls() { return { parts: [] }; },
      async reportReceipt() { throw new Error('not expected'); },
      async heartbeat() { throw new Error('not expected'); },
    },
    async putPart() { storagePuts += 1; return { etag: 'etag' }; },
  });

  await assert.rejects(controller.upload(file, 'Demo clip', new AbortController().signal), /does not match the selected file/);
  assert.equal(storageReads, 0);
  assert.equal(storagePuts, 0);
});

test('a failed part batch cancels and settles sibling PUTs before a retry starts', async (t) => {
  const file = new File([new Uint8Array(33 * 1024 * 1024)], 'clip.mp4', { type: 'video/mp4' });
  let saved: UploadDraft | null = null;
  let uploadCalls = 0;
  let receiptCalls = 0;
  let activePuts = 0;
  let peakPuts = 0;
  const callerSignals: AbortController[] = [];
  const controller = mockUploadController(t, {
    hash: async () => 'e'.repeat(64),
    loadDraft: () => saved,
    saveDraft: (draft) => { saved = draft; },
    api: {
      async createSession() {
        return { video_id: 'video-1', session_id: 'session-1', state: 'UPLOADING', status_url: '/status', expires_at: new Date(Date.now() + 86_400_000).toISOString(), declared_size: file.size, part_size: 16_777_216, part_count: 3 };
      },
      async getSession() { throw new Error('not needed'); },
      async getParts() { return { parts: [], missing_part_numbers: [1, 2, 3] }; },
      async getPartUrls(_sessionId, numbers) {
        return { parts: numbers.map((partNumber) => ({ part_number: partNumber, method: 'PUT' as const, url: `https://storage.invalid/${partNumber}`, required_headers: {}, expires_at: new Date(Date.now() + 60_000).toISOString() })) };
      },
      async reportReceipt(_sessionId, partNumber, etag, size) {
        receiptCalls += 1;
        if (receiptCalls === 1 && partNumber === 2) throw new UploadApiError(400, 'INVALID_REQUEST', 'injected receipt failure', false);
        return { part_number: partNumber, etag, size, confirmed: true as const };
      },
      async heartbeat() { return { session_id: 'session-1', last_activity_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString() }; },
    },
    async putPart(url, _bytes, _headers, signal) {
      const partNumber = Number(url.split('/').at(-1));
      uploadCalls += 1;
      activePuts += 1;
      peakPuts = Math.max(peakPuts, activePuts);
      if (uploadCalls === 1 && partNumber === 1) {
        await new Promise<never>((_resolve, reject) => {
          const abort = (): void => {
            signal.removeEventListener('abort', abort);
            activePuts -= 1;
            reject(new DOMException('Canceled sibling PUT.', 'AbortError'));
          };
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      activePuts -= 1;
      return { etag: `"etag-${partNumber}"` };
    },
  });

  try {
    const firstAttempt = new AbortController();
    callerSignals.push(firstAttempt);
    await assert.rejects(controller.upload(file, 'Demo clip', firstAttempt.signal), /injected receipt failure/);
    const activeAfterFailure = activePuts;

    const retry = new AbortController();
    callerSignals.push(retry);
    await controller.upload(file, 'Demo clip', retry.signal);
    assert.deepEqual(
      { activeAfterFailure, peakExceeded: peakPuts > 2 },
      { activeAfterFailure: 0, peakExceeded: false },
      'the failed batch must settle before retry and the concurrency cap must include retries',
    );
  } finally {
    callerSignals.forEach((signal) => signal.abort());
  }
});

test('pause waits for delayed sibling PUT settlement before another upload can start', async (t) => {
  const file = new File([new Uint8Array(32 * 1024 * 1024)], 'clip.mp4', { type: 'video/mp4' });
  let saved: UploadDraft | null = null;
  let activePuts = 0;
  let peakPuts = 0;
  let calls = 0;
  let completeFirstAbort: (() => void) | undefined;
  let signalAllFirstPutsStarted: (() => void) | undefined;
  const bothFirstPutsStarted = new Promise<void>((resolve) => {
    signalAllFirstPutsStarted = resolve;
  });
  const controller = mockUploadController(t, {
    hash: async () => 'a'.repeat(64),
    loadDraft: () => saved,
    saveDraft: (draft) => { saved = draft; },
    api: {
      async createSession() {
        return {
          video_id: 'video-1',
          session_id: 'session-1',
          state: 'UPLOADING',
          status_url: '/status',
          expires_at: new Date(Date.now() + 86_400_000).toISOString(),
          declared_size: file.size,
          part_size: 16_777_216,
          part_count: 2,
        };
      },
      async getSession() { throw new Error('not needed'); },
      async getParts() { return { parts: [], missing_part_numbers: [1, 2] }; },
      async getPartUrls(_sessionId, partNumbers) {
        return {
          parts: partNumbers.map((partNumber) => ({
            part_number: partNumber,
            method: 'PUT' as const,
            url: `https://storage.invalid/${partNumber}`,
            required_headers: {},
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          })),
        };
      },
      async reportReceipt(_sessionId, partNumber, etag, size) {
        return { part_number: partNumber, etag, size, confirmed: true as const };
      },
      async heartbeat() {
        return {
          session_id: 'session-1',
          last_activity_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 86_400_000).toISOString(),
        };
      },
    },
    async putPart(url, _bytes, _headers, signal) {
      const partNumber = Number(url.split('/').at(-1));
      calls += 1;
      activePuts += 1;
      peakPuts = Math.max(peakPuts, activePuts);
      if (calls <= 2) {
        if (calls === 2) signalAllFirstPutsStarted?.();
        return new Promise<{ etag: string }>((_resolve, reject) => {
          const finishAbort = (): void => {
            activePuts -= 1;
            reject(new DOMException('Upload paused.', 'AbortError'));
          };
          signal.addEventListener('abort', () => {
            if (partNumber === 1) completeFirstAbort = finishAbort;
            else finishAbort();
          }, { once: true });
          if (signal.aborted) {
            if (partNumber === 1) completeFirstAbort = finishAbort;
            else finishAbort();
          }
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      activePuts -= 1;
      return { etag: `"part-${partNumber}"` };
    },
  });

  const pauseController = new AbortController();
  const firstOperation = controller.upload(file, 'Demo clip', pauseController.signal);
  let firstOperationSettled = false;
  void firstOperation.finally(() => { firstOperationSettled = true; }).catch(() => undefined);
  await bothFirstPutsStarted;
  pauseController.abort();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(firstOperationSettled, false, 'pause must wait while the delayed sibling PUT is pending');
  assert.equal(activePuts, 1);

  completeFirstAbort?.();
  await assert.rejects(firstOperation, (error: unknown) => error instanceof Error && error.name === 'AbortError');
  assert.equal(activePuts, 0);

  await controller.upload(file, 'Demo clip', new AbortController().signal);
  assert.equal(peakPuts, 2, 'a subsequent operation must not overlap the old sibling PUT');
});

test('normalized titles reuse the persisted idempotency key after a lost create response', async (t) => {
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4' });
  let saved: UploadDraft | null = null;
  const requestKeys: string[] = [];
  let createCalls = 0;
  const dependencies = {
    hash: async () => 'f'.repeat(64),
    loadDraft: () => saved,
    saveDraft: (draft) => { saved = draft; },
    api: {
      async createSession(key, payload) {
        requestKeys.push(key);
        assert.equal(payload.title, 'Demo');
        createCalls += 1;
        if (createCalls === 1) throw new Error('simulated lost response');
        return { video_id: 'video-1', session_id: 'session-1', state: 'UPLOADING', status_url: '/status', expires_at: new Date(Date.now() + 86_400_000).toISOString(), declared_size: file.size, part_size: 16_777_216, part_count: 1 };
      },
      async getSession() { throw new Error('not needed'); },
      async getParts() { return { parts: [], missing_part_numbers: [1] }; },
      async getPartUrls(_sessionId, numbers) {
        return { parts: numbers.map((partNumber) => ({ part_number: partNumber, method: 'PUT' as const, url: `https://storage.invalid/${partNumber}`, required_headers: {}, expires_at: new Date(Date.now() + 60_000).toISOString() })) };
      },
      async reportReceipt(_sessionId, partNumber, etag, size) { return { part_number: partNumber, etag, size, confirmed: true as const }; },
      async heartbeat() { return { session_id: 'session-1', last_activity_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString() }; },
    },
    async putPart() { return { etag: '"etag-1"' }; },
  } satisfies UploadTestOverrides;
  const controller = mockUploadController(t, dependencies);

  await assert.rejects(controller.upload(file, ' Demo ', new AbortController().signal), /simulated lost response/);
  await controller.upload(file, ' Demo ', new AbortController().signal);
  assert.equal(dependencies.loadDraft()?.title, 'Demo');
  assert.equal(requestKeys.length, 2);
  assert.equal(requestKeys[0], requestKeys[1], 'retry must reuse the persisted idempotency key');
});

test('resume hashes the reselected file and uploads only parts missing from storage', async (t) => {
  const file = new File([new Uint8Array(33 * 1024 * 1024)], 'clip.mp4', { type: 'video/mp4', lastModified: 123 });
  let saved: UploadDraft | null = {
    request_key: 'persisted-request-key', title: 'Clip', filename: file.name, declared_size: file.size,
    last_modified: file.lastModified, identity_algorithm: 'sha256', identity_digest: 'a'.repeat(64), session_id: 'session-1',
  };
  const requestedParts: number[][] = [];
  const uploadedParts: number[] = [];
  const receiptParts: number[] = [];
  const controller = mockUploadController(t, {
    hash: async (input) => { assert.equal(input, file); return 'a'.repeat(64); },
    loadDraft: () => saved,
    saveDraft: (draft) => { saved = draft; },
    api: {
      async createSession() { throw new Error('resume must not create another session'); },
      async getSession(sessionId) {
        assert.equal(sessionId, 'session-1');
        return { video_id: 'video-1', session_id: sessionId, state: 'UPLOADING', status_url: '/status', expires_at: new Date(Date.now() + 86_400_000).toISOString(), declared_size: file.size, part_size: 16_777_216, part_count: 3 };
      },
      async getParts() {
        return { parts: [{ part_number: 1, etag: '"part-1"', size: 16_777_216, confirmed: true }], missing_part_numbers: [2, 3] };
      },
      async getPartUrls(_sessionId, numbers) {
        requestedParts.push(numbers);
        return { parts: numbers.map((partNumber) => ({ part_number: partNumber, method: 'PUT' as const, url: `https://storage.invalid/${partNumber}`, required_headers: {}, expires_at: new Date(Date.now() + 60_000).toISOString() })) };
      },
      async reportReceipt(_sessionId, partNumber, etag, size) { receiptParts.push(partNumber); return { part_number: partNumber, etag, size, confirmed: true as const }; },
      async heartbeat() { return { session_id: 'session-1', last_activity_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString() }; },
    },
    async putPart(url) { uploadedParts.push(Number(url.split('/').at(-1))); return { etag: '"new-part"' }; },
  });

  await controller.resume(file, 'session-1', new AbortController().signal);
  assert.deepEqual(requestedParts, [[2, 3]]);
  assert.deepEqual(uploadedParts, [2, 3]);
  assert.deepEqual(receiptParts, [2, 3]);
  assert.equal(saved?.request_key, 'persisted-request-key');
});

test('resume rejects same-name same-size different bytes before requesting storage parts', async (t) => {
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4', lastModified: 123 });
  let storageReads = 0;
  let storagePuts = 0;
  const controller = mockUploadController(t, {
    hash: async () => 'b'.repeat(64),
    loadDraft: () => ({ request_key: 'key-1', title: 'Clip', filename: file.name, declared_size: file.size, last_modified: file.lastModified, identity_algorithm: 'sha256', identity_digest: 'a'.repeat(64), session_id: 'session-1' }),
    saveDraft: () => undefined,
    api: {
      async createSession() { throw new Error('resume must not create another session'); },
      async getSession() { storageReads += 1; throw new Error('identity must be checked before the API request'); },
      async getParts() { storageReads += 1; return { parts: [], missing_part_numbers: [1] }; },
      async getPartUrls() { return { parts: [] }; },
      async reportReceipt() { throw new Error('not expected'); },
      async heartbeat() { throw new Error('not expected'); },
    },
    async putPart() { storagePuts += 1; return { etag: 'etag' }; },
  });

  await assert.rejects(controller.resume(file, 'session-1', new AbortController().signal), /does not match the saved upload/);
  assert.equal(storageReads, 0);
  assert.equal(storagePuts, 0);
});

test('resume requests a fresh part URL after storage reports an expired URL', async (t) => {
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4', lastModified: 123 });
  let urlRequests = 0;
  const usedUrls: string[] = [];
  const controller = mockUploadController(t, {
    hash: async () => 'a'.repeat(64),
    loadDraft: () => ({ request_key: 'key-1', title: 'Clip', filename: file.name, declared_size: file.size, last_modified: file.lastModified, identity_algorithm: 'sha256', identity_digest: 'a'.repeat(64), session_id: 'session-1' }),
    saveDraft: () => undefined,
    api: {
      async createSession() { throw new Error('resume must not create another session'); },
      async getSession(sessionId) { return { video_id: 'video-1', session_id: sessionId, state: 'UPLOADING', status_url: '/status', expires_at: new Date(Date.now() + 86_400_000).toISOString(), declared_size: file.size, part_size: 16_777_216, part_count: 1 }; },
      async getParts() { return { parts: [], missing_part_numbers: [1] }; },
      async getPartUrls() {
        urlRequests += 1;
        return { parts: [{ part_number: 1, method: 'PUT' as const, url: `https://storage.invalid/${urlRequests}`, required_headers: {}, expires_at: new Date(Date.now() + 60_000).toISOString() }] };
      },
      async reportReceipt(_sessionId, partNumber, etag, size) { return { part_number: partNumber, etag, size, confirmed: true as const }; },
      async heartbeat() { return { session_id: 'session-1', last_activity_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString() }; },
    },
    async putPart(url) {
      usedUrls.push(url);
      if (usedUrls.length === 1) throw new UploadApiError(403, 'REQUEST_EXPIRED', 'The signed URL has expired.', true);
      return { etag: '"part-1"' };
    },
  });

  await controller.resume(file, 'session-1', new AbortController().signal);
  assert.deepEqual(usedUrls, ['https://storage.invalid/1', 'https://storage.invalid/2']);
  assert.equal(urlRequests, 2);
});

test('an ambiguous PUT is reconciled with storage before any retry', async (t) => {
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4', lastModified: 123 });
  let partReads = 0;
  let storagePuts = 0;
  const reported: Array<{ partNumber: number; etag: string; size: number }> = [];
  const controller = mockUploadController(t, {
    hash: async () => 'a'.repeat(64),
    loadDraft: () => null,
    saveDraft: () => undefined,
    api: {
      async createSession() { return { video_id: 'video-1', session_id: 'session-1', state: 'UPLOADING', status_url: '/status', expires_at: new Date(Date.now() + 86_400_000).toISOString(), declared_size: file.size, part_size: 16_777_216, part_count: 1 }; },
      async getSession() { throw new Error('not needed'); },
      async getParts() {
        partReads += 1;
        if (partReads === 1) return { parts: [], missing_part_numbers: [1] };
        return { parts: [{ part_number: 1, etag: '"stored-etag"', size: file.size, confirmed: false }], missing_part_numbers: [] };
      },
      async getPartUrls() { return { parts: [{ part_number: 1, method: 'PUT' as const, url: 'https://storage.invalid/1', required_headers: {}, expires_at: new Date(Date.now() + 60_000).toISOString() }] }; },
      async reportReceipt(_sessionId, partNumber, etag, size) { reported.push({ partNumber, etag, size }); return { part_number: partNumber, etag, size, confirmed: true as const }; },
      async heartbeat() { return { session_id: 'session-1', last_activity_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString() }; },
    },
    async putPart() {
      storagePuts += 1;
      throw new UploadNetworkError('The response was lost after storage accepted the part.');
    },
  });

  await controller.upload(file, 'Clip', new AbortController().signal);

  assert.equal(storagePuts, 1, 'do not resend a part that storage confirms is already present');
  assert.equal(partReads, 2, 'list storage parts again after an ambiguous PUT failure');
  assert.deepEqual(reported, [{ partNumber: 1, etag: '"stored-etag"', size: file.size }]);
});

test('an absent part gets no more than three PUT attempts', async (t) => {
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4', lastModified: 123 });
  let partReads = 0;
  let storagePuts = 0;
  const controller = mockUploadController(t, {
    hash: async () => 'a'.repeat(64),
    loadDraft: () => null,
    saveDraft: () => undefined,
    api: {
      async createSession() { return { video_id: 'video-1', session_id: 'session-1', state: 'UPLOADING', status_url: '/status', expires_at: new Date(Date.now() + 86_400_000).toISOString(), declared_size: file.size, part_size: 16_777_216, part_count: 1 }; },
      async getSession() { throw new Error('not needed'); },
      async getParts() { partReads += 1; return { parts: [], missing_part_numbers: [1] }; },
      async getPartUrls() { return { parts: [{ part_number: 1, method: 'PUT' as const, url: 'https://storage.invalid/1', required_headers: {}, expires_at: new Date(Date.now() + 60_000).toISOString() }] }; },
      async reportReceipt() { throw new Error('the storage never accepted a part'); },
      async heartbeat() { return { session_id: 'session-1', last_activity_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString() }; },
    },
    async putPart() { storagePuts += 1; throw new UploadNetworkError('network failure'); },
  });

  await assert.rejects(controller.upload(file, 'Clip', new AbortController().signal), (error: unknown) => error instanceof UploadNetworkError);
  assert.equal(storagePuts, 3);
  assert.equal(partReads, 3, 'check storage before each retransmission; no lookup is needed after the final failed attempt');
});

test('resume surfaces an expired session without requesting URLs or uploading', async (t) => {
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4', lastModified: 123 });
  let partReads = 0;
  let urlRequests = 0;
  let storagePuts = 0;
  const controller = mockUploadController(t, {
    hash: async () => 'a'.repeat(64),
    loadDraft: () => ({ request_key: 'key-1', title: 'Clip', filename: file.name, declared_size: file.size, last_modified: file.lastModified, identity_algorithm: 'sha256', identity_digest: 'a'.repeat(64), session_id: 'session-1' }),
    saveDraft: () => undefined,
    api: {
      async createSession() { throw new Error('resume must not create another session'); },
      async getSession(sessionId) { return { video_id: 'video-1', session_id: sessionId, state: 'UPLOADING', status_url: '/status', expires_at: new Date(Date.now() - 1_000).toISOString(), declared_size: file.size, part_size: 16_777_216, part_count: 1 }; },
      async getParts() { partReads += 1; throw new UploadApiError(410, 'UPLOAD_EXPIRED', 'Upload session has expired.', false); },
      async getPartUrls() { urlRequests += 1; return { parts: [] }; },
      async reportReceipt() { throw new Error('not expected'); },
      async heartbeat() { throw new Error('not expected'); },
    },
    async putPart() { storagePuts += 1; return { etag: 'etag' }; },
  });

  await assert.rejects(controller.resume(file, 'session-1', new AbortController().signal), /expired/);
  assert.equal(partReads, 1);
  assert.equal(urlRequests, 0);
  assert.equal(storagePuts, 0);
});

test('completion verifies the selected file and all stored parts before requesting queue admission', async (t) => {
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4', lastModified: 123 });
  const draft = {
    request_key: 'key-1', title: 'Clip', filename: file.name, declared_size: file.size,
    last_modified: file.lastModified, identity_algorithm: 'sha256' as const,
    identity_digest: 'a'.repeat(64), session_id: 'session-1',
  };
  const events: string[] = [];
  const session = {
    video_id: 'video-1', session_id: 'session-1', state: 'UPLOADING' as const, status_url: '/status',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(), declared_size: file.size,
    part_size: 16_777_216, part_count: 1,
  };
  const controller = mockUploadController(t, {
    hash: async () => draft.identity_digest,
    loadDraft: () => draft,
    saveDraft: () => undefined,
    api: {
      async createSession() { throw new Error('completion must not create a session'); },
      async getSession() { events.push('get-session'); return session; },
      async getParts() { events.push('get-parts'); return { parts: [{ part_number: 1, etag: 'etag', size: file.size, confirmed: true }], missing_part_numbers: [] }; },
      async getPartUrls() { throw new Error('completion must not request part URLs'); },
      async reportReceipt() { throw new Error('completion must not report part receipts'); },
      async heartbeat() { throw new Error('completion must not renew upload activity'); },
      async completeSession() { events.push('complete'); return { ...session, state: 'COMPLETED' }; },
    },
    async putPart() { throw new Error('completion must not upload bytes again'); },
  });

  const result = await controller.complete(file, 'session-1', new AbortController().signal);
  assert.equal(result.state, 'COMPLETED');
  assert.deepEqual(events, ['get-session', 'get-parts', 'complete']);
});

test('completion refuses to call the API when any stored part is missing', async (t) => {
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4', lastModified: 123 });
  let completionRequests = 0;
  const controller = mockUploadController(t, {
    hash: async () => 'b'.repeat(64),
    loadDraft: () => ({ request_key: 'key', title: 'Clip', filename: file.name, declared_size: file.size, last_modified: file.lastModified, identity_algorithm: 'sha256', identity_digest: 'b'.repeat(64), session_id: 'session-2' }),
    saveDraft: () => undefined,
    api: {
      async createSession() { throw new Error('not expected'); },
      async getSession() { return { video_id: 'video-2', session_id: 'session-2', state: 'UPLOADING', status_url: '/status', expires_at: new Date().toISOString(), declared_size: file.size, part_size: 16_777_216, part_count: 1 }; },
      async getParts() { return { parts: [], missing_part_numbers: [1] }; },
      async getPartUrls() { return { parts: [] }; },
      async reportReceipt() { throw new Error('not expected'); },
      async heartbeat() { throw new Error('not expected'); },
      async completeSession() { completionRequests += 1; throw new Error('not expected'); },
    },
    async putPart() { throw new Error('not expected'); },
  });
  await assert.rejects(controller.complete(file, 'session-2', new AbortController().signal), /parts are still missing or unverified/);
  assert.equal(completionRequests, 0);
});

test('completion polling displays UPLOADING and terminal outcomes instead of labeling them pending', async (t) => {
  const expected = [
    ['UPLOADING', false, 'Upload returned to the parts stage.'],
    ['FAILED', false, 'Upload failed during source verification.'],
    ['EXPIRED', false, 'Upload session expired.'],
  ] as const;
  for (const [finalState, canComplete, message] of expected) {
    const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4', lastModified: 123 });
    const session = (state: 'UPLOADING' | 'COMPLETING' | typeof finalState) => ({
      video_id: 'video-1', session_id: 'session-1', state, status_url: '/status',
      expires_at: new Date(Date.now() + 86_400_000).toISOString(), declared_size: file.size,
      part_size: 16_777_216, part_count: 1,
    });
    let reads = 0;
    const controller = mockUploadController(t, {
      hash: async () => 'f'.repeat(64),
      loadDraft: () => ({
        request_key: 'key-1', title: 'Clip', filename: file.name, declared_size: file.size,
        last_modified: file.lastModified, identity_algorithm: 'sha256', identity_digest: 'f'.repeat(64), session_id: 'session-1',
      }),
      saveDraft: () => undefined,
      api: {
        async createSession() { throw new Error('not expected'); },
        async getSession() {
          reads += 1;
          return reads === 1 ? session('UPLOADING') : session(finalState);
        },
        async getParts() { return { parts: [{ part_number: 1, etag: 'etag', size: file.size, confirmed: true }], missing_part_numbers: [] }; },
        async getPartUrls() { throw new Error('not expected'); },
        async reportReceipt() { throw new Error('not expected'); },
        async heartbeat() { throw new Error('not expected'); },
        async completeSession() { return session('COMPLETING'); },
      },
      async putPart() { throw new Error('not expected'); },
    });
    const result = await controller.complete(file, 'session-1', new AbortController().signal);
    const outcome = completionOutcome(result.state);
    assert.equal(outcome.canComplete, canComplete);
    assert.ok(outcome.message.startsWith(message));
  }
});

test('resume returns persisted terminal session states so the hook can disable completion', async (t) => {
  for (const state of ['FAILED', 'EXPIRED'] as const) {
    const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4', lastModified: 123 });
    const controller = mockUploadController(t, {
      hash: async () => '9'.repeat(64),
      loadDraft: () => ({
        request_key: 'key-1', title: 'Clip', filename: file.name, declared_size: file.size,
        last_modified: file.lastModified, identity_algorithm: 'sha256', identity_digest: '9'.repeat(64), session_id: 'session-1',
      }),
      saveDraft: () => undefined,
      api: {
        async createSession() { throw new Error('not expected'); },
        async getSession() {
          return {
            video_id: 'video-1', session_id: 'session-1', state, status_url: '/status',
            expires_at: new Date().toISOString(), declared_size: file.size, part_size: 16_777_216, part_count: 1,
          };
        },
        async getParts() { throw new Error('terminal sessions do not inspect parts'); },
        async getPartUrls() { throw new Error('not expected'); },
        async reportReceipt() { throw new Error('not expected'); },
        async heartbeat() { throw new Error('not expected'); },
      },
      async putPart() { throw new Error('not expected'); },
    });
    const session = await controller.resume(file, 'session-1', new AbortController().signal);
    const outcome = completionOutcome(session.state);
    assert.equal(outcome.canComplete, false);
  }
});
