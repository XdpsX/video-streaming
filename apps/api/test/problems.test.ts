import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import { UploadDomainError } from '@video-streaming/core';
import { assignRequestId, problemHandler } from '../src/middleware/problems.js';

test('unexpected TypeError stays internal; malformed JSON and oversized bodies keep client status', async () => {
  const app = express();
  app.use(assignRequestId);
  app.use(express.json({ limit: '16kb' }));
  app.post('/validation', () => { throw new UploadDomainError('INVALID_REQUEST', 'Invalid admission metadata.'); });
  app.post('/', () => { throw new TypeError('private implementation detail'); });
  app.use(problemHandler);
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const url = `http://127.0.0.1:${address.port}/`;
    for (const [body, status, code] of [['{}', 500, 'INTERNAL_ERROR'], ['{', 400, 'INVALID_REQUEST'], [JSON.stringify({ data: 'x'.repeat(20_000) }), 413, 'FILE_TOO_LARGE']] as const) {
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      const problem = await response.json() as { code: string; detail: string };
      assert.equal(response.status, status);
      assert.equal(problem.code, code);
      assert.ok(!problem.detail.includes('private implementation detail'));
    }
    const invalid = await fetch(`${url}validation`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json() as { code: string }).code, 'INVALID_REQUEST');
  } finally {
    server.close();
    await once(server, 'close');
  }
});
