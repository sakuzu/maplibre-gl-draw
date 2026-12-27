// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The tests compile the components and run them in a simulated DOM (jsdom).
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { svelteTesting } from '@testing-library/svelte/vite';
import { defineConfig } from 'vitest/config';
import { testTimeout } from './e2e/timeout.js';

export default defineConfig({
  plugins: [svelte(), svelteTesting()],
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'jsdom',
    testTimeout: testTimeout(5_000),
    hookTimeout: testTimeout(10_000),
    setupFiles: ['test/setup.ts'],
  },
});
