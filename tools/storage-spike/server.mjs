import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { URL } from 'node:url';
import express from 'express';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const port = Number(process.env.STORAGE_SPIKE_PORT ?? 3100);
const endpoint = process.env.S3_BROWSER_ENDPOINT ?? 'http://127.0.0.1:8334';
const bucket = process.env.S3_BUCKET ?? 'video-streaming';
const client = new S3Client({
  endpoint,
  region: 'us-east-1',
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY ?? 'local-dev-access',
    secretAccessKey: process.env.S3_SECRET_KEY ?? 'local-dev-secret-change-me',
  },
});
const app = express();
const sessions = new Map();
const expectedParts = [
  Buffer.alloc(5 * 1024 * 1024, 65),
  Buffer.alloc(5 * 1024 * 1024, 66),
  Buffer.alloc(256 * 1024, 67),
];
const expectedObject = Buffer.concat(expectedParts);
const expectedSha256 = createHash('sha256').update(expectedObject).digest('hex');

app.use(express.json({ limit: '16kb' }));
app.get('/', async (_request, response) => {
  response.type('html').send(await readFile(new URL('./index.html', import.meta.url), 'utf8'));
});

app.post('/api/start', async (_request, response, next) => {
  try {
    const id = randomUUID();
    const key = `m0-storage-spike/${id}.bin`;
    const { UploadId } = await client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: key }));
    if (!UploadId) throw new Error('Storage returned no multipart upload ID.');
    sessions.set(id, { key, uploadId: UploadId, completed: false });
    const parts = await Promise.all(expectedParts.map(async (_part, index) => ({
      number: index + 1,
      url: await getSignedUrl(client, new UploadPartCommand({
        Bucket: bucket,
        Key: key,
        UploadId,
        PartNumber: index + 1,
      }), { expiresIn: 300 }),
    })));
    response.json({ id, parts, partSizes: expectedParts.map((part) => part.byteLength), expectedSha256 });
  } catch (error) {
    next(error);
  }
});

app.post('/api/complete/:id', async (request, response, next) => {
  try {
    const session = sessions.get(request.params.id);
    if (!session) return response.status(404).json({ error: 'Unknown spike session.' });
    const parts = request.body.parts;
    if (!Array.isArray(parts) || parts.length !== 3 || parts.some((part) => !part.ETag || !part.PartNumber)) {
      return response.status(400).json({ error: 'Exactly three ETags and part numbers are required.' });
    }
    await client.send(new CompleteMultipartUploadCommand({
      Bucket: bucket,
      Key: session.key,
      UploadId: session.uploadId,
      MultipartUpload: { Parts: parts },
    }));
    session.completed = true;
    response.json({ completed: true, key: session.key });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/session/:id', async (request, response, next) => {
  try {
    const session = sessions.get(request.params.id);
    if (!session) return response.status(404).json({ error: 'Unknown spike session.' });
    if (session.completed) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: session.key }));
    } else {
      await client.send(new AbortMultipartUploadCommand({
        Bucket: bucket,
        Key: session.key,
        UploadId: session.uploadId,
      }));
    }
    sessions.delete(request.params.id);
    response.json({ cleaned: true });
  } catch (error) {
    next(error);
  }
});

app.get('/api/check/:id', async (request, response, next) => {
  try {
    const session = sessions.get(request.params.id);
    if (!session) return response.status(404).json({ error: 'Unknown spike session.' });
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: session.key }));
    const received = Buffer.from(await object.Body.transformToByteArray());
    const actualSha256 = createHash('sha256').update(received).digest('hex');
    response.json({
      persisted: actualSha256 === expectedSha256,
      bytes: received.byteLength,
      expectedSha256,
      actualSha256,
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/negative-urls', async (_request, response, next) => {
  try {
    const key = `m0-storage-spike/negative-${randomUUID()}.txt`;
    const command = new PutObjectCommand({ Bucket: bucket, Key: key });
    const valid = await getSignedUrl(client, command, { expiresIn: 60 });
    const tampered = new URL(valid);
    const signature = tampered.searchParams.get('X-Amz-Signature');
    if (!signature) throw new Error('Generated presigned URL has no v4 signature.');
    tampered.searchParams.set('X-Amz-Signature', `${signature[0] === '0' ? '1' : '0'}${signature.slice(1)}`);
    const expiresSoon = await getSignedUrl(client, command, { expiresIn: 1 });
    response.json({ tampered: tampered.toString(), expiresSoon });
  } catch (error) {
    next(error);
  }
});

app.use((error, _request, response, _next) => {
  void _next;
  const status = error?.$metadata?.httpStatusCode ?? 500;
  response.status(status).json({ error: error?.name ?? 'StorageSpikeError', message: error?.message ?? 'Storage spike request failed.' });
});

async function initialize() {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (error?.$metadata?.httpStatusCode !== 404 && error?.name !== 'NotFound' && error?.name !== 'NoSuchBucket') throw error;
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  }
  await client.send(new PutBucketCorsCommand({
    Bucket: bucket,
    CORSConfiguration: {
      CORSRules: [{
        AllowedHeaders: ['*'],
        AllowedMethods: ['PUT', 'GET', 'HEAD'],
        AllowedOrigins: ['http://localhost:3100'],
        ExposeHeaders: ['ETag'],
        MaxAgeSeconds: 300,
      }],
    },
  }));
  app.listen(port, '127.0.0.1', () => {
    process.stdout.write(`storage spike page: http://localhost:${port}\n`);
    process.stdout.write(`bucket: ${bucket}; object prefix: m0-storage-spike/\n`);
  });
}

void initialize().catch((error) => {
  process.stderr.write(`storage spike initialization failed: ${error?.name ?? 'Error'}: ${error?.message ?? error}\n`);
  process.exitCode = 1;
});
