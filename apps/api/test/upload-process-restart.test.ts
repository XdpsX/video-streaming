import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, afterEach, before, test } from 'node:test';
import {
  attachStorageUpload,
  claimUploadInitialization,
  createUploadAdmission,
  migrateLatest,
  finalizeUploadExpiration,
  type Database,
} from '@video-streaming/db';
import { createStorage, loadStorageConfig, type UploadStorage } from '@video-streaming/storage';
import { createIsolatedDatabase } from '../../../packages/db/test/isolated-database.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const workerEntry = resolve(repoRoot, 'apps/worker/src/main.ts');
let database: Database;
let schemaName: string;
let dispose: (() => Promise<void>) | undefined;
let storage: UploadStorage;
const createdKeys = new Set<string>();
const children = new Set<ChildProcess>();

before(async () => {
  const isolated = await createIsolatedDatabase();
  database = isolated.database;
  schemaName = isolated.schemaName;
  dispose = isolated.dispose;
  await migrateLatest(database);
  storage = createStorage(loadStorageConfig());
  await storage.ensureBucket();
});

afterEach(async () => {
  for (const child of children) await stopWorker(child, 'SIGTERM');
  children.clear();
  const cleanupFailures: string[] = [];
  for (const key of createdKeys) {
    let uploads: Awaited<ReturnType<UploadStorage['listMultipartUploadsForKey']>>;
    try {
      uploads = await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key });
    } catch (error) {
      cleanupFailures.push(`Could not list test multipart uploads for key ${key}: ${String(error)}`);
      continue;
    }
    for (const upload of uploads) {
      await storage.abortMultipart({ bucket: storage.bucket, key, uploadId: upload.uploadId }).catch((error: unknown) => {
        cleanupFailures.push(`Could not abort test upload ${upload.uploadId} for key ${key}: ${String(error)}`);
      });
    }
    await storage.deleteSource({ bucket: storage.bucket, key }).catch((error: unknown) => {
      cleanupFailures.push(`Could not delete test source at key ${key}: ${String(error)}`);
    });
  }
  if (cleanupFailures.length) throw new Error(cleanupFailures.join('\n'));
  createdKeys.clear();
  await database('capacity_tokens').update({ holder_type: null, holder_id: null, reserved_at: null });
  await database('idempotency_records').delete();
  await database('jobs').delete();
  await database('upload_parts').delete();
  await database('upload_sessions').delete();
  await database('videos').delete();
});

after(async () => {
  storage.destroy();
  await dispose?.();
});

function databaseUrlForSchema(): string {
  const value = process.env.DB_HOST_URL ?? process.env.DATABASE_URL;
  assert.ok(value, 'Set DB_HOST_URL or DATABASE_URL for local PostgreSQL tests.');
  const url = new URL(value);
  url.searchParams.set('options', `-c search_path=${schemaName}`);
  return url.toString();
}

async function startWorker(storageEndpoint?: string): Promise<ChildProcess> {
  const worker = spawn(process.execPath, ['--import', 'tsx', workerEntry], {
    cwd: repoRoot,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrlForSchema(),
      ...(storageEndpoint ? { S3_INTERNAL_ENDPOINT: storageEndpoint } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(worker);
  let output = '';
  worker.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  worker.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  await new Promise<void>((resolveStart, rejectStart) => {
    const timer = setTimeout(() => rejectStart(new Error(`Worker did not start: ${output}`)), 10_000);
    worker.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('upload recovery worker started')) {
        clearTimeout(timer);
        resolveStart();
      }
    });
    worker.once('error', (error) => {
      clearTimeout(timer);
      rejectStart(error);
    });
    worker.once('exit', (code, signal) => {
      clearTimeout(timer);
      rejectStart(new Error(`Worker exited before startup (code=${code}, signal=${signal}): ${output}`));
    });
  });
  return worker;
}

