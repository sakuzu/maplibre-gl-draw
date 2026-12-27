// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows written in place that the batches drawn cannot hold as written, with a chunk of rows
 * being re-packed or not (6.6, user decision 14)
 *
 * - A line of a set on the globe or on the terrain written longer than its run: the batches drawn
 *   keep it as they drew it (the drawing there reads no set: they hold the rows of a set where the
 *   sketch draws them), and its byte waits with its set for the chunk built again. A build running
 *   is not dropped for it: the line is written again into the batches built, and when it is longer
 *   than its run there too (the build packed it before), the build starts again. In every frame
 *   its first position is drawn where `draw.rendered` has it; its new length is drawn from the
 *   frame the chunk built is
 * - A row kept for a build that then goes to the delta (it no longer fits its place, or it is
 *   drawn at once now) is no longer kept: the build is not started again for it
 * - A row waiting whose chunk leaves the view: the batches the chunk kept are dropped, its byte is
 *   written, and the chunk is built again with the row as written when it comes back
 *
 * The builds are slowed down to one slice of rows per frame, so that a build of a chunk spans
 * several frames, as it does under a busy frame of 100,000 features.
 */

import type { CustomRenderMethodInput } from 'maplibre-gl';
import { afterEach, describe, expect, it } from 'vitest';
import { affineOf } from '../../shared/math/enu-transform.js';
import { ecefToWGS84, wgs84ToECEF } from '../../shared/math/rotation.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type { TransformOperation } from '../../store/types.js';
import { createCountedInstance, renderInput } from '../../test-utils.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RetainedChunkJob } from '../retained/chunk-scheduler.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];
const restores: Array<() => void> = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const instance of instances.splice(0)) instance.draw.destroy();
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

/** Draws frames until the drawing has no work left */
function settle(instance: Instance, render: () => void): void {
  for (let frame = 0; frame < 60; frame++) {
    render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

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
  job: unknown;
  stale: boolean;
}

interface Renderer {
  state: {
    cacheOfGroup(group: RowGroup): { bytes: Uint16Array; chunks: Chunk[] | null } | undefined;
  };
  rowsHost: { startJob(...args: unknown[]): RetainedChunkJob<RowsChunk> };
  motion: { motionOf(groupCache: unknown, chunk: Chunk): { sets: number } };
  invalidate(chunk: Chunk, keepDrawing: boolean): void;
}

function rendererOf(instance: Instance): Renderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer as unknown as Renderer;
}

/** The row of a feature: its group cache, the chunk that draws it, and the set its state names */
function rowOf(instance: Instance, id: string) {
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  const place = base?.placeOf(base.refOfId(id) as number);
  if (!place) throw new Error(`${id} has no row`);
  const cache = rendererOf(instance).state.cacheOfGroup(place.group);
  const chunk = cache?.chunks?.find((c) => place.row >= c.range.from && place.row < c.range.to);
  if (!cache || !chunk) throw new Error(`${id} has no chunk`);
  const set = (cache.bytes[place.row] & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
  return { cache, chunk, set, row: place.row };
}

/**
 * A position moved by the move of a set as the shader composes it: one map of the coordinates
 * centred on the earth (`affineOf`), in float64
 */
function composed(operation: TransformOperation, [lng, lat]: number[]): [number, number] {
  const at = wgs84ToECEF([lng, lat]);
  const map = affineOf(operation, false);
  if (!map) return [lng, lat];
  const { L, t } = map;
  const p = [0, 1, 2].map(
    (i) => L[i * 3] * at.x + L[i * 3 + 1] * at.y + L[i * 3 + 2] * at.z + t[i],
  );
  const [x, y] = ecefToWGS84(p[0], p[1], p[2]);
  return [x, y];
}

const SKETCH = `${DRAW_PROPERTY_PREFIX}move`;
const MOVE: TransformOperation = { kind: 'translate', from: [0, 0], to: [0.1, 0] };

/**
 * Where the GPU draws a position of a line (its first by default): the position its chunk holds
 * (null where no chunk built draws it). The drawing on the globe and on the terrain reads no set:
 * the rows of a set are packed as drawn (`table-motion.ts`)
 */
function drawnOnGpu(
  instance: Instance,
  id: string,
  mirrors: WeakMap<RowsChunk, Float32Array>,
  position = 0,
): [number, number] | null {
  const { cache, chunk, row } = rowOf(instance, id);
  const gpu = chunk.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!gpu || !mirror) return null;
  expect(rendererOf(instance).motion.motionOf(cache, chunk).sets, 'the sets read').toBe(0);
  const at = gpu.data.coordFirst[row - chunk.range.from] + position;
  return [gpu.data.origin[0] + mirror[at * 2], gpu.data.origin[1] + mirror[at * 2 + 1]];
}

