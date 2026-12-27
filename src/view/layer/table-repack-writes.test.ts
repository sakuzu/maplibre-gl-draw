// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows written and told while a chunk of rows is re-packed (6.6, user decision 14)
 *
 * While the build of a chunk of rows runs over several frames, a drag writes or tells rows of it
 * in every frame: the parts of the write of an earlier sketch, and the rows a later sketch tells
 * on each of its moves. The build is not dropped for them: each row is written in place into the
 * batches drawn, its shape and its byte before the same upload, and the rows written after the
 * build started are written again into the batches built before they are drawn. So the build
 * finishes, and in every frame, the frame that swaps the chunk built in included, the GPU draws
 * each row where `draw.rendered` has it.
 *
 * The rows kept for the build are bounded: past the bound, the build starts again from the rows as
 * written, and the rows are still drawn where written. So it does when a row kept no longer fits
 * the place the build gave it.
 *
 * The builds are slowed down to one slice of rows per frame, so that a build of a chunk spans
 * several frames, as it does under a busy frame of 100,000 features.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { affineOf, applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import { ecefToWGS84, wgs84ToECEF } from '../../shared/math/rotation.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type { TransformOperation } from '../../store/types.js';
import { createCountedInstance, gridPoints, WORK_SCENES } from '../../test-utils.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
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

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

const move = (to: [number, number]): TransformOperation => ({
  kind: 'translate',
  from: [0, 0],
  to,
});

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
}

interface Renderer {
  state: {
    cacheOfGroup(group: RowGroup): { bytes: Uint16Array; chunks: Chunk[] | null } | undefined;
  };
  rowsHost: { startJob(...args: unknown[]): RetainedChunkJob<RowsChunk> };
  invalidate(chunk: Chunk, keepDrawing: boolean): void;
}

function rendererOf(instance: Instance): Renderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer as unknown as Renderer;
}

/** The moves a set moves its rows by, in the order they apply */
function movesOfSet(instance: Instance, set: number): TransformOperation[] {
  const { sketches } = instance.engine;
  const holder = sketches.motionSets.holderOf(set);
  const chain = sketches.stacks.chainOfSet(set, holder);
  if (chain) return [...chain.under, chain.operation];
  const edit = holder === null ? undefined : sketches.get(holder)?.edit;
  if (edit?.kind !== 'transform') throw new Error(`set ${set} is held by no move`);
  return [edit.operation];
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
 * Where the GPU draws the point of a feature: the position its chunk holds, moved by the moves of
 * the set its state names (null where no chunk built draws it)
 */
function drawnOnGpu(
  instance: Instance,
  id: string,
  mirrors: WeakMap<RowsChunk, Float32Array>,
): [number, number] | null {
  const { chunk, set, row } = rowOf(instance, id);
  const gpu = chunk.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!gpu || !mirror) return null;
  const first = gpu.data.coordFirst[row - chunk.range.from];
  const x = gpu.data.origin[0] + mirror[first * 2];
  const y = gpu.data.origin[1] + mirror[first * 2 + 1];
  return set === 0 ? [x, y] : composed(movesOfSet(instance, set), [x, y]);
}

/**
 * A position moved by a chain of operations as the shader composes it: one map of the coordinates
 * centred on the earth (`affineOf`), in float64
 */
function composed(
  operations: readonly TransformOperation[],
  [lng, lat]: number[],
): [number, number] {
  const at = wgs84ToECEF([lng, lat]);
  let p = [at.x, at.y, at.z];
  for (const operation of operations) {
    const map = affineOf(operation, false);
    if (!map) continue;
    const { L, t } = map;
    p = [0, 1, 2].map((i) => L[i * 3] * p[0] + L[i * 3 + 1] * p[1] + L[i * 3 + 2] * p[2] + t[i]);
  }
  const [x, y] = ecefToWGS84(p[0], p[1], p[2]);
  return [x, y];
}

/** A position moved by an operation as the document writes it */
function writtenBy(operation: TransformOperation, at: number[]): [number, number] {
  const input = {
    operationId: 1,
    featureCount: 1,
    coordinates: Float64Array.from(at),
    valuesPerPosition: 2,
    positionStarts: Int32Array.of(0, 1),
    rotationDegrees: null,
    bearingDegrees: null,
    size: null,
    isScaledUniformly: null,
  };
  const output = {
    coordinates: new Float64Array(2),
    rotationDegrees: null,
    bearingDegrees: null,
    size: null,
  };
  applyBuiltInTransform(operation, input as never, output as never);
  return [output.coordinates[0], output.coordinates[1]];
}

/** Where a point is drawn (`draw.rendered`) */
function rendered(instance: Instance, id: string): [number, number] {
  const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.Point | undefined;
  if (!geometry) throw new Error(`${id} is not drawn`);
  return geometry.coordinates as [number, number];
}

