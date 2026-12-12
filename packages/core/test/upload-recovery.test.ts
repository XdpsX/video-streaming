import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createUploadRecoveryService } from '../src/uploads/recovery.js';
import { initializeUploadSession } from '../src/uploads/initialization.js';
import { expireUploadSession } from '../src/uploads/expiration.js';
import type { UploadRecoveryDependencies } from '../src/uploads/contracts.js';

test('recovery reuses initialization and completion owners from a finite candidate batch', async () => {
  const attached: string[] = [];
  const repository = {
    async listRecoveryCandidates(limit: number) {
      assert.equal(limit, 5);
      return [
        { sessionId: 'creating-session', state: 'CREATING' as const },
        { sessionId: 'completing-session', state: 'COMPLETING' as const },
      ];
    },
    async claimInitialization(sessionId: string) {
      assert.equal(sessionId, 'creating-session');
      return { sessionId, operationToken: 'initialization-owner', sourceKey: 'sources/creating-session/source', storageUploadId: null };
    },
    async attachStorageUpload(sessionId: string, token: string, uploadId: string) {
      attached.push(`${sessionId}:${token}:${uploadId}`);
      return true;
    },
    async releaseInitialization() { return true; },
    async renewInitialization() { return { storageUploadId: null }; },
    async getSessionRecord() { return null; },
    async claimCompletion(sessionId: string) {
      assert.equal(sessionId, 'completing-session');
      return null;
    },
  } as unknown as UploadRecoveryDependencies['repository'];
  const storage = {
    bucket: 'test-bucket',
    async ensureBucket() {},
    async listMultipartUploadsForKey() { return []; },
    async createMultipart() { return { uploadId: 'new-upload' }; },
  } as unknown as UploadRecoveryDependencies['storage'];

  await createUploadRecoveryService({ repository, storage }).reconcileBatch({ signal: new AbortController().signal });
  assert.deepEqual(attached, ['creating-session:initialization-owner:new-upload']);
});

test('one failed session does not prevent later candidates and remains observable', async () => {
  const recovered: string[] = [];
  const repository = {
    async listRecoveryCandidates() {
      return [
        { sessionId: 'broken-session', state: 'CREATING' as const },
        { sessionId: 'later-session', state: 'COMPLETING' as const },
      ];
    },
    async claimInitialization(sessionId: string) {
      return { sessionId, operationToken: 'owner', sourceKey: `sources/${sessionId}/source`, storageUploadId: null };
    },
    async releaseInitialization() { return true; },
    async claimCompletion(sessionId: string) { recovered.push(sessionId); return null; },
  } as unknown as UploadRecoveryDependencies['repository'];
  const storage = {
    bucket: 'test-bucket',
    async ensureBucket() {},
    async listMultipartUploadsForKey() { return []; },
    async createMultipart() { throw new Error('injected storage failure'); },
  } as unknown as UploadRecoveryDependencies['storage'];

  await assert.rejects(
    createUploadRecoveryService({ repository, storage }).reconcileBatch({ signal: new AbortController().signal }),
    (error: unknown) => error instanceof AggregateError && error.errors.length === 1 &&
      (error.errors[0] as Error).cause instanceof Error,
  );
  assert.deepEqual(recovered, ['later-session']);
});

