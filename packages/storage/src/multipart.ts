import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  PutBucketCorsCommand,
  S3Client,
  UploadPartCommand,
  type CompletedPart,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';
import type { StorageConfig } from './config.js';

export interface MultipartPart {
  partNumber: number;
  etag: string;
  size: number;
}

export interface PartReceipt {
  partNumber: number;
  etag: string;
}

export interface UploadStorage {
  readonly bucket: string;
  ensureBucket(signal?: AbortSignal): Promise<void>;
  createMultipart(input: { bucket: string; key: string; contentType: string; signal?: AbortSignal }): Promise<{ uploadId: string }>;
  listMultipartUploadsForKey(input: { bucket: string; key: string; signal?: AbortSignal }): Promise<Array<{ uploadId: string; initiatedAt: Date | undefined }>>;
  listParts(input: { bucket: string; key: string; uploadId: string; signal?: AbortSignal }): Promise<MultipartPart[]>;
  signPart(input: { bucket: string; key: string; uploadId: string; partNumber: number; expiresInSeconds: number }): Promise<string>;
  completeMultipart(input: { bucket: string; key: string; uploadId: string; parts: PartReceipt[]; signal?: AbortSignal }): Promise<void>;
  headSource(input: { bucket: string; key: string; signal?: AbortSignal }): Promise<{ contentLength: number; etag: string | undefined; metadata: Record<string, string> }>;
  readSource(input: { bucket: string; key: string; signal?: AbortSignal }): Promise<Readable>;
  abortMultipart(input: { bucket: string; key: string; uploadId: string; signal?: AbortSignal }): Promise<void>;
  deleteSource(input: { bucket: string; key: string; signal?: AbortSignal }): Promise<void>;
  destroy(): void;
}

function boundedSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function requiredEtag(value: string | undefined): string {
  if (!value) throw new Error('Storage returned a multipart part without an ETag.');
  return value;
}

