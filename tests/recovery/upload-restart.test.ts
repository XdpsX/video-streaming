import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { createStorage, loadStorageConfig, type UploadStorage } from '@video-streaming/storage';

let storage: UploadStorage;

before(async () => {
  storage = createStorage(loadStorageConfig());
  await storage.ensureBucket();
});

after(() => {
  storage.destroy();
});

function startHeldPut(urlString: string, partBytes: Buffer) {
  const url = new URL(urlString);
  let releaseBody!: () => void;
  const bodyReleased = new Promise<void>((resolve) => { releaseBody = resolve; });
  let storageAccepted!: () => void;
  const started = new Promise<void>((resolve) => { storageAccepted = resolve; });
  const midpoint = Math.floor(partBytes.byteLength / 2);

  const response = new Promise<{ status: number | undefined; body: string; etag: string | undefined }>((resolve, reject) => {
    const request = http.request({
      hostname: url.hostname,
      port: Number(url.port),
      path: `${url.pathname}${url.search}`,
      method: 'PUT',
      headers: {
        'Content-Length': String(partBytes.byteLength),
        Expect: '100-continue',
      },
    }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        resolve({
          status: incoming.statusCode,
          body: Buffer.concat(chunks).toString('utf8'),
          etag: incoming.headers.etag,
        });
      });
    });
    request.on('error', reject);
    request.on('continue', () => {
      storageAccepted();
      request.write(partBytes.subarray(0, midpoint));
    });

    void bodyReleased.then(() => {
      request.end(partBytes.subarray(midpoint));
    });
  });

  return { started, releaseBody, response };
}

function errorName(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'name' in error ? String((error as { name: unknown }).name) : undefined;
}

function errorStatus(error: unknown): number | undefined {
  return error && typeof error === 'object' && '$metadata' in error
    ? (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
    : undefined;
}

test('SeaweedFS abort revokes held and retried URLs, while expiry or NoSuchUpload alone does not prove cleanup', async () => {
  const key = `recovery-revocation-tests/${randomUUID()}/source`;
  const upload = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });

  try {
    const longUrl = await storage.signPart({ bucket: storage.bucket, key, uploadId: upload.uploadId, partNumber: 1, expiresInSeconds: 60 });
    const shortUrl = await storage.signPart({ bucket: storage.bucket, key, uploadId: upload.uploadId, partNumber: 2, expiresInSeconds: 2 });

    // Hold an accepted in-flight PUT, abort the multipart upload, then finish the PUT body.
    const held = startHeldPut(longUrl, Buffer.alloc(64 * 1024, 0x41));
    await held.started;
    await storage.abortMultipart({ bucket: storage.bucket, key, uploadId: upload.uploadId });
    held.releaseBody();
    const heldResult = await held.response;
    assert.equal(heldResult.status, 404);
    assert.match(heldResult.body, /NoSuchUpload/);

    // Retrying the unexpired signed URL fails with NoSuchUpload after abort.
    const retryBeforeDeadline = await fetch(longUrl, { method: 'PUT', body: Buffer.alloc(1024, 0x42) });
    assert.equal(retryBeforeDeadline.status, 404);
    assert.match(await retryBeforeDeadline.text(), /NoSuchUpload/);

    // Retrying after the signed URL's own deadline fails with AccessDenied (Request has expired).
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const retryAfterDeadline = await fetch(shortUrl, { method: 'PUT', body: Buffer.alloc(1024, 0x43) });
    assert.equal(retryAfterDeadline.status, 403);
    assert.match(await retryAfterDeadline.text(), /Request has expired/);

    assert.deepEqual(await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key }), []);
    await assert.rejects(
      storage.listParts({ bucket: storage.bucket, key, uploadId: upload.uploadId }),
      (error: unknown) => errorName(error) === 'NoSuchUpload',
    );
    await assert.rejects(
      storage.headSource({ bucket: storage.bucket, key }),
      (error: unknown) => errorName(error) === 'NotFound' || errorStatus(error) === 404,
    );
  } finally {
    await storage.abortMultipart({ bucket: storage.bucket, key, uploadId: upload.uploadId }).catch(() => undefined);
    await storage.deleteSource({ bucket: storage.bucket, key }).catch(() => undefined);
  }
});

test('SeaweedFS signature expiry alone does not stop an already-accepted PUT without abort', async () => {
  const key = `recovery-revocation-tests/${randomUUID()}/source`;
  const upload = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });

  try {
    const shortUrl = await storage.signPart({ bucket: storage.bucket, key, uploadId: upload.uploadId, partNumber: 1, expiresInSeconds: 2 });
    const held = startHeldPut(shortUrl, Buffer.alloc(64 * 1024, 0x44));
    await held.started;
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    held.releaseBody();
    const result = await held.response;
    assert.equal(result.status, 200);
    assert.ok(result.etag);
    const parts = await storage.listParts({ bucket: storage.bucket, key, uploadId: upload.uploadId });
    assert.equal(parts.length, 1);
  } finally {
    await storage.abortMultipart({ bucket: storage.bucket, key, uploadId: upload.uploadId }).catch(() => undefined);
    await storage.deleteSource({ bucket: storage.bucket, key }).catch(() => undefined);
  }
});

test('aborting only one uploadId or observing NoSuchUpload misses sibling uploads and assembled objects', async () => {
  const key = `recovery-revocation-tests/${randomUUID()}/source`;
  const firstUpload = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });
  const secondUpload = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });

  try {
    const urlForSecond = await storage.signPart({ bucket: storage.bucket, key, uploadId: secondUpload.uploadId, partNumber: 1, expiresInSeconds: 60 });
    await storage.abortMultipart({ bucket: storage.bucket, key, uploadId: firstUpload.uploadId });

    // A second unattached upload on the same deterministic key remains active and writable.
    const remainingUploads = await storage.listMultipartUploadsForKey({ bucket: storage.bucket, key });
    assert.deepEqual(remainingUploads.map((item) => item.uploadId), [secondUpload.uploadId]);
    const put = await fetch(urlForSecond, { method: 'PUT', body: Buffer.alloc(1024, 0x45) });
    assert.equal(put.status, 200);
    const etag = put.headers.get('etag');
    assert.ok(etag);

    // Completing the upload causes abortMultipart to return NoSuchUpload even though the object exists.
    await storage.completeMultipart({
      bucket: storage.bucket,
      key,
      uploadId: secondUpload.uploadId,
      parts: [{ partNumber: 1, etag }],
    });
    await assert.rejects(
      storage.abortMultipart({ bucket: storage.bucket, key, uploadId: secondUpload.uploadId }),
      (error: unknown) => errorName(error) === 'NoSuchUpload',
    );
    const head = await storage.headSource({ bucket: storage.bucket, key });
    assert.equal(head.contentLength, 1024);
  } finally {
    await storage.abortMultipart({ bucket: storage.bucket, key, uploadId: firstUpload.uploadId }).catch(() => undefined);
    await storage.abortMultipart({ bucket: storage.bucket, key, uploadId: secondUpload.uploadId }).catch(() => undefined);
    await storage.deleteSource({ bucket: storage.bucket, key }).catch(() => undefined);
  }
});
