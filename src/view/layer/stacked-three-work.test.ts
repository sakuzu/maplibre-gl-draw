// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows of a later sketch drawn as written when they are stacked on two earlier sketches being
 * written (6.2): no set moves a row under two earlier sketches that are not composed in order, so
 * a change of the operation of the later sketch tells those rows, and the GPU draws them where
 * `draw.rendered` does. No extra set is taken for an overlap none of whose rows is stacked under
 * that earlier sketch alone. A later sketch given another target keeps the rows of its new overlap
 * drawn as written too.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type { TransformOperation } from '../../store/types.js';
import { createCountedInstance, gridPoints, WORK_SCENES } from '../../test-utils.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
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

interface Renderer {
  state: {
    cacheOfGroup(group: RowGroup):
      | {
          bytes: Uint16Array;
          chunks: Array<{
            range: { from: number; to: number };
            batches: RowsChunk | null;
          }> | null;
        }
      | undefined;
  };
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
  const chunk = cache.chunks?.find(
    (each) => place.row >= each.range.from && place.row < each.range.to,
  );
  const gpu = chunk?.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!chunk || !gpu || !mirror) return null;
  const first = gpu.data.coordFirst[place.row - chunk.range.from];
  let x = gpu.data.origin[0] + mirror[first * 2];
  let y = gpu.data.origin[1] + mirror[first * 2 + 1];
  if (set === 0) return [x, y];
  for (const operation of movesOfSet(instance, set)) {
    if (operation.kind !== 'translate') throw new Error(`set ${set} does not translate`);
    x += operation.to[0] - operation.from[0];
    y += operation.to[1] - operation.from[1];
  }
  return [x, y];
}

/** Where a point is drawn (`draw.rendered`) */
function rendered(instance: Instance, id: string): [number, number] {
  const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.Point | undefined;
  if (!geometry) throw new Error(`${id} is not drawn`);
  return geometry.coordinates as [number, number];
}

/** The rows told per move of a sketch, over 5 moves of 0.01 in y from `base` */
function toldPerMove(instance: Instance, id: string, target: readonly string[], base = 0.01) {
  const { sketches } = instance.engine;
  let told = 0;
  const stop = sketches.subscribe((targets) => {
    for (const each of targets) told += each.set.count();
  });
  for (let k = 1; k <= 5; k++) {
    sketches.put({
      id,
      edit: { kind: 'transform', target, operation: move([0, base + 0.01 * k]) },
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

const DRAG = (n: number) => `${DRAW_PROPERTY_PREFIX}drag-${n}`;
const FIRST: [number, number] = [0.1, 0];
const SECOND: [number, number] = [0, 0.1];

/** 5,000 points, a drag of the first 1,000 being written, and a second drag of them composed over */
function twoDragsWritten() {
  const mirrors = watchCoords();
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  const inputs = gridPoints(5_000);
  const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
    (f) => f.id,
  );
  settle(instance);
  const { sketches } = instance.engine;
  const moved = ids.slice(0, 1_000);
  for (const [n, to] of [
    [1, FIRST],
    [2, SECOND],
  ] as const) {
    sketches.put({ id: DRAG(n), edit: { kind: 'transform', target: moved, operation: move(to) } });
    settle(instance);
    sketches.markBeingWritten(DRAG(n));
    settle(instance);
  }
  const at = (id: string) => inputs[ids.indexOf(id)].geometry.coordinates as number[];
  return { instance, ids, mirrors, at };
}

describe(`${WORK_SCENES.dragFrame}: a later sketch stacked on two earlier sketches being written`, () => {
  it('tells the row a third drag moves on each move, and the GPU draws it where it is rendered', () => {
    const { instance, ids, mirrors, at } = twoDragsWritten();
    const { sketches } = instance.engine;
    // One feature grabbed and moved again while both writes arrive
    const target = [ids[0]];
    sketches.put({
      id: DRAG(3),
      edit: { kind: 'transform', target, operation: move([0, 0.01]) },
    });
    settle(instance);
    expect(holders(instance), 'no extra set that no row names').toEqual([
      DRAG(1),
      DRAG(2),
      DRAG(3),
      null,
      null,
      null,
      null,
    ]);

    expect(toldPerMove(instance, DRAG(3), target), 'the rows told per move').toBe(1);
    const want = [at(ids[0])[0] + FIRST[0], at(ids[0])[1] + SECOND[1] + 0.06];
    const [x, y] = rendered(instance, ids[0]);
    expect(x).toBeCloseTo(want[0], 4);
    expect(y).toBeCloseTo(want[1], 4);
    const gpu = drawnOnGpu(instance, ids[0], mirrors);
    expect(gpu?.[0]).toBeCloseTo(want[0], 4);
    expect(gpu?.[1]).toBeCloseTo(want[1], 4);
  });

  it('tells the rows stacked of an extension sketch on each move, and none of its others', () => {
    const { instance, ids, mirrors, at } = twoDragsWritten();
    const { sketches } = instance.engine;
    const STACKED = 100;
    const target = [...ids.slice(0, STACKED), ...ids.slice(2_000, 2_100)];
    sketches.put({ id: 'ext', edit: { kind: 'transform', target, operation: move([0, 0.01]) } });
    settle(instance);
    expect(
      holders(instance).filter((each) => each === 'ext'),
      'no extra set',
    ).toEqual(['ext']);

    expect(toldPerMove(instance, 'ext', target), 'the rows told per move').toBe(STACKED);
    for (const id of [ids[0], ids[STACKED - 1]]) {
      const want = [at(id)[0] + FIRST[0], at(id)[1] + SECOND[1] + 0.06];
      const gpu = drawnOnGpu(instance, id, mirrors);
      expect(rendered(instance, id)[1]).toBeCloseTo(want[1], 4);
      expect(gpu?.[0]).toBeCloseTo(want[0], 4);
      expect(gpu?.[1]).toBeCloseTo(want[1], 4);
    }
    const other = ids[2_050];
    const gpu = drawnOnGpu(instance, other, mirrors);
    expect(gpu?.[1]).toBeCloseTo(at(other)[1] + 0.06, 4);
  });

  it('tells the rows of the overlap a later sketch given another target took', () => {
    const mirrors = watchCoords();
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw } = instance;
    const inputs = gridPoints(3_000);
    const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
      (f) => f.id,
    );
    settle(instance);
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
    const want = [at(inputs, ids, id)[0] + FIRST[0], at(inputs, ids, id)[1] + 0.06];
    expect(rendered(instance, id)[1]).toBeCloseTo(want[1], 4);
    const gpu = drawnOnGpu(instance, id, mirrors);
    expect(gpu?.[0]).toBeCloseTo(want[0], 4);
    expect(gpu?.[1]).toBeCloseTo(want[1], 4);
  });
});

/** Where a point was created */
function at(inputs: ReturnType<typeof gridPoints>, ids: readonly string[], id: string): number[] {
  return inputs[ids.indexOf(id)].geometry.coordinates as number[];
}
