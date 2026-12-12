import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import {
  attachStorageUpload,
  claimUploadInitialization,
  createUploadAdmission,
  listUploadRecoveryCandidates,
  migrateLatest,
  renewUploadInitialization,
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

function input(key: string) {
  return {
    idempotencyKey: key,
    title: 'Recovery test',
    filename: 'fixture.mp4',
    declaredSize: 12_345,
    identityAlgorithm: 'sha256' as const,
    identityDigest: 'a'.repeat(64),
  };
}

test('candidate discovery keeps expired sessions eligible for late artifact cleanup even when a replacement upload is attached', async () => {
  const sessions: Array<{ sessionId: string; videoId: string; requestKey: string }> = [];
  try {
    for (const state of ['EXPIRED', 'CREATING', 'CREATING', 'CREATING', 'COMPLETING', 'COMPLETING']) {
      const requestKey = `recovery-candidate-${randomUUID()}`;
      const admitted = await createUploadAdmission(database, input(requestKey));
      sessions.push({ ...admitted, requestKey });
      await database('upload_sessions').where({ id: admitted.sessionId }).update({ state });
      if (state === 'EXPIRED') {
        // A terminal session has already released its waiting reservation.
        await database('capacity_tokens').where({ holder_type: 'session', holder_id: admitted.sessionId })
          .update({ holder_type: null, holder_id: null, reserved_at: null });
      }
    }
    sessions.push(sessions.shift()!);
    await database('upload_sessions').where({ id: sessions[5]!.sessionId }).update({ storage_upload_id: 'initializer-b-upload' });
    await database('upload_sessions').where({ id: sessions[1]!.sessionId }).update({
      operation_token: randomUUID(),
      operation_lease_until: database.raw("clock_timestamp() + interval '1 minute'"),
    });
    await database('upload_sessions').where({ id: sessions[2]!.sessionId }).update({
      created_at: database.raw("clock_timestamp() - interval '2 hours'"),
      expires_at: database.raw("clock_timestamp() - interval '1 hour'"),
    });
    await database('upload_sessions').where({ id: sessions[4]!.sessionId }).update({
      operation_token: randomUUID(),
      operation_lease_until: database.raw("clock_timestamp() + interval '1 minute'"),
    });

    const candidates = await listUploadRecoveryCandidates(database, 5);
    const recoveredIds = candidates.map((candidate) => candidate.sessionId);
    assert.deepEqual(new Set(recoveredIds), new Set([sessions[0]!.sessionId, sessions[2]!.sessionId, sessions[3]!.sessionId, sessions[5]!.sessionId]));
    assert.deepEqual(candidates.find((candidate) => candidate.sessionId === sessions[0]!.sessionId), {
      sessionId: sessions[0]!.sessionId,
      state: 'CREATING',
      kind: 'INITIALIZE',
    });
    assert.deepEqual(candidates.find((candidate) => candidate.sessionId === sessions[2]!.sessionId), {
      sessionId: sessions[2]!.sessionId,
      state: 'CREATING',
      kind: 'EXPIRE',
    });
    assert.deepEqual(candidates.find((candidate) => candidate.sessionId === sessions[3]!.sessionId), {
      sessionId: sessions[3]!.sessionId,
      state: 'COMPLETING',
      kind: 'COMPLETE',
    });
    assert.deepEqual(candidates.find((candidate) => candidate.sessionId === sessions[5]!.sessionId), {
      sessionId: sessions[5]!.sessionId,
      state: 'EXPIRED',
      kind: 'EXPIRE',
    });
    assert.equal(await claimUploadInitialization(database, sessions[2]!.sessionId), null);
  } finally {
    for (const session of sessions) {
      await database('capacity_tokens').where({ holder_type: 'session', holder_id: session.sessionId })
        .update({ holder_type: null, holder_id: null, reserved_at: null });
      await database('idempotency_records').where({ request_key: session.requestKey }).delete();
      await database('upload_sessions').where({ id: session.sessionId }).delete();
      await database('videos').where({ id: session.videoId }).delete();
    }
  }
});

test('candidate discovery requires a bounded positive limit', async () => {
  await assert.rejects(listUploadRecoveryCandidates(database, 0), TypeError);
  await assert.rejects(listUploadRecoveryCandidates(database, 6), TypeError);
});

test('an initialization owner cannot renew or attach after upload expiry', async () => {
  const requestKey = `recovery-expired-owner-${randomUUID()}`;
  let sessionId: string | undefined;
  try {
    const admitted = await createUploadAdmission(database, input(requestKey));
    sessionId = admitted.sessionId;
    const owner = await claimUploadInitialization(database, sessionId);
    assert.ok(owner);
    await database('upload_sessions').where({ id: sessionId }).update({
      created_at: database.raw("clock_timestamp() - interval '2 hours'"),
      expires_at: database.raw("clock_timestamp() - interval '1 hour'"),
    });
    assert.equal(await renewUploadInitialization(database, sessionId, owner.operationToken), null);
    assert.equal(await attachStorageUpload(database, sessionId, owner.operationToken, 'expired-session-upload'), false);
  } finally {
    if (sessionId) {
      const row = await database('upload_sessions').where({ id: sessionId }).first();
      await database('capacity_tokens').where({ holder_type: 'session', holder_id: sessionId })
        .update({ holder_type: null, holder_id: null, reserved_at: null });
      await database('idempotency_records').where({ request_key: requestKey }).delete();
      await database('upload_sessions').where({ id: sessionId }).delete();
      await database('videos').where({ id: row?.video_id }).delete();
    }
  }
});
