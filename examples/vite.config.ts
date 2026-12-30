// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * The examples, in the order of the gallery of the site (docs/examples/catalog.json). Each is
 * a page of its own; the gallery of the site lists them, so there is no list page here
 */
const PAGES = [
  'get-started',
  'style-features',
  'feature-properties',
  'zoom-and-scale',
  'editing-shapes',
  'layers-and-groups',
  'style-rules-and-legend',
  'snapping-and-tracing',
  'geometry-operations',
  'images',
  'save-and-load',
  'terrain',
  'globe',
  '200000-features',
  'datasets',
  'columnar-data-in-a-worker',
  'read-only-viewer',
  'plugins',
  'custom-feature-types',
  'custom-ui',
  'follow-drag',
];

export default defineConfig({
  // Relative asset paths, so the build can be served from any directory (GitHub Pages)
  base: './',
  server: {
    // A port of its own, kept: a page that moved to another port would not be where the docs say
    port: 3200,
    strictPort: true,
    // There is no page at the root: `npm run dev` opens the first example
    open: '/get-started/',
  },
  build: {
    // Each example bundles maplibre-gl and the library in one script
    chunkSizeWarningLimit: 2500,
    rolldownOptions: {
      input: Object.fromEntries(PAGES.map((page) => [page, resolve(root, page, 'index.html')])),
    },
  },
  resolve: {
    // The library is taken from its sources, so a change shows without a build
    alias: [
      {
        find: /^@sakuzu\/geo-shapes$/,
        replacement: resolve(root, '../shapes/src/index.ts'),
      },
      {
        find: /^@sakuzu\/geo-shapes\/coordinates$/,
        replacement: resolve(root, '../shapes/src/coordinates.ts'),
      },
      {
        find: /^@sakuzu\/maplibre-gl-draw\/geometry$/,
        replacement: resolve(root, '../src/geometry/index.ts'),
      },
      {
        find: /^@sakuzu\/maplibre-gl-draw\/table$/,
        replacement: resolve(root, '../src/table/index.ts'),
      },
      { find: /^@sakuzu\/maplibre-gl-draw$/, replacement: resolve(root, '../src/index.ts') },
      // The standard UI is taken from its build (npm run ui:build), the files that users install.
      // It imports core by its name, which the aliases above resolve to the same sources
      {
        find: /^@sakuzu\/maplibre-gl-draw-ui\/style\.css$/,
        replacement: resolve(root, '../ui/dist/style.css'),
      },
      {
        find: /^@sakuzu\/maplibre-gl-draw-ui$/,
        replacement: resolve(root, '../ui/dist/index.js'),
      },
    ],
  },
});
