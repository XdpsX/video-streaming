import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': process.env.UPLOAD_TEST_API_ORIGIN ?? 'http://127.0.0.1:3000',
    },
  },
});
