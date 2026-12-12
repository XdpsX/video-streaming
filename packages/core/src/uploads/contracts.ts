import type { UploadExpirationPhase, UploadIdentityAlgorithm, UploadRecoverableSessionState, UploadRecoveryKind, UploadSessionState, VideoState } from './constants.js';

export type { UploadExpirationPhase, UploadIdentityAlgorithm, UploadRecoverableSessionState, UploadRecoveryKind, UploadSessionState } from './constants.js';

export interface CreateUploadSessionInput {
  idempotencyKey: string;
  title: string;
  filename: string;
  declaredSize: number;
  identityAlgorithm: UploadIdentityAlgorithm;
  identityDigest: string;
}

export interface UploadAdmission {
  videoId: string;
  sessionId: string;
  replayed: boolean;
}

export interface UploadInitializationClaim {
  sessionId: string;
  operationToken: string;
  sourceKey: string;
  storageUploadId: string | null;
}

export interface UploadSessionRecord {
  sessionId: string;
  videoId: string;
  title: string;
  state: UploadSessionState;
  sourceKey: string;
  storageUploadId: string | null;
  filename: string;
  declaredSize: number;
  partSize: number;
  identityAlgorithm: string;
  identityDigest: string;
  expiresAt: Date;
  partCount: number;
}

export interface StoredPartReceipt {
  partNumber: number;
  etag: string;
  size: number;
}

export interface PartUrlRightsWindow {
  expiresAt: Date;
  now: Date;
  uploadRightsUntil: Date;
}

export interface UploadRepository {
  findAdmission(input: CreateUploadSessionInput): Promise<UploadAdmission | null>;
  createAdmission(input: CreateUploadSessionInput): Promise<UploadAdmission>;
  claimInitialization(sessionId: string, leaseSeconds: number): Promise<UploadInitializationClaim | null>;
  attachStorageUpload(sessionId: string, operationToken: string, uploadId: string): Promise<boolean>;
  releaseInitialization(sessionId: string, operationToken: string): Promise<boolean>;
  renewInitialization(sessionId: string, operationToken: string, leaseSeconds: number): Promise<{ storageUploadId: string | null } | null>;
  getSessionRecord(sessionId: string): Promise<UploadSessionRecord | null>;
  getDatabaseNow(): Promise<Date>;
  recordPartUrlRights(sessionId: string, maxLifetimeSeconds: number): Promise<PartUrlRightsWindow | null>;
  heartbeatSession(sessionId: string): Promise<Date | null>;
  listPartReceipts(sessionId: string): Promise<StoredPartReceipt[]>;
  reconcilePartReceipts(sessionId: string, actualParts: StoredPartReceipt[]): Promise<void>;
  savePartReceipt(sessionId: string, receipt: StoredPartReceipt): Promise<'created' | 'replayed'>;
}

export interface CompletionClaim {
  sessionId: string;
  videoId: string;
  operationToken: string;
  sourceKey: string;
  storageUploadId: string;
  declaredSize: number;
  partSize: number;
  partCount: number;
  identityDigest: string;
}

export interface VerifiedUploadSource {
  size: number;
  sha256: string;
}

export interface VideoStatusRecord {
  videoId: string;
  state: VideoState;
  attemptCount: number;
  maxAttempts: number;
  canPlay: boolean;
  error: { code: string; message: string } | null;
}

export interface UploadCompletionRepository extends UploadRepository {
  getVideoStatus(videoId: string): Promise<VideoStatusRecord | null>;
  beginCompletion(sessionId: string): Promise<void>;
  claimCompletion(sessionId: string, leaseSeconds: number): Promise<CompletionClaim | null>;
  renewCompletion(sessionId: string, operationToken: string, leaseSeconds: number): Promise<boolean>;
  reconcileCompletionParts(sessionId: string, operationToken: string, parts: StoredPartReceipt[]): Promise<boolean>;
  resumeUploadAfterMissingParts(sessionId: string, operationToken: string): Promise<boolean>;
  failCompletion(sessionId: string, operationToken: string): Promise<boolean>;
  finalizeCompletion(sessionId: string, operationToken: string, source: VerifiedUploadSource): Promise<boolean>;
}

export interface ExpirationClaim {
  sessionId: string;
  videoId: string;
  operationToken: string;
  sourceKey: string;
  storageUploadId: string | null;
  expirationPhase: UploadExpirationPhase;
  uploadRightsUntil: Date | null;
  expiresAt: Date;
  terminalCleanup: boolean;
}

export interface UploadRecoveryCandidate {
  sessionId: string;
  state: UploadRecoverableSessionState;
  kind?: UploadRecoveryKind;
}

export interface UploadRecoveryRepository extends UploadCompletionRepository {
  listRecoveryCandidates(limit: number): Promise<UploadRecoveryCandidate[]>;
  claimExpiration(sessionId: string, leaseSeconds: number): Promise<ExpirationClaim | null>;
  renewExpiration(sessionId: string, operationToken: string, leaseSeconds: number): Promise<boolean>;
  advanceExpirationPhase(sessionId: string, operationToken: string, phase: UploadExpirationPhase): Promise<boolean>;
  confirmExpirationSourceDeletable(sessionId: string, operationToken: string): Promise<boolean>;
  releaseExpirationLease(sessionId: string, operationToken: string): Promise<boolean>;
  finalizeExpiration(sessionId: string, operationToken: string): Promise<boolean>;
}

export interface UploadCompletionStoragePort extends UploadStoragePort {
  completeMultipart(input: { bucket: string; key: string; uploadId: string; parts: StoredPartReceipt[]; signal?: AbortSignal }): Promise<void>;
  headSource(input: { bucket: string; key: string; signal?: AbortSignal }): Promise<{ contentLength: number; metadata: Record<string, string> }>;
  readSource(input: { bucket: string; key: string; signal?: AbortSignal }): Promise<AsyncIterable<Uint8Array> & { destroy?: (error?: Error) => void }>;
}

export interface UploadRecoveryStoragePort extends UploadCompletionStoragePort {
  deleteSource(input: { bucket: string; key: string; signal?: AbortSignal }): Promise<void>;
}

export interface UploadCompletionDependencies {
  repository: UploadCompletionRepository;
  storage: UploadCompletionStoragePort;
}

export interface UploadRecoveryDependencies {
  repository: UploadRecoveryRepository;
  storage: UploadRecoveryStoragePort;
}

export interface UploadStoragePort {
  readonly bucket: string;
  ensureBucket(signal?: AbortSignal): Promise<void>;
  createMultipart(input: { bucket: string; key: string; contentType: string; signal?: AbortSignal }): Promise<{ uploadId: string }>;
  listMultipartUploadsForKey(input: { bucket: string; key: string; signal?: AbortSignal }): Promise<Array<{ uploadId: string; initiatedAt: Date | undefined }>>;
  listParts(input: { bucket: string; key: string; uploadId: string; signal?: AbortSignal }): Promise<StoredPartReceipt[]>;
  signPart(input: { bucket: string; key: string; uploadId: string; partNumber: number; expiresInSeconds: number }): Promise<string>;
  abortMultipart(input: { bucket: string; key: string; uploadId: string; signal?: AbortSignal }): Promise<void>;
}

export interface StorageCapacity {
  availableBytes(): Promise<number>;
}
