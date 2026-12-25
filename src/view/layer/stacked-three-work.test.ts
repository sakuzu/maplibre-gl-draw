// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows of a later sketch drawn as written when they are stacked on two earlier sketches being
 * written (6.2): no set moves a row under two earlier sketches that are not composed in order, so
 * a change of the operation of the later sketch tells those rows, and the GPU draws them where
 * `draw.rendered` does. The extra set of each overlap is taken, so that once the first earlier
 * sketch has written the rows, they are moved by a set again and no row is told. A later sketch
 * that names other rows (another target, fewer features left out) keeps the rows of its new
 * overlap drawn as written too.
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
import type { SketchInput, SketchTarget } from '../sketch/sketches.js';
import type { TableLayerRenderer } from './table-retained.js';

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
    cacheOfGroup(
      group: RowGroup,
    ): { bytes: Uint16Array; chunks: Chunk[] | null; retiring: Chunk[] | null } | undefined;
  };
  layers: Map<string, { generation: number }>;
  rowsHost: { startJob(...args: unknown[]): RetainedChunkJob<RowsChunk> };
  invalidate(chunk: Chunk, keepDrawing: boolean): void;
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

/**
 * Where the GPU draws the point of a feature: the position its chunk holds, moved by the moves of
 * the set its state names (null where no chunk built draws it)
 */
