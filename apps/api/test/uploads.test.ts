import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { after, before, afterEach, test } from 'node:test';
import { createUploadRepository, migrateLatest, type Database } from '@video-streaming/db';
import { createStorage, loadStorageConfig, type UploadStorage } from '@video-streaming/storage';
import { createUploadService } from '@video-streaming/core';
import { createHash } from 'node:crypto';
import { createIsolatedDatabase } from '../../../packages/db/test/isolated-database.js';
import { createApp } from '../src/app.js';

let database: Database;
let dispose: (() => Promise<void>) | undefined;
const storage = createStorage(loadStorageConfig());
let server: Server;
let baseUrl: string;
const sessionIds = new Set<string>();

before(async () => {
  const isolated = await createIsolatedDatabase();
  database = isolated.database;
  dispose = isolated.dispose;
  await migrateLatest(database);
  await storage.ensureBucket();
});

afterEach(async () => {
  if (server?.listening) {
    server.close();
    await once(server, 'close');
  }
  for (const sessionId of sessionIds) {
    const session = await database('upload_sessions').where({ id: sessionId }).first();
    if (session?.storage_upload_id) {
      await storage.abortMultipart({ bucket: storage.bucket, key: session.source_key, uploadId: session.storage_upload_id }).catch(() => undefined);
    }
    if (session?.source_key) await storage.deleteSource({ bucket: storage.bucket, key: session.source_key }).catch(() => undefined);
  }
  const videoIds = await database('upload_sessions').whereIn('id', [...sessionIds]).pluck('video_id');
  const jobs = await database('jobs').whereIn('video_id', videoIds).pluck('id');
  await database('capacity_tokens').where({ holder_type: 'job' }).whereIn('holder_id', jobs).update({ holder_type: null, holder_id: null, reserved_at: null });
  await database('jobs').whereIn('id', jobs).delete();
  await database('capacity_tokens').where({ holder_type: 'session' }).update({ holder_type: null, holder_id: null, reserved_at: null });
  await database('idempotency_records').delete();
  await database('upload_parts').delete();
  await database('upload_sessions').delete();
  await database('videos').delete();
  sessionIds.clear();
});

after(async () => {
  await dispose?.();
});

async function startApp(
  availableBytes = async () => 20 * 1024 ** 3,
  repository = createUploadRepository(database),
  uploadStorage: UploadStorage = storage,
): Promise<void> {
  const app = createApp({
    database,
    uploads: createUploadService({
      repository, storage: uploadStorage, capacity: { availableBytes },
    }),
  });
  while (true) {
    server = createServer(app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    baseUrl = `http://127.0.0.1:${address.port}`;
    try {
      const response = await fetch(`${baseUrl}/health/live`);
      assert.equal(response.status, 200);
      return;
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if (!(cause instanceof Error) || cause.message !== 'bad port') throw error;
      // Fetch rejects reserved port numbers even if the OS assigns one dynamically.
      await new Promise<void>((resolve, reject) => server.close((closeError) => closeError ? reject(closeError) : resolve()));
    }
  }
}

async function uploadBytes(sessionId: string, bytes: Buffer): Promise<void> {
  const session = await responseSession(sessionId);
  const partCount = Math.ceil(bytes.length / session.part_size);
  const urlsResponse = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/part-urls`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ part_numbers: Array.from({ length: partCount }, (_, index) => index + 1) }),
  });
  assert.equal(urlsResponse.status, 200);
  const { parts } = await urlsResponse.json() as { parts: Array<{ part_number: number; url: string }> };
  for (const part of parts) {
    const start = (part.part_number - 1) * session.part_size;
    const content = bytes.subarray(start, Math.min(start + session.part_size, bytes.length));
    const stored = await fetch(part.url, { method: 'PUT', body: new Blob([Uint8Array.from(content).buffer as ArrayBuffer]) });
    const etag = stored.headers.get('etag');
    assert.equal(stored.status, 200);
    assert.ok(etag);
    const receipt = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/parts/${part.part_number}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ etag, size: content.length }),
    });
    assert.equal(receipt.status, 200);
  }
}

function createPayload(title = 'API upload test', declaredSize = 1_024, identityDigest = 'c'.repeat(64)) {
  return {
    title,
    filename: 'fixture.mp4',
    declared_size: declaredSize,
    identity_algorithm: 'sha256',
    identity_digest: identityDigest,
  };
}

async function createSession(key = randomUUID(), payload = createPayload()) {
  const response = await fetch(`${baseUrl}/api/v1/upload-sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(payload),
  });
  const body = await response.json() as {
    session_id?: string;
    video_id?: string;
    state?: string;
    status_url?: string;
    expires_at?: string;
    declared_size?: number;
    part_size?: number;
    part_count?: number;
  };
  if (body.session_id) sessionIds.add(body.session_id);
  return { response, body };
}

