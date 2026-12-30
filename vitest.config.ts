// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';
import { testTimeout } from './src/test-utils.js';

const shapes = (file: string) => fileURLToPath(new URL(`./shapes/src/${file}`, import.meta.url));

export default defineConfig({
  resolve: {
    // The package of the geometry from its sources, so a change shows without a build. Its own
    // tests are run by `npm run shapes:test`
    alias: {
      '@sakuzu/geo-shapes/coordinates': shapes('coordinates.ts'),
      '@sakuzu/geo-shapes': shapes('index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    // The clock is stopped: a slow machine runs the same parts and frames as a fast one
    setupFiles: ['./src/test-support/stopped-clock.ts'],
    testTimeout: testTimeout(5_000),
    // Closing a browser takes long while every core is at work
    hookTimeout: testTimeout(30_000),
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
