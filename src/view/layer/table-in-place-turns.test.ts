// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The turns and the box of the parts of a chunk when its rows are written into it: a write of the
 * positions alone is refused for a part that comes on another turn, and the whole row is written
 * then; what the check of a chunk cut for a surface writes, and what is written again into a chunk
 * built meanwhile, carry them too
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  gpuOf,
  lookAt,
  type Mirrors,
  positionsOnGpu,
  rowOf,
  settle,
  storedPosition,
  watchUploads,
} from '../../test-support/turns.js';
import { createCountedInstance } from '../../test-utils.js';
import { ROWS_TURNS_MIXED } from '../renderers/rows/rows-format.js';
import { RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RetainedChunkJob } from '../retained/chunk-scheduler.js';
import type { TableTurns } from './table-turns.js';

type LngLat = [number, number];
type Instance = ReturnType<typeof createCountedInstance>;

const ends: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const end of ends.splice(0).reverse()) end();
});

/** What the tests read of the renderer of the rows */
interface Internals {
  readonly turns: TableTurns;
  readonly rowsHost: { startJob(...args: unknown[]): RetainedChunkJob<unknown> };
  readonly stats: { readonly chunksBuilt: number };
  invalidate(chunk: unknown, keepDrawing: boolean): void;
}

function rendererOf(instance: Instance): Internals {
  return instance.engine.customLayer.getTableRenderer() as unknown as Internals;
}

/**
 * An instance that shows -10 to 40 degrees, with features in one chunk: a point at 0 and one at 30
 * besides, so that the origin of the chunk is about 15 degrees
 */
function chunkOf(features: ReadonlyArray<{ type: string; coordinates: unknown }>) {
  const watched = watchUploads();
  ends.push(watched.restore);
  const instance = createCountedInstance();
  ends.push(() => instance.draw.destroy());
  lookAt(instance, [-10, 40], 5);
  const all = [
    { type: 'Point', coordinates: [0, 0] },
    { type: 'Point', coordinates: [30, 0] },
    ...features,
  ];
  const ids = (
    instance.draw.features.createMany(
      all.map(({ type, coordinates }) => ({ type, geometry: { type, coordinates } })) as never,
    ) ?? []
  )
    .map(({ id }) => id)
    .slice(2);
  settle(instance);
  const [lng] = gpuOf(instance, ids[0]).data.origin;
  expect(Math.abs(lng - 15)).toBeLessThan(1);
  return { instance, ids, mirrors: watched.mirrors };
}

/** What the writes of positions alone gave, from now on */
function watchPositionWrites(instance: Instance) {
  const write = vi.spyOn(rendererOf(instance).turns, 'writePositions');
  return () => write.mock.results.map(({ value }) => value);
}

/** Writes the coordinates of a feature, and draws the frames for it */
function write(instance: Instance, id: string, type: string, coordinates: unknown): void {
  instance.draw.features.update(id, { geometry: { type, coordinates } as never });
  settle(instance);
}

/** Expects the GPU to hold the positions of a row where the document has them, on turns */
function expectHeld(
  instance: Instance,
  mirrors: Mirrors,
  id: string,
  positions: readonly LngLat[],
  turns: readonly number[],
): void {
  const held = positionsOnGpu(instance, id, mirrors);
  expect(new Set(held.map(({ k }) => k))).toEqual(new Set(turns));
  const { origin } = gpuOf(instance, id).data;
  for (const at of held) {
    const [x, y] = storedPosition(origin, at);
    const apart = positions.map(([lng, lat]) => Math.max(Math.abs(x - lng), Math.abs(y - lat)));
    expect(Math.min(...apart), `${x}, ${y}`).toBeLessThan(2e-5);
  }
}

