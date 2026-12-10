import { once } from 'node:events';
import { createServer } from 'node:http';
import { createUploadService } from '@video-streaming/core';
import { createUploadRepository, migrateLatest, type Database } from '@video-streaming/db';
import { createStorage, type UploadStorage } from '@video-streaming/storage';
import { createApp } from '../../apps/api/src/app.js';
import { createIsolatedDatabase } from '../../packages/db/test/isolated-database.js';
import {
  cleanupStorageEntries,
  readUploadCleanupLedger,
  throwSetupFailure,
  uploadCleanupLedgerPath,
  writeUploadCleanupLedger,
  type StorageCleanupEntry,
} from './storage-cleanup.js';

export default async function setup(): Promise<() => Promise<void>> {
  let isolated: Awaited<ReturnType<typeof createIsolatedDatabase>> | undefined;
  let database: Database | undefined;
  let storage: UploadStorage | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  let serverStarted = false;
  const ledgerPath = uploadCleanupLedgerPath();

  const cleanup = async (): Promise<void> => {
    const errors: unknown[] = [];
    let safeToDropSchema = true;

    if (server?.listening) {
      try {
        const closed = once(server, 'close');
        server.close();
        await closed;
      } catch (error) {
        errors.push(error);
      }
    }

    try {
      const activeDatabase = database;
      const activeStorage = storage;
      if (serverStarted && activeDatabase && activeStorage) {
        // Only this run's schema is queried: old uploads and their reservations stay untouched.
        const sessions = await activeDatabase('upload_sessions').select('source_key', 'storage_upload_id', 'state');
        const entries: StorageCleanupEntry[] = sessions.map((session) => ({
          bucket: activeStorage.bucket,
          key: session.source_key,
          ...(session.storage_upload_id ? { uploadId: session.storage_upload_id } : {}),
          abortMultipart: Boolean(session.storage_upload_id) && session.state !== 'COMPLETED',
          deleteSource: true,
        }));
        const result = await cleanupStorageEntries(activeStorage, entries);
        errors.push(...result.errors);
        try {
          // Persist every failed object operation before dropping the schema that identifies its owner.
          await writeUploadCleanupLedger(ledgerPath, result.remaining);
        } catch (error) {
          safeToDropSchema = false;
          errors.push(error);
        }
      }
    } catch (error) {
      // Keep the schema if its rows could not be inspected and copied to the cleanup ledger.
      safeToDropSchema = false;
      errors.push(error);
    } finally {
      try {
        storage?.destroy();
      } catch (error) {
        errors.push(error);
      }
      if (!safeToDropSchema && isolated) {
        errors.push(new Error(`Preserved isolated schema ${isolated.schemaName} because its storage cleanup inventory could not be recorded safely.`));
      }
      try {
        await isolated?.dispose({ preserveSchema: !safeToDropSchema });
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length) throw new AggregateError(errors, 'Browser upload fixture cleanup failed.');
  };

  try {
    // Validate and create storage before allocating a database schema, so bad storage config cannot leak one.
    storage = createStorage();
    const previousFailures = await readUploadCleanupLedger(ledgerPath);
    if (previousFailures.length > 0) {
      const result = await cleanupStorageEntries(storage, previousFailures);
      await writeUploadCleanupLedger(ledgerPath, result.remaining);
      if (result.errors.length > 0) throw new AggregateError(result.errors, 'Could not retry previous browser fixture cleanup.');
    }

    isolated = await createIsolatedDatabase();
    database = isolated.database;
    await migrateLatest(database);
    await storage.ensureBucket();

    server = createServer(createApp({
      database,
      uploads: createUploadService({
        repository: createUploadRepository(database),
        storage,
        // A known capacity keeps browser scenarios independent of the host disk probe.
        capacity: { availableBytes: async () => 20 * 1024 ** 3 },
      }),
    }));
    server.listen(3001, '127.0.0.1');
    await once(server, 'listening');
    serverStarted = true;
    process.env.UPLOAD_TEST_API_ORIGIN = 'http://127.0.0.1:3001';
    process.env.UPLOAD_TEST_SCHEMA = isolated.schemaName;
    return cleanup;
  } catch (error) {
    return throwSetupFailure(error, cleanup);
  }
}
