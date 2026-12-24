// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the points of a dataset drawn in one draw on the terrain, on the GL that counts its
 * calls: the elevations that change are written to the GPU, and the frame that draws them is asked
 * for, though no layer is drawn from its rows
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrawOptions } from '../api/options.js';
import { createCountedInstance } from '../test-utils.js';
import { RowsRenderer } from '../view/renderers/rows/rows-renderer.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** The terrain of the map stub: two DEM tiles over the area it shows, on a ground that rises */
function putTerrain(map: object) {
  const tiles = new Map<string, object>([
    ['7/63/63', {}],
    ['7/64/63', {}],
    ['7/63/64', {}],
    ['7/64/64', {}],
  ]);
  const ground = { lift: 0 };
  Object.assign(map, {
    terrain: {
      exaggeration: 1,
      meshSize: 32,
      tileManager: {
        getRenderableTiles: () =>
          [...tiles.keys()].map((key) => {
            const [z, x, y] = key.split('/').map(Number);
            return { tileID: { canonical: { x, y, z }, key, wrap: 0 } };
          }),
      },
      getTerrainData: (tileID: { key: string }) => ({
        texture: tiles.get(tileID.key),
        u_terrain_matrix: new Float64Array(16).fill(1),
        u_terrain_unpack: [6553.6, 25.6, 0.1, 10000],
        u_terrain_dim: 512,
      }),
    },
    queryTerrainElevation: ([lng, lat]: [number, number]) =>
      100 + 40 * lng + 25 * lat + ground.lift,
  });
  return { tiles, ground };
}

describe('the points of a dataset on the terrain', () => {
  const cases: ReadonlyArray<readonly [string, DrawOptions]> = [
    ['without the rows of the layers kept', { rendering: { cacheGeometry: false } }],
    ['with no layer', { initDefaultLayer: false }],
  ];
  it.each(cases)('are drawn at the new elevations %s', (_name, options) => {
    const { draw, map } = createCountedInstance(options);
    const { tiles, ground } = putTerrain(map.map as object);
    draw.datasets.add({
      id: 'data',
      rows: Array.from({ length: 50 }, (_, i) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-0.8 + (i % 10) * 0.15, -0.5 + i * 0.02] },
        properties: {},
      })),
    });
    const settle = (): void => {
      for (let frame = 0; frame < 60; frame++) {
        map.render();
        if (!draw.hasPendingWork()) return;
      }
      throw new Error('the drawing still has work after 60 frames');
    };
    settle();

    const patched = vi.spyOn(RowsRenderer.prototype, 'patchRows');
    /** Whether something waited to be written when a chunk was drawn */
    const waited: boolean[] = [];
    const { drawRange } = RowsRenderer.prototype;
    vi.spyOn(RowsRenderer.prototype, 'drawRange').mockImplementation(function (
      this: RowsRenderer,
      ...args
    ) {
      waited.push(this.hasPendingUploads);
      return drawRange.apply(this, args);
    });
    tiles.delete('7/64/64');
    ground.lift = 10;
    map.render();
    expect(patched).toHaveBeenCalled();
    expect(draw.hasPendingWork()).toBe(true);
    settle();
    expect(waited.length).toBeGreaterThan(1);
    expect(waited.at(-1)).toBe(false);
    draw.destroy();
  });
});
