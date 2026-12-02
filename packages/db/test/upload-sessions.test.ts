import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import {
  claimUploadInitialization,
  createUploadAdmission,
  migrateLatest,
  saveUploadPartReceipt,
  attachStorageUpload,
  type CreateUploadSessionInput,
  type Database,
} from '../src/index.js';
import { createIsolatedDatabase } from './isolated-database.js';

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

function input(key: string): CreateUploadSessionInput {
  return {
    idempotencyKey: key,
    title: 'Initialization test',
    filename: 'fixture.mp4',
    declaredSize: 12_345,
    identityAlgorithm: 'sha256',
    identityDigest: 'a'.repeat(64),
  };
}

test('upload initialization has one durable owner and attaches its multipart ID conditionally', async () => {
  const requestKey = `upload-initialization-${randomUUID()}`;
  let sessionId: string | undefined;
  try {
    const created = await createUploadAdmission(database, input(requestKey));
    sessionId = created.sessionId;
    const row = await database('upload_sessions').where({ id: sessionId }).first();
    assert.equal(row?.source_key, `sources/${sessionId}/source`);
    assert.equal((await database('videos').where({ id: created.videoId }).first())?.source_key, row?.source_key);

    const owner = await claimUploadInitialization(database, sessionId);
    assert.ok(owner);
    assert.equal(owner.sourceKey, `sources/${sessionId}/source`);
    assert.equal(await claimUploadInitialization(database, sessionId), null);
    assert.equal(await attachStorageUpload(database, sessionId, randomUUID(), 'wrong-owner-upload'), false);
    assert.equal(await attachStorageUpload(database, sessionId, owner.operationToken, 'seaweed-upload-1'), true);

    const attached = await database('upload_sessions').where({ id: sessionId }).first();
    assert.equal(attached?.state, 'UPLOADING');
    assert.equal(attached?.storage_upload_id, 'seaweed-upload-1');
    assert.equal(attached?.operation_token, null);
  } finally {
    if (sessionId) {
      await database('capacity_tokens').where({ holder_type: 'session', holder_id: sessionId })
        .update({ holder_type: null, holder_id: null, reserved_at: null });
      const row = await database('upload_sessions').where({ id: sessionId }).first();
      await database('idempotency_records').where({ request_key: requestKey }).delete();
      await database('upload_sessions').where({ id: sessionId }).delete();
      await database('videos').where({ id: row?.video_id }).delete();
    }
  }
});

test('part receipts are immutable and require a live UPLOADING session', async () => {
  const requestKey = `upload-receipt-${randomUUID()}`;
  let sessionId: string | undefined;
  try {
    const created = await createUploadAdmission(database, input(requestKey));
    sessionId = created.sessionId;
    await database('upload_sessions').where({ id: sessionId }).update({ state: 'UPLOADING', storage_upload_id: 'upload-for-receipt-test' });
    assert.equal(await saveUploadPartReceipt(database, sessionId, { partNumber: 1, etag: '"etag-one"', size: 12_345 }), 'created');
    assert.equal(await saveUploadPartReceipt(database, sessionId, { partNumber: 1, etag: '"etag-one"', size: 12_345 }), 'replayed');
    await assert.rejects(() => saveUploadPartReceipt(database, sessionId!, { partNumber: 1, etag: '"changed"', size: 12_345 }));
    await database('upload_sessions').where({ id: sessionId }).update({ state: 'COMPLETING' });
    await assert.rejects(() => saveUploadPartReceipt(database, sessionId!, { partNumber: 2, etag: '"etag-two"', size: 12_345 }));
  } finally {
    if (sessionId) {
      await database('capacity_tokens').where({ holder_type: 'session', holder_id: sessionId })
        .update({ holder_type: null, holder_id: null, reserved_at: null });
      const row = await database('upload_sessions').where({ id: sessionId }).first();
      await database('idempotency_records').where({ request_key: requestKey }).delete();
      await database('upload_parts').where({ session_id: sessionId }).delete();
      await database('upload_sessions').where({ id: sessionId }).delete();
      await database('videos').where({ id: row?.video_id }).delete();
    }
  }
});
