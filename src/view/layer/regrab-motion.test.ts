// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A drag of a layer selected started again while the write of the drag before still arrives (5.4):
 * the second drag holds set 2 (the first still holds set 1 while it is written); in every frame the
 * GPU draws a row where the sketches draw it (`draw.rendered`), moved by the moves of the set it
 * names; and a row the first write wrote before the second drag started moves with the second drag
 * from where the first put it. A row the first write has not written yet has the move of the second
 * drag stacked over that of the first (user decision 9, `sketch/stacked-moves.ts`): set 1 moves it
 * by both moves composed, from where the document holds it, until the first write writes it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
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

/**
 * Where the GPU draws the point of a feature: the position its chunk holds, moved by the move of
 * the sketch that holds its set (null where no chunk built draws it)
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
  const chunk = cache?.chunks?.find(
    (each) => place.row >= each.range.from && place.row < each.range.to,
  );
  const gpu = chunk?.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!cache || !chunk || !gpu || !mirror) return null;
  const first = gpu.data.coordFirst[place.row - chunk.range.from];
  const x = gpu.data.origin[0] + mirror[first * 2];
  const y = gpu.data.origin[1] + mirror[first * 2 + 1];
  const set = (cache.bytes[place.row] & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
  if (set === 0) return [x, y];
  // The moves of the set: those stacked under its operation, then its operation
  const { sketches } = instance.engine;
  const holder = sketches.motionSets.holderOf(set);
  const chain = sketches.stacks.chainOfSet(set, holder);
  const edit = holder === null ? undefined : sketches.get(holder)?.edit;
  const moves = chain
    ? [...chain.under, chain.operation]
    : edit?.kind === 'transform'
      ? [edit.operation]
      : [];
  if (moves.length === 0) throw new Error(`set ${set} is held by no move`);
  let [at0, at1] = [x, y];
  for (const operation of moves) {
    if (operation.kind !== 'translate') throw new Error(`set ${set} does not translate`);
    at0 += operation.to[0] - operation.from[0];
    at1 += operation.to[1] - operation.from[1];
  }
  return [at0, at1];
}

/** The features of the layer (more than are framed one by one) */
const SIZE = 5_000;
const D1: [number, number] = [0.1, 0];
const D2: [number, number] = [0, 0.1];

describe('a drag of a layer selected started again while the write of the one before arrives', () => {
  it('holds set 2, and draws no row of the first write where it started or moved once', {
    timeout: testTimeout(60_000),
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
    expect(holder).not.toBeNull();
    expect(engine.sketches.get(holder as string)?.isBeingWritten).toBe(true);
    // The rows the first write wrote before the second drag, and the rows it did not yet
    const writtenBefore = ids.filter((id) => {
      const [x] = (draw.features.get(id)?.geometry as GeoJSON.Point | undefined)?.coordinates ?? [];
      return x !== (start.get(id) as [number, number])[0];
    });
    expect(writtenBefore.length).toBeGreaterThan(0);
    expect(writtenBefore.length).toBeLessThan(SIZE);
    const sample = [writtenBefore[0], ids.find((id) => !writtenBefore.includes(id)) as string];
    sample.push(ids[ids.length - 1]);
    // The second drag, from inside the box moved
    const second = createSyntheticDrag(engine);
    const grab: [number, number] = [at[0] + D1[0], at[1] + D1[1]];
    second.start(grab);
    const seen: string[] = [];
    for (let step = 1; step <= 6; step++) {
      const by: [number, number] = [(D2[0] * step) / 6, (D2[1] * step) / 6];
      second.move([grab[0] + by[0], grab[1] + by[1]]);
      if (step === 1) {
        const id2 = engine.sketches.motionSets.holderOf(2);
        expect(id2).not.toBeNull();
        expect(id2).not.toBe(holder);
        expect(id2?.startsWith(DRAW_PROPERTY_PREFIX)).toBe(true);
      }
      // A part of the first write arrives between the moves
      await vi.advanceTimersByTimeAsync(1);
      instance.map.render();
      for (const id of sample) {
        const gpu = drawnOnGpu(instance, id, mirrors);
        if (!gpu) continue;
        seen.push(id);
        // The GPU draws the row where the sketches draw it: not moved twice, nor left behind
        const rendered = draw.rendered.get(id);
        if (!rendered) throw new Error('the feature is not drawn');
        const drawn = (rendered.geometry as unknown as GeoJSON.Point).coordinates;
        expect(gpu[0], `the longitude of ${id} at step ${step}`).toBeCloseTo(drawn[0], 4);
        expect(gpu[1], `the latitude of ${id} at step ${step}`).toBeCloseTo(drawn[1], 4);
      }
      // A row the first write wrote before the second drag moves with the second drag from where
      // the first put it
      const [x, y] = start.get(sample[0]) as [number, number];
      const gpu = drawnOnGpu(instance, sample[0], mirrors);
      expect(gpu?.[0], `the longitude of a row written at step ${step}`).toBeCloseTo(
        x + D1[0] + by[0],
        4,
      );
      expect(gpu?.[1], `the latitude of a row written at step ${step}`).toBeCloseTo(
        y + D1[1] + by[1],
        4,
      );
    }
    expect(seen.length).toBeGreaterThan(0);
  });
});
