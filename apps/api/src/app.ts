import express, { type Express } from 'express';
import type { Database } from '@video-streaming/db';
import { UPLOAD_ERROR_CODE, type UploadService } from '@video-streaming/core';
import { HTTP_STATUS, JSON_BODY_LIMIT } from './constants.js';
import { assignRequestId, problem, problemHandler } from './middleware/problems.js';
import { createUploadRouter } from './routes/uploads.js';

export interface AppDependencies {
  database: Database;
  uploads: UploadService;
  webDirectory?: string;
}

export function createApp(dependencies: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(assignRequestId);
  app.use(express.json({ limit: JSON_BODY_LIMIT, strict: true }));

  app.get('/health/live', (_request, response) => {
    response.status(HTTP_STATUS.OK).json({ status: 'live' });
  });

  app.get('/health/ready', async (_request, response) => {
    try {
      await dependencies.database.raw('select 1');
      response.status(HTTP_STATUS.OK).json({ status: 'ready', dependencies: { postgres: 'ready' } });
    } catch {
      response.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({ status: 'not_ready', dependencies: { postgres: 'unavailable' } });
    }
  });

  app.use('/api/v1', createUploadRouter(dependencies.uploads));
  if (dependencies.webDirectory) {
    app.use(express.static(dependencies.webDirectory, { index: 'index.html', fallthrough: true, dotfiles: 'deny' }));
  }
  app.use((_request, _response, next) => next(problem(HTTP_STATUS.NOT_FOUND, UPLOAD_ERROR_CODE.NOT_FOUND, 'Route was not found.')));
  app.use(problemHandler);
  return app;
}
