// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the tests of the turns of the rows read of a chunk: the positions of its instances, taken
 * back to the longitudes the document holds, or moved on to where the shaders of the rows put them
 * (their arithmetic, each step rounded to Float32 as theirs is); and the instances and the views those
 * tests draw
 */

import { LngLatBounds } from 'maplibre-gl';
import { drawnRowsOf, type RowGroup } from '../store/built-in/drawn-rows.js';
import type { createCountedInstance } from '../test-utils.js';
import { type RowsChunkData, readRowsInstance } from '../view/renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../view/renderers/rows/rows-renderer.js';
import { ORIGIN_SHIFT_FLOATS, writeOriginShifts } from '../view/renderers/rows/rows-turns.js';
import type { ViewRange } from '../view/viewport.js';

/** The packed arrays read here (`RowsChunkData`) */
interface PackedRows {
  readonly origin: readonly [number, number];
  readonly instances: Float32Array;
  readonly instanceCount: number;
  readonly coords: Float32Array;
}

/** An end of an instance: the row, the turn its part is packed on, and its offset from the origin */
export interface PackedPosition {
  readonly row: number;
  readonly k: number;
  readonly x: number;
  readonly y: number;
}

/** The positions the instances of a chunk read, one after the other */
export function packedPositions(data: PackedRows): PackedPosition[] {
  const out: PackedPosition[] = [];
  for (let i = 0; i < data.instanceCount; i++) {
    const { row, k, indices } = readRowsInstance(data.instances, i);
    for (const at of new Set(indices)) {
      if (at < 0) continue;
      out.push({ row, k, x: data.coords[at * 2], y: data.coords[at * 2 + 1] });
    }
  }
  return out;
}

/** Where the document holds a position packed */
export function storedPosition(
  origin: readonly [number, number],
  { k, x, y }: PackedPosition,
): [number, number] {
  return [origin[0] + x - 360 * k, origin[1] + y];
}

/**
 * The longitude and the latitude of a position from the center of the camera, as the shaders of the
 * rows compute them
 *
 * @param origin The origin the draw takes the chunk from (`RowsPass.origin`)
 */
export function fromCenter(
  { k, x, y }: PackedPosition,
  origin: readonly [number, number],
  center: readonly [number, number],
  mode: ViewRange['mode'],
): [number, number] {
  const shifts = new Float32Array(ORIGIN_SHIFT_FLOATS);
  writeOriginShifts(shifts, origin, center, mode);
  const at = (k + 4) * 2;
  return [Math.fround(x + shifts[at]), Math.fround(y + shifts[at + 1])];
}

/**
 * The longitude of a position from the antimeridian, as the shaders of the rows compute it
 *
 * @param b The longitude of the origin of the draw from the antimeridian (`RowsPass.b`)
 */
export function fromLine(x: number, b: number): number {
  return Math.fround(x + Math.fround(b));
}

/** An instance on a GL that counts its calls */
export type TurnsInstance = Pick<
  ReturnType<typeof createCountedInstance>,
  'draw' | 'engine' | 'map'
>;

/**
 * Has the map of an instance show a view: what a frame shows of the world is these edges (the
 * drawing widens the view of the map to twice its size about its middle)
 *
 * @param center The center of the camera (the middle of the view when omitted)
 */
export function lookAt(
  instance: TurnsInstance,
  [west, east]: readonly [number, number],
  zoom: number,
  center = (west + east) / 2,
  [south, north]: readonly [number, number] = [-1, 1],
): void {
  const middle = [(west + east) / 2, (south + north) / 2];
  const half = [(east - west) / 4, (north - south) / 4];
  Object.assign(instance.map.map as object, {
    getCenter: () => ({ lng: center, lat: middle[1] }),
    getZoom: () => zoom,
    getBounds: () =>
      new LngLatBounds(
        [middle[0] - half[0], middle[1] - half[1]],
        [middle[0] + half[0], middle[1] + half[1]],
      ),
  });
}

/**
 * Puts a map on a terrain: the four tiles at zoom 7 about the place where the antimeridian crosses
 * the equator, over a ground that rises to the north and away from the meridian 0
 */