/** Expects the GPU to draw a point where `draw.rendered` does, within 1e-6 degrees */
function expectOnGpu(
  instance: Instance,
  id: string,
  mirrors: WeakMap<RowsChunk, Float32Array>,
  when: string,
) {
  const [x, y] = rendered(instance, id);
  const gpu = drawnOnGpu(instance, id, mirrors);
  if (!gpu) throw new Error(`${when}: ${id} is not drawn on the GPU`);
  expect(Math.abs(gpu[0] - x), `${when}: ${id} on the GPU, x`).toBeLessThan(1e-6);
  expect(Math.abs(gpu[1] - y), `${when}: ${id} on the GPU, y`).toBeLessThan(1e-6);
}

/** The sets held, by the IDs of their holders */
function holders(instance: Instance): (string | null)[] {
  const sets = instance.engine.sketches.motionSets;
  return Array.from({ length: MOTION_SETS }, (_, k) => sets.holderOf(k + 1));
}

/** Points created on a grid, and where each was created */
function points(count: number) {
  const mirrors = watchCoords();
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  const inputs = gridPoints(count);
  const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
    (f) => f.id,
  );
  settle(instance);
  const at = (id: string) => inputs[ids.indexOf(id)].geometry.coordinates as number[];
  return { instance, ids, mirrors, at };
}

/** Writes in one part, as the earlier sketch writes them, the move of some rows (no frame drawn) */
function writesOf(instance: Instance, at: (id: string) => number[], operationId: number) {
  const { store } = instance;
  const { context } = instance.engine;
  return (rows: readonly string[], operation: TransformOperation) => {
    store.transact(
      () => {
        for (const id of rows) {
          const coordinates = writtenBy(operation, at(id));
          context.store.updateFeature(id, { geometry: { type: 'Point', coordinates } });
        }
      },
      'remote',
      { operationId },
    );
  };
}

const DRAG = (n: number) => `${DRAW_PROPERTY_PREFIX}drag-${n}`;
const FIRST: [number, number] = [0.1, 0];
const SECOND: [number, number] = [0, 0.1];

/**
 * The scene of two sketches: 3,000 points, a small sketch of the first 10 being written that holds
 * no set (below the size of a set), and a sketch of an extension over the first 500 that holds one.
 * In each frame of the drag, the extension moves (telling the rows of the small sketch not written
 * yet) and, every third frame, a part of the write of the small sketch writes one of its rows
 */
function twoSketches() {
  const scene = points(3_000);
  const { instance, ids, at } = scene;
  const { sketches } = instance.engine;
  const operationId = instance.store.createOperationId();
  const small = ids.slice(0, 10);
  sketches.put({
    id: 'small',
    edit: { kind: 'transform', target: small, operation: move(FIRST) },
    drag: { operationId, rows: null },
  });
  sketches.markBeingWritten('small');
  settle(instance);
  const target = ids.slice(0, 500);
  sketches.put({ id: 'ext', edit: { kind: 'transform', target, operation: move([0, 0.01]) } });
  settle(instance);
  expect(
    holders(instance).filter((each) => each === 'ext'),
    'its set',
  ).toEqual(['ext']);
  const write = writesOf(instance, at, operationId);
  const frame = (k: number) => {
    sketches.put({
      id: 'ext',
      edit: { kind: 'transform', target, operation: move([0, 0.02 + 0.01 * k]) },
    });
    if (k % 3 === 0 && k / 3 < small.length) write([small[k / 3]], move(FIRST));
  };
  const watched = [...small, ids[100], ids[499], ids[500]];
  return { ...scene, frame, watched, first: small[0] };
}

/**
 * The scene of three sketches: 5,000 points, a drag of the first 1,000 being written, a second drag
 * of them composed over it being written, and a third drag of the first 500 over both (moved twice
 * before the scene). In each frame of the drag, the third drag moves (telling the rows under both
 * that the first has not written) and a part of the write of the first drag writes 5 of its rows
 */
function threeSketches() {
  const scene = points(5_000);
  const { instance, ids, at } = scene;
  const { sketches } = instance.engine;
  const moved = ids.slice(0, 1_000);
  const operations: number[] = [];
  for (const [n, to] of [
    [1, FIRST],
    [2, SECOND],
  ] as const) {
    const operationId = instance.store.createOperationId();
    operations.push(operationId);
    sketches.put({
      id: DRAG(n),
      edit: { kind: 'transform', target: moved, operation: move(to) },
      drag: { operationId, rows: null },
    });
    settle(instance);
    sketches.markBeingWritten(DRAG(n));
    settle(instance);
  }
  const target = ids.slice(0, 500);
  const drag = { operationId: instance.store.createOperationId(), rows: null };
  const put = (y: number) =>
    sketches.put({
      id: DRAG(3),
      edit: { kind: 'transform', target, operation: move([0, y]) },
      drag,
    });
  put(0.01);
  settle(instance);
  put(0.02);
  settle(instance);
  const write = writesOf(instance, at, operations[0]);
  const PART = 5;
  const frame = (k: number) => {
    put(0.03 + 0.01 * k);
    if (PART * k < moved.length) write(moved.slice(PART * k, PART * (k + 1)), move(FIRST));
  };
  const watched: string[] = [];
  for (let k = 0; k < 1_000; k += 7) watched.push(ids[k]);
  watched.push(ids[499], ids[500], ids[999], ids[1_000]);
  return { ...scene, frame, watched, first: ids[0] };
}

