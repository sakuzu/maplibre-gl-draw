// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the target number of rows of a chunk, the intersection of the bboxes and the decision
 * to build a chunk again for the terrain (the cutting is tested in `table/partition.test.ts`)
 */

import { describe, expect, it } from 'vitest';
import type { RenderableTerrainTile } from '../view/terrain/detect.js';
import { mercatorX, mercatorY, type TessellationStep } from '../view/terrain/tessellation.js';
import { buildTessellationTiling, tilingSignature } from '../view/terrain/tiling.js';
import {
  boundsIntersect,
  CHUNK_TARGET_SIZE,
  chunkTargetSizeFor,
  LARGE_CHUNK_TARGET_SIZE,
  LARGE_DATASET_THRESHOLD,
} from './chunk.js';
import { needsRetessellation } from './dataset.js';

/** Tile (x, y) at zoom z. tileID is not used to compute the fingerprint */
const tile = (z: number, x: number, y: number): RenderableTerrainTile =>
  ({ z, x, y, tileID: null }) as unknown as RenderableTerrainTile;

describe('the target count for the total number of features', () => {
  it('the default target count is used up to the threshold', () => {
    expect(chunkTargetSizeFor(0)).toBe(CHUNK_TARGET_SIZE);
    expect(chunkTargetSizeFor(LARGE_DATASET_THRESHOLD)).toBe(CHUNK_TARGET_SIZE);
  });

  it('the target count is raised beyond the threshold', () => {
    expect(chunkTargetSizeFor(LARGE_DATASET_THRESHOLD + 1)).toBe(LARGE_CHUNK_TARGET_SIZE);
    expect(chunkTargetSizeFor(260_000)).toBe(LARGE_CHUNK_TARGET_SIZE);
  });

  it('260,000 features keep the chunk count in two digits thanks to the raise', () => {
    // With the default target it would be 260,000 / 192 = 1,354 chunks
    expect(Math.ceil(260_000 / CHUNK_TARGET_SIZE)).toBeGreaterThan(1_000);
    expect(Math.ceil(260_000 / chunkTargetSizeFor(260_000))).toBe(64);
  });
});

describe('the bbox intersection test', () => {
  const base = { minX: 0, minY: 0, maxX: 10, maxY: 10 };

  it('true when they overlap', () => {
    expect(boundsIntersect(base, { minX: 5, minY: 5, maxX: 20, maxY: 20 })).toBe(true);
  });

  it('true when they touch at an edge', () => {
    expect(boundsIntersect(base, { minX: 10, minY: 10, maxX: 20, maxY: 20 })).toBe(true);
  });

  it('false when they are apart', () => {
    expect(boundsIntersect(base, { minX: 10.1, minY: 0, maxX: 20, maxY: 10 })).toBe(false);
    expect(boundsIntersect(base, { minX: 0, minY: -20, maxX: 10, maxY: -0.1 })).toBe(false);
  });
});

describe('the re-bake decision of the terrain subdivision', () => {
  const chunk = {
    rows: new Int32Array(0),
    bounds: { minX: 139.5, minY: 35.6, maxX: 139.6, maxY: 35.7 },
    firstIndex: 0,
  };
  const meshSize = 128;
  /** One z13 tile covering the chunk */
  const coarseTiles = [
    tile(13, 7266, 3226),
    tile(13, 7267, 3226),
    tile(13, 7266, 3227),
    tile(13, 7267, 3227),
  ];
  /** A tile covering the same place at z14 */
  const fineTiles = [
    tile(14, 14532, 6452),
    tile(14, 14533, 6452),
    tile(14, 14534, 6452),
    tile(14, 14532, 6453),
    tile(14, 14533, 6453),
    tile(14, 14534, 6453),
    tile(14, 14532, 6454),
    tile(14, 14533, 6454),
    tile(14, 14534, 6454),
  ];
  const region = {
    x0: mercatorX(139.4),
    y0: mercatorY(35.8),
    x1: mercatorX(139.7),
    y1: mercatorY(35.5),
  };
  const stepFor = (tiles: RenderableTerrainTile[], coarsen?: number): TessellationStep => ({
    grid: 1 / (2 ** 14 * meshSize),
    maxPoints: 800_000,
    region,
    tiling: buildTessellationTiling(tiles, meshSize, region),
    coarsen,
  });
  const built = (step: TessellationStep) => ({
    builtGrid: step.grid,
    builtTilingKey: tilingSignature(
      step.tiling ?? null,
      step.region ?? null,
      step.coarsen && step.coarsen > 1 ? step.coarsen : 1,
      step.grid,
      mercatorX(chunk.bounds.minX),
      mercatorY(chunk.bounds.maxY),
      mercatorX(chunk.bounds.maxX),
      mercatorY(chunk.bounds.minY),
    ),
    chunk,
  });

  it('nothing is re-baked without terrain', () => {
    expect(needsRetessellation({ builtGrid: 0, builtTilingKey: null, chunk }, null)).toBe(false);
  });

  it('a shape baked without terrain is re-baked once the terrain is alive', () => {
    expect(
      needsRetessellation({ builtGrid: 0, builtTilingKey: null, chunk }, stepFor(coarseTiles)),
    ).toBe(true);
  });

  it('nothing is re-baked while the tile composition is the same', () => {
    const step = stepFor(coarseTiles);
    expect(needsRetessellation(built(step), step)).toBe(false);
  });

  it('it is re-baked when the zoom of the tiles covering its patch changed', () => {
    const before = stepFor(coarseTiles);
    const after = stepFor(fineTiles);
    expect(needsRetessellation(built(before), after)).toBe(true);
  });

  it('it is re-baked when the coarsening factor changed', () => {
    const before = stepFor(coarseTiles);
    const after = stepFor(coarseTiles, 2);
    expect(needsRetessellation(built(before), after)).toBe(true);
  });

  it('moving the region re-bakes nothing while the tile composition is the same', () => {
    const before = stepFor(coarseTiles);
    const moved: TessellationStep = {
      ...before,
      region: {
        x0: region.x0 - 0.0001,
        y0: region.y0 - 0.0001,
        x1: region.x1 - 0.0001,
        y1: region.y1 - 0.0001,
      },
    };
    expect(needsRetessellation(built(before), moved)).toBe(false);
  });
});