export function onTerrain(instance: TurnsInstance): void {
  const tiles = ['7/127/63', '7/0/63', '7/127/64', '7/0/64'].map((key) => {
    const [z, x, y] = key.split('/').map(Number);
    return { tileID: { canonical: { x, y, z }, key, wrap: x === 0 ? 1 : 0 } };
  });
  Object.assign(instance.map.map as object, {
    terrain: {
      exaggeration: 1,
      meshSize: 32,
      tileManager: { getRenderableTiles: () => tiles },
      getTerrainData: () => ({
        texture: tiles,
        u_terrain_matrix: new Float64Array(16).fill(1),
        u_terrain_unpack: [6553.6, 25.6, 0.1, 10000],
        u_terrain_dim: 512,
      }),
    },
    queryTerrainElevation: ([lng, lat]: [number, number]) => 100 + 4 * Math.abs(lng) + lat,
  });
}

/** Draws frames until the drawing has no work left */
export function settle(
  instance: TurnsInstance,
  render: () => void = () => instance.map.render(),
): void {
  for (let frame = 0; frame < 60; frame++) {
    render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** What the tests read of a chunk of rows of the drawing */
export interface HeldChunk {
  readonly type: string;
  readonly range: { readonly from: number; readonly to: number };
  readonly batches: RowsChunk | null;
}

/** The row of a feature: its group, and the chunk that holds it */
export function rowOf(instance: TurnsInstance, id: string) {
  const reader = drawnRowsOf(instance.engine.context.store.getTables());
  const place = reader?.placeOf(reader.refOfId(id) as number);
  if (!place) throw new Error(`${id} has no row`);
  const table = instance.engine.customLayer.getTableRenderer() as unknown as {
    state: { cacheOfGroup(group: RowGroup): { chunks: HeldChunk[] | null } | undefined };
  } | null;
  const groupCache = table?.state.cacheOfGroup(place.group);
  const chunk = groupCache?.chunks?.find(
    ({ range }) => place.row >= range.from && place.row < range.to,
  );
  if (!groupCache || !chunk) throw new Error(`${id} has no chunk`);
  return { groupCache, chunk, row: place.row, local: place.row - chunk.range.from };
}

/** The batches of the chunk that holds the row of a feature */
export function gpuOf(instance: TurnsInstance, id: string): RowsChunk {
  const { batches } = rowOf(instance, id).chunk;
  if (!batches) throw new Error(`the chunk of ${id} is not built`);
  return batches;
}

/** The packed arrays of the chunks as the GPU has them: as uploaded, with the writes in place */
export type Mirrors = WeakMap<RowsChunk, Pick<RowsChunkData, 'instances' | 'coords'>>;

/**
 * Follows the arrays every chunk uploads from now on
 *
 * @returns What it follows, and what ends it
 */
export function watchUploads(): { readonly mirrors: Mirrors; restore(): void } {
  const mirrors: Mirrors = new WeakMap();
  const proto = RowsRenderer.prototype as unknown as Record<string, (chunk: RowsChunk) => unknown>;
  const { uploadChunk, uploadPatches } = proto;
  proto.uploadChunk = function (this: unknown, chunk: RowsChunk) {
    const { packed } = chunk;
    if (packed && !chunk.disposed) {
      mirrors.set(chunk, { instances: packed.instances.slice(), coords: packed.coords.slice() });
    }
    return uploadChunk.call(this, chunk);
  };
  proto.uploadPatches = function (this: unknown, chunk: RowsChunk) {
    const mirror = mirrors.get(chunk);
    if (mirror && chunk.writes && chunk.uploaded && !chunk.disposed) {
      chunk.writes.coords.forEach((texel: number, values: Float32Array, at: number) => {
        mirror.coords.set(values.subarray(at, at + 2), texel * 2);
      });
      chunk.writes.instances.forEach((texel: number, values: Float32Array, at: number) => {
        mirror.instances.set(values.subarray(at, at + 8), texel * 8);
      });
    }
    return uploadPatches.call(this, chunk);
  };
  return {
    mirrors,
    restore: () => {
      Object.assign(proto, { uploadChunk, uploadPatches });
    },
  };
}

/** The positions the GPU holds of the row of a feature */
export function positionsOnGpu(
  instance: TurnsInstance,
  id: string,
  mirrors: Mirrors,
): PackedPosition[] {
  const gpu = gpuOf(instance, id);
  const mirror = mirrors.get(gpu);
  if (!mirror) throw new Error(`the chunk of ${id} was not followed`);
  const { row } = rowOf(instance, id);
  const { origin, rowFirst } = gpu.data;
  const instanceCount = rowFirst[gpu.data.rows];
  return packedPositions({ ...mirror, origin, instanceCount }).filter((at) => at.row === row);
}
