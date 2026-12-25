// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A row of a set written in place in a group drawn on two sides: the frames the drape paints on the
 * terrain, and the others (`table-written-rows.ts`)
 *
 * A write in place is written into the chunks of both sides. Its byte is written with it when the
 * batches of the side drawn now hold it as written, whatever the other side holds: a line written
 * longer than its run on the side drawn waits with its set for its chunk built again, though the
 * side of the drape (no run there) holds it as written. In every frame it is drawn where
 * `draw.rendered` has it, at its new length from the frame the chunk built is.
 */

import type { CustomRenderMethodInput, Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import { affineOf } from '../../shared/math/enu-transform.js';
import { ecefToWGS84, wgs84ToECEF } from '../../shared/math/rotation.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type { TransformOperation } from '../../store/types.js';
import { createCountingGL, createDrawingMapStub, renderInput } from '../../test-utils.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RetainedChunkJob } from '../retained/chunk-scheduler.js';
import { DrapePlanner } from './drape-planner.js';

type Instance = ReturnType<typeof drapedInstance>;

const instances: Array<{ draw: { destroy(): void } }> = [];
const restores: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const restore of restores.splice(0)) restore();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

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

/**
 * A draw instance over the terrain at a zoom the drape paints at, on a map stub that draws on the
 * counting GL, whose allocations succeed (the drape checks them)
 */
function drapedInstance() {
  const counting = createCountingGL();
  const gl = new Proxy(counting.gl as object, {
    get(target, prop) {
      if (prop === 'getError') return () => Reflect.get(target, 'NO_ERROR');
      return Reflect.get(target, prop);
    },
  }) as WebGL2RenderingContext;
  const map = createDrawingMapStub(gl);
  const store = createStore();
  const drawOptions = { store };
  checkDrawOptions(drawOptions);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(drawOptions, () => false),
    {
      deferDefaultMode: true,
    },
  );
  const draw = createDrawOnEngine(engine, drawOptions);
  engine.enterDefaultMode();
  Object.assign(map.map as object, {
    terrain: demTerrain(),
    queryTerrainElevation: ([lng, lat]: [number, number]) => 100 + 40 * lng + 25 * lat,
    getZoom: () => 13,
  });
  const instance = { draw, engine, store, map };
  instances.push(instance);
  return instance;
}

/** Has the drape not paint the frames while `off()` is true */
function drapeWhile(off: () => boolean): void {
  const planFrame = DrapePlanner.prototype.planFrame;
  vi.spyOn(DrapePlanner.prototype, 'planFrame').mockImplementation(function (
    this: DrapePlanner,
    ...args: Parameters<DrapePlanner['planFrame']>
  ) {
    return off() ? false : planFrame.apply(this, args);
  });
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance, input: () => CustomRenderMethodInput = renderInput): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render(input());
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

interface GroupCache {
  bytes: Uint16Array;
  chunks: Chunk[] | null;
  drawing: string | null;
  other: { chunks: Chunk[] | null; drawing: string | null } | null;
}

