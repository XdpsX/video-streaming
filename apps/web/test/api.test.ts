import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  UploadApiError,
  UploadNetworkError,
  UploadProtocolError,
  putPart,
  uploadApi,
  type UploadSession,
} from '../src/upload/api.js';
import type { CreateUploadSessionRequest, UploadSessionState } from '../src/upload/contracts.js';
import { transferParts } from '../src/upload/part-transfer.js';

const validCreateRequest: CreateUploadSessionRequest = {
  title: 'A clip',
  filename: 'clip.mp4',
  declared_size: 1024,
  identity_algorithm: 'sha256',
  identity_digest: 'a'.repeat(64),
};
void validCreateRequest;
// @ts-expect-error Unknown states must not be assignable to the API state contract.
const unsupportedSessionState: UploadSessionState = 'PAUSED';
void unsupportedSessionState;

async function withResponse(payload: unknown, run: () => Promise<void>): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function responseWithBodyError(error: unknown, status = 200): Response {
  const response = new Response(null, { status });
  Object.defineProperty(response, 'json', {
    value: async () => { throw error; },
  });
  return response;
}

test('rejects an unknown upload-session state received from the API', async () => {
  await withResponse({
    session_id: 'session-1',
    video_id: 'video-1',
    state: 'PAUSED',
    status_url: '/api/v1/upload-sessions/session-1',
    expires_at: '2026-12-03T00:00:00.000Z',
    declared_size: 1024,
    part_size: 16_777_216,
    part_count: 1,
  }, async () => {
    await assert.rejects(
      uploadApi.getSession('session-1'),
      (error: unknown) => error instanceof Error && error.name === 'UploadProtocolError',
    );
  });
});

test('accepts a validated pending completion response and sends only the session request', async () => {
  const originalFetch = globalThis.fetch;
  let request: { url: string; method?: string } | undefined;
  globalThis.fetch = async (input, init) => {
    request = { url: String(input), ...(init?.method ? { method: init.method } : {}) };
    return new Response(JSON.stringify({
      video_id: 'video-1', session_id: 'session-1', state: 'COMPLETING', status_url: '/api/v1/upload-sessions/session-1',
      expires_at: '2026-12-03T00:00:00.000Z', declared_size: 1024, part_size: 16_777_216, part_count: 1,
    }), { status: 202, headers: { 'content-type': 'application/json' } });
  };
  try {
    const session = await uploadApi.completeSession('session-1');
    assert.equal(session.state, 'COMPLETING');
    assert.deepEqual(request, { url: '/api/v1/upload-sessions/session-1/complete', method: 'POST' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('validates persisted video status and its error payload', async () => {
  await withResponse({ video_id: 'video-1', state: 'QUEUED', attempt_count: 0, max_attempts: 3, can_play: false, error: null }, async () => {
    assert.deepEqual(await uploadApi.getVideoStatus('video-1'), {
      video_id: 'video-1', state: 'QUEUED', attempt_count: 0, max_attempts: 3, can_play: false, error: null,
    });
  });
});

test('rejects malformed part data instead of accepting a cast response', async () => {
  await withResponse({ parts: [{ part_number: 1, etag: '"part"', size: '1024', confirmed: true }], missing_part_numbers: [] }, async () => {
    await assert.rejects(
      uploadApi.getParts('session-1'),
      (error: unknown) => error instanceof Error && error.name === 'UploadProtocolError',
    );
  });
});

test('exposes API status and retry policy through a typed error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    code: 'UPLOAD_EXPIRED',
    detail: 'Upload session has expired.',
    retryable: false,
  }), { status: 410, headers: { 'content-type': 'application/problem+json' } });
  try {
    await assert.rejects(uploadApi.getSession('session-1'), (error: unknown) => {
      assert.ok(error instanceof UploadApiError);
      assert.equal(error.status, 410);
      assert.equal(error.code, 'UPLOAD_EXPIRED');
      assert.equal(error.retryable, false);
      return true;
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('preserves cancellation when reading an HTTP error response body', async () => {
  const abortError = new DOMException('Body read canceled.', 'AbortError');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => responseWithBodyError(abortError, 410);
  try {
    await assert.rejects(uploadApi.getParts('session-1'), (error: unknown) => error === abortError);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('classifies interrupted response bodies as retryable network errors', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => responseWithBodyError(new TypeError('Response stream interrupted.'));
  try {
    await assert.rejects(uploadApi.getParts('session-1'), (error: unknown) => {
      assert.ok(error instanceof UploadNetworkError);
      assert.equal(error.retryable, true);
      return true;
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('classifies malformed successful JSON as a non-retryable protocol error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => responseWithBodyError(new SyntaxError('Unexpected token'));
  try {
    await assert.rejects(uploadApi.getParts('session-1'), (error: unknown) => {
      assert.ok(error instanceof UploadProtocolError);
      assert.equal(error.retryable, false);
      return true;
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('uses the HTTP status when an error response body is malformed', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => responseWithBodyError(new SyntaxError('Invalid JSON'), 410);
  try {
    await assert.rejects(uploadApi.getParts('session-1'), (error: unknown) => {
      assert.ok(error instanceof UploadApiError);
      assert.equal(error.status, 410);
      assert.equal(error.code, 'HTTP_ERROR');
      return true;
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('reconciles a lost receipt response before considering another storage PUT', async () => {
  const session: UploadSession = {
    video_id: 'video-1',
    session_id: 'session-1',
    state: 'UPLOADING',
    status_url: '/status',
    expires_at: '2026-12-03T00:00:00.000Z',
    declared_size: 1_024,
    part_size: 16_777_216,
    part_count: 1,
  };
  const file = new File([new Uint8Array(1_024)], 'clip.mp4', { type: 'video/mp4' });
  const events: string[] = [];
  let partReads = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.endsWith('/parts') && method === 'GET') {
      events.push('get-parts');
      partReads += 1;
      const payload = partReads === 1
        ? { parts: [], missing_part_numbers: [1] }
        : {
          parts: [{ part_number: 1, etag: '"stored"', size: 1_024, confirmed: true }],
          missing_part_numbers: [],
        };
      return new Response(JSON.stringify(payload), { status: 200 });
    }
    if (url.endsWith('/part-urls')) {
      events.push('get-part-urls');
      return new Response(JSON.stringify({
        parts: [{
          part_number: 1,
          method: 'PUT',
          url: 'https://storage.invalid/session-1/1',
          required_headers: {},
          expires_at: '2026-12-03T00:00:00.000Z',
        }],
      }), { status: 200 });
    }
    if (url.startsWith('https://storage.invalid/')) {
      events.push('storage-put');
      return new Response(null, { status: 200, headers: { ETag: '"stored"' } });
    }
    if (url.endsWith('/parts/1') && method === 'PUT') {
      events.push('receipt-body-lost');
      return responseWithBodyError(new TypeError('Receipt response stream interrupted.'));
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  try {
    await transferParts(
      { api: uploadApi, putPart },
      file,
      session,
      new AbortController().signal,
      () => undefined,
    );
    assert.deepEqual(events, [
      'get-parts',
      'get-part-urls',
      'storage-put',
      'receipt-body-lost',
      'get-parts',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
