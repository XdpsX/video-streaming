import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createStorage, loadStorageConfig } from '../src/index.js';

test('SeaweedFS stores and streams a multipart object with its actual ETags and sizes', async () => {
  const storage = createStorage(loadStorageConfig());
  await storage.ensureBucket();

  const key = `upload-adapter-tests/${randomUUID()}/source.bin`;
  const upload = await storage.createMultipart({ bucket: storage.bucket, key, contentType: 'application/octet-stream' });
  let completed = false;
  try {
    const data = [Buffer.alloc(5 * 1024 * 1024, 0x41), Buffer.alloc(5 * 1024 * 1024, 0x42), Buffer.alloc(256 * 1024, 0x43)];
    const receipts = [];

    for (const [index, bytes] of data.entries()) {
      const partNumber = index + 1;
      const url = await storage.signPart({
        bucket: storage.bucket,
        key,
        uploadId: upload.uploadId,
        partNumber,
        expiresInSeconds: 300,
      });
      const response = await fetch(url, { method: 'PUT', body: bytes, signal: AbortSignal.timeout(30_000) });
      assert.equal(response.status, 200);
      const etag = response.headers.get('etag');
      assert.ok(etag);
      receipts.push({ partNumber, etag });
    }

    const storedParts = await storage.listParts({ bucket: storage.bucket, key, uploadId: upload.uploadId });
    assert.deepEqual(storedParts.map(({ partNumber, etag, size }) => ({ partNumber, etag, size })), [
      { partNumber: 1, etag: receipts[0]?.etag, size: data[0]?.byteLength },
      { partNumber: 2, etag: receipts[1]?.etag, size: data[1]?.byteLength },
      { partNumber: 3, etag: receipts[2]?.etag, size: data[2]?.byteLength },
    ]);

    await storage.completeMultipart({ bucket: storage.bucket, key, uploadId: upload.uploadId, parts: receipts });
    completed = true;
    const metadata = await storage.headSource({ bucket: storage.bucket, key });
    assert.equal(metadata.contentLength, data.reduce((total, part) => total + part.byteLength, 0));

    const source = await storage.readSource({ bucket: storage.bucket, key });
    const chunks: Buffer[] = [];
    source.on('data', (chunk: Buffer) => chunks.push(chunk));
    await once(source, 'end');
    const actual = Buffer.concat(chunks);
    const expected = Buffer.concat(data);
    assert.equal(createHash('sha256').update(actual).digest('hex'), createHash('sha256').update(expected).digest('hex'));
  } finally {
    if (completed) await storage.deleteSource({ bucket: storage.bucket, key });
    else await storage.abortMultipart({ bucket: storage.bucket, key, uploadId: upload.uploadId });
  }
});
