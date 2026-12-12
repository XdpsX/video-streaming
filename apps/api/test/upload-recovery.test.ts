import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';
import { createUploadRecoveryService } from '@video-streaming/core';
import {
  attachStorageUpload,
  claimUploadCompletion,
  claimUploadInitialization,
  createUploadAdmission,
  createUploadRepository,
  finalizeUploadCompletion,
  migrateLatest,
  type CreateUploadSessionInput,
  type Database,
} from '@video-streaming/db';
import { createStorage, loadStorageConfig } from '@video-streaming/storage';
import { createIsolatedDatabase } from '../../../packages/db/test/isolated-database.js';

let database: Database;
let dispose: (() => Promise<void>) | undefined;
const storage = createStorage(loadStorageConfig());
const createdKeys = new Set<string>();

before(async () => {
  const isolated = await createIsolatedDatabase();
  database = isolated.database;
  dispose = isolated.dispose;
  await migrateLatest(database);
  await storage.ensureBucket();
});

afterEach(async () => {
  for (const key of createdKeys) {
    const uploads = await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key }).catch(() => []);
    for (const upload of uploads) {
      await storage.abortMultipart({ bucket: storage.bucket, key, uploadId: upload.uploadId }).catch(() => undefined);
    }
    await storage.deleteSource({ bucket: storage.bucket, key }).catch(() => undefined);
  }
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

function admissionInput(key: string, declaredSize = 1_024, identityDigest = 'a'.repeat(64)): CreateUploadSessionInput {
  return {
    idempotencyKey: key,
    title: 'Recovery integration test',
    filename: 'fixture.mp4',
    declaredSize,
    identityAlgorithm: 'sha256',
    identityDigest,
  };
}

test('recovery initializes an abandoned CREATING session and preserves its identity and reservation', async () => {
  const admitted = await createUploadAdmission(database, admissionInput(`recover-creating-${randomUUID()}`));
  const key = `sources/${admitted.sessionId}/source`;
  createdKeys.add(key);

  const repository = createUploadRepository(database);
  const recovery = createUploadRecoveryService({ repository, storage });
  await recovery.reconcileBatch({ signal: new AbortController().signal });

  const session = await database('upload_sessions').where({ id: admitted.sessionId }).first();
  assert.equal(session?.state, 'UPLOADING');
  assert.equal(session?.video_id, admitted.videoId);
  assert.ok(session?.storage_upload_id);
  assert.equal(session?.operation_token, null);
  const uploads = await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key });
  assert.deepEqual(uploads.map((item) => item.uploadId), [session?.storage_upload_id]);
  assert.equal(await database('jobs').count('* as count').first().then((row) => Number(row?.count)), 0);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: admitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 1);
  assert.equal((await database('execution_slots').where({ slot_number: 1 }).first())?.job_id, null);
});

test('recovery attaches an existing SeaweedFS multipart upload after a lost create response and aborts duplicates', async () => {
  const admitted = await createUploadAdmission(database, admissionInput(`recover-existing-mpu-${randomUUID()}`));
  const key = `sources/${admitted.sessionId}/source`;
  createdKeys.add(key);

  const first = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });
  const duplicate = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });
  const existing = await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key });
  existing.sort((left, right) => (left.initiatedAt?.getTime() ?? 0) - (right.initiatedAt?.getTime() ?? 0) || left.uploadId.localeCompare(right.uploadId));
  const expectedUploadId = existing[0]!.uploadId;
  assert.ok([first.uploadId, duplicate.uploadId].includes(expectedUploadId));

  const repository = createUploadRepository(database);
  const recovery = createUploadRecoveryService({ repository, storage });
  await recovery.reconcileBatch({ signal: new AbortController().signal });

  const session = await database('upload_sessions').where({ id: admitted.sessionId }).first();
  assert.equal(session?.state, 'UPLOADING');
  assert.equal(session?.storage_upload_id, expectedUploadId);
  const remaining = await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key });
  assert.deepEqual(remaining.map((item) => item.uploadId), [expectedUploadId]);
});

