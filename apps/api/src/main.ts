import express from 'express';
import { createDatabase } from '@video-streaming/db';

const app = express();
const port = Number(process.env.API_PORT ?? 3000);
const database = createDatabase();

app.get('/health/live', (_request, response) => {
  response.status(200).json({ status: 'live' });
});

app.get('/health/ready', async (_request, response) => {
  try {
    await database.raw('select 1');
    response.status(200).json({ status: 'ready', dependencies: { postgres: 'ready' } });
  } catch {
    response.status(503).json({ status: 'not_ready', dependencies: { postgres: 'unavailable' } });
  }
});

const server = app.listen(port, '0.0.0.0', () => {
  process.stdout.write(`api listening on ${port}\n`);
});

const shutdown = (): void => {
  server.close(() => {
    void database.destroy().finally(() => process.exit(0));
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
