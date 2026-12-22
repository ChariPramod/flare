import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { include: ['apps/**/*.test.ts', 'tests/unit/**/*.test.ts'], exclude: ['**/node_modules/**', '**/dist/**'], coverage: { provider: 'v8' } },
});
