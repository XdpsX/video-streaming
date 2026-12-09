import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import {
  attachStorageUpload,
  claimUploadInitialization,
  createUploadRepository,
  createUploadAdmission,
  migrateLatest,
  type CreateUploadSessionInput,
  type Database,
} from '@video-streaming/db';
import { createStorage, loadStorageConfig, type UploadStorage } from '@video-streaming/storage';
import { createUploadService } from '../../../packages/core/src/uploads.js';
import { createIsolatedDatabase } from '../../../packages/db/test/isolated-database.js';

let database: Database;
let dispose: (() => Promise<void>) | undefined;

before(async () => {
  const isolated = await createIsolatedDatabase();
  database = isolated.database;
  dispose = isolated.dispose;
  await migrateLatest(database);
});

after(async () => {
  await dispose?.();
});

function admissionInput(key: string): CreateUploadSessionInput {
  return {
    idempotencyKey: key,
    title: 'Recovery test',
    filename: 'fixture.mp4',
    declaredSize: 1_000,
    identityAlgorithm: 'sha256',
    identityDigest: 'b'.repeat(64),
  };
}

test('a lost multipart initialization response is rediscovered without creating another storage upload', async () => {
  const requestKey = `upload-init-recovery-${randomUUID()}`;
  const created = await createUploadAdmission(database, admissionInput(requestKey));
  const actualStorage = createStorage(loadStorageConfig());
  const realCreateMultipart = actualStorage.createMultipart.bind(actualStorage);
  const realList = actualStorage.listMultipartUploadsForKey.bind(actualStorage);
  let createdUploadId: string | undefined;
  const storage: UploadStorage = {
    ...actualStorage,
    async listMultipartUploadsForKey(input) {
      return createdUploadId
        ? [{ uploadId: createdUploadId, initiatedAt: new Date() }]
        : realList(input);
    },
    async createMultipart(input) {
      const result = await realCreateMultipart(input);
      createdUploadId = result.uploadId;
      await database('upload_sessions').where({ id: created.sessionId }).update({
        operation_token: randomUUID(),
        operation_lease_until: database.raw("clock_timestamp() + interval '30 seconds'"),
      });
      return result;
    },
  };

  try {
    const repository = createUploadRepository(database);
    const uploads = createUploadService({ repository, storage, capacity: { async availableBytes() { return 20 * 1024 ** 3; } } });
    const first = await uploads.createSession(admissionInput(requestKey));
    assert.equal(first?.state, 'CREATING');
    assert.ok(createdUploadId);

    await database('upload_sessions').where({ id: created.sessionId }).update({ operation_token: null, operation_lease_until: null });
    const second = await uploads.createSession(admissionInput(requestKey));
    assert.equal(second?.state, 'UPLOADING');
    assert.equal((await repository.getSessionRecord(created.sessionId))?.storageUploadId, createdUploadId);
    assert.equal((await realList({ bucket: actualStorage.bucket, key: `sources/${created.sessionId}/source` })).length, 1);
  } finally {
    if (createdUploadId) await actualStorage.abortMultipart({ bucket: actualStorage.bucket, key: `sources/${created.sessionId}/source`, uploadId: createdUploadId });
    await database('capacity_tokens').where({ holder_type: 'session', holder_id: created.sessionId })
      .update({ holder_type: null, holder_id: null, reserved_at: null });
    const row = await database('upload_sessions').where({ id: created.sessionId }).first();
    await database('idempotency_records').where({ request_key: requestKey }).delete();
    await database('upload_sessions').where({ id: created.sessionId }).delete();
    await database('videos').where({ id: row?.video_id }).delete();
  }
});

