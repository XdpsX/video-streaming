import { test, expect } from '@playwright/test';

test('busy state prevents overlapping uploads; pause and unmount release the hashing worker', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    document.getElementById('root')?.remove();
    const host = document.createElement('div');
    document.body.append(host);
    localStorage.clear();
    localStorage.setItem('terminated-workers', '0');
    Object.defineProperty(window, 'Worker', { configurable: true, value: class extends EventTarget {
      postMessage() { /* Hold hashing until cancellation. */ }
      terminate() { localStorage.setItem('terminated-workers', String(Number(localStorage.getItem('terminated-workers')) + 1)); }
    } });
    const reactPath = '/node_modules/.vite/deps/react.js';
    const domPath = '/node_modules/.vite/deps/react-dom_client.js';
    const appPath = '/src/App.tsx';
    const [{ default: React }, { default: ReactDOM }, { App }] = await Promise.all([import(reactPath), import(domPath), import(appPath)]);
    const root = ReactDOM.createRoot(host);
    root.render(React.createElement(App));
    window.addEventListener('test:unmount', () => root.unmount(), { once: true });
  });
  await page.getByLabel('Video title').fill('Cancel hashing');
  await page.getByLabel('Video file').setInputFiles({ name: 'cancel.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(1_024) });
  await page.getByRole('button', { name: 'Start upload' }).click();
  await expect(page.getByRole('button', { name: 'Start upload' })).toBeDisabled();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Upload paused');
  await expect(page.getByRole('button', { name: 'Start upload' })).toBeEnabled();
  expect(await page.evaluate(() => localStorage.getItem('terminated-workers'))).toBe('1');
  await page.getByRole('button', { name: 'Start upload' }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('test:unmount')));
  await expect.poll(() => page.evaluate(() => localStorage.getItem('terminated-workers'))).toBe('2');
});