test('same-key replay returns one initialized session; a changed payload conflicts', async () => {
  await startApp();
  const key = randomUUID();
  const first = await createSession(key);
  const replay = await createSession(key);
  const conflict = await createSession(key, createPayload('Different title'));
  assert.equal(first.response.status, 201);
  assert.equal(first.body.state, 'UPLOADING');
  assert.equal(replay.response.status, 200);
  assert.equal(replay.body.session_id, first.body.session_id);
  assert.deepEqual(Object.keys(first.body).sort(), ['declared_size', 'expires_at', 'part_count', 'part_size', 'session_id', 'state', 'status_url', 'video_id']);
  assert.equal(first.body.status_url, `/api/v1/upload-sessions/${first.body.session_id}`);
  assert.ok(Date.parse(first.body.expires_at ?? '') > 0);
  assert.equal(conflict.response.status, 409);
  assert.equal(await database('upload_sessions').count('* as count').first().then((row) => Number(row?.count)), 1);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: first.body.session_id }).count('* as count').first().then((row) => Number(row?.count)), 1);
});

test('same-key replay does not depend on a fresh storage capacity reading', async () => {
  let reads = 0;
  await startApp(async () => {
    reads += 1;
    if (reads > 1) throw new Error('capacity probe unavailable');
    return 20 * 1024 ** 3;
  });
  const key = randomUUID();
  const first = await createSession(key);
  const replay = await createSession(key);
  assert.equal(first.response.status, 201);
  assert.equal(replay.response.status, 200);
  assert.equal(replay.body.session_id, first.body.session_id);
  assert.equal(reads, 1);
});

test('a sixth admission returns 503 without creating another session', async () => {
  await startApp();
  const results = [];
  for (let index = 0; index < 6; index += 1) results.push(await createSession());
  assert.deepEqual(results.slice(0, 5).map(({ response }) => response.status), [201, 201, 201, 201, 201]);
  assert.equal(results[5]?.response.status, 503);
  assert.equal(await database('upload_sessions').count('* as count').first().then((row) => Number(row?.count)), 5);
});

test('declared oversized uploads return 413 before admission', async () => {
  await startApp();
  const oversized = await createSession(randomUUID(), createPayload('Too large', 500_000_001));
  assert.equal(oversized.response.status, 413);
  assert.equal((oversized.body as { code?: string }).code, 'FILE_TOO_LARGE');
  assert.equal(await database('upload_sessions').count('* as count').first().then((row) => Number(row?.count)), 0);
});

test('GET session does not renew its inactivity expiration', async () => {
  await startApp();
  const created = await createSession();
  const beforeRead = await database('upload_sessions').where({ id: created.body.session_id }).first();
  const response = await fetch(`${baseUrl}${created.body.session_id ? `/api/v1/upload-sessions/${created.body.session_id}` : ''}`);
  assert.equal(response.status, 200);
  const afterRead = await database('upload_sessions').where({ id: created.body.session_id }).first();
  assert.equal(new Date(afterRead?.expires_at).getTime(), new Date(beforeRead?.expires_at).getTime());
});

