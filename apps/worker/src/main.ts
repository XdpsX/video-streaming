import { createUploadRecoveryService, UPLOAD_POLICY } from '@video-streaming/core';
import { createDatabase, createUploadRepository } from '@video-streaming/db';
import { createStorage } from '@video-streaming/storage';
import { runUploadRecoveryLoop } from './upload-recovery.js';

const database = createDatabase();
const shutdown = new AbortController();
process.once('SIGINT', () => shutdown.abort(new Error('Worker received SIGINT.')));
process.once('SIGTERM', () => shutdown.abort(new Error('Worker received SIGTERM.')));

let storage: ReturnType<typeof createStorage> | undefined;
try {
  storage = createStorage();
  const repository = createUploadRepository(database);
  const recovery = createUploadRecoveryService({ repository, storage });
  process.stdout.write('upload recovery worker started\n');
  await runUploadRecoveryLoop(
    async () => await recovery.reconcileBatch({ signal: shutdown.signal, batchSize: UPLOAD_POLICY.RECOVERY_BATCH_SIZE }),
    shutdown.signal,
    (error) => {
      process.stderr.write(`upload recovery batch failed: ${String(error)}\n`);
      if (error instanceof AggregateError) {
        for (const failure of error.errors) process.stderr.write(`  ${String(failure)}\n`);
      }
    },
  );
} finally {
  storage?.destroy();
  await database.destroy();
}
