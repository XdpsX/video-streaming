import { defineConfig } from '@playwright/test';

export default defineConfig({
  globalSetup: './tests/e2e/upload-environment.ts',
  testDir: './tests/e2e',
  testMatch: ['upload-resume.test.ts', 'upload-lifecycle.test.ts', 'upload-completion.test.ts'],
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: 'list',
  outputDir: 'node_modules/.cache/playwright-upload-results',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    browserName: 'chromium',
    channel: 'chrome',
    headless: true,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run dev --workspace apps/web -- --strictPort',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: false,
    env: { UPLOAD_TEST_API_ORIGIN: 'http://127.0.0.1:3001' },
    timeout: 30_000,
  },
});