function drawnOnGpu(
  instance: Instance,
  id: string,
  mirrors: WeakMap<RowsChunk, Float32Array>,
): [number, number] | null {
  const renderer = instance.engine.customLayer.getTableRenderer() as TableLayerRenderer | null;
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  const place = base?.placeOf(base.refOfId(id) as number);
  if (!renderer || !place) return null;
  const cache = (renderer as unknown as Renderer).state.cacheOfGroup(place.group);
  if (!cache) return null;
  const set = (cache.bytes[place.row] & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
  // The chunks drawn: those of the cut before while the group draws it
  const chunk = (cache.retiring ?? cache.chunks)?.find(
    (each) => place.row >= each.range.from && place.row < each.range.to,
  );
  const gpu = chunk?.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!chunk || !gpu || !mirror) return null;
  const first = gpu.data.coordFirst[place.row - chunk.range.from];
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

/** The rows told per move of a sketch, over 5 moves of 0.01 in y from `base` */
function toldPerMove(
  instance: Instance,
  id: string,
  target: SketchTarget,
  base = 0.01,
  drag?: SketchInput['drag'],
) {
  const { sketches } = instance.engine;
  let told = 0;
  const stop = sketches.subscribe((targets) => {
    for (const each of targets) told += each.set.count();
  });
  for (let k = 1; k <= 5; k++) {
    sketches.put({
      id,
      edit: { kind: 'transform', target, operation: move([0, base + 0.01 * k]) },
      ...(drag && { drag }),
    });
    settle(instance);
  }
  stop();
  return told / 5;
}

/** The sets held, by the IDs of their holders */
function holders(instance: Instance): (string | null)[] {
  const sets = instance.engine.sketches.motionSets;
  return Array.from({ length: MOTION_SETS }, (_, k) => sets.holderOf(k + 1));
}

/** The points of 3,000 created on a grid, and where each was created */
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

/**
 * Expects a point drawn at a place (the moves added in degrees: within 0.0005), and the GPU to
 * draw it where `draw.rendered` does: the position its chunk holds moved by the chain of its set as
 * the shader composes it, within 1e-6 degrees (a row left behind is a step of 0.01 away)
 */
function expectDrawnAt(
  instance: Instance,
  id: string,
  mirrors: WeakMap<RowsChunk, Float32Array>,
  want: number[],
) {
  const [x, y] = rendered(instance, id);
  expect(x, 'rendered x').toBeCloseTo(want[0], 3);
  expect(y, 'rendered y').toBeCloseTo(want[1], 3);
  expectOnGpu(instance, id, mirrors);
}

/** Expects the GPU to draw a point where `draw.rendered` does, within 1e-6 degrees */
function expectOnGpu(instance: Instance, id: string, mirrors: WeakMap<RowsChunk, Float32Array>) {
  const [x, y] = rendered(instance, id);
  const gpu = drawnOnGpu(instance, id, mirrors);
  if (!gpu) throw new Error(`${id} is not drawn on the GPU`);
  expect(Math.abs(gpu[0] - x), `${id} on the GPU, x`).toBeLessThan(1e-6);
  expect(Math.abs(gpu[1] - y), `${id} on the GPU, y`).toBeLessThan(1e-6);
}

const DRAG = (n: number) => `${DRAW_PROPERTY_PREFIX}drag-${n}`;
const FIRST: [number, number] = [0.1, 0];
const SECOND: [number, number] = [0, 0.1];

/**
 * 5,000 points, a drag of the first 1,000 being written, and a second drag of them composed over
 * it being written; `writeFirst` writes the move of the first drag, as its operation
 */
function twoDragsWritten() {
  const scene = points(5_000);
  const { instance, ids, at } = scene;
  const { sketches, context } = instance.engine;
  const { store } = instance;
  const moved = ids.slice(0, 1_000);
  const operations: number[] = [];
  for (const [n, to] of [
    [1, FIRST],
    [2, SECOND],
  ] as const) {
    const operationId = store.createOperationId();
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
  /** Writes the move of the first drag of some of its rows, in one part, and draws no frame */
  const writeFirstNow = (rows: readonly string[]) => {
    store.transact(
      () => {
        for (const id of rows) {
          const coordinates = writtenBy(move(FIRST), at(id));
          context.store.updateFeature(id, { geometry: { type: 'Point', coordinates } });
        }
      },
      'remote',
      { operationId: operations[0] },
    );
  };
  /** Writes the move of the first drag of some of its rows (all by default), in one part */
  const writeFirst = (rows: readonly string[] = moved) => {
    writeFirstNow(rows);
    settle(instance);
  };
  return { ...scene, writeFirst, writeFirstNow };
}

/**
 * 3,000 points, a small sketch of the first 10 being written that holds no set (below the size of
 * a set), and a sketch of an extension over the first 500 that holds one; `writeSmallNow` writes
 * the move of the small sketch of some of its rows, in one part, and draws no frame
 */
function smallUnderExt() {
  const scene = points(3_000);
  const { instance, ids, at } = scene;
  const { sketches, context } = instance.engine;
  const { store } = instance;
  const operationId = store.createOperationId();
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
  const writeSmallNow = (rows: readonly string[]) => {
    store.transact(
      () => {
        for (const id of rows) {
          const coordinates = writtenBy(move(FIRST), at(id));
          context.store.updateFeature(id, { geometry: { type: 'Point', coordinates } });
        }
      },
      'remote',
      { operationId },
    );
  };
  return { ...scene, small, target, writeSmallNow };
}

/** The builds of the chunks of rows finish only while the gate is open */
function gateBuilds(instance: Instance): { open: boolean } {
  const gate = { open: true };
  const host = rendererOf(instance).rowsHost;
  const start = host.startJob;
  host.startJob = (...args: unknown[]) => {
    const job = start(...args);
    return {
      step: (deadline, now) => gate.open && job.step(deadline, now),
      take: () => job.take(),
      dispose: () => job.dispose(),
    };
  };
  restores.push(() => {
    host.startJob = start;
  });
  return gate;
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
  return { cache, chunk, set };
}

/**
 * The chunk of the rows of a part is re-packed, its old batches drawn until the build lands (6.6),
 * and the part arrives meanwhile. Each row written is written into the batches drawn with the set
 * that moves it now, before the same upload, and again into the batches built (user decision 14):
 * in each frame, while the later sketch moves (`moveLater`, one move a frame), and in the frame the
 * build lands, the GPU draws each row where `draw.rendered` does (moved once, never left behind)
 */
function expectWrittenWhileRepacked(
  instance: Instance,
  mirrors: WeakMap<RowsChunk, Float32Array>,
  part: readonly string[],
  writeNow: (rows: readonly string[]) => void,
  moveLater: (k: number) => void,
): number[] {
  for (const id of part) {
    expect(rowOf(instance, id).set, `${id} told`).toBe(0);
    expectOnGpu(instance, id, mirrors);
  }
  const gate = gateBuilds(instance);
  gate.open = false;
  const { chunk } = rowOf(instance, part[0]);
  for (const id of part) expect(rowOf(instance, id).chunk, `${id} in one chunk`).toBe(chunk);
  rendererOf(instance).invalidate(chunk, true);
  instance.map.render();
  expect(chunk.job, 'being built').not.toBeNull();
  writeNow(part);
  let k = 0;
  for (let frame = 0; frame < 3; frame++) {
    instance.map.render();
    expect(chunk.job, 'still being built').not.toBeNull();
    for (const id of part) expect(rowOf(instance, id).set, `${id} written`).not.toBe(0);
    for (const id of part) expectOnGpu(instance, id, mirrors);
    moveLater(k++);
    instance.map.render();
    for (const id of part) expectOnGpu(instance, id, mirrors);
  }
  gate.open = true;
  let landed = false;
  for (let frame = 0; frame < 20 && !landed; frame++) {
    moveLater(k++);
    instance.map.render();
    landed = !rowOf(instance, part[0]).cache.chunks?.some((c) => c.job);
    // In every frame, the one that swaps the chunk built in included (6.6)
    for (const id of part) expectOnGpu(instance, id, mirrors);
  }
  expect(landed, 'the build landed').toBe(true);
  settle(instance);
  for (const id of part) expectOnGpu(instance, id, mirrors);
  return part.map((id) => rowOf(instance, id).set);
}

/**
 * The group of the rows of a part is cut again, the chunks of its cut before drawn until the new
 * ones are built (6.6), and the part arrives meanwhile. Each row written waits with no set, drawn
 * where it was told before (moved once, never by the set as well), in each frame until the new cut
 * is drawn; in the frame it is, and after, where `draw.rendered` does, moved by the set
 */
function expectWaitThenSet(
  instance: Instance,
  mirrors: WeakMap<RowsChunk, Float32Array>,
  part: readonly string[],
  writeNow: (rows: readonly string[]) => void,
): number[] {
  const told = new Map<string, [number, number]>();
  for (const id of part) {
    expect(rowOf(instance, id).set, `${id} told`).toBe(0);
    expectOnGpu(instance, id, mirrors);
    told.set(id, drawnOnGpu(instance, id, mirrors) as [number, number]);
  }
  const gate = gateBuilds(instance);
  gate.open = false;
  const renderer = rendererOf(instance);
  // The rows of the layer classified again: the group is cut again, and draws the cut before
  for (const layer of renderer.layers.values()) layer.generation++;
  instance.map.render();
  const { cache } = rowOf(instance, part[0]);
  expect(cache.retiring, 'the cut before').not.toBeNull();
  writeNow(part);
  const expectTold = (when: string) => {
    for (const id of part) {
      const gpu = drawnOnGpu(instance, id, mirrors);
      const want = told.get(id) as [number, number];
      if (!gpu) throw new Error(`${when}: ${id} is not drawn on the GPU`);
      expect(Math.abs(gpu[0] - want[0]), `${when}: ${id} on the GPU, x`).toBeLessThan(1e-6);
      expect(Math.abs(gpu[1] - want[1]), `${when}: ${id} on the GPU, y`).toBeLessThan(1e-6);
    }
  };
  for (let frame = 0; frame < 3; frame++) {
    instance.map.render();
    expect(cache.retiring, 'the cut before still drawn').not.toBeNull();
    for (const id of part) expect(rowOf(instance, id).set, `${id} waiting`).toBe(0);
    expectTold(`waiting, frame ${frame}`);
  }
  gate.open = true;
  let landed = false;
  for (let frame = 0; frame < 20 && !landed; frame++) {
    instance.map.render();
    landed = cache.retiring === null;
    if (!landed) expectTold(`building, frame ${frame}`);
  }
  expect(landed, 'the new cut drawn').toBe(true);
  // In the frame that draws the new cut, its rows written with their sets (6.6)
  for (const id of part) expectOnGpu(instance, id, mirrors);
  settle(instance);
  for (const id of part) expectOnGpu(instance, id, mirrors);
  return part.map((id) => rowOf(instance, id).set);
}

describe(`${WORK_SCENES.dragFrame}: a later sketch stacked on two earlier sketches being written`, () => {
  it('tells the rows of a third drag over both on each move, and none once the first wrote them', () => {
    const { instance, ids, mirrors, at, writeFirst } = twoDragsWritten();
    const { sketches } = instance.engine;
    // Half of the features grabbed and moved again while both writes arrive
    const target = ids.slice(500, 1_000);
    const drag = { operationId: instance.store.createOperationId(), rows: null };
    sketches.put({
      id: DRAG(3),
      edit: { kind: 'transform', target, operation: move([0, 0.01]) },
      drag,
    });
    settle(instance);
    const id = ids[600];
    const want = (y: number) => [at(id)[0] + FIRST[0], at(id)[1] + SECOND[1] + y];

    expect(toldPerMove(instance, DRAG(3), target, 0.01, drag), 'under both').toBe(500);
    expectDrawnAt(instance, id, mirrors, want(0.06));
    writeFirst();
    expect(toldPerMove(instance, DRAG(3), target, 0.06, drag), 'once the first wrote').toBe(0);
    expectDrawnAt(instance, id, mirrors, want(0.11));
    sketches.remove(DRAG(1));
    settle(instance);
    expect(toldPerMove(instance, DRAG(3), target, 0.11, drag), 'the first gone').toBe(0);
    expectDrawnAt(instance, id, mirrors, want(0.16));
  });

  it('draws on the GPU where they are rendered the rows of a third drag the first writes in two parts', () => {
    const { instance, ids, mirrors, writeFirst } = twoDragsWritten();
    const { sketches } = instance.engine;
    const target = ids.slice(500, 1_000);
    const drag = { operationId: instance.store.createOperationId(), rows: null };
    sketches.put({
      id: DRAG(3),
      edit: { kind: 'transform', target, operation: move([0, 0.01]) },
      drag,
    });
    settle(instance);
    const sample = [500, 600, 749, 750, 900, 995].map((k) => ids[k]);
    const expectAll = () => {
      for (const id of sample) expectOnGpu(instance, id, mirrors);
    };
    expect(toldPerMove(instance, DRAG(3), target, 0.01, drag), 'under both').toBe(500);
    expectAll();
    // The write of the first drag in two parts, split inside the overlap
    writeFirst(ids.slice(0, 750));
    expectAll();
    expect(toldPerMove(instance, DRAG(3), target, 0.06, drag), 'half written').toBe(250);
    expectAll();
    writeFirst(ids.slice(750, 1_000));
    expectAll();
    expect(toldPerMove(instance, DRAG(3), target, 0.11, drag), 'all written').toBe(0);
    expectAll();
  });

  it('draws on the GPU where they are rendered the rows of a sketch with a set an earlier one without a set writes in two parts', () => {
    const { instance, ids, mirrors, small, target, writeSmallNow } = smallUnderExt();
    const write = (rows: readonly string[]) => {
      writeSmallNow(rows);
      settle(instance);
    };
    const expectAll = () => {
      for (const id of [...small, ids[100]]) expectOnGpu(instance, id, mirrors);
    };
    expect(toldPerMove(instance, 'ext', target, 0.01), 'none written').toBe(10);
    expectAll();
    write(small.slice(0, 5));
    expectAll();
    expect(toldPerMove(instance, 'ext', target, 0.06), 'half written').toBe(5);
    expectAll();
    write(small.slice(5));
    expectAll();
    expect(toldPerMove(instance, 'ext', target, 0.11), 'all written').toBe(0);
    expectAll();
  });

  it('draws where they are rendered the rows of a sketch with a set that a part of an earlier one hands to it while their chunk is re-packed', () => {
    const { instance, ids, mirrors, small, target, writeSmallNow } = smallUnderExt();
    const { sketches } = instance.engine;
    const putExt = (y: number) =>
      sketches.put({ id: 'ext', edit: { kind: 'transform', target, operation: move([0, y]) } });
    const sets = expectWrittenWhileRepacked(
      instance,
      mirrors,
      small.slice(0, 5),
      writeSmallNow,
      (k) => putExt(0.02 + 0.01 * k),
    );
    const set = holders(instance).indexOf('ext') + 1;
    expect(sets, 'the set of the extension').toEqual([set, set, set, set, set]);
    putExt(0.5);
    settle(instance);
    for (const id of [...small, ids[100]]) expectOnGpu(instance, id, mirrors);
  });

  it('draws where they are rendered the rows of a third drag that a part of the first hands to a set while their chunk is re-packed', () => {
    const { instance, ids, mirrors, writeFirstNow } = twoDragsWritten();
    const { sketches } = instance.engine;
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
    const sets = expectWrittenWhileRepacked(
      instance,
      mirrors,
      ids.slice(0, 5),
      writeFirstNow,
      (k) => put(0.03 + 0.01 * k),
    );
    // Moved by the second drag, then the third: a set with both, the first written
    for (const set of sets) expect(movesOfSet(instance, set), `set ${set}`).toHaveLength(2);
    put(0.5);
    settle(instance);
    for (const id of ids.slice(0, 10)) expectOnGpu(instance, id, mirrors);
  });

  it('draws where they were told the rows of a sketch with a set that a part of an earlier one hands to it while their group is cut again', () => {
    const { instance, ids, mirrors, small, target, writeSmallNow } = smallUnderExt();
    const { sketches } = instance.engine;
    const sets = expectWaitThenSet(instance, mirrors, small.slice(0, 5), writeSmallNow);
    const set = holders(instance).indexOf('ext') + 1;
    expect(sets, 'the set of the extension').toEqual([set, set, set, set, set]);
    sketches.put({ id: 'ext', edit: { kind: 'transform', target, operation: move([0, 0.02]) } });
    settle(instance);
    for (const id of [...small, ids[100]]) expectOnGpu(instance, id, mirrors);
  });

  it('draws where they were told the rows of a third drag that a part of the first hands to a set while their group is cut again', () => {
    const { instance, ids, mirrors, writeFirstNow } = twoDragsWritten();
    const { sketches } = instance.engine;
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
    const sets = expectWaitThenSet(instance, mirrors, ids.slice(0, 5), writeFirstNow);
    // Moved by the second drag, then the third: a set with both, the first written
    for (const set of sets) expect(movesOfSet(instance, set), `set ${set}`).toHaveLength(2);
    put(0.03);
    settle(instance);
    for (const id of ids.slice(0, 10)) expectOnGpu(instance, id, mirrors);
  });

  it('tells the rows of an extension sketch over both on each move, and none once the first wrote them', () => {
    const { instance, ids, mirrors, at, writeFirst } = twoDragsWritten();
    const { sketches } = instance.engine;
    const STACKED = 100;
    const target = [...ids.slice(0, STACKED), ...ids.slice(2_000, 2_100)];
    sketches.put({ id: 'ext', edit: { kind: 'transform', target, operation: move([0, 0.01]) } });
    settle(instance);
    const want = (id: string, y: number) => [at(id)[0] + FIRST[0], at(id)[1] + SECOND[1] + y];

    expect(toldPerMove(instance, 'ext', target), 'under both').toBe(STACKED);
    for (const id of [ids[0], ids[STACKED - 1]])
      expectDrawnAt(instance, id, mirrors, want(id, 0.06));
    const other = ids[2_050];
    expectDrawnAt(instance, other, mirrors, [at(other)[0], at(other)[1] + 0.06]);
    writeFirst();
    expect(toldPerMove(instance, 'ext', target, 0.06), 'once the first wrote').toBe(0);
    for (const id of [ids[0], ids[STACKED - 1]])
      expectDrawnAt(instance, id, mirrors, want(id, 0.11));
  });

  it('tells the rows of the overlap a later sketch given another target took', () => {
    const { instance, ids, mirrors, at } = points(3_000);
    const { sketches } = instance.engine;
    // A small sketch of an extension being written: below the size of a set, it holds none
    sketches.put({
      id: 'small',
      edit: { kind: 'transform', target: ids.slice(0, 10), operation: move(FIRST) },
    });
    sketches.markBeingWritten('small');
    settle(instance);
    const first = [...ids.slice(0, 5), ...ids.slice(100)];
    sketches.put({
      id: 'ext',
      edit: { kind: 'transform', target: first, operation: move([0, 0]) },
    });
    settle(instance);
    expect(
      holders(instance).filter((each) => each === 'ext'),
      'its set',
    ).toEqual(['ext']);
    expect(toldPerMove(instance, 'ext', first), 'the rows told per move').toBe(5);

    // The later sketch now names the other 5 rows of the earlier one
    const then = [...ids.slice(0, 10), ...ids.slice(100)];
    sketches.put({ id: 'ext', edit: { kind: 'transform', target: then, operation: move([0, 0]) } });
    settle(instance);
    expect(toldPerMove(instance, 'ext', then), 'the rows told per move, another target').toBe(10);
    const id = ids[7];
    expectDrawnAt(instance, id, mirrors, [at(id)[0] + FIRST[0], at(id)[1] + 0.06]);
  });

  it('tells the rows of the overlap a later sketch leaving fewer features out took', () => {
    const { instance, ids, mirrors, at } = points(3_000);
    const { sketches } = instance.engine;
    const layerId = instance.draw.layers.list()[0].id;
    sketches.put({
      id: 'small',
      edit: { kind: 'transform', target: ids.slice(0, 10), operation: move(FIRST) },
    });
    sketches.markBeingWritten('small');
    settle(instance);
    const leaving = (exceptIds: string[]): SketchTarget => ({ layerIds: [layerId], exceptIds });
    sketches.put({
      id: 'ext',
      edit: { kind: 'transform', target: leaving(ids.slice(0, 5)), operation: move([0, 0.01]) },
    });
    settle(instance);
    expect(toldPerMove(instance, 'ext', leaving(ids.slice(0, 5))), 'five left out').toBe(5);

    // The same layer, none left out: the 5 rows left out come back over the earlier sketch
    sketches.put({
      id: 'ext',
      edit: { kind: 'transform', target: leaving([]), operation: move([0, 0.01]) },
    });
    settle(instance);
    expect(toldPerMove(instance, 'ext', leaving([])), 'none left out').toBe(10);
    const id = ids[2];
    expectDrawnAt(instance, id, mirrors, [at(id)[0] + FIRST[0], at(id)[1] + 0.06]);
  });
});
