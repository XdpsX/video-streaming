import { Router, type RequestHandler } from 'express';
import type { CreateUploadSessionInput, StorageCapacity, UploadCompletionDependencies, UploadSessionDetails } from '@video-streaming/core';
import {
  completeUpload,
  createPartUrls,
  createUploadSession,
  getUploadParts,
  getUploadSession,
  heartbeat,
  getVideoStatus,
  reportPartReceipt,
  type UploadDependencies,
} from '@video-streaming/core';
import { problem } from '../middleware/problems.js';

export type UploadRouteDependencies = UploadDependencies & { capacity: StorageCapacity; completion?: UploadCompletionDependencies };

function presentUploadSession(session: UploadSessionDetails) {
  return {
    video_id: session.videoId,
    session_id: session.sessionId,
    state: session.state,
    status_url: `/api/v1/upload-sessions/${session.sessionId}`,
    expires_at: session.expiresAt.toISOString(),
    declared_size: session.declaredSize,
    part_size: session.partSize,
    part_count: session.partCount,
  };
}

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw problem(400, 'INVALID_REQUEST', 'Expected a JSON object.');
  return value as Record<string, unknown>;
}

function parseCreateInput(bodyValue: unknown, idempotencyKey: string | undefined): CreateUploadSessionInput {
  const body = objectBody(bodyValue);
  const allowed = new Set(['title', 'filename', 'declared_size', 'identity_algorithm', 'identity_digest']);
  if (Object.keys(body).some((key) => !allowed.has(key))) throw problem(400, 'INVALID_REQUEST', 'Unknown request field.');
  if (!idempotencyKey || idempotencyKey.length > 200) throw problem(400, 'INVALID_REQUEST', 'Idempotency-Key must contain 1 to 200 characters.');
  if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 120) throw problem(400, 'INVALID_REQUEST', 'Title must contain 1 to 120 characters.');
  if (typeof body.filename !== 'string' || !body.filename.trim() || body.filename.length > 255) throw problem(400, 'INVALID_REQUEST', 'Filename must contain 1 to 255 characters.');
  if (!Number.isSafeInteger(body.declared_size) || Number(body.declared_size) < 1) throw problem(400, 'INVALID_REQUEST', 'Declared size must be a positive safe integer.');
  if (Number(body.declared_size) > 500_000_000) throw problem(413, 'FILE_TOO_LARGE', 'Maximum video size is 500,000,000 bytes.');
  if (body.identity_algorithm !== 'sha256' || typeof body.identity_digest !== 'string' || !/^[a-f0-9]{64}$/.test(body.identity_digest)) {
    throw problem(400, 'INVALID_REQUEST', 'File identity must be a lowercase SHA-256 digest.');
  }
  return {
    idempotencyKey,
    title: body.title,
    filename: body.filename,
    declaredSize: Number(body.declared_size),
    identityAlgorithm: 'sha256',
    identityDigest: body.identity_digest,
  };
}

function sessionId(request: Parameters<RequestHandler>[0]): string {
  const id = request.params.sessionId;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw problem(400, 'INVALID_REQUEST', 'Session ID must be a UUID.');
  return id;
}

export function createUploadRouter(dependencies: UploadRouteDependencies): Router {
  const router = Router();
  const { capacity, completion, ...serviceDependencies } = dependencies;

  router.post('/upload-sessions', async (request, response, next) => {
    try {
      const input = parseCreateInput(request.body, request.get('Idempotency-Key'));
      const result = await createUploadSession({ ...serviceDependencies, capacity, input });
      response.status(result.replayed ? 200 : 201).json(presentUploadSession(result));
    } catch (error) {
      next(error);
    }
  });

  router.get('/upload-sessions/:sessionId', async (request, response, next) => {
    try {
      response.status(200).json(presentUploadSession(await getUploadSession({ ...serviceDependencies, sessionId: sessionId(request) })));
    } catch (error) { next(error); }
  });

  router.post('/upload-sessions/:sessionId/part-urls', async (request, response, next) => {
    try {
      const body = objectBody(request.body);
      if (Object.keys(body).some((key) => key !== 'part_numbers') || !Array.isArray(body.part_numbers)) {
        throw problem(400, 'INVALID_REQUEST', 'part_numbers must be an array.');
      }
      const result = await createPartUrls({
        ...serviceDependencies,
        sessionId: sessionId(request),
        partNumbers: body.part_numbers as number[],
      });
      response.status(200).json(result);
    } catch (error) { next(error); }
  });

  router.get('/upload-sessions/:sessionId/parts', async (request, response, next) => {
    try {
      response.status(200).json(await getUploadParts({ ...serviceDependencies, sessionId: sessionId(request) }));
    } catch (error) { next(error); }
  });

  router.put('/upload-sessions/:sessionId/parts/:partNumber', async (request, response, next) => {
    try {
      const number = Number(request.params.partNumber);
      const body = objectBody(request.body);
      if (Object.keys(body).some((key) => !['etag', 'size'].includes(key))) throw problem(400, 'INVALID_REQUEST', 'Unknown receipt field.');
      if (typeof body.etag !== 'string' || !Number.isSafeInteger(body.size)) throw problem(400, 'INVALID_REQUEST', 'Receipt must include an ETag and byte size.');
      const result = await reportPartReceipt({
        ...serviceDependencies,
        sessionId: sessionId(request),
        partNumber: number,
        etag: body.etag,
        size: Number(body.size),
      });
      response.status(200).json(result);
    } catch (error) { next(error); }
  });

  router.post('/upload-sessions/:sessionId/heartbeat', async (request, response, next) => {
    try {
      response.status(200).json(await heartbeat({ ...serviceDependencies, sessionId: sessionId(request) }));
    } catch (error) { next(error); }
  });

  router.post('/upload-sessions/:sessionId/complete', async (request, response, next) => {
    try {
      if (!completion) throw problem(503, 'STORAGE_UNAVAILABLE', 'Upload completion is not configured.', true);
      const result = await completeUpload(completion, sessionId(request));
      response.status(result.state === 'COMPLETED' ? 200 : 202).json(presentUploadSession(result));
    } catch (error) { next(error); }
  });

  router.get('/videos/:videoId', async (request, response, next) => {
    try {
      if (!completion) throw problem(503, 'STORAGE_UNAVAILABLE', 'Video status is not configured.', true);
      const id = request.params.videoId;
      if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        throw problem(400, 'INVALID_REQUEST', 'Video ID must be a UUID.');
      }
      const status = await getVideoStatus(completion, id);
      response.status(200).json({
        video_id: status.videoId,
        state: status.state,
        attempt_count: status.attemptCount,
        max_attempts: status.maxAttempts,
        can_play: status.canPlay,
        error: status.error,
      });
    } catch (error) { next(error); }
  });

  return router;
}

