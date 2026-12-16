// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Rows that take a set of motion while the chunks of a next version of their row group are packed,
 * on the globe and on the terrain: the drawing there reads no set, so every row of a set is packed
 * as drawn (`table-motion.ts`). The chunks of the version were packed with the rows as placed (no
 * set yet, the shape the document holds), and no write reaches a group not yet drawn; once the
 * version is swapped in, its rows of the set are written again as drawn, listed by their set, and
 * the GPU draws them where `draw.rendered` has them
 *
 * - The sketch is put while the version waits: its set appears with its operation
 * - The sketch moves half the rows, and is put again over all of them while the version waits:
 *   rows are added to a set that already moves
 *
 * A layer of 1,100 points (more than an extension moves without a set), written 100 points at a
 * time until one swaps a next version in.
 */

import type { CustomRenderMethodInput } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, renderInput } from '../../test-utils.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { TableLayerRenderer } from './table-retained.js';
import { TableRowState } from './table-row-state.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];
const restores: Array<() => void> = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

/** A render input of the globe (the projection on its way to the globe) */
function globeInput(): CustomRenderMethodInput {
  const input = renderInput();
  const data = { ...input.defaultProjectionData, projectionTransition: 1 };
  return {
    ...input,
    shaderData: { variantName: 'globe', vertexShaderPrelude: '', define: '' },
    defaultProjectionData: data,
    getProjectionData: () => data,
  } as unknown as CustomRenderMethodInput;
}

/** The terrain of the map stub: four DEM tiles over the area it shows */
function demTerrain() {
  const tiles = new Map<string, object>([
    ['7/63/63', { id: 'a' }],
    ['7/64/63', { id: 'b' }],
    ['7/63/64', { id: 'c' }],
    ['7/64/64', { id: 'd' }],
  ]);
  return {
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
  };
}

const SURFACES = ['globe', 'terrain'] as const;
type Surface = (typeof SURFACES)[number];

/** The coordinates of every chunk as uploaded, with the writes in place uploaded after */
function watchCoords(): WeakMap<RowsChunk, Float32Array> {
  const coords = new WeakMap<RowsChunk, Float32Array>();
  const proto = RowsRenderer.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const upload = proto.uploadChunk;
  proto.uploadChunk = function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    const data = chunk.packed as RowsChunkData | null;
    if (data && !chunk.disposed) coords.set(chunk, data.coords.slice(0, data.coordCount * 2));
    return upload.apply(this, args);
  };
  const patches = proto.uploadPatches;
  proto.uploadPatches = function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    const mirror = coords.get(chunk);
    if (mirror && chunk.writes && chunk.uploaded && !chunk.disposed) {
      chunk.writes.coords.forEach((texel: number, values: Float32Array, at: number) => {
        mirror[texel * 2] = values[at];
        mirror[texel * 2 + 1] = values[at + 1];
      });
    }
    return patches.apply(this, args);
  };
  restores.push(() => {
    proto.uploadChunk = upload;
    proto.uploadPatches = patches;
  });
  return coords;
}

interface Chunk {
  range: { from: number; to: number };
  batches: RowsChunk | null;
}

interface Renderer {
  state: { cacheOfGroup(group: RowGroup): { chunks: Chunk[] | null } | undefined };
  pendingCaches: TableLayerRenderer['pendingCaches'];
  motion: TableLayerRenderer['motion'];
}

function rendererOf(instance: Instance): Renderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer as unknown as Renderer;
}

/** The features of the layer */
const COUNT = 1_100;

/** A layer of points on a surface, the IDs of its points, and how to draw a frame */
function scene(surface: Surface) {
  const mirrors = watchCoords();
  const instance = createCountedInstance();
  instances.push(instance);
  if (surface === 'terrain') {
    Object.assign(instance.map.map as object, {
      terrain: demTerrain(),
      queryTerrainElevation: ([lng, lat]: [number, number]) => 100 + 40 * lng + 25 * lat,
    });
  }
  const input = surface === 'globe' ? globeInput : renderInput;
  const render = () => instance.map.render(input());
  const settle = () => {
    for (let frame = 0; frame < 60; frame++) {
      render();
      if (!instance.draw.hasPendingWork()) return;
    }
    throw new Error('the drawing still has work after 60 frames');
  };
  const inputs = Array.from({ length: COUNT }, (_, i) => ({
    type: 'Point',
    geometry: {
      type: 'Point',
      coordinates: [-0.6 + (i % 40) * 0.03, -0.6 + Math.floor(i / 40) * 0.03],
    },
  }));
  const made = instance.draw.features.createMany(inputs as never) as unknown as Array<{
    id: string;
  }>;
  settle();
  return { instance, ids: made.map((feature) => feature.id), mirrors, render, settle };
}

/** Puts the sketch that moves rows of the layer (all of them by default) */
function put(instance: Instance, ids?: readonly string[]): void {
  instance.engine.sketches.put({
    id: 'moving',
    edit: {
      kind: 'transform',
      target: ids ? [...ids] : { layerIds: [instance.draw.layers.list()[0].id] },
      operation: { kind: 'translate', from: [0, 0], to: [0.5, 0.5] },
    },
  });
}

