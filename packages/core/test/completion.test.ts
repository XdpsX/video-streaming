import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createUploadCompletionService, hashUploadSource } from '../src/uploads/completion.js';
import { UploadDomainError } from '../src/uploads/errors.js';
import type { CompletionClaim, UploadCompletionDependencies, UploadSessionRecord } from '../src/uploads/contracts.js';

test('hashes an assembled source incrementally and returns its exact byte count', async () => {
  const bytes = Buffer.from('multipart source bytes');
  const result = await hashUploadSource(Readable.from([bytes.subarray(0, 4), bytes.subarray(4)]), new AbortController().signal, bytes.length);
  assert.deepEqual(result, { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
});

test('stops streaming as soon as the assembled source exceeds its declared size', async () => {
  const source = Readable.from([Buffer.alloc(4), Buffer.alloc(4)]);
  await assert.rejects(
    hashUploadSource(source, new AbortController().signal, 7),
    (error: unknown) => error instanceof UploadDomainError && error.code === 'SOURCE_IDENTITY_MISMATCH',
  );
});

test('preserves a timeout reason when cancellation interrupts source body consumption', async () => {
  const controller = new AbortController();
  const source = new Readable({ read() {} });
  const timeout = Object.assign(new Error('source body timed out'), { name: 'TimeoutError' });
  const hashing = hashUploadSource(source, controller.signal, 32);
  await new Promise<void>((resolve) => setImmediate(resolve));
  controller.abort(timeout);
  await assert.rejects(hashing, (error: unknown) => error === timeout);
  assert.equal(source.destroyed, true);
});

test('keeps completion pending when lease loss interrupts source body consumption', async () => {
  const record: UploadSessionRecord = {
    sessionId: 'session-lease-loss', videoId: 'video-lease-loss', title: 'Fixture', state: 'UPLOADING',
    sourceKey: 'sources/session-lease-loss/source', storageUploadId: 'upload-lease-loss', filename: 'fixture.mp4',
    declaredSize: 32, partSize: 16_777_216, identityAlgorithm: 'sha256', identityDigest: 'e'.repeat(64),
    expiresAt: new Date('2026-12-05T00:00:00.000Z'), partCount: 1,
  };
  const claim: CompletionClaim = {
    sessionId: record.sessionId, videoId: record.videoId, operationToken: 'owner-lease-loss', sourceKey: record.sourceKey,
    storageUploadId: record.storageUploadId!, declaredSize: record.declaredSize, partSize: record.partSize,
    partCount: record.partCount, identityDigest: record.identityDigest,
  };
  let renewals = 0;
  let finalizations = 0;
  let failures = 0;
  let source: Readable | undefined;
  const repository = {
    async beginCompletion() { record.state = 'COMPLETING'; },
    async claimCompletion() { return claim; },
    async renewCompletion() { renewals += 1; return false; },
    async reconcileCompletionParts() { return true; },
    async resumeUploadAfterMissingParts() { return false; },
    async failCompletion() { failures += 1; return true; },
    async finalizeCompletion() { finalizations += 1; return true; },
    async getSessionRecord() { return record; },
  } as unknown as UploadCompletionDependencies['repository'];
  const storage = {
    bucket: 'test-bucket',
    async headSource() { return { contentLength: record.declaredSize, metadata: {} }; },
    async readSource() {
      source = new Readable({ read() {} });
      return source;
    },
  } as unknown as UploadCompletionDependencies['storage'];

  const originalSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((callback: Parameters<typeof setInterval>[0], delay?: number, ...args: unknown[]) =>
    originalSetInterval(callback, delay === 20_000 ? 5 : delay, ...args)) as typeof setInterval;
  try {
    const result = await createUploadCompletionService({ repository, storage }).complete(record.sessionId);
    assert.equal(result.state, 'COMPLETING');
  } finally {
    globalThis.setInterval = originalSetInterval;
  }
  assert.ok(renewals >= 1);
  assert.equal(source?.destroyed, true);
  assert.equal(finalizations, 0);
  assert.equal(failures, 0);
});

test('assembles current parts, verifies the deterministic source and finalizes with streamed evidence', async () => {
  const bytes = Buffer.from('assembled source');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const record: UploadSessionRecord = {
    sessionId: 'session-1', videoId: 'video-1', title: 'Fixture', state: 'UPLOADING',
    sourceKey: 'sources/session-1/source', storageUploadId: 'upload-1', filename: 'fixture.mp4',
    declaredSize: bytes.length, partSize: 16_777_216, identityAlgorithm: 'sha256', identityDigest: digest,
    expiresAt: new Date('2026-12-05T00:00:00.000Z'), partCount: 1,
  };
  const claim: CompletionClaim = {
    sessionId: record.sessionId, videoId: record.videoId, operationToken: 'owner-1', sourceKey: record.sourceKey,
    storageUploadId: record.storageUploadId!, declaredSize: record.declaredSize, partSize: record.partSize,
    partCount: record.partCount, identityDigest: record.identityDigest,
  };
  let completed = false;
  let finalized: { size: number; sha256: string } | undefined;
  const repository = {
    async beginCompletion() { record.state = 'COMPLETING'; },
    async claimCompletion() { return claim; },
    async renewCompletion() { return true; },
    async reconcileCompletionParts() { return true; },
    async resumeUploadAfterMissingParts() { return false; },
    async failCompletion() { return false; },
    async finalizeCompletion(_sessionId: string, _token: string, source: { size: number; sha256: string }) {
      finalized = source;
      record.state = 'COMPLETED';
      return true;
    },
    async getSessionRecord() { return record; },
  } as unknown as UploadCompletionDependencies['repository'];
  const storage = {
    bucket: 'test-bucket',
    async headSource() {
      if (!completed) throw { name: 'NotFound' };
      return { contentLength: bytes.length, metadata: {} };
    },
    async listParts() { return [{ partNumber: 1, etag: 'part-etag', size: bytes.length }]; },
    async completeMultipart() { completed = true; },
    async readSource() { return Readable.from([bytes.subarray(0, 5), bytes.subarray(5)]); },
  } as unknown as UploadCompletionDependencies['storage'];

  const result = await createUploadCompletionService({ repository, storage }).complete(record.sessionId);
  assert.equal(result.state, 'COMPLETED');
  assert.deepEqual(finalized, { size: bytes.length, sha256: digest });
});

test('returns a missing-part error only after the repository safely restores UPLOADING', async () => {
  const record: UploadSessionRecord = {
    sessionId: 'session-2', videoId: 'video-2', title: 'Fixture', state: 'UPLOADING',
    sourceKey: 'sources/session-2/source', storageUploadId: 'upload-2', filename: 'fixture.mp4',
    declaredSize: 1_024, partSize: 16_777_216, identityAlgorithm: 'sha256', identityDigest: 'b'.repeat(64),
    expiresAt: new Date('2026-12-05T00:00:00.000Z'), partCount: 1,
  };
  const claim: CompletionClaim = {
    sessionId: record.sessionId, videoId: record.videoId, operationToken: 'owner-2', sourceKey: record.sourceKey,
    storageUploadId: record.storageUploadId!, declaredSize: record.declaredSize, partSize: record.partSize,
    partCount: record.partCount, identityDigest: record.identityDigest,
  };
  let finalized = false;
  const repository = {
    async beginCompletion() { record.state = 'COMPLETING'; },
    async claimCompletion() { return claim; },
    async renewCompletion() { return true; },
    async reconcileCompletionParts() { throw new Error('missing parts must not be persisted as receipts'); },
    async resumeUploadAfterMissingParts() { record.state = 'UPLOADING'; return true; },
    async failCompletion() { return false; },
    async finalizeCompletion() { finalized = true; return true; },
    async getSessionRecord() { return record; },
  } as unknown as UploadCompletionDependencies['repository'];
  const storage = {
    bucket: 'test-bucket',
    async headSource() { throw { name: 'NotFound' }; },
    async listParts() { return []; },
    async completeMultipart() { throw new Error('must not assemble an incomplete upload'); },
    async readSource() { throw new Error('must not read a missing source'); },
  } as unknown as UploadCompletionDependencies['storage'];

  await assert.rejects(createUploadCompletionService({ repository, storage }).complete(record.sessionId),
    (error: unknown) => error instanceof UploadDomainError && error.code === 'PARTS_INCOMPLETE');
  assert.equal(record.state, 'UPLOADING');
  assert.equal(finalized, false);
});

function completionWithHeadFailure(error: Error) {
  const record: UploadSessionRecord = {
    sessionId: 'session-3', videoId: 'video-3', title: 'Fixture', state: 'UPLOADING',
    sourceKey: 'sources/session-3/source', storageUploadId: 'upload-3', filename: 'fixture.mp4',
    declaredSize: 1_024, partSize: 16_777_216, identityAlgorithm: 'sha256', identityDigest: 'c'.repeat(64),
    expiresAt: new Date('2026-12-05T00:00:00.000Z'), partCount: 1,
  };
  const claim: CompletionClaim = {
    sessionId: record.sessionId, videoId: record.videoId, operationToken: 'owner-3', sourceKey: record.sourceKey,
    storageUploadId: record.storageUploadId!, declaredSize: record.declaredSize, partSize: record.partSize,
    partCount: record.partCount, identityDigest: record.identityDigest,
  };
  let failureWrites = 0;
  const repository = {
    async beginCompletion() { record.state = 'COMPLETING'; },
    async claimCompletion() { return claim; },
    async renewCompletion() { return true; },
    async reconcileCompletionParts() { return true; },
    async resumeUploadAfterMissingParts() { return false; },
    async failCompletion() { failureWrites += 1; return true; },
    async finalizeCompletion() { throw new Error('must not finalize without a source'); },
    async getSessionRecord() { return record; },
  } as unknown as UploadCompletionDependencies['repository'];
  const storage = {
    bucket: 'test-bucket',
    async headSource() { throw error; },
    async listParts() { throw new Error('must not list parts after unexpected HEAD failure'); },
    async completeMultipart() { throw new Error('must not complete after unexpected HEAD failure'); },
    async readSource() { throw new Error('must not read after unexpected HEAD failure'); },
  } as unknown as UploadCompletionDependencies['storage'];
  return { dependencies: { repository, storage }, record, getFailureWrites: () => failureWrites };
}

test('surfaces unexpected storage adapter failures and keeps the durable completion intent', async () => {
  const injected = new TypeError('injected unexpected adapter bug');
  const fixture = completionWithHeadFailure(injected);
  await assert.rejects(createUploadCompletionService(fixture.dependencies).complete(fixture.record.sessionId), (error: unknown) => error === injected);
  assert.equal(fixture.record.state, 'COMPLETING');
  assert.equal(fixture.getFailureWrites(), 0);
});

test('keeps a transient storage timeout pending without clearing completion intent', async () => {
  const timeout = Object.assign(new Error('injected storage timeout'), { name: 'TimeoutError' });
  const fixture = completionWithHeadFailure(timeout);
  const result = await createUploadCompletionService(fixture.dependencies).complete(fixture.record.sessionId);
  assert.equal(result.state, 'COMPLETING');
  assert.equal(fixture.record.state, 'COMPLETING');
  assert.equal(fixture.getFailureWrites(), 0);
});

test('surfaces unexpected multipart completion failures instead of treating them as lost responses', async () => {
  const record: UploadSessionRecord = {
    sessionId: 'session-4', videoId: 'video-4', title: 'Fixture', state: 'UPLOADING',
    sourceKey: 'sources/session-4/source', storageUploadId: 'upload-4', filename: 'fixture.mp4',
    declaredSize: 1_024, partSize: 16_777_216, identityAlgorithm: 'sha256', identityDigest: 'd'.repeat(64),
    expiresAt: new Date('2026-12-05T00:00:00.000Z'), partCount: 1,
  };
  const claim: CompletionClaim = {
    sessionId: record.sessionId, videoId: record.videoId, operationToken: 'owner-4', sourceKey: record.sourceKey,
    storageUploadId: record.storageUploadId!, declaredSize: record.declaredSize, partSize: record.partSize,
    partCount: record.partCount, identityDigest: record.identityDigest,
  };
  const injected = new TypeError('injected multipart adapter bug');
  const repository = {
    async beginCompletion() { record.state = 'COMPLETING'; },
    async claimCompletion() { return claim; },
    async renewCompletion() { return true; },
    async reconcileCompletionParts() { return true; },
    async resumeUploadAfterMissingParts() { return false; },
    async failCompletion() { return false; },
    async finalizeCompletion() { throw new Error('must not finalize'); },
    async getSessionRecord() { return record; },
  } as unknown as UploadCompletionDependencies['repository'];
  const storage = {
    bucket: 'test-bucket',
    async headSource() { throw { name: 'NotFound' }; },
    async listParts() { return [{ partNumber: 1, etag: 'part-etag', size: record.declaredSize }]; },
    async completeMultipart() { throw injected; },
    async readSource() { throw new Error('must not read a missing source'); },
  } as unknown as UploadCompletionDependencies['storage'];

  await assert.rejects(createUploadCompletionService({ repository, storage }).complete(record.sessionId), (error: unknown) => error === injected);
  assert.equal(record.state, 'COMPLETING');
});