test('initialization keeps the oldest rediscovered multipart upload and aborts observed duplicates under its lease', async () => {
  const requestKey = `upload-init-duplicates-${randomUUID()}`;
  const created = await createUploadAdmission(database, admissionInput(requestKey));
  const realStorage = createStorage(loadStorageConfig());
  const key = `sources/${created.sessionId}/source`;
  const uploadIds: string[] = [];
  try {
    for (let index = 0; index < 2; index += 1) {
      uploadIds.push((await realStorage.createMultipart({ bucket: realStorage.bucket, key, contentType: 'application/octet-stream' })).uploadId);
    }
    const before = await realStorage.listMultipartUploadsForKey({ bucket: realStorage.bucket, key });
    before.sort((left, right) => (left.initiatedAt?.getTime() ?? 0) - (right.initiatedAt?.getTime() ?? 0) || left.uploadId.localeCompare(right.uploadId));
    const expected = before[0]!.uploadId;
    const repository = createUploadRepository(database);
    await createUploadService({
      repository, storage: realStorage,
      capacity: { async availableBytes() { return 20 * 1024 ** 3; } },
    }).createSession(admissionInput(requestKey));
    assert.equal((await repository.getSessionRecord(created.sessionId))?.storageUploadId, expected);
    const remaining = await realStorage.listMultipartUploadsForKey({ bucket: realStorage.bucket, key });
    assert.deepEqual(remaining.map(({ uploadId }) => uploadId), [expected]);
  } finally {
    for (const uploadId of uploadIds) {
      await realStorage.abortMultipart({ bucket: realStorage.bucket, key, uploadId }).catch(() => undefined);
    }
    await database('capacity_tokens').where({ holder_type: 'session', holder_id: created.sessionId })
      .update({ holder_type: null, holder_id: null, reserved_at: null });
    const row = await database('upload_sessions').where({ id: created.sessionId }).first();
    await database('idempotency_records').where({ request_key: requestKey }).delete();
    await database('upload_sessions').where({ id: created.sessionId }).delete();
    await database('videos').where({ id: row?.video_id }).delete();
  }
});

test('a stale initializer does not abort a multipart upload attached by its replacement owner', async () => {
  const requestKey = `upload-init-owner-race-${randomUUID()}`;
  const created = await createUploadAdmission(database, admissionInput(requestKey));
  const ids = ['oldest-upload', 'duplicate-upload', 'new-owner-upload'];
  const aborted: string[] = [];
  let takeoverDone = false;
  const storage = {
    bucket: 'test-bucket',
    async ensureBucket() {},
    async listMultipartUploadsForKey() {
      return ids.map((uploadId, index) => ({ uploadId, initiatedAt: new Date(index + 1) }));
    },
    async abortMultipart(input: { uploadId: string }) {
      aborted.push(input.uploadId);
      if (takeoverDone) return;
      takeoverDone = true;
      await database('upload_sessions').where({ id: created.sessionId }).update({
        operation_lease_until: database.raw("clock_timestamp() - interval '1 second'"),
      });
      const replacement = await claimUploadInitialization(database, created.sessionId, 120);
      assert.ok(replacement);
      assert.equal(await attachStorageUpload(database, created.sessionId, replacement.operationToken, 'new-owner-upload'), true);
    },
  } as unknown as UploadStorage;

  try {
    const repository = createUploadRepository(database);
    const result = await createUploadService({
      repository, storage: storage as never,
      capacity: { async availableBytes() { return 20 * 1024 ** 3; } },
    }).createSession(admissionInput(requestKey));
    assert.equal(result?.state, 'UPLOADING');
    assert.equal((await repository.getSessionRecord(created.sessionId))?.storageUploadId, 'new-owner-upload');
    assert.deepEqual(aborted, ['duplicate-upload']);
  } finally {
    await database('capacity_tokens').where({ holder_type: 'session', holder_id: created.sessionId })
      .update({ holder_type: null, holder_id: null, reserved_at: null });
    const row = await database('upload_sessions').where({ id: created.sessionId }).first();
    await database('idempotency_records').where({ request_key: requestKey }).delete();
    await database('upload_sessions').where({ id: created.sessionId }).delete();
    await database('videos').where({ id: row?.video_id }).delete();
  }
});