/** Whether the chunks of a next version waiting to be swapped in are packed, in part at least */
function versionPacked(instance: Instance): boolean {
  return [...rendererOf(instance).pendingCaches.values()].some((caches) =>
    caches.some((groupCache) => (groupCache.chunks?.length ?? 0) > 0),
  );
}

/** The rows the drawing packs as drawn, for every set */
function listed(instance: Instance): number {
  const motion = rendererOf(instance).motion;
  let count = 0;
  for (let set = 1; set <= 7; set++) count += motion.cachedRowsOf(set).length;
  return count;
}

/** Where the GPU draws a point: the position its chunk holds (null where no chunk built draws it) */
function onGpu(
  instance: Instance,
  id: string,
  mirrors: WeakMap<RowsChunk, Float32Array>,
): [number, number] | null {
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  const place = base?.placeOf(base.refOfId(id) as number);
  if (!place) throw new Error(`${id} has no row`);
  const cache = rendererOf(instance).state.cacheOfGroup(place.group);
  const chunk = cache?.chunks?.find((c) => place.row >= c.range.from && place.row < c.range.to);
  const gpu = chunk?.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!chunk || !gpu || !mirror) return null;
  const at = gpu.data.coordFirst[place.row - chunk.range.from] as number;
  return [gpu.data.origin[0] + mirror[at * 2], gpu.data.origin[1] + mirror[at * 2 + 1]];
}

/** Expects the GPU to draw a point where `draw.rendered` has it */
function expectOnGpu(
  instance: Instance,
  id: string,
  mirrors: WeakMap<RowsChunk, Float32Array>,
): void {
  const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.Point | undefined;
  if (!geometry) throw new Error(`${id} is not drawn`);
  const [x, y] = geometry.coordinates as [number, number];
  const gpu = onGpu(instance, id, mirrors);
  if (!gpu) throw new Error(`${id} is not drawn on the GPU`);
  expect(Math.abs(gpu[0] - x), `${id} on the GPU, x`).toBeLessThan(1e-6);
  expect(Math.abs(gpu[1] - y), `${id} on the GPU, y`).toBeLessThan(1e-6);
}

/**
 * Writes 100 points at a time, drawing frame by frame, until a next version is swapped in; calls
 * `waiting` once, on the first frame the chunks of a next version are packed. Gives the groups
 * swapped in
 */
function writeUntilSwapped(
  instance: Instance,
  ids: readonly string[],
  render: () => void,
  waiting: () => void,
): RowGroup[] {
  const swaps = vi.spyOn(TableRowState.prototype, 'versionSwapped');
  let called = false;
  for (let part = 0; part < 6 && swaps.mock.calls.length === 0; part++) {
    instance.draw.features.updateMany(
      ids.slice(part * 100, part * 100 + 100).map((id, i) => ({
        id,
        patch: { geometry: { type: 'Point', coordinates: [1 + i * 1e-4, part] } },
      })) as never,
    );
    for (let frame = 0; frame < 60 && swaps.mock.calls.length === 0; frame++) {
      render();
      if (!called && versionPacked(instance)) {
        called = true;
        waiting();
      }
      if (!instance.draw.hasPendingWork()) break;
    }
  }
  expect(called, 'a next version waited with its chunks packed').toBe(true);
  expect(swaps).toHaveBeenCalled();
  return swaps.mock.calls.flatMap(([version]) => version.groups ?? []);
}

describe('rows that take a set while a next version of their group waits', () => {
  for (const surface of SURFACES) {
    it(`are drawn moved once it is swapped in, a sketch put meanwhile: ${surface}`, () => {
      const { instance, ids, mirrors, render, settle } = scene(surface);
      const swapped = writeUntilSwapped(instance, ids, render, () => put(instance));
      settle();
      // The version put in holds the rows
      expect(swapped.reduce((n, group) => n + group.data.length, 0)).toBeGreaterThanOrEqual(COUNT);
      expect(listed(instance)).toBe(COUNT);
      for (const id of [ids[0], ids[1000], ids[COUNT - 1]] as string[]) {
        expectOnGpu(instance, id, mirrors);
      }
    });

    it(`are drawn moved once it is swapped in, added to a set moving meanwhile: ${surface}`, () => {
      const { instance, ids, mirrors, render, settle } = scene(surface);
      put(instance, ids.slice(500));
      settle();
      expect(listed(instance)).toBe(COUNT - 500);
      const swapped = writeUntilSwapped(instance, ids, render, () => put(instance, ids));
      settle();
      expect(swapped.reduce((n, group) => n + group.data.length, 0)).toBeGreaterThanOrEqual(COUNT);
      expect(listed(instance)).toBe(COUNT);
      for (const id of [ids[0], ids[450], ids[1000]] as string[]) {
        expectOnGpu(instance, id, mirrors);
      }
    });
  }
});