test('part URL and receipt operations validate storage ETag, size, duplicates and state', async () => {
  await startApp();
  const created = await createSession(randomUUID(), createPayload('Part test', 16_777_216));
  const sessionId = created.body.session_id!;
  const invalidUrl = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/part-urls`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ part_numbers: [2] }),
  });
  assert.equal(invalidUrl.status, 422);
  const urlsResponse = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/part-urls`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ part_numbers: [1] }),
  });
  const urls = await urlsResponse.json() as { parts: Array<{ url: string; expires_at: string }> };
  assert.equal(urlsResponse.status, 200);
  const url = new URL(urls.parts[0]!.url);
  assert.ok(Number(url.searchParams.get('X-Amz-Expires')) <= 300);
  assert.equal(url.origin, new URL(loadStorageConfig().browserEndpoint).origin);
  assert.ok(Date.parse(urls.parts[0]!.expires_at) <= Date.parse((await responseSession(sessionId)).expires_at));

  const uploaded = await fetch(urls.parts[0]!.url, { method: 'PUT', body: Buffer.alloc(16_777_216, 0x5a) });
  const etag = uploaded.headers.get('etag');
  assert.equal(uploaded.status, 200);
  assert.ok(etag);
  const receiptPath = `${baseUrl}/api/v1/upload-sessions/${sessionId}/parts/1`;
  const report = (receiptEtag: string, size: number) => fetch(receiptPath, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ etag: receiptEtag, size }),
  });
  assert.equal((await report(etag, 1)).status, 422);
  assert.equal((await report('"fabricated"', 16_777_216)).status, 422);
  assert.equal((await report(etag, 16_777_216)).status, 200);
  assert.equal((await report(etag, 16_777_216)).status, 200);
  const parts = await (await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/parts`)).json() as { parts: Array<{ confirmed: boolean }> };
  assert.equal(parts.parts[0]?.confirmed, true);

  const replacement = await fetch(urls.parts[0]!.url, { method: 'PUT', body: Buffer.alloc(16_777_216, 0x6b) });
  const replacementEtag = replacement.headers.get('etag');
  assert.ok(replacementEtag && replacementEtag !== etag);
  assert.equal((await report(replacementEtag, 16_777_216)).status, 422);
  const reconciled = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/parts`);
  const reconciledBody = await reconciled.json() as { parts: Array<{ part_number: number; etag: string; confirmed: boolean }> };
  assert.equal(reconciled.status, 200);
  assert.deepEqual(reconciledBody.parts, [{ part_number: 1, etag: replacementEtag, size: 16_777_216, confirmed: true }]);
  assert.equal((await database('upload_parts').where({ session_id: sessionId, part_number: 1 }).first())?.etag, replacementEtag);
  assert.equal((await report(replacementEtag, 16_777_216)).status, 200);
  await database('upload_sessions').where({ id: sessionId }).update({ state: 'COMPLETING' });
  assert.equal((await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/part-urls`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ part_numbers: [1] }),
  })).status, 409);
  assert.equal((await report(replacementEtag, 16_777_216)).status, 409);
});

test('expired sessions cannot receive URLs, receipts or heartbeats', async () => {
  await startApp();
  const created = await createSession();
  const sessionId = created.body.session_id!;
  await database('upload_sessions').where({ id: sessionId }).update({
    created_at: database.raw("clock_timestamp() - interval '48 hours'"),
    expires_at: database.raw("clock_timestamp() - interval '1 second'"),
  });
  const urls = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/part-urls`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ part_numbers: [1] }),
  });
  const heartbeat = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/heartbeat`, { method: 'POST' });
  const receipt = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/parts/1`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ etag: '"late"', size: 1_024 }),
  });
  assert.equal(urls.status, 410);
  assert.equal(heartbeat.status, 410);
  assert.equal(receipt.status, 410);
});

test('insufficient or unreadable storage headroom fails closed before admission', async () => {
  await startApp(async () => { throw new Error('read-only storage volume is unavailable'); });
  const unavailable = await createSession();
  assert.equal(unavailable.response.status, 503);
  assert.equal((unavailable.body as { code?: string }).code, 'STORAGE_UNAVAILABLE');
  assert.equal(await database('upload_sessions').count('* as count').first().then((row) => Number(row?.count)), 0);
});

