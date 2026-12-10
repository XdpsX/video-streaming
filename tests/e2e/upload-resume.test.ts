import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

const apiOrigin = process.env.UPLOAD_TEST_API_ORIGIN ?? 'http://127.0.0.1:3000';
const storageOrigin = new URL(process.env.S3_BROWSER_ENDPOINT ?? 'http://127.0.0.1:8334').origin;
let fixtureDirectory: string;

test.beforeAll(async () => {
  const ready = await fetch(`${apiOrigin}/health/ready`).catch(() => null);
  assert.equal(ready?.status, 200, `Start PostgreSQL and SeaweedFS plus the API before running the browser test at ${apiOrigin}.`);
  fixtureDirectory = await mkdtemp(join(tmpdir(), 'upload-browser-'));
  await mkdir(join(fixtureDirectory, 'wrong'));
  // Pass large files by path; repeated buffer transfers through Chrome stalled setFiles in this scenario.
  await writeFile(join(fixtureDirectory, 'resume-fixture.mp4'), Buffer.alloc(50_500_000, 0x5a));
  await writeFile(join(fixtureDirectory, 'wrong', 'resume-fixture.mp4'), Buffer.alloc(50_500_000, 0x6b));
});
test.afterAll(async () => {
  if (!fixtureDirectory) return;
  await unlink(join(fixtureDirectory, 'resume-fixture.mp4'));
  await unlink(join(fixtureDirectory, 'wrong', 'resume-fixture.mp4'));
  await rmdir(join(fixtureDirectory, 'wrong'));
  await rmdir(fixtureDirectory);
});

async function chooseFile(page: Page, file: Buffer | string): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await page.getByLabel('Video file').click();
  await (await chooser).setFiles(typeof file === 'string' ? file : { name: 'resume-fixture.mp4', mimeType: 'video/mp4', buffer: file });
}

test('Chrome resumes only missing parts after reload and rejects a different same-size file', async ({ page }) => {
  const fixture = join(fixtureDirectory, 'resume-fixture.mp4');
  const storagePuts: Array<{ partNumber: number; url: string }> = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'PUT' && url.origin === storageOrigin && url.searchParams.has('partNumber')) {
      storagePuts.push({ partNumber: Number(url.searchParams.get('partNumber')), url: request.url() });
    }
  });

  let interceptedExpiredUrl = false;
  let lostPart3Response = false;
  let heldPart4 = false;
  let signalPart3Stored!: () => void;
  let signalPart4Started!: () => void;
  let releasePart3!: () => void;
  const part3Stored = new Promise<void>((resolve) => { signalPart3Stored = resolve; });
  const part4Started = new Promise<void>((resolve) => { signalPart4Started = resolve; });
  const holdPart3 = new Promise<void>((resolve) => { releasePart3 = resolve; });
  await page.route('**/*', async (route) => {
    const requestUrl = new URL(route.request().url());
    if (route.request().method() === 'PUT' && requestUrl.origin === storageOrigin && requestUrl.searchParams.get('partNumber') === '3') {
      if (!lostPart3Response) {
        lostPart3Response = true;
        const storedPartResponse = await route.fetch();
        assert.equal(storedPartResponse.status(), 200, 'the first part-3 PUT must reach SeaweedFS before its response is lost');
        signalPart3Stored();
        await route.abort('failed').catch(() => undefined);
        return;
      }
    }
    if (!heldPart4 && route.request().method() === 'PUT' && requestUrl.origin === storageOrigin && requestUrl.searchParams.get('partNumber') === '4') {
      heldPart4 = true;
      signalPart4Started();
      await holdPart3;
      await route.abort().catch(() => undefined);
      return;
    }
    if (!interceptedExpiredUrl && route.request().method() === 'PUT' && requestUrl.origin === storageOrigin && requestUrl.searchParams.get('partNumber') === '1') {
      interceptedExpiredUrl = true;
      await route.fulfill({ status: 403, contentType: 'application/xml', body: '<Error><Code>RequestExpired</Code></Error>' });
      return;
    }
    await route.continue();
  });

  await page.goto('/');
  await page.getByLabel('Video title').fill('Resume fixture');
  await chooseFile(page, fixture);
  const createResponse = page.waitForResponse((response) => response.url().endsWith('/api/v1/upload-sessions') && response.request().method() === 'POST');
  const firstReceipt = page.waitForResponse((response) => /\/api\/v1\/upload-sessions\/[^/]+\/parts\/1$/.test(response.url()) && response.request().method() === 'PUT' && response.status() === 200);
  await page.getByRole('button', { name: 'Start upload' }).click();
  const createdResponse = await createResponse;
  assert.equal(createdResponse.status(), 201, `Session creation failed: ${await createdResponse.text()}`);
  await expect.poll(() => storagePuts.filter((put) => put.partNumber === 1).length).toBeGreaterThanOrEqual(2);
  assert.equal(interceptedExpiredUrl, true, 'the test injects an expired signed URL and observes the controller retry');
  await firstReceipt;

  await Promise.all([part3Stored, part4Started]);
  await page.getByRole('button', { name: 'Pause' }).click();
  releasePart3();
  await expect(page.getByRole('status')).toContainText('Upload paused');
  await page.reload();
  await chooseFile(page, fixture);
  await expect(page.getByRole('button', { name: 'Resume saved upload' })).toBeVisible();
  const firstAfterReload = storagePuts.length;
  await page.getByRole('button', { name: 'Resume saved upload' }).click();
  await expect(page.getByRole('status')).toContainText('All stored parts are verified');
  const resumedParts = storagePuts.slice(firstAfterReload).map((put) => put.partNumber);
  assert.ok(resumedParts.length > 0, 'resume must send at least one part that was not present before reload');
  assert.ok(!resumedParts.includes(1), 'the confirmed first part must not be uploaded again');
  assert.ok(!resumedParts.includes(3), 'storage must reveal part 3 whose successful PUT response was lost before reload');
  assert.ok(resumedParts.includes(4), 'resume must upload part 4 that was interrupted before reaching storage');

  const putsBeforeWrongFile = storagePuts.length;
  await chooseFile(page, join(fixtureDirectory, 'wrong', 'resume-fixture.mp4'));
  await page.getByRole('button', { name: 'Resume saved upload' }).click();
  await expect(page.getByRole('alert')).toContainText('does not match the saved upload identity');
  assert.equal(storagePuts.length, putsBeforeWrongFile, 'identity mismatch must be rejected before another storage PUT');
});