/**
 * The builds of the chunks of rows slowed down to one slice of rows per frame; counts the builds of
 * a chunk started and the slices it packed
 */
function slowBuilds(instance: Instance, chunk: Chunk) {
  const counts = { starts: 0, slices: 0 };
  const host = rendererOf(instance).rowsHost;
  const start = host.startJob;
  host.startJob = (...args: unknown[]) => {
    const job = start(...args);
    const counted = args[0] === chunk;
    if (counted) counts.starts++;
    return {
      step: (_deadline, now) => {
        if (counted) counts.slices++;
        return job.step(Number.NEGATIVE_INFINITY, now);
      },
      take: () => job.take(),
      dispose: () => job.dispose(),
    };
  };
  restores.push(() => {
    host.startJob = start;
  });
  return counts;
}

/** The frames of the drag over the re-pack */
const DRAG_FRAMES = 30;
/** The frames drawn after the drag at most, for the build to land */
const AFTER_FRAMES = 30;

/**
 * Re-packs the chunk of the first row of a scene, and draws the frames of its drag while the build
 * runs, then frames until it lands. `check` is called after each frame drawn, with whether the
 * build is still running
 *
 * @returns The frame the build landed in (counted from the first of the drag; -1 if it did not),
 *   the builds started and the slices packed
 */
function repackDuringDrag(
  scene: { instance: Instance; frame: (k: number) => void; first: string },
  check: (when: string) => void = () => {},
) {
  const { instance, frame, first } = scene;
  const { chunk } = rowOf(instance, first);
  const counts = slowBuilds(instance, chunk);
  rendererOf(instance).invalidate(chunk, true);
  let landed = -1;
  for (let k = 0; k < DRAG_FRAMES + AFTER_FRAMES; k++) {
    if (k < DRAG_FRAMES) frame(k);
    instance.map.render();
    const building = chunk.job !== null;
    check(`frame ${k}${building ? '' : ', landed'}`);
    if (!building && landed < 0) landed = k;
    if (landed >= 0 && k >= DRAG_FRAMES) break;
  }
  return { landed, ...counts, rows: chunk.range.to - chunk.range.from };
}

describe(`${WORK_SCENES.dragFrame}: a chunk of rows re-packed while a drag writes and tells its rows`, () => {
  for (const [name, scene] of [
    ['two sketches', twoSketches],
    ['three sketches', threeSketches],
  ] as const) {
    it(`finishes its build once, the work not thrown away (${name})`, () => {
      const result = repackDuringDrag(scene());
      const slices = Math.ceil(result.rows / 512);
      expect(result.landed, `the frame the build landed in, ${JSON.stringify(result)}`).toBe(
        slices - 1,
      );
      expect(result.starts - 1, 'the builds started again').toBe(0);
      expect(result.slices, 'the slices packed').toBe(slices);
    });
  }
});

describe('the rows written and told while their chunk is re-packed', () => {
  for (const [name, scene] of [
    ['two sketches', twoSketches],
    ['three sketches', threeSketches],
  ] as const) {
    it(`are drawn on the GPU where they are rendered in every frame, the swap included (${name})`, () => {
      const made = scene();
      const { instance, mirrors, watched } = made;
      let frames = 0;
      const result = repackDuringDrag(made, (when) => {
        frames++;
        for (const id of watched) expectOnGpu(instance, id, mirrors, when);
      });
      expect(result.landed, 'the build landed during the drag').toBeGreaterThanOrEqual(0);
      expect(result.landed, 'the build landed during the drag').toBeLessThan(DRAG_FRAMES);
      expect(frames).toBeGreaterThan(DRAG_FRAMES);
      settle(instance);
      for (const id of watched) expectOnGpu(instance, id, mirrors, 'settled');
    });
  }
});