/** Where a position of a line is drawn (`draw.rendered`) */
function rendered(instance: Instance, id: string, position: number): [number, number] {
  const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.LineString | undefined;
  if (!geometry) throw new Error(`${id} is not drawn`);
  return geometry.coordinates[position] as [number, number];
}

/**
 * Expects the GPU to draw a position of a line (its first by default; the last of a line of two
 * positions with 1) where `draw.rendered` does
 */
function expectOnGpu(
  instance: Instance,
  id: string,
  mirrors: WeakMap<RowsChunk, Float32Array>,
  when: string,
  position = 0,
) {
  const [x, y] = rendered(instance, id, position);
  const gpu = drawnOnGpu(instance, id, mirrors, position);
  if (!gpu) throw new Error(`${when}: ${id} is not drawn on the GPU`);
  expect(Math.abs(gpu[0] - x), `${when}: ${id} on the GPU, x of ${position}`).toBeLessThan(1e-6);
  expect(Math.abs(gpu[1] - y), `${when}: ${id} on the GPU, y of ${position}`).toBeLessThan(1e-6);
}

/**
 * The builds of the chunks of rows run one slice of rows per frame, and only while the gate is
 * open; counts the builds of a chunk started
 */
function slowBuilds(instance: Instance, chunk: Chunk) {
  const counts = { starts: 0, open: true };
  const host = rendererOf(instance).rowsHost;
  const start = host.startJob;
  host.startJob = (...args: unknown[]) => {
    const job = start(...args);
    if (args[0] === chunk) counts.starts++;
    return {
      step: (_deadline, now) => counts.open && job.step(Number.NEGATIVE_INFINITY, now),
      take: () => job.take(),
      dispose: () => job.dispose(),
    };
  };
  restores.push(() => {
    host.startJob = start;
  });
  return counts;
}

/** Shows a box of the map from now on */
function view(instance: Instance, box: [number, number, number, number]): void {
  const [west, south, east, north] = box;
  const bounds = {
    getWest: () => west,
    getEast: () => east,
    getSouth: () => south,
    getNorth: () => north,
    getSouthWest: () => ({ lng: west, lat: south }),
    getNorthEast: () => ({ lng: east, lat: north }),
  };
  Object.assign(instance.map.map as object, { getBounds: () => bounds });
}

/** The first position of the line `i` */
const startOf = (i: number): [number, number] => [0.0005 * i, 0.5];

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

/** Puts the terrain on the map stub of an instance */
function putTerrain(instance: Pick<Instance, 'map'>): void {
  Object.assign(instance.map.map as object, {
    terrain: demTerrain(),
    queryTerrainElevation: ([lng, lat]: [number, number]) => 100 + 40 * lng + 25 * lat,
  });
}

const SURFACES = ['globe', 'terrain'] as const;

/**
 * 1,200 short lines on the globe or on the terrain (one chunk of rows, cut for it), moved by a
 * sketch of their layer that holds a set and is being written
 */