describe('a write of the positions of a row', () => {
  it('writes them alone while each part stays on its turn, and widens the box of the parts', () => {
    const { instance, ids, mirrors } = chunkOf([{ type: 'Point', coordinates: [10, 1] }]);
    const { data } = gpuOf(instance, ids[0]);
    const results = watchPositionWrites(instance);
    const whole = vi.spyOn(RowsRenderer.prototype, 'patchRows');
    // Out of the view, 100 degrees from the origin: on its turn
    write(instance, ids[0], 'Point', [115, 2]);
    expect(results()).toEqual([true]);
    expect(whole).not.toHaveBeenCalled();
    expect([...data.packedBounds]).toEqual([0, 0, 115, 2]);
    expect(data.turns[rowOf(instance, ids[0]).local]).toBe(0);
    expectHeld(instance, mirrors, ids[0], [[115, 2]], [0]);
  });

  it('writes the whole row when a part comes on another turn, there and back', () => {
    const line: LngLat[] = [
      [8, 0.5],
      [10, 0.5],
    ];
    const { instance, ids, mirrors } = chunkOf([
      { type: 'Point', coordinates: [10, 1] },
      { type: 'LineString', coordinates: line },
    ]);
    const gpu = gpuOf(instance, ids[0]);
    const { data } = gpu;
    const results = watchPositionWrites(instance);
    const coords = vi.spyOn(RowsRenderer.prototype, 'patchCoords');
    const local = (id: string) => rowOf(instance, id).local;
    // More than 180 degrees west of the origin: a turn on
    write(instance, ids[0], 'Point', [-170, 1]);
    expect(results()).toEqual([false]);
    // No position on the new turn is written with the instances on the old one
    expect(coords).not.toHaveBeenCalled();
    expect(data.turns[local(ids[0])]).toBe(1);
    expect(data.packedBounds[2]).toBe(190);
    expectHeld(instance, mirrors, ids[0], [[-170, 1]], [1]);

    const moved: LngLat[] = [
      [-172, 0.5],
      [-169, 0.7],
    ];
    write(instance, ids[1], 'LineString', moved);
    expect(results()).toEqual([false, false]);
    expect(coords).not.toHaveBeenCalled();
    expect(data.turns[local(ids[1])]).toBe(1);
    expect(data.packedBounds[2]).toBe(191);
    expect(data.partHalfWidth).toBe(1.5);
    expectHeld(instance, mirrors, ids[1], moved, [1]);

    // On the turn the row is on now, the positions alone; back on the first turn, the whole row
    write(instance, ids[0], 'Point', [-168, 1]);
    expect(results()).toEqual([false, false, true]);
    expect(data.packedBounds[2]).toBe(192);
    expectHeld(instance, mirrors, ids[0], [[-168, 1]], [1]);
    write(instance, ids[0], 'Point', [12, 1]);
    expect(results()).toEqual([false, false, true, false]);
    expect(data.turns[local(ids[0])]).toBe(0);
    expectHeld(instance, mirrors, ids[0], [[12, 1]], [0]);
    expect(gpuOf(instance, ids[0])).toBe(gpu);
  });

  it('writes the whole row when its parts are on more than one turn', () => {
    const { instance, ids, mirrors } = chunkOf([
      {
        type: 'MultiPoint',
        coordinates: [
          [10, 1],
          [12, 1],
        ],
      },
    ]);
    const { data } = gpuOf(instance, ids[0]);
    const { local } = rowOf(instance, ids[0]);
    const results = watchPositionWrites(instance);
    // One of its points comes on another turn
    const apart: LngLat[] = [
      [10, 1],
      [-170, 1],
    ];
    write(instance, ids[0], 'MultiPoint', apart);
    expect(results()).toEqual([false]);
    expect(data.turns[local]).toBe(ROWS_TURNS_MIXED);
    expectHeld(instance, mirrors, ids[0], apart, [0, 1]);
    // Then each point stays on its own: the row is written whole all the same
    const moved: LngLat[] = [
      [11, 1],
      [-169, 1],
    ];
    write(instance, ids[0], 'MultiPoint', moved);
    expect(results()).toEqual([false, false]);
    expect(data.turns[local]).toBe(ROWS_TURNS_MIXED);
    expect(data.packedBounds[2]).toBe(191);
    expectHeld(instance, mirrors, ids[0], moved, [0, 1]);
  });
});

