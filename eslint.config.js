import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: {
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 26,
          allowDefaultProject: [
            'apps/api/test/*.ts',
            'apps/worker/test/*.ts',
            'apps/web/test/*.ts',
            'apps/web/vite.config.ts',
            'playwright.upload.config.ts',
            'packages/core/test/*.ts',
            'packages/db/test/*.ts',
            'packages/storage/test/*.ts',
            'tests/recovery/*.test.ts',
          ],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['packages/media/test/**/*.ts'],
    languageOptions: {
      parserOptions: {
        // Media tests belong to their test project as this suite grows.
        projectService: false,
        project: './packages/media/tsconfig.test.json',
      },
    },
  },
);
