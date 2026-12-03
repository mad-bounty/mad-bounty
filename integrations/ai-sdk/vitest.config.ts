import { defineConfig } from 'vitest/config';

// test/live/*.mjs are node:test files that hit Base mainnet; run them with `npm run test:live`.
export default defineConfig({
  test: { exclude: ['**/node_modules/**', '**/dist/**', 'test/live/**'] },
});