describe('the rows written into a chunk otherwise', () => {
  it('carry their turn and widen the box when written again into the batches built meanwhile', () => {
    // More rows than a step of a build packs, the one written among the first
    const { instance, ids, mirrors } = chunkOf([
      { type: 'Point', coordinates: [10, 1] },
      ...Array.from({ length: 1_000 }, () => ({ type: 'Point', coordinates: [12, 0] })),
    ]);
    const renderer = rendererOf(instance);
    // One step of the build a frame, the steps after the first held
    const held = { on: true, steps: 0 };
    const { rowsHost } = renderer;
    const startJob = rowsHost.startJob;
    rowsHost.startJob = (...args) => {
      const job = startJob(...args);
      return {
        step: (_deadline, now) =>
          !(held.on && held.steps++ > 0) && job.step(Number.NEGATIVE_INFINITY, now),
        take: () => job.take(),
        dispose: () => job.dispose(),
      };
    };
    const before = gpuOf(instance, ids[0]);
    renderer.invalidate(rowOf(instance, ids[0]).chunk, true);
    instance.map.render();
    instance.draw.features.update(ids[0], {
      geometry: { type: 'Point', coordinates: [-170, 1] },
    });
    instance.map.render();
    expect(gpuOf(instance, ids[0])).toBe(before);
    held.on = false;
    settle(instance);
    const after = gpuOf(instance, ids[0]);
    expect(after).not.toBe(before);
    expect(after.data.turns[rowOf(instance, ids[0]).local]).toBe(1);
    expect([...after.data.packedBounds]).toEqual([0, 0, 190, 1]);
    expectHeld(instance, mirrors, ids[0], [[-170, 1]], [1]);
    // It is in the view the row was written into, and drawn there
    lookAt(instance, [-171, -169], 5);
    const drawn = vi.spyOn(RowsRenderer.prototype, 'drawRange');
    instance.map.render();
    expect(drawn.mock.calls.some(([chunk]) => chunk === after)).toBe(true);
  });

  it('carry their turn and widen the box when a chunk cut for a surface is checked', () => {
    const watched = watchUploads();
    ends.push(watched.restore);
    const instance = createCountedInstance();
    ends.push(() => instance.draw.destroy());
    // The terrain: four tiles about the antimeridian, over a ground that rises
    const ground = { lift: 0 };
    const tiles = new Map(['7/127/63', '7/0/63', '7/127/64', '7/0/64'].map((key) => [key, {}]));
    Object.assign(instance.map.map as object, {
      terrain: {
        exaggeration: 1,
        meshSize: 32,
        tileManager: {
          getRenderableTiles: () =>
            [...tiles.keys()].map((key) => {
              const [z, x, y] = key.split('/').map(Number);
              return { tileID: { canonical: { x, y, z }, key, wrap: x === 0 ? 1 : 0 } };
            }),
        },
        getTerrainData: (tileID: { key: string }) => ({
          texture: tiles.get(tileID.key),
          u_terrain_matrix: new Float64Array(16).fill(1),
          u_terrain_unpack: [6553.6, 25.6, 0.1, 10000],
          u_terrain_dim: 512,
        }),
      },
      queryTerrainElevation: ([lng, lat]: LngLat) => 100 + 4 * Math.abs(lng) + lat + ground.lift,
    });
    lookAt(instance, [179, 181], 14);
    const places: LngLat[] = Array.from({ length: 100 }, (_, i) => [
      (i % 2 === 0 ? 179.5 : -179.9) + i * 0.004,
      0.5,
    ]);
    const ids = (
      instance.draw.features.createMany(
        places.map((coordinates) => ({
          type: 'Point' as const,
          geometry: { type: 'Point' as const, coordinates },
        })),
      ) ?? []
    ).map(({ id }) => id);
    settle(instance);
    const gpu = gpuOf(instance, ids[0]);
    const { data } = gpu;
    const turns = [...data.turns];
    const bounds = [...data.packedBounds];
    expect(new Set(turns).size).toBe(2);
    // Forgotten here, to be written by the check alone
    data.turns.fill(3);
    data.packedBounds.set([-180, 0.5, -180, 0.5]);
    const { chunksBuilt } = rendererOf(instance).stats;
    tiles.delete('7/0/64');
    ground.lift = 10;
    settle(instance);
    expect(gpuOf(instance, ids[0])).toBe(gpu);
    expect(rendererOf(instance).stats.chunksBuilt).toBe(chunksBuilt);
    expect([...data.turns]).toEqual(turns);
    expect([...data.packedBounds]).toEqual(bounds);
    places.forEach((place, i) => {
      expectHeld(instance, watched.mirrors, ids[i], [place], [turns[i]]);
    });
  });
});