test('recovery finalizes an assembled COMPLETING upload into one zero-attempt queued job without touching the execution slot', async () => {
  const bytes = Buffer.from('recovery assembled upload source bytes');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const admitted = await createUploadAdmission(database, admissionInput(`recover-completing-${randomUUID()}`, bytes.length, digest));
  const key = `sources/${admitted.sessionId}/source`;
  createdKeys.add(key);

  const initClaim = await claimUploadInitialization(database, admitted.sessionId);
  assert.ok(initClaim);
  const upload = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });
  const partUrl = await storage.signPart({ bucket: storage.bucket, key, uploadId: upload.uploadId, partNumber: 1, expiresInSeconds: 60 });
  const put = await fetch(partUrl, { method: 'PUT', body: bytes });
  assert.equal(put.status, 200);
  const etag = put.headers.get('etag');
  assert.ok(etag);
  assert.equal(await attachStorageUpload(database, admitted.sessionId, initClaim.operationToken, upload.uploadId), true);

  // Assemble the object in SeaweedFS and persist COMPLETING intent without running finalization.
  await storage.completeMultipart({ bucket: storage.bucket, key, uploadId: upload.uploadId, parts: [{ partNumber: 1, etag }] });
  await database('upload_sessions').where({ id: admitted.sessionId }).update({ state: 'COMPLETING' });

  const repository = createUploadRepository(database);
  const recovery = createUploadRecoveryService({ repository, storage });
  await recovery.reconcileBatch({ signal: new AbortController().signal });

  const session = await database('upload_sessions').where({ id: admitted.sessionId }).first();
  assert.equal(session?.state, 'COMPLETED');
  assert.equal(session?.operation_token, null);
  const video = await database('videos').where({ id: admitted.videoId }).first();
  assert.equal(video?.state, 'QUEUED');
  const jobs = await database('jobs').where({ video_id: admitted.videoId });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.state, 'QUEUED');
  assert.equal(Number(jobs[0]?.attempt_count), 0);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'job', holder_id: jobs[0]?.id }).count('* as count').first().then((row) => Number(row?.count)), 1);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: admitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 0);
  assert.equal((await database('execution_slots').where({ slot_number: 1 }).first())?.job_id, null);
});

test('recovery skips a live COMPLETING owner and rejects stale finalization after takeover', async () => {
  const bytes = Buffer.from('live owner and stale finalization test');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const admitted = await createUploadAdmission(database, admissionInput(`recover-owner-${randomUUID()}`, bytes.length, digest));
  const key = `sources/${admitted.sessionId}/source`;
  createdKeys.add(key);

  const initClaim = await claimUploadInitialization(database, admitted.sessionId);
  assert.ok(initClaim);
  const upload = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });
  const partUrl = await storage.signPart({ bucket: storage.bucket, key, uploadId: upload.uploadId, partNumber: 1, expiresInSeconds: 60 });
  const put = await fetch(partUrl, { method: 'PUT', body: bytes });
  const etag = put.headers.get('etag');
  assert.ok(etag);
  assert.equal(await attachStorageUpload(database, admitted.sessionId, initClaim.operationToken, upload.uploadId), true);
  await storage.completeMultipart({ bucket: storage.bucket, key, uploadId: upload.uploadId, parts: [{ partNumber: 1, etag }] });
  await database('upload_sessions').where({ id: admitted.sessionId }).update({ state: 'COMPLETING' });

  const liveOwner = await claimUploadCompletion(database, admitted.sessionId, 120);
  assert.ok(liveOwner);

  // While the owner's lease is active, recovery must skip the session.
  const repository = createUploadRepository(database);
  const recovery = createUploadRecoveryService({ repository, storage });
  await recovery.reconcileBatch({ signal: new AbortController().signal });
  assert.equal((await database('upload_sessions').where({ id: admitted.sessionId }).first())?.state, 'COMPLETING');
  assert.equal(await database('jobs').where({ video_id: admitted.videoId }).count('* as count').first().then((row) => Number(row?.count)), 0);

  // Expire the old owner's lease so replacement recovery takes over and completes.
  await database('upload_sessions').where({ id: admitted.sessionId }).update({
    operation_lease_until: database.raw("clock_timestamp() - interval '1 second'"),
  });
  await recovery.reconcileBatch({ signal: new AbortController().signal });
  assert.equal((await database('upload_sessions').where({ id: admitted.sessionId }).first())?.state, 'COMPLETED');

  // The stale first owner cannot finalize again or create a duplicate job.
  assert.equal(await finalizeUploadCompletion(database, admitted.sessionId, liveOwner.operationToken, { size: bytes.length, sha256: digest }), false);
  assert.equal(await database('jobs').where({ video_id: admitted.videoId }).count('* as count').first().then((row) => Number(row?.count)), 1);
});

