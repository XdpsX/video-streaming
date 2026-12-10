import { test, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '@video-streaming/db';
import { createStorage } from '@video-streaming/storage';

const fixtureSize = 2 * 16_777_216 + 1;
const fixtureDigest = createHash('sha256').update(Buffer.alloc(fixtureSize, 0x5a)).digest('hex');
let fixtureDirectory: string | undefined;
let fixturePath: string;

test.beforeAll(async () => {
  fixtureDirectory = await mkdtemp(join(tmpdir(), 'upload-completion-'));
  fixturePath = join(fixtureDirectory, 'completion-fixture.mp4');
  await writeFile(fixturePath, Buffer.alloc(fixtureSize, 0x5a));
});

test.afterAll(async () => {
  if (fixtureDirectory) await rm(fixtureDirectory, { recursive: true, force: true });
});

test('three-part browser upload completes through the API and reaches QUEUED', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Video title').fill('Browser completion fixture');
  await page.getByLabel('Video file').setInputFiles(fixturePath);
  const creation = page.waitForResponse((response) => response.url().endsWith('/api/v1/upload-sessions') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Start upload' }).click();
  const created = await creation;
  expect(created.status()).toBe(201);
  const { session_id: sessionId } = await created.json() as { session_id: string };
  await expect(page.getByRole('status')).toContainText('3 parts are stored and verified', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Complete upload' }).click();
  await expect(page.getByRole('status')).toContainText('One processing job is queued', { timeout: 120_000 });

  // The UI result must correspond to verified stored bytes and one durable waiting job.
  const schema = process.env.UPLOAD_TEST_SCHEMA;
  assert.ok(typeof schema === 'string' && schema.startsWith('video_streaming_test_'));
  const database = createDatabase(process.env.DB_HOST_URL ?? process.env.DATABASE_URL);
  const storage = createStorage();
  try {
    const repeated = await page.request.post(`/api/v1/upload-sessions/${sessionId}/complete`);
    expect(repeated.status()).toBe(200);
    expect((await repeated.json()).state).toBe('COMPLETED');
    const session = await database('upload_sessions').withSchema(schema).where({ id: sessionId }).first();
    expect(session?.state).toBe('COMPLETED');
    const jobs = await database('jobs').withSchema(schema).where({ video_id: session.video_id });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].state).toBe('QUEUED');
    expect(Number(jobs[0].attempt_count)).toBe(0);
    const reservations = await database('capacity_tokens').withSchema(schema).where({ holder_type: 'job', holder_id: jobs[0].id });
    expect(reservations).toHaveLength(1);
    expect(await database('capacity_tokens').withSchema(schema).where({ holder_type: 'session', holder_id: sessionId })).toHaveLength(0);
    const slot = await database('execution_slots').withSchema(schema).where({ slot_number: 1 }).first();
    expect(slot?.job_id).toBeNull();
    const source = await storage.readSource({ bucket: storage.bucket, key: session.source_key });
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of source) {
      size += chunk.length;
      hash.update(chunk);
    }
    expect(size).toBe(fixtureSize);
    expect(hash.digest('hex')).toBe(fixtureDigest);
  } finally {
    storage.destroy();
    await database.destroy();
  }
});