interface Renderer {
  state: { cacheOfGroup(group: RowGroup): GroupCache | undefined };
  rowsHost: { startJob(...args: unknown[]): RetainedChunkJob<RowsChunk> };
  motion: { motionOf(groupCache: unknown, chunk: Chunk): { sets: number } };
  stats: { rowsPacked: number };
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

/**
 * Expects the GPU to draw a position of a line (0 for its first, 1 for the last of a line of two)
 * where `draw.rendered` does. The drawing on the terrain reads no set: the rows of a set are
 * packed as drawn (`table-motion.ts`), so the GPU draws the position its chunk holds
 */
function expectOnGpu(
  instance: Instance,
  id: string,
  mirrors: WeakMap<RowsChunk, Float32Array>,
  when: string,
  position = 0,
) {
  const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.LineString | undefined;
  if (!geometry) throw new Error(`${id} is not drawn`);
  const [x, y] = geometry.coordinates[position];
  const { cache, chunk, row } = rowOf(instance, id);
  const gpu = chunk.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!gpu || !mirror) throw new Error(`${when}: ${id} is not drawn on the GPU`);
  expect(rendererOf(instance).motion.motionOf(cache, chunk).sets, 'the sets read').toBe(0);
  const at = gpu.data.coordFirst[row - chunk.range.from] + position;
  const drawn = [gpu.data.origin[0] + mirror[at * 2], gpu.data.origin[1] + mirror[at * 2 + 1]];
  expect(Math.abs(drawn[0] - x), `${when}: ${id} on the GPU, x of ${position}`).toBeLessThan(1e-6);
  expect(Math.abs(drawn[1] - y), `${when}: ${id} on the GPU, y of ${position}`).toBeLessThan(1e-6);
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

const SKETCH = `${DRAW_PROPERTY_PREFIX}move`;
const MOVE: TransformOperation = { kind: 'translate', from: [0, 0], to: [0.1, 0] };

/** Where the feature `i` starts: points and short lines in turn */
const startOf = (i: number): [number, number] => [-0.5 + 0.001 * i, i % 2 === 0 ? 0.3 : 0.5];

describe('a line of a set on the terrain, its group drawn on the frames of the drape too', () => {
  it('written longer than its run on the side drawn waits for it, whatever the side of the drape holds', () => {
    const mirrors = watchCoords();
    const instance = drapedInstance();
    const { draw, engine } = instance;
    let off = false;
    drapeWhile(() => off);
    const features = Array.from({ length: 600 }, (_, i) => {
      const [x, y] = startOf(i);
      if (i % 2 === 0) return { type: 'Point', geometry: { type: 'Point', coordinates: [x, y] } };
      const coordinates = [
        [x, y],
        [x + 0.0002, y],
      ];
      return { type: 'LineString', geometry: { type: 'LineString', coordinates } };
    });
    const ids = ((draw.features.createMany(features as never) ?? []) as Array<{ id: string }>).map(
      (f) => f.id,
    );
    // Both sides built: the frames of the drape, then the others, drawn now
    settle(instance);
    off = true;
    settle(instance);
    const operationId = instance.store.createOperationId();
    engine.sketches.put({
      id: SKETCH,
      edit: { kind: 'transform', target: ids, operation: MOVE },
      drag: { operationId, rows: null },
    });
    settle(instance);
    engine.sketches.markBeingWritten(SKETCH);
    settle(instance);
    const id = ids[21];
    const { cache, chunk, set } = rowOf(instance, id);
    expect(set, 'moved by a set').not.toBe(0);
    expect(cache.drawing, 'the side drawn').toBe('one-draw');
    expect(cache.other?.drawing, 'the side of the drape').toBe('draped');
    expect(cache.other?.chunks?.some((c) => c.batches !== null)).toBe(true);
    const renderer = rendererOf(instance);
    const builds = slowBuilds(instance, chunk);
    builds.open = false;
    const packed = renderer.stats.rowsPacked;
    // A part of the write: the line where the sketch draws it, longer than its run
    const [x, y] = composed(MOVE, startOf(21));
    instance.store.transact(
      () => {
        const coordinates = [
          [x, y],
          [x + 0.05, y],
        ];
        engine.context.store.updateFeature(id, { geometry: { type: 'LineString', coordinates } });
      },
      'remote',
      { operationId },
    );
    instance.map.render(renderInput());
    // Written into the chunk of the drape, not into the one drawn (built again with it)
    expect(renderer.stats.rowsPacked - packed, 'rows packed in place').toBe(1);
    expect(chunk.stale, 'the chunk drawn, to be built again').toBe(true);
    for (let frame = 0; frame < 3; frame++) {
      if (frame > 0) instance.map.render(renderInput());
      expectOnGpu(instance, id, mirrors, `frame ${frame}`);
      expect(rowOf(instance, id).set, `frame ${frame}: its set`).not.toBe(0);
    }
    builds.open = true;
    let landed = -1;
    for (let frame = 3; frame < 30 && landed < 0; frame++) {
      instance.map.render(renderInput());
      expectOnGpu(instance, id, mirrors, `frame ${frame}`);
      if (chunk.job === null && !chunk.stale) landed = frame;
      else expect(rowOf(instance, id).set, `frame ${frame}: its set`).not.toBe(0);
    }
    expect(landed, 'built').toBeGreaterThanOrEqual(0);
    expectOnGpu(instance, id, mirrors, 'the frame built', 1);
    expect(rowOf(instance, id).set, 'written without its set').toBe(0);
    expect(builds.starts, 'builds started').toBe(1);
  });
});