test('Chrome restores the saved title and idempotency key after the create response is lost', async ({ page }) => {
  const fixture = Buffer.alloc(1_024, 0x5a);
  const requestKeys: string[] = [];
  let createdSessionId = '';
  let firstCreateResponseLost = false;
  await page.route('**/api/v1/upload-sessions', async (route) => {
    if (route.request().method() === 'POST') {
      requestKeys.push((await route.request().headerValue('idempotency-key')) ?? '');
      if (!firstCreateResponseLost) {
        firstCreateResponseLost = true;
        const response = await route.fetch();
        assert.equal(response.status(), 201, 'the API must create the session before its response is dropped');
        const body = await response.json() as { session_id: string };
        createdSessionId = body.session_id;
        await route.abort('failed');
        return;
      }
    }
    await route.continue();
  });

  await page.goto('/');
  await page.getByLabel('Video title').fill('My original title');
  await chooseFile(page, fixture);
  const firstLastModified = await page.getByLabel('Video file').evaluate((input) => (input as HTMLInputElement).files?.[0]?.lastModified);
  await page.getByRole('button', { name: 'Start upload' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  assert.ok(createdSessionId, 'the first request must have created a server-side session');

  await page.reload();
  await chooseFile(page, fixture);
  const reselectedLastModified = await page.getByLabel('Video file').evaluate((input) => (input as HTMLInputElement).files?.[0]?.lastModified);
  assert.notEqual(reselectedLastModified, firstLastModified, 'Chrome assigns a new lastModified value when identical bytes are reselected');
  await expect(page.getByLabel('Video title')).toHaveValue('My original title');
  const replayResponse = page.waitForResponse((response) => response.url().endsWith('/api/v1/upload-sessions') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Start upload' }).click();
  const replayed = await (await replayResponse).json() as { session_id: string };
  assert.equal(requestKeys.length, 2);
  assert.ok(requestKeys[0], 'the first create request has a persisted idempotency key');
  assert.equal(requestKeys[0], requestKeys[1], 'reload must reuse the persisted idempotency key');
  assert.equal(replayed.session_id, createdSessionId, 'idempotency replay must rediscover the original session');
  await expect(page.getByRole('status')).toContainText('All 1 parts are stored and verified');
});