async function stopWorker(worker: ChildProcess, signal: NodeJS.Signals): Promise<void> {
  if (worker.exitCode !== null || worker.signalCode !== null) return;
  worker.kill(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      once(worker, 'exit').then(() => undefined),
      new Promise<void>((_resolveStop, rejectStop) => {
        timer = setTimeout(() => rejectStop(new Error(`Worker did not stop after ${signal}.`)), 5_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function waitForSessionState(sessionId: string, state: string, worker?: ChildProcess): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (worker && (worker.exitCode !== null || worker.signalCode !== null)) {
      throw new Error(`Worker exited before session ${sessionId} reached ${state}.`);
    }
    const session = await database('upload_sessions').where({ id: sessionId }).first();
    if (session?.state === state) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`Session ${sessionId} did not reach ${state} before timeout.`);
}

function admissionInput(key: string, bytes: Buffer): Parameters<typeof createUploadAdmission>[1] {
  return {
    idempotencyKey: key,
    title: 'Worker restart fixture',
    filename: 'fixture.mp4',
    declaredSize: bytes.length,
    identityAlgorithm: 'sha256',
    identityDigest: createHash('sha256').update(bytes).digest('hex'),
  };
}

async function createCompletingSession() {
  const bytes = Buffer.from('source assembled before the worker process starts');
  const admitted = await createUploadAdmission(database, admissionInput(`restart-complete-${randomUUID()}`, bytes));
  const key = `sources/${admitted.sessionId}/source`;
  createdKeys.add(key);
  const claim = await claimUploadInitialization(database, admitted.sessionId);
  assert.ok(claim);
  const upload = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });
  const url = await storage.signPart({ bucket: storage.bucket, key, uploadId: upload.uploadId, partNumber: 1, expiresInSeconds: 60 });
  const put = await fetch(url, { method: 'PUT', body: bytes });
  assert.equal(put.status, 200);
  const etag = put.headers.get('etag');
  assert.ok(etag);
  assert.equal(await attachStorageUpload(database, admitted.sessionId, claim.operationToken, upload.uploadId), true);
  await storage.completeMultipart({ bucket: storage.bucket, key, uploadId: upload.uploadId, parts: [{ partNumber: 1, etag }] });
  await database('upload_sessions').where({ id: admitted.sessionId }).update({ state: 'COMPLETING' });
  return admitted;
}

async function createAbortGate(): Promise<{ server: Server; endpoint: string; abortStarted: Promise<void> }> {
  const target = new URL(loadStorageConfig().internalEndpoint);
  let notifyAbort!: () => void;
  const abortStarted = new Promise<void>((resolveAbort) => { notifyAbort = resolveAbort; });
  const server = createServer((incoming, outgoing) => {
    const requestUrl = new URL(incoming.url ?? '/', `http://${incoming.headers.host}`);
    if (incoming.method === 'DELETE' && requestUrl.searchParams.has('uploadId')) {
      incoming.resume();
      notifyAbort();
      return;
    }

    const upstream = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: incoming.url,
      method: incoming.method,
      headers: incoming.headers,
    }, (response) => {
      outgoing.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(outgoing);
    });
    upstream.on('error', () => {
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    });
    incoming.pipe(upstream);
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return { server, endpoint: `http://127.0.0.1:${address.port}`, abortStarted };
}

test('a worker process recovers creation and completion without an API or browser process', async () => {
  const creating = await createUploadAdmission(database, admissionInput(`restart-create-${randomUUID()}`, Buffer.from('creating')));
  createdKeys.add(`sources/${creating.sessionId}/source`);
  const completing = await createCompletingSession();

  const worker = await startWorker();
  await waitForSessionState(creating.sessionId, 'UPLOADING', worker);
  await waitForSessionState(completing.sessionId, 'COMPLETED', worker);
  await stopWorker(worker, 'SIGTERM');

  const video = await database('videos').where({ id: completing.videoId }).first();
  const jobs = await database('jobs').where({ video_id: completing.videoId });
  assert.equal(video?.state, 'QUEUED');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.state, 'QUEUED');
  assert.equal(Number(jobs[0]?.attempt_count), 0);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'job', holder_id: jobs[0]?.id }).count('* as count').first().then((row) => Number(row?.count)), 1);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: completing.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 0);
  assert.equal(await database('execution_slots').where({ slot_number: 1 }).first().then((row) => row?.job_id), null);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: creating.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 1);
});

test('a replacement worker resumes expiration after the previous process dies in storage I/O', async () => {
  const admitted = await createUploadAdmission(database, admissionInput(`restart-expire-${randomUUID()}`, Buffer.from('expired upload')));
  const key = `sources/${admitted.sessionId}/source`;
  createdKeys.add(key);
  const claim = await claimUploadInitialization(database, admitted.sessionId);
  assert.ok(claim);
  const upload = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });
  assert.equal(await attachStorageUpload(database, admitted.sessionId, claim.operationToken, upload.uploadId), true);
  await database('upload_sessions').where({ id: admitted.sessionId }).update({
    created_at: database.raw("clock_timestamp() - interval '25 hours'"),
    expires_at: database.raw("clock_timestamp() - interval '1 minute'"),
  });

  const gate = await createAbortGate();
  let staleToken: string | undefined;
  try {
    const worker = await startWorker(gate.endpoint);
    await gate.abortStarted;
    const owned = await database('upload_sessions').where({ id: admitted.sessionId }).first();
    assert.equal(owned?.state, 'EXPIRING');
    assert.ok(owned?.operation_token);
    staleToken = owned.operation_token;
    await stopWorker(worker, 'SIGKILL');

    // The worker is confirmed dead before the test makes its persisted lease eligible for takeover.
    await database('upload_sessions').where({ id: admitted.sessionId }).update({
      operation_lease_until: database.raw("clock_timestamp() - interval '1 second'"),
    });
    assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: admitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 1);
  } finally {
    await new Promise<void>((resolveClose, rejectClose) => gate.server.close((error) => error ? rejectClose(error) : resolveClose()));
  }

  const replacement = await startWorker();
  await waitForSessionState(admitted.sessionId, 'EXPIRED', replacement);
  await stopWorker(replacement, 'SIGTERM');
  assert.ok(staleToken);
  assert.equal((await database('videos').where({ id: admitted.videoId }).first())?.state, 'EXPIRED');
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: admitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 0);
  assert.equal(await finalizeUploadExpiration(database, admitted.sessionId, staleToken!), false);
  assert.deepEqual(await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key }), []);
});
