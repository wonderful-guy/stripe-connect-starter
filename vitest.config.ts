import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15_000,
    // node:sqlite prints an ExperimentalWarning on Node 22. It is noise in test output.
    execArgv: ['--disable-warning=ExperimentalWarning'],
  },
});
