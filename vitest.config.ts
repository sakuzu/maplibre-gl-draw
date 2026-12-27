// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { configDefaults, defineConfig } from 'vitest/config';
import { testTimeout } from './src/test-utils.js';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    testTimeout: testTimeout(5_000),
    hookTimeout: testTimeout(10_000),
    // The tests of the gates of scripts/gates/ run with the library's
    include: ['src/**/*.test.ts', 'scripts/gates/**/*.test.mjs'],
    // The end-to-end tests start a browser and run separately (`npm run test:e2e`)
    exclude: [...configDefaults.exclude, 'src/e2e/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/index.ts'],
    },
  },
});
