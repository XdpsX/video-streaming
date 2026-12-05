import express, { type Express } from 'express';
import type { Database } from '@video-streaming/db';
import type { StorageCapacity, UploadCompletionDependencies, UploadDependencies } from '@video-streaming/core';
import { assignRequestId, problem, problemHandler } from './middleware/problems.js';
import { createUploadRouter } from './routes/uploads.js';

export interface AppDependencies {
  database: Database;
  uploads: UploadDependencies;
  completion?: UploadCompletionDependencies;
  capacity: StorageCapacity;
  webDirectory?: string;
}

export function createApp(dependencies: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(assignRequestId);
  app.use(express.json({ limit: '16kb', strict: true }));

  app.get('/health/live', (_request, response) => {
    response.status(200).json({ status: 'live' });
  });

  app.get('/health/ready', async (_request, response) => {
    try {
      await dependencies.database.raw('select 1');
      response.status(200).json({ status: 'ready', dependencies: { postgres: 'ready' } });
    } catch {
      response.status(503).json({ status: 'not_ready', dependencies: { postgres: 'unavailable' } });
    }
  });

  app.use('/api/v1', createUploadRouter({
    ...dependencies.uploads,
    capacity: dependencies.capacity,
    ...(dependencies.completion ? { completion: dependencies.completion } : {}),
  }));
  if (dependencies.webDirectory) {
    app.use(express.static(dependencies.webDirectory, { index: 'index.html', fallthrough: true, dotfiles: 'deny' }));
  }
  app.use((_request, _response, next) => next(problem(404, 'NOT_FOUND', 'Route was not found.')));
  app.use(problemHandler);
  return app;
}
