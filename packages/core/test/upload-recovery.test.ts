import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUploadRecoveryService } from '../src/uploads/recovery.js';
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

test('recovery rejects batches larger than the waiting reservation limit', async () => {
  const service = createUploadRecoveryService({
    repository: {} as UploadRecoveryDependencies['repository'],
    storage: {} as UploadRecoveryDependencies['storage'],
  });
  await assert.rejects(service.reconcileBatch({ signal: new AbortController().signal, batchSize: 6 }), TypeError);
});
