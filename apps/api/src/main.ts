import { statfs } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { DEFAULT_API_PORT } from './constants.js';
import { createUploadService } from '@video-streaming/core';
import { createDatabase, createUploadRepository } from '@video-streaming/db';
import { createStorage } from '@video-streaming/storage';

const port = Number(process.env.API_PORT ?? DEFAULT_API_PORT);
const database = createDatabase();
const storage = createStorage();
const repository = createUploadRepository(database);
const uploads = createUploadService({
  repository,
  storage,
  capacity: {
    async availableBytes() {
      const volumePath = process.env.S3_STORAGE_VOLUME_PATH ?? '/storage-data';
      const stats = await statfs(volumePath);
      return Number(stats.bavail) * Number(stats.bsize);
    },
  },
});
const app = createApp({
  database,
  uploads,
  webDirectory: process.env.WEB_DIST_DIR
    ? resolve(process.env.WEB_DIST_DIR)
    : fileURLToPath(new URL('../../../apps/web/dist', import.meta.url)),
});

const server = app.listen(port, '0.0.0.0', () => {
  process.stdout.write(`api listening on ${port}\n`);
});

let shuttingDown = false;
const shutdown = (): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close(() => {
    storage.destroy();
    void database.destroy().finally(() => { process.exitCode = 0; });
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
