export type UploadErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_STATE'
  | 'UPLOAD_EXPIRED'
  | 'INVALID_PART'
  | 'CAPACITY_FULL'
  | 'IDEMPOTENCY_CONFLICT'
  | 'INVALID_REQUEST'
  | 'STORAGE_UNAVAILABLE'
  | 'PARTS_INCOMPLETE'
  | 'SOURCE_IDENTITY_MISMATCH';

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
