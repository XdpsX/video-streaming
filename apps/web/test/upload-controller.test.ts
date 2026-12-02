import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashBlob } from '../src/upload/hash.js';
import { createUploadController } from '../src/upload/controller.js';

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

test('controller saves the idempotency request before POST and uploads with at most two concurrent PUTs', async () => {
  const file = new File([new Uint8Array(33 * 1024 * 1024)], 'clip.mp4', { type: 'video/mp4' });
  let saved: unknown;
  let activePuts = 0;
  let peakPuts = 0;
  const reported: number[] = [];
  const controller = createUploadController({
    hash: async () => 'd'.repeat(64),
    loadDraft: () => null,
    saveDraft: (draft) => { saved = draft; },
    clearDraft: () => { saved = undefined; },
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

test('a failed part batch cancels and settles sibling PUTs before a retry starts', async () => {
  const file = new File([new Uint8Array(33 * 1024 * 1024)], 'clip.mp4', { type: 'video/mp4' });
  let saved: Record<string, unknown> | null = null;
  let uploadCalls = 0;
  let receiptCalls = 0;
  let activePuts = 0;
  let peakPuts = 0;
  const callerSignals: AbortController[] = [];
  const controller = createUploadController({
    hash: async () => 'e'.repeat(64),
    loadDraft: () => saved as never,
    saveDraft: (draft) => { saved = draft as unknown as Record<string, unknown>; },
    clearDraft: () => { saved = null; },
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
        if (receiptCalls === 1 && partNumber === 2) throw new Error('injected receipt failure');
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

test('normalized titles reuse the persisted idempotency key after a lost create response', async () => {
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4' });
  let saved: Record<string, unknown> | null = null;
  const requestKeys: string[] = [];
  let createCalls = 0;
  const controller = createUploadController({
    hash: async () => 'f'.repeat(64),
    loadDraft: () => saved as never,
    saveDraft: (draft) => { saved = draft as unknown as Record<string, unknown>; },
    clearDraft: () => { saved = null; },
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
  });

  await assert.rejects(controller.upload(file, ' Demo ', new AbortController().signal), /simulated lost response/);
  await controller.upload(file, ' Demo ', new AbortController().signal);
  assert.equal(saved?.title, 'Demo');
  assert.equal(requestKeys.length, 2);
  assert.equal(requestKeys[0], requestKeys[1], 'retry must reuse the persisted idempotency key');
});
