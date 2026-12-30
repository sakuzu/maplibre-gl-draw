// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: Apache-2.0

import { defineConfig } from 'vitest/config';

// A runner of CI is several times slower (TEST_TIMEOUT_SCALE, as in the tests of the library)
const scale = Number(process.env.TEST_TIMEOUT_SCALE) || 1;

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 5_000 * scale,
  },
});