test('storage volume below the 10 GiB reserve also fails closed', async () => {
  await startApp(async () => 10 * 1024 ** 3 - 1);
  const unavailable = await createSession();
  assert.equal(unavailable.response.status, 503);
  assert.equal((unavailable.body as { code?: string }).code, 'STORAGE_UNAVAILABLE');
  assert.equal(await database('upload_sessions').count('* as count').first().then((row) => Number(row?.count)), 0);
});

test('oversized JSON bodies are mapped to RFC 9457 problems', async () => {
  await startApp();
  const response = await fetch(`${baseUrl}/api/v1/upload-sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    body: JSON.stringify({ payload: 'x'.repeat(20_000) }),
  });
  assert.equal(response.status, 413);
  assert.equal(response.headers.get('content-type')?.split(';')[0], 'application/problem+json');
});

async function responseSession(sessionId: string): Promise<{ expires_at: string; part_size: number }> {
  return await (await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}`)).json() as { expires_at: string; part_size: number };
}

test('completion verifies source bytes and atomically queues one zero-attempt job', async () => {
  await startApp();
  const bytes = Buffer.from('verified upload completion');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const created = await createSession(randomUUID(), createPayload('Completion test', bytes.length, digest));
  const sessionId = created.body.session_id!;
  await uploadBytes(sessionId, bytes);

  const first = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/complete`, { method: 'POST' });
  const repeated = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/complete`, { method: 'POST' });
  assert.equal(first.status, 200);
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json() as { state: string }).state, 'COMPLETED');

  const jobs = await database('jobs').where({ video_id: created.body.video_id }).select('id', 'attempt_count', 'state');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.state, 'QUEUED');
  assert.equal(Number(jobs[0]?.attempt_count), 0);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'job', holder_id: jobs[0]?.id }).count('* as count').first().then((row) => Number(row?.count)), 1);
  const slot = await database('execution_slots').where({ slot_number: 1 }).first();
  assert.equal(slot?.job_id, null);

  const status = await fetch(`${baseUrl}/api/v1/videos/${created.body.video_id}`);
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), {
    video_id: created.body.video_id,
    state: 'QUEUED',
    attempt_count: 0,
    max_attempts: 3,
    can_play: false,
    error: null,
  });
});

test('concurrent complete requests keep one durable job and return persisted state', async () => {
  await startApp();
  const bytes = Buffer.from('concurrent completion');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const created = await createSession(randomUUID(), createPayload('Concurrent completion', bytes.length, digest));
  const sessionId = created.body.session_id!;
  await uploadBytes(sessionId, bytes);

  const complete = () => fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/complete`, { method: 'POST' });
  const responses = await Promise.all([complete(), complete()]);
  assert.ok(responses.every((response) => response.status === 200 || response.status === 202));
  const settled = await complete();
  assert.equal(settled.status, 200);
  assert.equal((await settled.json() as { state: string }).state, 'COMPLETED');
  assert.equal(await database('jobs').where({ video_id: created.body.video_id }).count('* as count').first().then((row) => Number(row?.count)), 1);
});

test('a lost storage-completion response is reconciled by hashing the deterministic source', async () => {
  const uncertainStorage: UploadStorage = {
    ...storage,
    async completeMultipart(input) {
      await storage.completeMultipart(input);
      throw Object.assign(new Error('injected lost storage response after object assembly'), { code: 'ECONNRESET' });
    },
  };
  await startApp(undefined, undefined, uncertainStorage);
  const bytes = Buffer.from('storage response was lost');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const created = await createSession(randomUUID(), createPayload('Lost response', bytes.length, digest));
  const sessionId = created.body.session_id!;
  await uploadBytes(sessionId, bytes);

  const response = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/complete`, { method: 'POST' });
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { state: string }).state, 'COMPLETED');
  assert.equal(await database('jobs').where({ video_id: created.body.video_id }).count('* as count').first().then((row) => Number(row?.count)), 1);
});

