import { Router, type RequestHandler } from 'express';
import { UPLOAD_ERROR_CODE, UPLOAD_IDENTITY_ALGORITHM, UPLOAD_POLICY, UPLOAD_SESSION_STATE, type CreateUploadSessionInput, type UploadService, type UploadSessionDetails } from '@video-streaming/core';
import { API_ERROR_CODE, HTTP_STATUS } from '../constants.js';
import { problem } from '../middleware/problems.js';

export type UploadRouteDependencies = UploadService;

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
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, 'Expected a JSON object.');
  return value as Record<string, unknown>;
}

function parseCreateInput(bodyValue: unknown, idempotencyKey: string | undefined): CreateUploadSessionInput {
  const body = objectBody(bodyValue);
  const allowed = new Set(['title', 'filename', 'declared_size', 'identity_algorithm', 'identity_digest']);
  if (Object.keys(body).some((key) => !allowed.has(key))) throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, 'Unknown request field.');
  if (!idempotencyKey || idempotencyKey.length > UPLOAD_POLICY.MAX_IDEMPOTENCY_KEY_LENGTH) throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, `Idempotency-Key must contain 1 to ${UPLOAD_POLICY.MAX_IDEMPOTENCY_KEY_LENGTH} characters.`);
  if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > UPLOAD_POLICY.MAX_VIDEO_TITLE_LENGTH) throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, `Title must contain 1 to ${UPLOAD_POLICY.MAX_VIDEO_TITLE_LENGTH} characters.`);
  if (typeof body.filename !== 'string' || !body.filename.trim() || body.filename.length > UPLOAD_POLICY.MAX_FILENAME_LENGTH) throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, `Filename must contain 1 to ${UPLOAD_POLICY.MAX_FILENAME_LENGTH} characters.`);
  if (!Number.isSafeInteger(body.declared_size) || Number(body.declared_size) < 1) throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, 'Declared size must be a positive safe integer.');
  if (Number(body.declared_size) > UPLOAD_POLICY.MAX_SOURCE_SIZE_BYTES) throw problem(HTTP_STATUS.PAYLOAD_TOO_LARGE, API_ERROR_CODE.FILE_TOO_LARGE, `Maximum video size is ${UPLOAD_POLICY.MAX_SOURCE_SIZE_BYTES} bytes.`);
  if (body.identity_algorithm !== UPLOAD_IDENTITY_ALGORITHM.SHA256 || typeof body.identity_digest !== 'string' ||
    body.identity_digest.length !== UPLOAD_POLICY.SHA256_DIGEST_LENGTH || !/^[a-f0-9]+$/.test(body.identity_digest)) {
    throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, 'File identity must be a lowercase SHA-256 digest.');
  }
  return {
    idempotencyKey,
    title: body.title,
    filename: body.filename,
    declaredSize: Number(body.declared_size),
    identityAlgorithm: UPLOAD_IDENTITY_ALGORITHM.SHA256,
    identityDigest: body.identity_digest,
  };
}

function sessionId(request: Parameters<RequestHandler>[0]): string {
  const id = request.params.sessionId;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, 'Session ID must be a UUID.');
  return id;
}

export function createUploadRouter(uploads: UploadRouteDependencies): Router {
  const router = Router();

  router.post('/upload-sessions', async (request, response, next) => {
    try {
      const input = parseCreateInput(request.body, request.get('Idempotency-Key'));
      const result = await uploads.createSession(input);
      response.status(result.replayed ? HTTP_STATUS.OK : HTTP_STATUS.CREATED).json(presentUploadSession(result));
    } catch (error) {
      next(error);
    }
  });

  router.get('/upload-sessions/:sessionId', async (request, response, next) => {
    try {
      response.status(HTTP_STATUS.OK).json(presentUploadSession(await uploads.getSession(sessionId(request))));
    } catch (error) { next(error); }
  });

  router.post('/upload-sessions/:sessionId/part-urls', async (request, response, next) => {
    try {
      const body = objectBody(request.body);
      if (Object.keys(body).some((key) => key !== 'part_numbers') || !Array.isArray(body.part_numbers)) {
        throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, 'part_numbers must be an array.');
      }
      const result = await uploads.createPartUrls(sessionId(request), body.part_numbers as number[]);
      response.status(HTTP_STATUS.OK).json(result);
    } catch (error) { next(error); }
  });

  router.get('/upload-sessions/:sessionId/parts', async (request, response, next) => {
    try {
      response.status(HTTP_STATUS.OK).json(await uploads.getParts(sessionId(request)));
    } catch (error) { next(error); }
  });

  router.put('/upload-sessions/:sessionId/parts/:partNumber', async (request, response, next) => {
    try {
      const number = Number(request.params.partNumber);
      const body = objectBody(request.body);
      if (Object.keys(body).some((key) => !['etag', 'size'].includes(key))) throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, 'Unknown receipt field.');
      if (typeof body.etag !== 'string' || !Number.isSafeInteger(body.size)) throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, 'Receipt must include an ETag and byte size.');
      const result = await uploads.reportPartReceipt(sessionId(request), number, body.etag, Number(body.size));
      response.status(HTTP_STATUS.OK).json(result);
    } catch (error) { next(error); }
  });

  router.post('/upload-sessions/:sessionId/heartbeat', async (request, response, next) => {
    try {
      response.status(HTTP_STATUS.OK).json(await uploads.heartbeat(sessionId(request)));
    } catch (error) { next(error); }
  });

  router.post('/upload-sessions/:sessionId/complete', async (request, response, next) => {
    try {
      const result = await uploads.complete(sessionId(request));
      response.status(result.state === UPLOAD_SESSION_STATE.COMPLETED ? HTTP_STATUS.OK : HTTP_STATUS.ACCEPTED).json(presentUploadSession(result));
    } catch (error) { next(error); }
  });

  router.get('/videos/:videoId', async (request, response, next) => {
    try {
      const id = request.params.videoId;
      if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        throw problem(HTTP_STATUS.BAD_REQUEST, UPLOAD_ERROR_CODE.INVALID_REQUEST, 'Video ID must be a UUID.');
      }
      const status = await uploads.getVideoStatus(id);
      response.status(HTTP_STATUS.OK).json({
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