function globeLines(surface: (typeof SURFACES)[number] = 'globe') {
  const mirrors = watchCoords();
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  if (surface === 'terrain') putTerrain(instance);
  const input = surface === 'globe' ? globeInput : renderInput;
  const render = () => instance.map.render(input());
  const lines = Array.from({ length: 1_200 }, (_, i) => {
    const [x, y] = startOf(i);
    return {
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [x, y],
          [x + 0.0002, y],
        ],
      },
    };
  });
  const ids = ((draw.features.createMany(lines as never) ?? []) as Array<{ id: string }>).map(
    (f) => f.id,
  );
  settle(instance, render);
  const operationId = instance.store.createOperationId();
  engine.sketches.put({
    id: SKETCH,
    edit: { kind: 'transform', target: ids, operation: MOVE },
    drag: { operationId, rows: null },
  });
  settle(instance, render);
  engine.sketches.markBeingWritten(SKETCH);
  settle(instance, render);
  const { chunk, set } = rowOf(instance, ids[0]);
  expect(set, 'the lines are moved by a set').not.toBe(0);
  expect(rowOf(instance, ids[1_199]).chunk, 'one chunk').toBe(chunk);
  /**
   * A part of the write: the line `i` where the sketch draws it, `length` degrees long, of
   * `positions` positions
   */
  const write = (i: number, length: number, style?: object, positions = 2) => {
    const [x, y] = composed(MOVE, startOf(i));
    const geometry = {
      type: 'LineString',
      coordinates: Array.from({ length: positions }, (_, k) => [
        x + (length * k) / (positions - 1),
        y,
      ]),
    };
    instance.store.transact(
      () => {
        engine.context.store.updateFeature(ids[i], {
          geometry,
          ...(style ? { style } : {}),
        } as never);
      },
      'remote',
      { operationId },
    );
  };
  return { instance, ids, mirrors, render, chunk, write };
}

describe.each(SURFACES)('a line on the %s written longer than its run', (surface) => {
  it('waits with its set for the chunk built again, drawn where written in every frame', () => {
    const { instance, ids, mirrors, render, chunk, write } = globeLines(surface);
    const builds = slowBuilds(instance, chunk);
    write(9, 0.05);
    const watched = [ids[9], ids[10]];
    let landed = -1;
    for (let frame = 0; frame < 20 && landed < 0; frame++) {
      render();
      for (const id of watched) expectOnGpu(instance, id, mirrors, `frame ${frame}`);
      if (chunk.job === null && !chunk.stale) landed = frame;
      // Drawn as before until then: its byte waits, with its set
      else expect(rowOf(instance, watched[0]).set, `frame ${frame}: its set`).not.toBe(0);
    }
    expect(landed, 'built again').toBeGreaterThanOrEqual(0);
    expectOnGpu(instance, ids[9], mirrors, 'the frame built', 1);
    expect(rowOf(instance, ids[9]).set, 'written without its set').toBe(0);
    expect(builds.starts, 'builds started').toBe(1);
  });

  it('is written again into the chunk being re-packed, the build not started again', () => {
    const { instance, ids, mirrors, render, chunk, write } = globeLines(surface);
    const builds = slowBuilds(instance, chunk);
    rendererOf(instance).invalidate(chunk, true);
    render();
    expect(chunk.job, 'being re-packed').not.toBeNull();
    // A line the build packs after this frame
    write(1_000, 0.05);
    const watched = [ids[1_000], ids[999]];
    let landed = -1;
    for (let frame = 0; frame < 20 && landed < 0; frame++) {
      render();
      for (const id of watched) expectOnGpu(instance, id, mirrors, `frame ${frame}`);
      if (chunk.job === null && !chunk.stale) landed = frame;
      // Drawn as before until then: its byte waits, with its set
      else expect(rowOf(instance, watched[0]).set, `frame ${frame}: its set`).not.toBe(0);
    }
    expect(landed, 'built').toBeGreaterThanOrEqual(0);
    // Drawn at its new length from the frame the chunk built is
    expectOnGpu(instance, ids[1_000], mirrors, 'the frame built', 1);
    expect(rowOf(instance, ids[1_000]).set, 'written without its set').toBe(0);
    expect(builds.starts, 'builds started').toBe(1);
  });

  it('is longer in the batches built too when the build packed it before: the build starts again', () => {
    const { instance, ids, mirrors, render, chunk, write } = globeLines(surface);
    const builds = slowBuilds(instance, chunk);
    rendererOf(instance).invalidate(chunk, true);
    // The build packs the first slice of rows, the line among them
    for (let frame = 0; frame < 3; frame++) render();
    expect(chunk.job, 'being re-packed').not.toBeNull();
    write(9, 0.05);
    const watched = [ids[9], ids[10]];
    let landed = -1;
    for (let frame = 0; frame < 30 && landed < 0; frame++) {
      render();
      for (const id of watched) expectOnGpu(instance, id, mirrors, `frame ${frame}`);
      if (chunk.job === null && !chunk.stale) landed = frame;
      else {
        expect(rowOf(instance, watched[0]).set, `frame ${frame}: its set`).not.toBe(0);
        // The map draws no other frame unless it is asked for one
        expect(instance.draw.hasPendingWork(), `frame ${frame}: asks for a frame`).toBe(true);
      }
    }
    expect(landed, 'built').toBeGreaterThanOrEqual(0);
    // Drawn at its new length from the frame the chunk built is
    expectOnGpu(instance, ids[9], mirrors, 'the frame built', 1);
    expect(rowOf(instance, ids[9]).set, 'written without its set').toBe(0);
    expect(builds.starts, 'builds started').toBe(2);
  });
});

