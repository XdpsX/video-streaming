import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUploadService } from '../src/uploads.js';
import { UploadDomainError } from '../src/uploads/errors.js';
import type {
  CreateUploadSessionInput,
  UploadInitializationClaim,
  UploadCompletionRepository,
  UploadSessionRecord,
  UploadStoragePort,
} from '../src/uploads/contracts.js';

const input: CreateUploadSessionInput = {
  idempotencyKey: 'request-key',
  title: 'Clip',
  filename: 'clip.mp4',
  declaredSize: 1_024,
  identityAlgorithm: 'sha256',
  identityDigest: 'a'.repeat(64),
};

const existingAdmission = {
  videoId: 'video-1',
  sessionId: 'session-1',
  replayed: true,
};

const existingSession: UploadSessionRecord = {
  sessionId: 'session-1',
  videoId: 'video-1',
  title: 'Clip',
  state: 'CREATING',
  sourceKey: 'sources/session-1/source',
  storageUploadId: null,
  filename: 'clip.mp4',
  declaredSize: 1_024,
  partSize: 16_777_216,
  identityAlgorithm: 'sha256',
  identityDigest: 'a'.repeat(64),
  expiresAt: new Date('2026-12-03T00:00:00.000Z'),
  partCount: 1,
};

function createRepository(overrides: Partial<UploadCompletionRepository> = {}): UploadCompletionRepository {
  return {
    async findAdmission() { return null; },
    async createAdmission() { return { ...existingAdmission, replayed: false }; },
    async claimInitialization(): Promise<UploadInitializationClaim | null> { return null; },
    async attachStorageUpload() { return false; },
    async releaseInitialization() { return true; },
    async renewInitialization() { return null; },
    async getSessionRecord() { return existingSession; },
    async getDatabaseNow() { return new Date(); },
    async recordPartUrlRights() { return null; },
    async heartbeatSession() { return null; },
    async listPartReceipts() { return []; },
    async reconcilePartReceipts() {},
    async savePartReceipt() { return 'created'; },
    async getVideoStatus() { return null; },
    async beginCompletion() {},
    async claimCompletion() { return null; },
    async renewCompletion() { return true; },
    async reconcileCompletionParts() { return true; },
    async resumeUploadAfterMissingParts() { return true; },
    async failCompletion() { return true; },
    async finalizeCompletion() { return true; },
    ...overrides,
  };
}

const storage: UploadStoragePort = {
  bucket: 'test-bucket',
  async ensureBucket() {},
  async createMultipart() { return { uploadId: 'storage-upload-1' }; },
  async listMultipartUploadsForKey() { return []; },
  async listParts() { return []; },
  async signPart() { return 'https://storage.invalid/signed-part'; },
  async abortMultipart() {},
};

test('same-key replay bypasses an unavailable storage-capacity probe', async () => {
  let capacityReads = 0;
  let createCalls = 0;
  const result = await createUploadService({
    repository: createRepository({
      async findAdmission() { return existingAdmission; },
      async createAdmission() {
        createCalls += 1;
        return existingAdmission;
      },
    }),
    storage: storage as never,
    capacity: {
      async availableBytes() {
        capacityReads += 1;
        throw new Error('capacity probe unavailable');
      },
    },
  }).createSession(input);

  assert.equal(result.replayed, true);
  assert.equal(result.sessionId, existingAdmission.sessionId);
  assert.equal(result.state, 'CREATING');
  assert.ok(result.expiresAt instanceof Date);
  assert.deepEqual(Object.keys(result).sort(), [
    'declaredSize', 'expiresAt', 'partCount', 'partSize', 'replayed', 'sessionId', 'state', 'videoId',
  ]);
  assert.equal(capacityReads, 0);
  assert.equal(createCalls, 0);
});

test('same-key admission committed during a failed capacity probe is replayed', async () => {
  let admissionReads = 0;
  let createCalls = 0;
  const result = await createUploadService({
    repository: createRepository({
      async findAdmission() {
        admissionReads += 1;
        return admissionReads === 1 ? null : existingAdmission;
      },
      async createAdmission() {
        createCalls += 1;
        return { ...existingAdmission, replayed: false };
      },
    }),
    storage: storage as never,
    capacity: { async availableBytes() { throw new Error('capacity probe unavailable'); } },
  }).createSession(input);

  assert.equal(result.replayed, true);
  assert.equal(admissionReads, 2);
  assert.equal(createCalls, 0);
});

test('new admission fails closed when free storage is below the reserved headroom', async () => {
  let createCalls = 0;
  await assert.rejects(createUploadService({
    repository: createRepository({
      async createAdmission() {
        createCalls += 1;
        return { ...existingAdmission, replayed: false };
      },
    }),
    storage: storage as never,
    capacity: { async availableBytes() { return 10 * 1024 ** 3 - 1; } },
  }).createSession(input), (error: unknown) => {
    assert.ok(error instanceof UploadDomainError);
    assert.equal(error.code, 'STORAGE_UNAVAILABLE');
    assert.equal(error.retryable, true);
    return true;
  });
  assert.equal(createCalls, 0);
});
