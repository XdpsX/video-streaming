export type UploadSessionState =
  | 'CREATING'
  | 'UPLOADING'
  | 'COMPLETING'
  | 'COMPLETED'
  | 'EXPIRING'
  | 'EXPIRED'
  | 'FAILED';

export interface CreateUploadSessionRequest {
  title: string;
  filename: string;
  declared_size: number;
  identity_algorithm: 'sha256';
  identity_digest: string;
}

export interface UploadProgress {
  phase: 'hashing' | 'creating' | 'uploading' | 'waiting';
  completedBytes: number;
  totalBytes: number;
  detail: string;
}

export const UPLOAD_PART_SIZE_BYTES = 16_777_216;
export const MAX_UPLOAD_SIZE_BYTES = 500_000_000;
export const MAX_UPLOAD_PARTS = 30;
