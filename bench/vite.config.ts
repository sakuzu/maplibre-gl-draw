// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  base: './',
  server: {
    port: 3002,
    open: '/perf.html',
  },
  build: {
    // Each page bundles maplibre-gl and the whole library in one script
    chunkSizeWarningLimit: 2500,
    rolldownOptions: {
      input: {
        perf: resolve(root, 'perf.html'),
        bench: resolve(root, 'bench.html'),
        drape: resolve(root, 'drape.html'),
        order: resolve(root, 'order.html'),
        edit: resolve(root, 'edit.html'),
        dataset: resolve(root, 'dataset.html'),
        firstDraw: resolve(root, 'first-draw.html'),
        extentMapping: resolve(root, 'extent-mapping.html'),
      },
    },
  },
  resolve: {
    alias: {
      // The library is taken from its sources, so a change is measured without a build (the
      // entries under it first: an alias also takes the paths under its name)
      '@sakuzu/maplibre-gl-draw/store': resolve(root, '../src/store/index.ts'),
      '@sakuzu/maplibre-gl-draw/table': resolve(root, '../src/table/index.ts'),
      '@sakuzu/maplibre-gl-draw': resolve(root, '../src/index.ts'),
      '@sakuzu/geo-shapes/coordinates': resolve(root, '../shapes/src/coordinates.ts'),
      '@sakuzu/geo-shapes': resolve(root, '../shapes/src/index.ts'),
    },
  },
});
