import { test, expect } from '@playwright/test';

test('three-part browser upload completes through the API and reaches QUEUED', async ({ page }) => {
  const bytes = Buffer.alloc(2 * 16_777_216 + 1, 0x5a);
  await page.goto('/');
  await page.getByLabel('Video title').fill('Browser completion fixture');
  await page.getByLabel('Video file').setInputFiles({ name: 'completion-fixture.mp4', mimeType: 'video/mp4', buffer: bytes });
  await page.getByRole('button', { name: 'Start upload' }).click();
  await expect(page.getByRole('status')).toContainText('3 parts are stored and verified', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Complete upload' }).click();
  await expect(page.getByRole('status')).toContainText('One processing job is queued', { timeout: 120_000 });
});