test('shutdown cancels storage initialization and releases only its operation lease', async () => {
  const controller = new AbortController();
  let storageStarted!: () => void;
  const started = new Promise<void>((resolve) => { storageStarted = resolve; });
  let releaseCount = 0;
  let attachCount = 0;
  const repository = {
    async listRecoveryCandidates() { return [{ sessionId: 'cancel-session', state: 'CREATING' as const }]; },
    async claimInitialization() {
      return { sessionId: 'cancel-session', operationToken: 'cancel-owner', sourceKey: 'sources/cancel-session/source', storageUploadId: null };
    },
    async releaseInitialization(_sessionId: string, token: string) { assert.equal(token, 'cancel-owner'); releaseCount += 1; return true; },
    async renewInitialization() { return { storageUploadId: null }; },
    async attachStorageUpload() { attachCount += 1; return true; },
  } as unknown as UploadRecoveryDependencies['repository'];
  const storage = {
    bucket: 'test-bucket',
    async ensureBucket() {},
    async listMultipartUploadsForKey() { return []; },
    async createMultipart({ signal }: { signal?: AbortSignal }) {
      storageStarted();
      return await new Promise<never>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  } as unknown as UploadRecoveryDependencies['storage'];
  const recovery = createUploadRecoveryService({ repository, storage });
  const pending = recovery.reconcileBatch({ signal: controller.signal });
  await started;
  const shutdownReason = new Error('worker shutdown');
  controller.abort(shutdownReason);
  await assert.rejects(pending, (error: unknown) => error === shutdownReason);
  assert.equal(releaseCount, 1);
  assert.equal(attachCount, 0);
});

test('initializer does not create a multipart upload after losing ownership during listing', async () => {
  let createCalls = 0;
  const repository = {
    async claimInitialization(sessionId: string) {
      return { sessionId, operationToken: 'stale-owner', sourceKey: 'sources/stale/source', storageUploadId: null };
    },
    async renewInitialization() { return null; },
    async getSessionRecord() { return { state: 'EXPIRED' }; },
  } as unknown as UploadRecoveryDependencies['repository'];
  const storage = {
    bucket: 'test-bucket',
    async ensureBucket() {},
    async listMultipartUploadsForKey() { return []; },
    async createMultipart() { createCalls += 1; return { uploadId: 'late-upload' }; },
  } as unknown as UploadRecoveryDependencies['storage'];

  const result = await initializeUploadSession(repository, storage, 'expired-session');

  assert.equal(result?.state, 'EXPIRED');
  assert.equal(createCalls, 0);
});

test('terminal cleanup revokes late multipart artifacts without finalizing expiration again', async () => {
  const aborted: string[] = [];
  let finalized = 0;
  const repository = {
    async claimExpiration() {
      return {
        sessionId: 'expired-session', videoId: 'expired-video', operationToken: 'cleanup-owner',
        sourceKey: 'sources/expired/source', storageUploadId: 'initializer-b-upload', expirationPhase: 'ABORTING_UPLOADS' as const,
        uploadRightsUntil: null, expiresAt: new Date(0), terminalCleanup: true,
      };
    },
    async renewExpiration() { return true; },
    async advanceExpirationPhase() { return true; },
    async releaseExpirationLease() { return true; },
    async finalizeExpiration() { finalized += 1; return true; },
  } as unknown as UploadRecoveryDependencies['repository'];
  const storage = {
    bucket: 'test-bucket',
    async listMultipartUploadsForKey() { return [{ uploadId: 'late-upload', initiatedAt: undefined }]; },
    async abortMultipart({ uploadId }: { uploadId: string }) { aborted.push(uploadId); },
  } as unknown as UploadRecoveryDependencies['storage'];

  await expireUploadSession(repository, storage, 'expired-session');

  assert.deepEqual(aborted, ['late-upload', 'initializer-b-upload']);
  assert.equal(finalized, 0);
});

test('recovery rejects batches larger than the waiting reservation limit', async () => {
  const service = createUploadRecoveryService({
    repository: {} as UploadRecoveryDependencies['repository'],
    storage: {} as UploadRecoveryDependencies['storage'],
  });
  await assert.rejects(service.reconcileBatch({ signal: new AbortController().signal, batchSize: 6 }), TypeError);
});

test('recovery finalizes an assembled COMPLETING source and rejects stale finalization without duplicating work', async () => {
  const bytes = Buffer.from('recovered assembled bytes');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const finalized: Array<{ sessionId: string; token: string; size: number; sha256: string }> = [];
  let completeCalled = 0;

  const repository = {
    async listRecoveryCandidates() {
      return [
        { sessionId: 'assembled-session', state: 'COMPLETING' as const },
        { sessionId: 'stale-session', state: 'COMPLETING' as const },
      ];
    },
    async claimCompletion(sessionId: string) {
      return {
        sessionId,
        videoId: `video-${sessionId}`,
        operationToken: `owner-${sessionId}`,
        sourceKey: `sources/${sessionId}/source`,
        storageUploadId: `upload-${sessionId}`,
        declaredSize: bytes.length,
        partSize: 16_777_216,
        partCount: 1,
        identityDigest: digest,
      };
    },
    async renewCompletion() { return true; },
    async finalizeCompletion(sessionId: string, token: string, source: { size: number; sha256: string }) {
      finalized.push({ sessionId, token, size: source.size, sha256: source.sha256 });
      return sessionId === 'assembled-session';
    },
  } as unknown as UploadRecoveryDependencies['repository'];

  const storage = {
    bucket: 'test-bucket',
    async headSource() { return { contentLength: bytes.length, metadata: {} }; },
    async readSource() { return Readable.from([bytes]); },
    async completeMultipart() { completeCalled += 1; },
  } as unknown as UploadRecoveryDependencies['storage'];

  await createUploadRecoveryService({ repository, storage }).reconcileBatch({ signal: new AbortController().signal });
  assert.equal(completeCalled, 0);
  assert.deepEqual(finalized, [
    { sessionId: 'assembled-session', token: 'owner-assembled-session', size: bytes.length, sha256: digest },
    { sessionId: 'stale-session', token: 'owner-stale-session', size: bytes.length, sha256: digest },
  ]);
});

test('shutdown cancels COMPLETING source streaming without finalizing or failing the upload', async () => {
  const controller = new AbortController();
  let streamStarted!: () => void;
  const started = new Promise<void>((resolve) => { streamStarted = resolve; });
  let sourceStream: Readable | undefined;
  let finalized = 0;
  let failed = 0;

  const repository = {
    async listRecoveryCandidates() { return [{ sessionId: 'stream-cancel-session', state: 'COMPLETING' as const }]; },
    async claimCompletion() {
      return {
        sessionId: 'stream-cancel-session',
        videoId: 'video-stream-cancel',
        operationToken: 'stream-owner',
        sourceKey: 'sources/stream-cancel-session/source',
        storageUploadId: 'upload-stream-cancel',
        declaredSize: 64,
        partSize: 16_777_216,
        partCount: 1,
        identityDigest: 'f'.repeat(64),
      };
    },
    async renewCompletion() { return true; },
    async finalizeCompletion() { finalized += 1; return true; },
    async failCompletion() { failed += 1; return true; },
  } as unknown as UploadRecoveryDependencies['repository'];

  const storage = {
    bucket: 'test-bucket',
    async headSource() { return { contentLength: 64, metadata: {} }; },
    async readSource() {
      sourceStream = new Readable({ read() {} });
      streamStarted();
      return sourceStream;
    },
  } as unknown as UploadRecoveryDependencies['storage'];

  const pending = createUploadRecoveryService({ repository, storage }).reconcileBatch({ signal: controller.signal });
  await started;
  const shutdownReason = new Error('worker shutdown during stream');
  controller.abort(shutdownReason);
  await assert.rejects(pending, (error: unknown) => error === shutdownReason);
  assert.equal(sourceStream?.destroyed, true);
  assert.equal(finalized, 0);
  assert.equal(failed, 0);
});

test('expiration aborts all uploads for the deterministic key, resumes from persisted phase after failure, and guards lease loss', async () => {
  const aborted: string[] = [];
  const phases: string[] = [];
  let currentPhase: 'ABORTING_UPLOADS' | 'UPLOADS_REVOKED' | 'SOURCE_CLEANED' = 'ABORTING_UPLOADS';
  let abortFailureOnce = true;
  let finalized = 0;

  const repository = {
    async listRecoveryCandidates() {
      return [{ sessionId: 'exp-session', state: 'EXPIRING' as const, kind: 'EXPIRE' as const }];
    },
    async claimExpiration() {
      return {
        sessionId: 'exp-session',
        videoId: 'exp-video',
        operationToken: `owner-${currentPhase}`,
        sourceKey: 'sources/exp-session/source',
        storageUploadId: 'known-upload',
        expirationPhase: currentPhase,
        uploadRightsUntil: null,
        expiresAt: new Date('2026-12-01T00:00:00.000Z'),
      };
    },
    async renewExpiration() { return true; },
    async advanceExpirationPhase(_sessionId: string, _token: string, phase: 'ABORTING_UPLOADS' | 'UPLOADS_REVOKED' | 'SOURCE_CLEANED') {
      currentPhase = phase;
      phases.push(phase);
      return true;
    },
    async confirmExpirationSourceDeletable() { return true; },
    async releaseExpirationLease() { return true; },
    async finalizeExpiration() { finalized += 1; return true; },
  } as unknown as UploadRecoveryDependencies['repository'];

  let objectExists = true;
  let activeUploads = [{ uploadId: 'orphan-upload', initiatedAt: new Date(1) }, { uploadId: 'known-upload', initiatedAt: new Date(2) }];
  const storage = {
    bucket: 'test-bucket',
    async listMultipartUploadsForKey() { return activeUploads; },
    async abortMultipart({ uploadId }: { uploadId: string }) {
      aborted.push(uploadId);
      activeUploads = activeUploads.filter((item) => item.uploadId !== uploadId);
      if (uploadId === 'known-upload' && abortFailureOnce) {
        abortFailureOnce = false;
        throw new Error('injected abort outage');
      }
    },
    async headSource() {
      if (!objectExists) throw { name: 'NotFound' };
      return { contentLength: 100, metadata: {} };
    },
    async deleteSource() { objectExists = false; },
  } as unknown as UploadRecoveryDependencies['storage'];

  const service = createUploadRecoveryService({ repository, storage });
  await assert.rejects(service.reconcileBatch({ signal: new AbortController().signal }), AggregateError);
  assert.equal(currentPhase, 'ABORTING_UPLOADS');
  assert.equal(finalized, 0);

  await service.reconcileBatch({ signal: new AbortController().signal });
  assert.deepEqual(aborted, ['orphan-upload', 'known-upload', 'known-upload']);
  assert.deepEqual(phases, ['UPLOADS_REVOKED', 'SOURCE_CLEANED']);
  assert.equal(finalized, 1);
});

test('expiration stops without deleting or finalizing when ownership renewal fails', async () => {
  let deleted = 0;
  let finalized = 0;
  const repository = {
    async listRecoveryCandidates() {
      return [{ sessionId: 'lost-exp', state: 'EXPIRING' as const, kind: 'EXPIRE' as const }];
    },
    async claimExpiration() {
      return {
        sessionId: 'lost-exp',
        videoId: 'lost-video',
        operationToken: 'stale-token',
        sourceKey: 'sources/lost-exp/source',
        storageUploadId: null,
        expirationPhase: 'UPLOADS_REVOKED' as const,
        uploadRightsUntil: null,
        expiresAt: new Date('2026-12-01T00:00:00.000Z'),
      };
    },
    async renewExpiration() { return false; },
    async releaseExpirationLease() { return false; },
    async confirmExpirationSourceDeletable() { return false; },
    async finalizeExpiration() { finalized += 1; return true; },
  } as unknown as UploadRecoveryDependencies['repository'];

  const storage = {
    bucket: 'test-bucket',
    async headSource() { return { contentLength: 42, metadata: {} }; },
    async deleteSource() { deleted += 1; },
  } as unknown as UploadRecoveryDependencies['storage'];

  await createUploadRecoveryService({ repository, storage }).reconcileBatch({ signal: new AbortController().signal });
  assert.equal(deleted, 0);
  assert.equal(finalized, 0);
});
