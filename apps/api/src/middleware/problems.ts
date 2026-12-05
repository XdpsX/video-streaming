import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { UploadDomainError, type UploadErrorCode } from '@video-streaming/core';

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
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  UPLOAD_EXPIRED: 410,
  INVALID_PART: 422,
  CAPACITY_FULL: 503,
  IDEMPOTENCY_CONFLICT: 409,
  INVALID_REQUEST: 400,
  STORAGE_UNAVAILABLE: 503,
  PARTS_INCOMPLETE: 409,
  SOURCE_IDENTITY_MISMATCH: 422,
};

function shape(error: unknown): ProblemShape {
  if (error instanceof HttpProblemError) {
    return { status: error.status, code: error.code, title: error.code.replaceAll('_', ' '), detail: error.message, retryable: error.retryable };
  }
  if (error instanceof UploadDomainError) {
    return { status: domainStatuses[error.code], code: error.code, title: error.code.replaceAll('_', ' '), detail: error.message, retryable: error.retryable };
  }
  const typed = error as { type?: string; status?: number; message?: string };
  if (typed?.type === 'entity.too.large' && typed?.status === 413) {
    return { status: 413, code: 'FILE_TOO_LARGE', title: 'Request too large', detail: 'The request exceeds the permitted size.', retryable: false };
  }
  if (error instanceof SyntaxError && typed?.type === 'entity.parse.failed' && typed?.status === 400) {
    return { status: 400, code: 'INVALID_REQUEST', title: 'Invalid request', detail: 'Request is malformed.', retryable: false };
  }
  return { status: 500, code: 'INTERNAL_ERROR', title: 'Internal server error', detail: 'The request could not be completed.', retryable: false };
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
