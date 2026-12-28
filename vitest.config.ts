import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'tests/**/*.test.ts',
      'packages/**/*.test.ts',
      'apps/server/**/*.test.ts',
      'connectors/**/*.test.ts',
    ],
    globalSetup: ['tests/support/setup.ts'],
    testTimeout: 15_000,
    maxWorkers: 6,
  },
});
