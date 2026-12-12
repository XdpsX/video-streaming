import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { UPLOAD_ERROR_CODE, UploadDomainError, type UploadErrorCode } from '@video-streaming/core';
import { API_ERROR_CODE, HTTP_STATUS } from '../constants.js';

interface ProblemShape {
  status: number;
  code: string;
  title: string;
  detail: string;
  retryable: boolean;
}

class HttpProblemError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryable = false) {
    super(message);
  }
}

const domainStatuses: Record<UploadErrorCode, number> = {
  [UPLOAD_ERROR_CODE.NOT_FOUND]: HTTP_STATUS.NOT_FOUND,
  [UPLOAD_ERROR_CODE.INVALID_STATE]: HTTP_STATUS.CONFLICT,
  [UPLOAD_ERROR_CODE.UPLOAD_EXPIRED]: HTTP_STATUS.GONE,
  [UPLOAD_ERROR_CODE.INVALID_PART]: HTTP_STATUS.UNPROCESSABLE_ENTITY,
  [UPLOAD_ERROR_CODE.CAPACITY_FULL]: HTTP_STATUS.SERVICE_UNAVAILABLE,
  [UPLOAD_ERROR_CODE.IDEMPOTENCY_CONFLICT]: HTTP_STATUS.CONFLICT,
  [UPLOAD_ERROR_CODE.INVALID_REQUEST]: HTTP_STATUS.BAD_REQUEST,
  [UPLOAD_ERROR_CODE.STORAGE_UNAVAILABLE]: HTTP_STATUS.SERVICE_UNAVAILABLE,
  [UPLOAD_ERROR_CODE.PARTS_INCOMPLETE]: HTTP_STATUS.CONFLICT,
  [UPLOAD_ERROR_CODE.SOURCE_IDENTITY_MISMATCH]: HTTP_STATUS.UNPROCESSABLE_ENTITY,
};

function shape(error: unknown): ProblemShape {
  if (error instanceof HttpProblemError) {
    return { status: error.status, code: error.code, title: error.code.replaceAll('_', ' '), detail: error.message, retryable: error.retryable };
  }
  if (error instanceof UploadDomainError) {
    return { status: domainStatuses[error.code], code: error.code, title: error.code.replaceAll('_', ' '), detail: error.message, retryable: error.retryable };
  }
  const typed = error as { type?: string; status?: number; message?: string };
  if (typed?.type === 'entity.too.large' && typed?.status === HTTP_STATUS.PAYLOAD_TOO_LARGE) {
    return { status: HTTP_STATUS.PAYLOAD_TOO_LARGE, code: API_ERROR_CODE.FILE_TOO_LARGE, title: 'Request too large', detail: 'The request exceeds the permitted size.', retryable: false };
  }
  if (error instanceof SyntaxError && typed?.type === 'entity.parse.failed' && typed?.status === HTTP_STATUS.BAD_REQUEST) {
    return { status: HTTP_STATUS.BAD_REQUEST, code: UPLOAD_ERROR_CODE.INVALID_REQUEST, title: 'Invalid request', detail: 'Request is malformed.', retryable: false };
  }
  return { status: HTTP_STATUS.INTERNAL_SERVER_ERROR, code: API_ERROR_CODE.INTERNAL_ERROR, title: 'Internal server error', detail: 'The request could not be completed.', retryable: false };
}

export const assignRequestId: RequestHandler = (_request, response, next) => {
  response.locals.requestId = randomUUID();
  next();
};

export const problemHandler: ErrorRequestHandler = (error: unknown, _request, response: Response, next) => {
  void next;
  const problem = shape(error);
  const requestId = String(response.locals.requestId ?? randomUUID());
  if (problem.status === 500) console.error({ request_id: requestId, code: problem.code });
  if (problem.retryable) response.setHeader('Retry-After', '5');
  response.status(problem.status).type('application/problem+json').json({
    type: 'about:blank',
    title: problem.title,
    status: problem.status,
    detail: problem.detail,
    code: problem.code,
    retryable: problem.retryable,
    request_id: requestId,
  });
};

export function problem(status: number, code: string, message: string, retryable = false): Error {
  return new HttpProblemError(status, code, message, retryable);
}
