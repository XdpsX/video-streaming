import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { afterEach, test } from 'node:test';
import type { UploadCompletionDependencies } from '@video-streaming/core';
import { createApp } from '../src/app.js';

let server: Server | undefined;
let baseUrl: string;

afterEach(async () => {
  if (server?.listening) {
    server.close();
    await once(server, 'close');
  }
  server = undefined;
});

async function startCompletionApp(beginCompletion?: () => Promise<void>) {
  const events: string[] = [];
  const session = {
    videoId: '29bdb173-3279-4b8f-a101-31f4625a33f1',
    sessionId: 'cb8393c4-f847-450e-81e0-eeb52e960b62',
    title: 'Fixture',
    state: 'COMPLETING' as const,
    sourceKey: 'sources/session/source',
    storageUploadId: 'upload-id',
    filename: 'fixture.mp4',
    declaredSize: 1024,
    partSize: 16_777_216,
    identityAlgorithm: 'sha256',
    identityDigest: 'a'.repeat(64),
    expiresAt: new Date('2026-12-05T00:00:00.000Z'),
    partCount: 1,
  };
  const repository = {
    async beginCompletion() {
      if (beginCompletion) return beginCompletion();
      events.push('intent-persisted');
    },
    async claimCompletion() { events.push('claim-attempted'); return null; },
    async getSessionRecord() { return session; },
    async getVideoStatus() {
      return { videoId: session.videoId, state: 'UPLOADING', attemptCount: 0, maxAttempts: 3, canPlay: false, error: null };
    },
  } as unknown as UploadCompletionDependencies['repository'];
  const storage = { bucket: 'test-bucket' } as UploadCompletionDependencies['storage'];
  const database = { async raw() { return { rows: [{ '?column?': 1 }] }; } };
  const app = createApp({
    database: database as never,
    uploads: { repository: repository as never, storage: storage as never },
    completion: { repository, storage },
    capacity: { async availableBytes() { return 20 * 1024 ** 3; } },
  });
  server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
  return { events, session };
}

test('complete endpoint persists intent before returning a safe pending session DTO', async () => {
  const { events, session } = await startCompletionApp();
  const response = await fetch(`${baseUrl}/api/v1/upload-sessions/${session.sessionId}/complete`, { method: 'POST' });
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 202);
  assert.deepEqual(events, ['intent-persisted', 'claim-attempted']);
  assert.deepEqual(Object.keys(body).sort(), ['declared_size', 'expires_at', 'part_count', 'part_size', 'session_id', 'state', 'status_url', 'video_id']);
  assert.equal(body.state, 'COMPLETING');
});

test('video status returns a persisted safe summary without storage credentials', async () => {
  const { session } = await startCompletionApp();
  const response = await fetch(`${baseUrl}/api/v1/videos/${session.videoId}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    video_id: session.videoId,
    state: 'UPLOADING',
    attempt_count: 0,
    max_attempts: 3,
    can_play: false,
    error: null,
  });
});

test('unexpected completion errors reach the safe internal-error response', async () => {
  const injected = new TypeError('private adapter detail');
  const { session } = await startCompletionApp(async () => { throw injected; });
  const response = await fetch(`${baseUrl}/api/v1/upload-sessions/${session.sessionId}/complete`, { method: 'POST' });
  const body = await response.json() as { code: string; detail: string };
  assert.equal(response.status, 500);
  assert.equal(body.code, 'INTERNAL_ERROR');
  assert.equal(body.detail, 'The request could not be completed.');
  assert.ok(!JSON.stringify(body).includes(injected.message));
});