test('expiration aborts attached uploads and late creates, protects completed sources, and respects outstanding rights and storage outages', async () => {
  // 1. Expired UPLOADING with initializer B attached; a late create from initializer A is swept after finalization.
  const creatingAdmitted = await createUploadAdmission(database, admissionInput(`expire-creating-${randomUUID()}`));
  const creatingKey = `sources/${creatingAdmitted.sessionId}/source`;
  createdKeys.add(creatingKey);
  const replacementInit = await claimUploadInitialization(database, creatingAdmitted.sessionId);
  assert.ok(replacementInit);
  const replacementUpload = await storage.createMultipart({ bucket: storage.bucket, key: creatingKey, contentType: 'application/octet-stream' });
  assert.equal(await attachStorageUpload(database, creatingAdmitted.sessionId, replacementInit.operationToken, replacementUpload.uploadId), true);
  await database('upload_sessions').where({ id: creatingAdmitted.sessionId }).update({
    created_at: database.raw("clock_timestamp() - interval '25 hours'"),
    expires_at: database.raw("clock_timestamp() - interval '1 minute'"),
  });

  // 2. Expired UPLOADING with an active signed URL right and a sibling upload holds EXPIRING until rights pass.
  const uploadingAdmitted = await createUploadAdmission(database, admissionInput(`expire-uploading-${randomUUID()}`));
  const uploadingKey = `sources/${uploadingAdmitted.sessionId}/source`;
  createdKeys.add(uploadingKey);
  const initClaim = await claimUploadInitialization(database, uploadingAdmitted.sessionId);
  assert.ok(initClaim);
  const attachedUpload = await storage.createMultipart({ bucket: storage.bucket, key: uploadingKey, contentType: 'application/octet-stream' });
  const siblingUpload = await storage.createMultipart({ bucket: storage.bucket, key: uploadingKey, contentType: 'application/octet-stream' });
  assert.equal(await attachStorageUpload(database, uploadingAdmitted.sessionId, initClaim.operationToken, attachedUpload.uploadId), true);
  const partUrl = await storage.signPart({
    bucket: storage.bucket,
    key: uploadingKey,
    uploadId: attachedUpload.uploadId,
    partNumber: 1,
    expiresInSeconds: 60,
  });

  // 3. A completed session with a queued job must never be affected.
  const completedBytes = Buffer.from('completed source stays untouched');
  const completedDigest = createHash('sha256').update(completedBytes).digest('hex');
  const completedAdmitted = await createUploadAdmission(database, admissionInput(`keep-completed-${randomUUID()}`, completedBytes.length, completedDigest));
  const completedKey = `sources/${completedAdmitted.sessionId}/source`;
  createdKeys.add(completedKey);
  const completedInit = await claimUploadInitialization(database, completedAdmitted.sessionId);
  assert.ok(completedInit);
  const completedUpload = await storage.createMultipart({ bucket: storage.bucket, key: completedKey, contentType: 'application/octet-stream' });
  const completedUrl = await storage.signPart({
    bucket: storage.bucket,
    key: completedKey,
    uploadId: completedUpload.uploadId,
    partNumber: 1,
    expiresInSeconds: 60,
  });
  const completedPut = await fetch(completedUrl, { method: 'PUT', body: completedBytes });
  const completedEtag = completedPut.headers.get('etag');
  assert.ok(completedEtag);
  assert.equal(await attachStorageUpload(database, completedAdmitted.sessionId, completedInit.operationToken, completedUpload.uploadId), true);
  await storage.completeMultipart({ bucket: storage.bucket, key: completedKey, uploadId: completedUpload.uploadId, parts: [{ partNumber: 1, etag: completedEtag }] });
  await database('upload_sessions').where({ id: completedAdmitted.sessionId }).update({ state: 'COMPLETING' });

  // Expire the UPLOADING session while its signed-URL rights window is still in the future.
  await database('upload_sessions').where({ id: uploadingAdmitted.sessionId }).update({
    created_at: database.raw("clock_timestamp() - interval '25 hours'"),
    expires_at: database.raw("clock_timestamp() - interval '1 minute'"),
    upload_rights_until: database.raw("clock_timestamp() + interval '5 minutes'"),
  });

  const repository = createUploadRepository(database);
  const failingStorage = {
    ...storage,
    async abortMultipart(input: { bucket: string; key: string; uploadId: string; signal?: AbortSignal }) {
      if (input.uploadId === siblingUpload.uploadId) {
        throw Object.assign(new Error('injected SeaweedFS outage'), { code: 'ECONNRESET' });
      }
      return storage.abortMultipart(input);
    },
  };

  // Storage outage during abort keeps EXPIRING and its capacity token.
  await assert.rejects(
    createUploadRecoveryService({ repository, storage: failingStorage }).reconcileBatch({ signal: new AbortController().signal }),
    AggregateError,
  );
  assert.equal((await database('upload_sessions').where({ id: uploadingAdmitted.sessionId }).first())?.state, 'EXPIRING');
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: uploadingAdmitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 1);

  // Healthy recovery revokes all uploads for the key, yet keeps EXPIRING while upload_rights_until is still valid.
  await createUploadRecoveryService({ repository, storage }).reconcileBatch({ signal: new AbortController().signal });
  assert.equal((await database('upload_sessions').where({ id: creatingAdmitted.sessionId }).first())?.state, 'EXPIRED');
  assert.equal((await database('upload_sessions').where({ id: creatingAdmitted.sessionId }).first())?.storage_upload_id, replacementUpload.uploadId);
  assert.deepEqual(await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key: creatingKey }), []);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: creatingAdmitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 0);

  // A stale initializer can finish a remote create after expiration; terminal recovery keeps sweeping its key.
  await storage.createMultipart({ bucket: storage.bucket, key: creatingKey, contentType: 'application/octet-stream' });
  await createUploadRecoveryService({ repository, storage }).reconcileBatch({ signal: new AbortController().signal });
  assert.deepEqual(await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key: creatingKey }), []);
  assert.equal((await database('upload_sessions').where({ id: creatingAdmitted.sessionId }).first())?.state, 'EXPIRED');
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: creatingAdmitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 0);

  const waitingRights = await database('upload_sessions').where({ id: uploadingAdmitted.sessionId }).first();
  assert.equal(waitingRights?.state, 'EXPIRING');
  assert.equal(waitingRights?.expiration_phase, 'SOURCE_CLEANED');
  assert.equal(waitingRights?.operation_token, null);
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: uploadingAdmitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 1);
  assert.deepEqual(await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key: uploadingKey }), []);
  const latePut = await fetch(partUrl, { method: 'PUT', body: Buffer.alloc(128, 0x11) });
  assert.equal(latePut.status, 404);

  // Completed session became COMPLETED/QUEUED and its source remains readable.
  assert.equal((await database('upload_sessions').where({ id: completedAdmitted.sessionId }).first())?.state, 'COMPLETED');
  assert.equal((await storage.headSource({ bucket: storage.bucket, key: completedKey })).contentLength, completedBytes.length);

  // Once the rights deadline passes, the next recovery batch finalizes EXPIRED and releases the reservation.
  await database('upload_sessions').where({ id: uploadingAdmitted.sessionId }).update({
    upload_rights_until: database.raw("clock_timestamp() - interval '1 second'"),
  });
  await createUploadRecoveryService({ repository, storage }).reconcileBatch({ signal: new AbortController().signal });
  assert.equal((await database('upload_sessions').where({ id: uploadingAdmitted.sessionId }).first())?.state, 'EXPIRED');
  assert.equal((await database('videos').where({ id: uploadingAdmitted.videoId }).first())?.state, 'EXPIRED');
  assert.equal(await database('capacity_tokens').where({ holder_type: 'session', holder_id: uploadingAdmitted.sessionId }).count('* as count').first().then((row) => Number(row?.count)), 0);
});
