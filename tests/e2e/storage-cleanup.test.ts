import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  cleanupStorageEntries,
  readUploadCleanupLedger,
  throwSetupFailure,
  writeUploadCleanupLedger,
  type StorageCleanupEntry,
} from './storage-cleanup.js';

test('failed storage cleanup is persisted with exact object and multipart identifiers for retry', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'video-streaming-cleanup-test-'));
  const ledgerPath = join(directory, 'cleanup.json');
  const fixture: StorageCleanupEntry = {
    bucket: 'test-bucket',
    key: 'uploads/test-session/source.mp4',
    uploadId: 'multipart-123',
    abortMultipart: true,
    deleteSource: true,
  };
  try {
    const failed = await cleanupStorageEntries({
      async abortMultipart() { throw new Error('storage unavailable'); },
      async deleteSource() { throw new Error('storage unavailable'); },
    }, [fixture]);
    await writeUploadCleanupLedger(ledgerPath, failed.remaining);
    assert.deepEqual(await readUploadCleanupLedger(ledgerPath), [fixture]);

    const retried: string[] = [];
    const succeeded = await cleanupStorageEntries({
      async abortMultipart(input) { retried.push(`abort:${input.bucket}:${input.key}:${input.uploadId}`); },
      async deleteSource(input) { retried.push(`delete:${input.bucket}:${input.key}`); },
    }, await readUploadCleanupLedger(ledgerPath));
    assert.deepEqual(retried, [
      'abort:test-bucket:uploads/test-session/source.mp4:multipart-123',
      'delete:test-bucket:uploads/test-session/source.mp4',
    ]);
    assert.deepEqual(succeeded.remaining, []);
    assert.deepEqual(succeeded.errors, []);
    await writeUploadCleanupLedger(ledgerPath, succeeded.remaining);
    assert.deepEqual(await readUploadCleanupLedger(ledgerPath), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('setup error remains the cause when cleanup also fails', async () => {
  const setupError = new Error('migration failed');
  const cleanupError = new Error('cleanup query failed');
  await assert.rejects(
    throwSetupFailure(setupError, async () => { throw cleanupError; }),
    (error: unknown) => error instanceof AggregateError
      && error.cause === cleanupError
      && error.errors[0] === setupError
      && error.errors[1] === cleanupError,
  );
});
