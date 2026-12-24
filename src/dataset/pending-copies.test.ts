// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the work the datasets have left after a frame drawn on two copies of the world: what a
 * pass left counts, whichever pass is drawn after it
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FEATURE_STYLE_CONFIG } from '../shared/config/feature-style.js';
import { datasetFrame, datasetPass } from '../test-support/datasets.js';
import { toRow } from '../test-utils.js';
import { FeatureDrawer } from '../view/renderers/drawer.js';
import type { RetainedRendererSet } from '../view/renderers/retained.js';
import { splitLongitudeCopies } from '../view/viewport.js';
import { createDatasetManager } from './manager.js';

/** The renderers of points, which count the batches built */
function createRenderers() {
  const none = (): void => {};
  const gl = {
    createBuffer: () => ({}),
    createVertexArray: () => ({}),
    bindBuffer: none,
    bindVertexArray: none,
    enableVertexAttribArray: none,
    vertexAttribPointer: none,
  };
  const counts = { built: 0 };
  const renderers = {
    polygon: { buildRetained: () => null, drawRetained: none, disposeRetained: none },
    line: { buildRetainedBatch: () => null, drawRetainedBatch: none, disposeRetainedBatch: none },
    point: {
      buildRetained: () => {
        counts.built++;
        return {};
      },
      drawRetained: none,
      disposeRetained: none,
    },
    styles: new FeatureDrawer({
      gl: gl as never,
      map: {} as never,
      sdfLineRenderer: {} as never,
      pointShapeRenderer: {} as never,
      imageRenderer: {} as never,
      featureStyle: DEFAULT_FEATURE_STYLE_CONFIG,
    }),
    viewport: () => [1_920, 1_080],
  } as unknown as RetainedRendererSet;
  return { renderers, counts };
}

const points = (lng: number, count: number, name: string) =>
  Array.from({ length: count }, (_, i) =>
    toRow({ id: `${name}${i}`, type: 'Point', coordinates: [lng + (i % 20) * 1e-3, i * 1e-3] }),
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the work left by a frame drawn on two copies of the world', () => {
  for (const [side, west, east] of [
    ['west of', 300, 1],
    ['east of', 1, 300],
  ] as const) {
    it(`is pending while chunks ${side} the antimeridian are not built`, () => {
      // Every look at the clock is past the budget: one step for each frame
      let clock = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => (clock += 100));
      const { renderers, counts } = createRenderers();
      const manager = createDatasetManager({
        getViewportBounds: () => ({ minX: 179, minY: -1, maxX: 181, maxY: 1 }),
        getZoom: () => 8,
        onViewportChange: () => () => {},
        requestRepaint: () => {},
      });
      const dataset = manager.add({
        id: 'c1',
        rows: [...points(179.5, west, 'west'), ...points(-179.5, east, 'east')],
      });
      const target = {
        beginFrame: () => {},
        processFeature: () => false,
        endFrame: () => {},
        getRetainedRenderers: () => renderers,
      };
      const frame = (): void => {
        manager.beginFrame(datasetFrame(8));
        for (const { minX, maxX } of splitLongitudeCopies(179, 181)) {
          const bounds = { minX, minY: -1, maxX, maxY: 1 };
          manager.draw('belowLayers', datasetPass(target, { bounds }));
        }
      };

      // A look at the rows of a chunk or a build, on the first pass that has one to do
      frame();
      expect(counts.built).toBe(0);
      expect(manager.hasPendingWork()).toBe(true);
      for (let i = 0; i < 20 && manager.hasPendingWork(); i++) frame();
      expect(manager.hasPendingWork()).toBe(false);

      // Nothing was left: a frame more builds nothing
      const { built } = counts;
      expect(built).toBeGreaterThan(3);
      frame();
      expect(counts.built).toBe(built);

      // Rows replaced since the frame are not built, though the frame left nothing
      dataset.setRows([...points(179.5, 2, 'west'), ...points(-179.5, 2, 'east')]);
      expect(manager.hasPendingWork()).toBe(true);
      for (let i = 0; i < 20 && manager.hasPendingWork(); i++) frame();
      expect(manager.hasPendingWork()).toBe(false);
      expect(counts.built).toBeGreaterThan(built);
    });
  }
});