export function createUploadStorage(config: StorageConfig): UploadStorage {
  const common = {
    region: 'us-east-1',
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED' as const,
    maxAttempts: 2,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  };
  const internalClient = new S3Client({ ...common, endpoint: config.internalEndpoint });
  const browserClient = new S3Client({ ...common, endpoint: config.browserEndpoint });

  async function send<T>(client: S3Client, command: unknown, signal?: AbortSignal): Promise<T> {
    return await client.send(command as never, { abortSignal: boundedSignal(signal, config.requestTimeoutMs) }) as T;
  }

  return {
    bucket: config.bucket,
    async ensureBucket(signal) {
      try {
        await send(internalClient, new HeadBucketCommand({ Bucket: config.bucket }), signal);
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        const name = (error as { name?: string }).name;
        if (status !== 404 && name !== 'NotFound' && name !== 'NoSuchBucket') throw error;
        try {
          await send(internalClient, new CreateBucketCommand({ Bucket: config.bucket }), signal);
        } catch (createError) {
          const createStatus = (createError as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
          const createName = (createError as { name?: string }).name;
          if (createStatus !== 409 && createName !== 'BucketAlreadyOwnedByYou') throw createError;
        }
      }
      await send(internalClient, new PutBucketCorsCommand({
        Bucket: config.bucket,
        CORSConfiguration: {
          CORSRules: [{
            AllowedHeaders: ['*'],
            AllowedMethods: ['PUT', 'GET', 'HEAD'],
            AllowedOrigins: config.corsOrigins,
            ExposeHeaders: ['ETag'],
            MaxAgeSeconds: 300,
          }],
        },
      }), signal);
    },
    async createMultipart({ bucket, key, contentType, signal }) {
      const result = await send<{ UploadId?: string }>(internalClient,
        new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: contentType }), signal);
      if (!result.UploadId) throw new Error('Storage returned no multipart upload ID.');
      return { uploadId: result.UploadId };
    },
    async listMultipartUploadsForKey({ bucket, key, signal }) {
      const matches: Array<{ uploadId: string; initiatedAt: Date | undefined }> = [];
      let keyMarker: string | undefined;
      let uploadIdMarker: string | undefined;
      for (;;) {
        const result = await send<{
          IsTruncated?: boolean;
          NextKeyMarker?: string;
          NextUploadIdMarker?: string;
          Uploads?: Array<{ Key?: string; UploadId?: string; Initiated?: Date }>;
        }>(internalClient, new ListMultipartUploadsCommand({
          Bucket: bucket,
          Prefix: key,
          KeyMarker: keyMarker,
          UploadIdMarker: uploadIdMarker,
        }), signal);
        for (const upload of result.Uploads ?? []) {
          if (upload.Key === key && upload.UploadId) matches.push({ uploadId: upload.UploadId, initiatedAt: upload.Initiated });
        }
        if (!result.IsTruncated) break;
        if (!result.NextKeyMarker && !result.NextUploadIdMarker) {
          throw new Error('Storage multipart listing was truncated without continuation markers.');
        }
        keyMarker = result.NextKeyMarker;
        uploadIdMarker = result.NextUploadIdMarker;
      }
      return matches;
    },
    async listParts({ bucket, key, uploadId, signal }) {
      const parts: MultipartPart[] = [];
      let partNumberMarker: string | undefined;
      for (;;) {
        const result = await send<{
          IsTruncated?: boolean;
          NextPartNumberMarker?: number;
          Parts?: Array<{ PartNumber?: number; ETag?: string; Size?: number }>;
        }>(internalClient, new ListPartsCommand({ Bucket: bucket, Key: key, UploadId: uploadId, PartNumberMarker: partNumberMarker }), signal);
        for (const part of result.Parts ?? []) {
          if (!part.PartNumber || part.Size === undefined) throw new Error('Storage returned a malformed uploaded-part record.');
          parts.push({ partNumber: part.PartNumber, etag: requiredEtag(part.ETag), size: part.Size });
        }
        if (!result.IsTruncated) break;
        if (result.NextPartNumberMarker === undefined) {
          throw new Error('Storage part listing was truncated without a continuation marker.');
        }
        partNumberMarker = String(result.NextPartNumberMarker);
      }
      return parts.sort((left, right) => left.partNumber - right.partNumber);
    },
    async signPart({ bucket, key, uploadId, partNumber, expiresInSeconds }) {
      if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) {
        throw new TypeError('Part number must be between 1 and 10000.');
      }
      if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 300) {
        throw new TypeError('Signed upload URLs must expire within 300 seconds.');
      }
      return getSignedUrl(browserClient, new UploadPartCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }), { expiresIn: expiresInSeconds });
    },
    async completeMultipart({ bucket, key, uploadId, parts, signal }) {
      const sorted = [...parts].sort((left, right) => left.partNumber - right.partNumber);
      if (sorted.some((part, index) => !Number.isInteger(part.partNumber) || part.partNumber !== index + 1 || !part.etag)) {
        throw new TypeError('Multipart completion requires contiguous part numbers starting at one and non-empty ETags.');
      }
      const completedParts: CompletedPart[] = sorted.map(({ partNumber, etag }) => ({ PartNumber: partNumber, ETag: etag }));
      await send(internalClient, new CompleteMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: { Parts: completedParts },
      }), signal);
    },
    async headSource({ bucket, key, signal }) {
      const result = await send<{ ContentLength?: number; ETag?: string; Metadata?: Record<string, string> }>(
        internalClient, new HeadObjectCommand({ Bucket: bucket, Key: key }), signal);
      if (result.ContentLength === undefined) throw new Error('Storage object has no content length.');
      return { contentLength: result.ContentLength, etag: result.ETag, metadata: result.Metadata ?? {} };
    },
    async readSource({ bucket, key, signal }) {
      const result = await send<{ Body?: Readable }>(internalClient, new GetObjectCommand({ Bucket: bucket, Key: key }), signal);
      if (!result.Body) throw new Error('Storage returned an empty object body.');
      return result.Body;
    },
    async abortMultipart({ bucket, key, uploadId, signal }) {
      await send(internalClient, new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }), signal);
    },
    async deleteSource({ bucket, key, signal }) {
      await send(internalClient, new DeleteObjectCommand({ Bucket: bucket, Key: key }), signal);
    },
    destroy() {
      internalClient.destroy();
      browserClient.destroy();
    },
  };
}
