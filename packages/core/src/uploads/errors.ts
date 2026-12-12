import type { UploadErrorCode } from './constants.js';

export type { UploadErrorCode } from './constants.js';

export class UploadDomainError extends Error {
  constructor(
    readonly code: UploadErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'UploadDomainError';
  }
}