test('a database finalize failure keeps COMPLETING intent and a later owner commits the existing source', async () => {
  const delegate = createUploadRepository(database);
  let failOnce = true;
  const repository = {
    ...delegate,
    async finalizeCompletion(sessionId: string, operationToken: string, source: { size: number; sha256: string }) {
      if (failOnce) {
        failOnce = false;
        throw Object.assign(new Error('injected database finalize failure'), { code: '08006' });
      }
      return delegate.finalizeCompletion(sessionId, operationToken, source);
    },
  };
  await startApp(undefined, repository);
  const bytes = Buffer.from('assembled before finalize failure');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const created = await createSession(randomUUID(), createPayload('Finalize failure', bytes.length, digest));
  const sessionId = created.body.session_id!;
  await uploadBytes(sessionId, bytes);

  const first = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/complete`, { method: 'POST' });
  assert.equal(first.status, 202);
  assert.equal((await database('upload_sessions').where({ id: sessionId }).first())?.state, 'COMPLETING');
  assert.equal(await database('jobs').where({ video_id: created.body.video_id }).count('* as count').first().then((row) => Number(row?.count)), 0);
  assert.equal((await storage.headSource({ bucket: storage.bucket, key: `sources/${sessionId}/source` })).contentLength, bytes.length);

  await database('upload_sessions').where({ id: sessionId }).update({ operation_lease_until: database.raw("clock_timestamp() - interval '1 second'") });
  const retry = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/complete`, { method: 'POST' });
  assert.equal(retry.status, 200);
  assert.equal((await retry.json() as { state: string }).state, 'COMPLETED');
  assert.equal(await database('jobs').where({ video_id: created.body.video_id }).count('* as count').first().then((row) => Number(row?.count)), 1);
});

test('missing parts return a live session to UPLOADING without changing its expiration', async () => {
  await startApp();
  const created = await createSession();
  const sessionId = created.body.session_id!;
  const before = await database('upload_sessions').where({ id: sessionId }).first();
  const response = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/complete`, { method: 'POST' });
  const after = await database('upload_sessions').where({ id: sessionId }).first();
  assert.equal(response.status, 409);
  assert.equal(after?.state, 'UPLOADING');
  assert.equal(new Date(after?.expires_at).getTime(), new Date(before?.expires_at).getTime());
  assert.equal(await database('jobs').where({ video_id: created.body.video_id }).count('* as count').first().then((row) => Number(row?.count)), 0);
});

test('a fully assembled source with the wrong SHA-256 fails terminally and releases only its reservation', async () => {
  await startApp();
  const bytes = Buffer.from('wrong identity');
  const created = await createSession(randomUUID(), createPayload('Wrong identity', bytes.length, 'd'.repeat(64)));
  const sessionId = created.body.session_id!;
  await uploadBytes(sessionId, bytes);
  const response = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/complete`, { method: 'POST' });
  assert.equal(response.status, 422);
  assert.equal((await response.json() as { code: string }).code, 'SOURCE_IDENTITY_MISMATCH');
  assert.equal((await database('upload_sessions').where({ id: sessionId }).first())?.state, 'FAILED');
  assert.equal((await database('videos').where({ id: created.body.video_id }).first())?.state, 'FAILED');
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: sessionId }).count('* as count').first().then((row) => Number(row?.count)), 0);
  assert.equal(await database('jobs').where({ video_id: created.body.video_id }).count('* as count').first().then((row) => Number(row?.count)), 0);
});

test('expired uploads cannot begin completion', async () => {
  await startApp();
  const created = await createSession();
  const sessionId = created.body.session_id!;
  await database('upload_sessions').where({ id: sessionId }).update({
    created_at: database.raw("clock_timestamp() - interval '2 seconds'"),
    expires_at: database.raw("clock_timestamp() - interval '1 second'"),
  });
  const response = await fetch(`${baseUrl}/api/v1/upload-sessions/${sessionId}/complete`, { method: 'POST' });
  assert.equal(response.status, 410);
  assert.equal((await database('upload_sessions').where({ id: sessionId }).first())?.state, 'UPLOADING');
});