describe('the rows written while their chunk is re-packed, past the rows kept', () => {
  /** The rows moved by the write (fewer than make their group due for its next version) */
  const MOVED = 50;

  /**
   * 3,000 points in one chunk being re-packed; once its build has started, one write gives the
   * first `count` of them another color and moves the first 50. The rows moved are drawn where
   * they are written in every frame
   *
   * @returns The builds of the chunk started
   */
  function writeWhileRepacked(count: number): number {
    const { instance, ids, mirrors, at } = points(3_000);
    const { chunk } = rowOf(instance, ids[0]);
    const counts = slowBuilds(instance, chunk);
    expect(rowOf(instance, ids[count - 1]).chunk, 'one chunk').toBe(chunk);
    rendererOf(instance).invalidate(chunk, true);
    instance.map.render();
    expect(chunk.job, 'being built').not.toBeNull();
    instance.store.transact(() => {
      ids.slice(0, count).forEach((id, k) => {
        const geometry = { type: 'Point', coordinates: writtenBy(move([0, 0.05]), at(id)) };
        instance.engine.context.store.updateFeature(id, {
          style: { fillColor: '#ff0000' },
          ...(k < MOVED && { geometry }),
        } as never);
      });
    }, 'remote');
    const watched = [...ids.slice(0, MOVED), ids[MOVED], ids[count]];
    let landed = false;
    for (let frame = 0; frame < 20 && !landed; frame++) {
      instance.map.render();
      landed = chunk.job === null;
      for (const id of watched) {
        expectOnGpu(instance, id, mirrors, `frame ${frame}${landed ? ', landed' : ''}`);
      }
    }
    expect(landed, 'the build landed').toBe(true);
    expect(rowOf(instance, ids[0]).chunk, 'the chunk built in').toBe(chunk);
    settle(instance);
    for (const id of watched) expectOnGpu(instance, id, mirrors, 'settled');
    return counts.starts;
  }

  it('keeps the build when the rows written are within the rows kept', () => {
    expect(writeWhileRepacked(1_000), 'the builds started').toBe(1);
  });

  it('starts the build again past the rows kept, and the rows are still drawn where written', () => {
    expect(writeWhileRepacked(1_200), 'the builds started').toBe(2);
  });
});

describe('a row written while its chunk is re-packed that no longer fits the place the build gave it', () => {
  it('starts the build again, and the row is drawn as written in every frame', () => {
    const mirrors = watchCoords();
    const instance = createCountedInstance();
    instances.push(instance);
    const line = (i: number, n: number) =>
      [
        [i * 0.001, 0],
        [i * 0.001, 0.005],
        [i * 0.001 + 0.0002, 0.007],
        [i * 0.001 + 0.0004, 0.009],
      ].slice(0, n);
    const inputs = Array.from({ length: 1_200 }, (_, i) => ({
      type: 'LineString',
      geometry: { type: 'LineString', coordinates: line(i, 4) },
    }));
    const ids = (
      (instance.draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>
    ).map((f) => f.id);
    settle(instance);
    const id = ids[0];
    const write = (n: number) =>
      instance.draw.features.update(id, {
        geometry: { type: 'LineString', coordinates: line(0, n) },
      } as never);
    // Written with 2 positions: it fits the place of 4 the batches drawn give it
    write(2);
    settle(instance);
    const { chunk, row } = rowOf(instance, id);
    expect(chunk.range.to - chunk.range.from, 'rows in the chunk').toBe(1_200);
    const counts = slowBuilds(instance, chunk);
    /** Expects the batches drawn to hold the positions of the row as written */
    const expectWritten = (n: number, when: string) => {
      const gpu = chunk.batches as RowsChunk;
      const mirror = mirrors.get(gpu) as Float32Array;
      const first = gpu.data.coordFirst[row - chunk.range.from];
      line(0, n).forEach(([x, y], k) => {
        const at = (first + k) * 2;
        expect(Math.abs(gpu.data.origin[0] + mirror[at] - x), `${when}: x ${k}`).toBeLessThan(1e-6);
        expect(Math.abs(gpu.data.origin[1] + mirror[at + 1] - y), `${when}: y ${k}`).toBeLessThan(
          1e-6,
        );
      });
    };
    // The build packs the row with 2 positions in its first slice; then it is written with 3,
    // which fit the batches drawn but not the place of 2 the build gave it
    rendererOf(instance).invalidate(chunk, true);
    instance.map.render();
    expect(chunk.job, 'being built').not.toBeNull();
    write(3);
    let landed = false;
    for (let frame = 0; frame < 20 && !landed; frame++) {
      instance.map.render();
      landed = chunk.job === null && !(chunk as { stale?: boolean }).stale;
      expectWritten(3, `frame ${frame}${landed ? ', landed' : ''}`);
      // The map draws no other frame unless it is asked for one
      if (!landed) {
        expect(instance.draw.hasPendingWork(), `frame ${frame}: asks for a frame`).toBe(true);
      }
    }
    expect(landed, 'the build landed').toBe(true);
    expect(counts.starts, 'the builds started').toBe(2);
    settle(instance);
    expectWritten(3, 'settled');
  });
});