describe('a row kept for a build that goes to the delta', () => {
  it('is no longer kept when it no longer fits its place', () => {
    watchCoords();
    const instance = createCountedInstance();
    instances.push(instance);
    const render = () => instance.map.render();
    const line = (i: number, n: number) =>
      Array.from({ length: n }, (_, k) => [i * 0.001 + k * 0.0001, k * 0.001]);
    const inputs = Array.from({ length: 1_200 }, (_, i) => ({
      type: 'LineString',
      geometry: { type: 'LineString', coordinates: line(i, 4) },
    }));
    const ids = (
      (instance.draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>
    ).map((f) => f.id);
    settle(instance, render);
    const write = (n: number) =>
      instance.draw.features.update(ids[0], {
        geometry: { type: 'LineString', coordinates: line(0, n) },
      } as never);
    const { chunk } = rowOf(instance, ids[0]);
    expect(rowOf(instance, ids[1_199]).chunk, 'one chunk').toBe(chunk);
    const builds = slowBuilds(instance, chunk);
    rendererOf(instance).invalidate(chunk, true);
    render();
    expect(chunk.job, 'being re-packed').not.toBeNull();
    // Fits the place it has in the batches drawn (4 positions): written there, and kept
    write(3);
    render();
    // Fits neither: it goes to the delta, after the build packed it in the place of 3 positions
    write(8);
    let landed = false;
    for (let frame = 0; frame < 20 && !landed; frame++) {
      render();
      landed = chunk.job === null && !chunk.stale;
    }
    expect(landed, 'built').toBe(true);
    expect(builds.starts, 'builds started').toBe(1);
  });

  it('is no longer kept when it is drawn at once', () => {
    const { instance, render, chunk, write } = globeLines();
    const builds = slowBuilds(instance, chunk);
    rendererOf(instance).invalidate(chunk, true);
    // The build packs the first slice of rows
    render();
    render();
    expect(chunk.job, 'being re-packed').not.toBeNull();
    // Shorter: written into the batches drawn, and kept
    write(5, 0.0001);
    render();
    // Dashed, longer and of more positions than the build packed it: a dashed line on the globe is
    // drawn at once, it goes to the delta
    write(5, 0.05, { lineStyle: 'dashed' }, 8);
    let landed = false;
    for (let frame = 0; frame < 20 && !landed; frame++) {
      render();
      landed = chunk.job === null && !chunk.stale;
    }
    expect(landed, 'built').toBe(true);
    expect(builds.starts, 'builds started').toBe(1);
  });
});

describe('a row waiting whose chunk leaves the view', () => {
  it('has its byte written and the batches its chunk kept dropped, and lands when it comes back', () => {
    const { instance, ids, mirrors, render, chunk, write } = globeLines();
    const builds = slowBuilds(instance, chunk);
    builds.open = false;
    write(9, 0.05);
    render();
    expect(rowOf(instance, ids[9]).set, 'waiting, with its set').not.toBe(0);
    view(instance, [100, 0, 101, 1]);
    // The frame that draws the view, then the pass before the main one that drops them
    render();
    render();
    expect(chunk.batches, 'the batches kept').toBeNull();
    expect(rowOf(instance, ids[9]).set, 'written without its set').toBe(0);
    // Back in the view: built again with the row as written
    view(instance, [-1, -1, 1, 1]);
    builds.open = true;
    let landed = false;
    for (let frame = 0; frame < 20 && !landed; frame++) {
      render();
      landed = chunk.batches !== null && chunk.job === null && !chunk.stale;
    }
    expect(landed, 'built').toBe(true);
    for (const id of [ids[9], ids[10]]) expectOnGpu(instance, id, mirrors, 'built');
  });
});
