// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The moves stacked on rows (`sketch/stacked-moves.ts`): a sketch that moves rows, added while an
 * earlier one is being written and has not written them yet, moves them from where the earlier
 * one draws them. A drag of a layer selected started again while the write of the first arrives
 * (5.4) holds set 2, and the set of the first moves the rows not written yet by both moves: no row
 * jumps when the second drag starts nor when the write of the first arrives, and the GPU, the
 * features drawn (`draw.rendered`), the hits and the whole box agree. A feature of a layer moved
 * and let go of, grabbed and moved, takes a set of its own for its row, which no exception draws.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type { TransformOperation } from '../../store/types.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
} from '../../test-utils.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { TableLayerRenderer } from './table-retained.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];
const restores: Array<() => void> = [];

/** The time the rows of a part take (ms per row written, on the clock of the test) */
const ROW_TIME = 1;
let clock = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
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

/** The set the drawing wrote into the state of the row of a feature, and its place */
function placeOf(instance: Instance, id: string) {
  const renderer = instance.engine.customLayer.getTableRenderer() as TableLayerRenderer | null;
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  const place = base?.placeOf(base.refOfId(id) as number);
  if (!renderer || !place) return null;
  const cache = (renderer as unknown as Renderer).state.cacheOfGroup(place.group);
  if (!cache) return null;
  const set = (cache.bytes[place.row] & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
  return { place, cache, set };
}

/**
 * Where the GPU draws the point of a feature: the position its chunk holds, moved by the moves of
 * the set it names (null where no chunk built draws it)
 */
function drawnOnGpu(
  instance: Instance,
  id: string,
  mirrors: WeakMap<RowsChunk, Float32Array>,
): [number, number] | null {
  const found = placeOf(instance, id);
  if (!found) return null;
  const { place, cache, set } = found;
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

/** Whether the hits find a feature in a small box about a place */
function hitAt(instance: Instance, id: string, [x, y]: [number, number]): boolean {
  const r = 1e-4;
  const box = { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r };
  return instance.engine.context.drawnIndex.findInBounds(box).includes(id);
}

/** The whole box of the selection, `[west, south, east, north]` */
function wholeBox(instance: Instance): number[] | null {
  const bbox = instance.engine.customLayer.getManySelection()?.bbox;
  if (!bbox) return null;
  const xs = [bbox.topLeft[0], bbox.topRight[0], bbox.bottomRight[0], bbox.bottomLeft[0]];
  const ys = [bbox.topLeft[1], bbox.topRight[1], bbox.bottomRight[1], bbox.bottomLeft[1]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The box of the points as they are drawn */
function renderedBox(instance: Instance, ids: readonly string[]): number[] {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const id of ids) {
    const [x, y] = rendered(instance, id);
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/** The features of the layer (more than are framed one by one) */
const SIZE = 5_000;
const D1: [number, number] = [0.1, 0];
const D2: [number, number] = [0, 0.1];

describe('a drag of a layer selected started again while the write of the one before arrives (5.4)', () => {
  it('holds set 2; no row jumps at the press nor when the write arrives; the GPU, the features drawn, the hits and the whole box agree', {
    timeout: testTimeout(120_000),
  }, async () => {
    const mirrors = watchCoords();
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const inputs = gridPoints(SIZE);
    const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
      (f) => f.id,
    );
    const start = new Map(ids.map((id, i) => [id, inputs[i].geometry.coordinates]));
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    draw.options.update({ snapping: { enabled: false } });
    settle(instance);
    const document = engine.context.store;
    const update = document.updateFeature.bind(document);
    vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
      clock += ROW_TIME;
      return update(...args);
    });
    // The first drag, let go of: its write begins
    const at = start.get(ids[5]) as [number, number];
    const first = createSyntheticDrag(engine);
    first.start(at);
    first.move([at[0] + D1[0], at[1] + D1[1]]);
    settle(instance);
    let done = false;
    first.end([at[0] + D1[0], at[1] + D1[1]]);
    void draw.waitForWrites().then(() => {
      done = true;
    });
    for (let part = 0; part < 3; part++) {
      await vi.advanceTimersByTimeAsync(1);
      instance.map.render();
    }
    expect(done).toBe(false);
    const holder = engine.sketches.motionSets.holderOf(1);
    const isWritten = (id: string): boolean => {
      const geometry = draw.features.get(id)?.geometry as GeoJSON.Point | undefined;
      const x = geometry?.coordinates[0];
      return x !== (start.get(id) as [number, number])[0];
    };
    const writtenBefore = ids.filter(isWritten);
    expect(writtenBefore.length).toBeGreaterThan(0);
    expect(writtenBefore.length).toBeLessThan(SIZE);
    // A row written before the second drag, and rows not written yet (the last ones are written
    // while the second drag moves, or not at all)
    const unwritten = ids.filter((id) => !isWritten(id));
    const sample = [writtenBefore[0], unwritten[0], unwritten[Math.floor(unwritten.length / 2)]];
    sample.push(ids[ids.length - 1]);
    // The second drag, from inside the box moved
    const second = createSyntheticDrag(engine);
    const grab: [number, number] = [at[0] + D1[0], at[1] + D1[1]];
    second.start(grab);
    const expectAt = (id: string, by: [number, number], when: string): void => {
      const [x, y] = start.get(id) as [number, number];
      const want: [number, number] = [x + D1[0] + by[0], y + D1[1] + by[1]];
      const drawn = rendered(instance, id);
      expect(drawn[0], `the longitude of ${id} drawn ${when}`).toBeCloseTo(want[0], 4);
      expect(drawn[1], `the latitude of ${id} drawn ${when}`).toBeCloseTo(want[1], 4);
      const gpu = drawnOnGpu(instance, id, mirrors);
      if (gpu) {
        expect(gpu[0], `the longitude of ${id} on the GPU ${when}`).toBeCloseTo(want[0], 4);
        expect(gpu[1], `the latitude of ${id} on the GPU ${when}`).toBeCloseTo(want[1], 4);
      }
    };
    // At the press: no row jumps back to where the document held it
    instance.map.render();
    for (const id of sample) expectAt(id, [0, 0], 'at the press');
    let arrived = 0;
    for (let step = 1; step <= 6; step++) {
      const by: [number, number] = [(D2[0] * step) / 6, (D2[1] * step) / 6];
      second.move([grab[0] + by[0], grab[1] + by[1]]);
      instance.map.render();
      if (step === 1) {
        const id2 = engine.sketches.motionSets.holderOf(2);
        expect(id2).not.toBeNull();
        expect(id2).not.toBe(holder);
        expect(id2?.startsWith(DRAW_PROPERTY_PREFIX)).toBe(true);
        // The rows not written yet are moved by set 1, both moves composed: none is an exception
        expect(placeOf(instance, unwritten[0])?.set).toBe(1);
      }
      for (const id of sample) expectAt(id, by, `at step ${step}`);
      // A part of the first write arrives between the moves: the rows it writes do not move
      const before = unwritten.filter(isWritten).length;
      await vi.advanceTimersByTimeAsync(1);
      instance.map.render();
      arrived += unwritten.filter(isWritten).length - before;
      for (const id of sample) expectAt(id, by, `after a part at step ${step}`);
    }
    expect(arrived, 'the rows the parts wrote during the second drag').toBeGreaterThan(0);
    const by = D2;
    // The hits find a row not written yet where it is drawn, not where the second drag alone
    // would move it from the document
    const id = unwritten[unwritten.length - 1];
    if (!isWritten(id)) {
      const [x, y] = start.get(id) as [number, number];
      expect(hitAt(instance, id, [x + D1[0] + by[0], y + D1[1] + by[1]])).toBe(true);
      expect(hitAt(instance, id, [x + by[0], y + by[1]])).toBe(false);
    }
    // The whole box is that of the features drawn
    const box = wholeBox(instance);
    const want = renderedBox(instance, ids);
    expect(box).not.toBeNull();
    for (let i = 0; i < 4; i++) {
      expect(Math.abs((box as number[])[i] - want[i]), `side ${i} of the whole box`).toBeLessThan(
        1e-3,
      );
    }
    second.end([grab[0] + by[0], grab[1] + by[1]]);
  });
});

describe('a feature of a layer moved and let go of, grabbed and moved while the write arrives', () => {
  it('takes a set of its own for its row, which no exception draws', () => {
    const mirrors = watchCoords();
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const inputs = gridPoints(SIZE);
    const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
      (f) => f.id,
    );
    settle(instance);
    const { sketches } = engine;
    const layerIds = [draw.layers.list()[0].id];
    const move = (to: [number, number]): TransformOperation => ({
      kind: 'translate',
      from: [0, 0],
      to,
    });
    const first = `${DRAW_PROPERTY_PREFIX}drag-1`;
    const second = `${DRAW_PROPERTY_PREFIX}drag-2`;
    sketches.put({
      id: first,
      edit: { kind: 'transform', target: { layerIds }, operation: move(D1) },
    });
    settle(instance);
    sketches.markBeingWritten(first);
    const grabbed = ids[7];
    sketches.put({
      id: second,
      edit: { kind: 'transform', target: [grabbed], operation: move(D2) },
    });
    settle(instance);
    expect(sketches.motionSets.holderOf(1)).toBe(first);
    expect(sketches.motionSets.holderOf(2)).toBe(second);
    expect(sketches.motionSets.holderOf(3)).toBe(second);
    expect(placeOf(instance, grabbed)?.set).toBe(3);
    expect(placeOf(instance, ids[8])?.set).toBe(1);
    const renderer = instance.engine.customLayer.getTableRenderer() as TableLayerRenderer;
    for (let set = 1; set <= 3; set++) {
      expect(renderer.motion.cachedRowsOf(set).length, `the exceptions of set ${set}`).toBe(0);
    }
    const [x, y] = inputs[7].geometry.coordinates;
    const want = [x + D1[0] + D2[0], y + D1[1] + D2[1]];
    for (const [k, value] of rendered(instance, grabbed).entries()) {
      expect(value).toBeCloseTo(want[k], 4);
    }
    const gpu = drawnOnGpu(instance, grabbed, mirrors);
    expect(gpu?.[0]).toBeCloseTo(want[0], 4);
    expect(gpu?.[1]).toBeCloseTo(want[1], 4);
    expect(hitAt(instance, grabbed, want as [number, number])).toBe(true);
    // Moved on: its set alone moves, and no row is written
    const written = renderer.stats.rowsWrittenInPlace;
    sketches.put({
      id: second,
      edit: { kind: 'transform', target: [grabbed], operation: move([0, 0.2]) },
    });
    instance.map.render();
    expect(renderer.stats.rowsWrittenInPlace - written, 'the rows written by the move').toBe(0);
    expect(drawnOnGpu(instance, grabbed, mirrors)?.[1]).toBeCloseTo(y + D1[1] + 0.2, 4);
    // The second sketch gone, its set is given back and the row is moved by the first alone
    sketches.remove(second);
    settle(instance);
    expect(sketches.motionSets.holderOf(3)).toBeNull();
    expect(placeOf(instance, grabbed)?.set).toBe(1);
  });
});
