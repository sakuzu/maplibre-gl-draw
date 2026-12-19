// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The gathering pass of the extents of the aggregates (`extent-gather.ts`, `gather-source.ts`) on
 * the GL that counts its calls (the values it writes are tested end to end,
 * `motion-frames.e2e.test.ts`): when it runs (after the edge pass, and alone when only the
 * selection, the sets framed in a color or the rows hidden changed, or for a rotation, whose edge
 * pass has nothing to write; asked for when a change is learned inside a render), what it draws,
 * what it holds in the ledger and that it gives it back, and the work of a press and of a move of
 * a few features selected in a large layer
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import {
  createCountedInstance,
  expectNotProportional,
  gridPoints,
  renderInput,
  WORK_SCENES,
  WORK_SIZES,
  workDuring,
} from '../../test-utils.js';
import { BulkFramesRenderer } from '../ui/bulk-frames.js';
import { FLOATS_PER_ROW } from '../ui/bulk-frames-instances.js';
import { ExtentMotions } from './extent-motions.js';
import { AGGREGATE_TARGET_LINES, AGGREGATE_TARGET_WIDTH } from './extent-targets.js';

type Instance = ReturnType<typeof createCountedInstance>;

/** The ID of the sketch of the select mode that moves the features (it holds set 1) */
const MOVE = `${DRAW_PROPERTY_PREFIX}move`;

/** The bytes of the target of the aggregates */
const TARGET_BYTES = AGGREGATE_TARGET_LINES * AGGREGATE_TARGET_WIDTH * 4;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** `count` points of a grid, created, the drawing settled */
function points(instance: Instance, count: number): string[] {
  const ids = (instance.draw.features.createMany(gridPoints(count)) ?? []).map((f) => f.id);
  settle(instance);
  return ids;
}

function select(instance: Instance, ids: readonly string[]): void {
  instance.draw.selection.set('feature', [...ids]);
}

const by = (x: number): TransformOperation => ({ kind: 'translate', from: [0, 0], to: [x, 0] });

const turn = (counterclockwiseDegrees: number): TransformOperation => ({
  kind: 'rotate',
  center: [0, 0],
  counterclockwiseDegrees,
});

/** Moves features with the sketch of the select mode, as a drag does at every move */
function move(instance: Instance, target: readonly string[], operation: TransformOperation): void {
  instance.engine.sketches.put({
    id: MOVE,
    edit: { kind: 'transform', target: [...target], operation },
  });
}

function extentsOf(instance: Instance) {
  const extents = instance.engine.customLayer.getRowExtents();
  const gathers = instance.engine.customLayer.getGathers();
  if (!extents || !gathers) throw new Error('the instance draws no rows');
  return { extents, gathers };
}

/** The runs and the draws of the passes while `fn` runs */
function passesDuring(instance: Instance, fn: () => void) {
  const { extents } = extentsOf(instance);
  const runs = { ...extents.passRuns };
  const draws = { ...extents.passDraws };
  fn();
  return {
    edge: extents.passRuns.edge - runs.edge,
    gather: extents.passRuns.gather - runs.gather,
    draws: extents.passDraws.gather - draws.gather,
  };
}

/** The passes of one frame */
const frameOf = (instance: Instance) => passesDuring(instance, () => instance.map.render());

/** The frames asked for so far */
function asked(instance: Instance): number {
  const map = instance.map.map as unknown as {
    triggerRepaint: { mock: { calls: unknown[] } };
  };
  return map.triggerRepaint.mock.calls.length;
}

/** The bytes the ledger holds under the parts of the extents */
function heldBytes(instance: Instance) {
  const { byPart } = instance.engine.customLayer.getGpuLedger().snapshot();
  return {
    extents: byPart.motionExtents ?? 0,
    aggregates: byPart.motionAggregates ?? 0,
  };
}

describe('the gathering pass runs', () => {
  it('after the edge pass in the frame of each move, once, and not in a frame without one', () => {
    const instance = instanceOf();
    const ids = points(instance, 200);
    select(instance, ids);
    settle(instance);
    for (const x of [0.1, 0.2, 0.3]) {
      move(instance, ids, by(x));
      expect(frameOf(instance), `the frame moved to ${x}`).toEqual({
        edge: 1,
        gather: 1,
        draws: 1,
      });
    }
    for (let frame = 0; frame < 3; frame++) {
      expect(frameOf(instance)).toEqual({ edge: 0, gather: 0, draws: 0 });
    }
    expect(instance.draw.hasPendingWork()).toBe(false);
  });

  it('at the start of the first render of a frame prerender did not come before', () => {
    const instance = instanceOf();
    const ids = points(instance, 200);
    select(instance, ids);
    settle(instance);
    const layer = instance.engine.customLayer;
    for (const x of [0.1, 0.2]) {
      move(instance, ids, by(x));
      const passes = passesDuring(instance, () => layer.render(instance.gl.gl, renderInput()));
      expect(passes).toEqual({ edge: 1, gather: 1, draws: 1 });
    }
  });

  it('for a rotation, whose edge pass has nothing to write, its extents from the camera', () => {
    const instance = instanceOf();
    const ids = points(instance, 200);
    select(instance, ids);
    settle(instance);
    for (const angle of [10, 20]) {
      move(instance, ids, turn(angle));
      expect(frameOf(instance)).toEqual({ edge: 0, gather: 1, draws: 1 });
    }
    const { extents } = extentsOf(instance);
    expect(extents.anchor).toBeNull();
    expect(extents.gather.anchor).not.toBeNull();
    // The reference point moves to the center of the camera as that of the edge pass does
    const before = extents.gather.anchor?.[0] as number;
    Object.assign(instance.map.map as object, {
      getCenter: () => ({ lng: before + 5, lat: 0 }),
      getZoom: () => 18,
    });
    expect(frameOf(instance)).toMatchObject({ edge: 0, gather: 1 });
    expect(extents.gather.anchor?.[0]).toBeCloseTo(before + 5);
    expect(frameOf(instance)).toMatchObject({ edge: 0, gather: 0 });
  });

  it('alone when the selection changes over a sketch that stands still, few selected or many', () => {
    const instance = instanceOf();
    const ids = points(instance, 2_000);
    // The sketch stands still: nothing else asks for a frame
    move(instance, ids, by(0.1));
    settle(instance);
    expect(heldBytes(instance)).toEqual({ extents: 0, aggregates: 0 });
    for (const [from, to] of [
      [0, 100],
      [50, 300],
      [0, 1_500],
      [100, 1_700],
    ] as const) {
      select(instance, ids.slice(from, to));
      const passes = passesDuring(instance, () => settle(instance));
      expect(passes.gather, `${from} to ${to}`).toBeGreaterThan(0);
      expect(passes.gather).toBeLessThanOrEqual(2);
      const { selection } = extentsOf(instance).gathers;
      expect(selection?.few?.moved.length ?? null).toBe(to - from > 1_024 ? null : to - from);
      expect(frameOf(instance)).toEqual({ edge: 0, gather: 0, draws: 0 });
    }
    // Nothing selected: nothing is gathered
    instance.draw.selection.clear();
    settle(instance);
    expect(extentsOf(instance).gathers.selection).toBeNull();
    expect(heldBytes(instance).aggregates).toBe(0);
  });

  it('in the next frame for what is learned inside a render, which it asks for', () => {
    const instance = instanceOf();
    const ids = points(instance, 200);
    select(instance, ids.slice(0, 100));
    move(instance, ids, by(0.1));
    settle(instance);
    const layer = instance.engine.customLayer;
    for (const change of [
      () => select(instance, ids.slice(0, 50)),
      () => instance.draw.highlights.set({ id: 'a', target: ids.slice(0, 20), color: '#ff0000' }),
      () => instance.draw.hidden.add(ids[0] as string),
    ]) {
      layer.prerender?.(instance.gl.gl, renderInput());
      change();
      const before = asked(instance);
      const inRender = passesDuring(instance, () => layer.render(instance.gl.gl, renderInput()));
      expect(inRender.gather).toBe(0);
      expect(asked(instance)).toBeGreaterThan(before);
      expect(instance.draw.hasPendingWork()).toBe(true);
      const next = passesDuring(instance, () => settle(instance));
      expect(next.edge).toBeLessThanOrEqual(1);
      expect(next.gather).toBeGreaterThan(0);
    }
  });

  it('alone when the rows of a set framed in a color change, with frames or without', () => {
    const instance = instanceOf();
    const ids = points(instance, 200);
    const set = (target: readonly string[], frames: boolean) =>
      instance.draw.highlights.set({ id: 'a', target: [...target], color: '#ff0000', frames });
    set(ids.slice(0, 50), true);
    // A feature selected keeps the group framed: the edge pass has its target with frames or not
    select(instance, [ids[180] as string]);
    move(instance, ids.slice(0, 150), by(0.1));
    settle(instance);
    for (const [to, frames] of [
      [60, true],
      [70, false],
      [80, false],
    ] as const) {
      set(ids.slice(0, to), frames);
      const passes = passesDuring(instance, () => settle(instance));
      expect(passes, `${to} features`).toMatchObject({ edge: 0 });
      expect(passes.gather).toBeGreaterThan(0);
      expect(extentsOf(instance).gathers.sets).toMatchObject([
        { set: { id: 'a' }, tilt: 0, others: null },
      ]);
    }
  });

  it('draws the rows of a group once more from its second origin, across the antimeridian', () => {
    const instance = instanceOf();
    const made = instance.draw.features.createMany(
      [179.9, -179.9, 179.8, -179.8].map((x) => ({
        type: 'Point' as const,
        geometry: { type: 'Point' as const, coordinates: [x, 0] },
      })),
    );
    const ids = (made ?? []).map((f) => f.id);
    settle(instance);
    select(instance, ids);
    instance.draw.highlights.set({ id: 'a', target: ids, color: '#ff0000' });
    settle(instance);
    move(instance, ids, by(0.01));
    const passes = passesDuring(instance, () => settle(instance));
    // Two holders of instances, each in two draws, at each run
    expect(passes.gather).toBeGreaterThan(0);
    expect(passes.draws).toBe(passes.gather * 4);
  });
});

describe('what the gathering pass holds', () => {
  for (const [label, selected] of [
    ['a few', 300],
    ['many', 1_500],
  ] as const) {
    it(`is given back once the sketch goes: ${label} selected, and a set framed in a color`, () => {
      const instance = instanceOf();
      const ids = points(instance, 2_000);
      select(instance, ids.slice(0, selected));
      instance.draw.highlights.set({ id: 'a', target: ids.slice(0, 40), color: '#ff0000' });
      settle(instance);
      const ledger = instance.engine.customLayer.getGpuLedger();
      const before = ledger.snapshot();
      expect(heldBytes(instance)).toEqual({ extents: 0, aggregates: 0 });
      for (const operation of [by(0.1), turn(20)]) {
        move(instance, ids, operation);
        settle(instance);
        expect(heldBytes(instance).aggregates).toBe(TARGET_BYTES);
        const rows = 40 + (selected > 1_024 ? 0 : selected);
        expect(heldBytes(instance).extents).toBeGreaterThanOrEqual(rows * FLOATS_PER_ROW * 4);
        instance.engine.sketches.remove(MOVE);
        settle(instance);
        expect(heldBytes(instance)).toEqual({ extents: 0, aggregates: 0 });
        expect(ledger.snapshot().byPart).toEqual(before.byPart);
      }
      expect(ledger.audit()).toBe(true);
    });
  }

  it('is nothing for a sketch that moves no row selected or framed in a color', () => {
    const instance = instanceOf();
    const ids = points(instance, 400);
    select(instance, ids.slice(0, 100));
    instance.draw.highlights.set({ id: 'a', target: ids.slice(100, 150), color: '#ff0000' });
    move(instance, ids.slice(200), by(0.1));
    const passes = passesDuring(instance, () => settle(instance));
    expect(passes.gather).toBe(0);
    expect(heldBytes(instance).aggregates).toBe(0);
    expect(extentsOf(instance).gathers).toMatchObject({ selection: null, sets: [] });
  });

  it('has a target of the rows of a group with a set without frames alone, while it moves', () => {
    const instance = instanceOf();
    const ids = points(instance, 400);
    instance.draw.highlights.set({
      id: 'boxed',
      target: ids.slice(0, 40),
      color: '#ff0000',
      frames: false,
    });
    settle(instance);
    const ledger = instance.engine.customLayer.getGpuLedger();
    const before = ledger.snapshot();
    // None of the rows of the set moves: no target
    move(instance, ids.slice(200), by(0.1));
    expect(passesDuring(instance, () => settle(instance)).draws).toBe(0);
    expect(heldBytes(instance)).toEqual({ extents: 0, aggregates: 0 });
    for (const x of [0.2, 0.3]) {
      move(instance, ids.slice(0, 30), by(x));
      const passes = passesDuring(instance, () => settle(instance));
      expect(passes).toMatchObject({ edge: 1, gather: 1, draws: 1 });
      // 16 bytes a row, the rows in lines of 128, and the instances of the rows moved
      const target = Math.ceil(400 / 128) * 128 * 16;
      expect(heldBytes(instance)).toEqual({
        extents: target + 30 * FLOATS_PER_ROW * 4,
        aggregates: TARGET_BYTES,
      });
    }
    instance.engine.sketches.remove(MOVE);
    settle(instance);
    expect(heldBytes(instance)).toEqual({ extents: 0, aggregates: 0 });
    expect(ledger.snapshot().byPart).toEqual(before.byPart);
    expect(ledger.audit()).toBe(true);
  });

  it('keeps the instances of a set removed no longer, the sketch still shown', () => {
    const instance = instanceOf();
    const ids = points(instance, 200);
    select(instance, ids.slice(0, 10));
    instance.draw.highlights.set({ id: 'a', target: ids, color: '#ff0000' });
    move(instance, ids, by(0.1));
    settle(instance);
    const { extents } = heldBytes(instance);
    instance.draw.highlights.remove('a');
    settle(instance);
    expect(extents - heldBytes(instance).extents).toBe(200 * FLOATS_PER_ROW * 4);
  });

  it('makes the instances of a set no more for a write of features that are not of it', () => {
    const instance = instanceOf();
    const ids = points(instance, 400);
    instance.draw.highlights.set({ id: 'a', target: ids.slice(0, 100), color: '#ff0000' });
    move(instance, ids.slice(0, 200), by(0.1));
    settle(instance);
    const { instances: made } = extentsOf(instance).gathers;
    const { built } = made;
    expect(built).toBeGreaterThanOrEqual(100);
    const write = (id: string, at: [number, number]): void => {
      instance.draw.features.update(id, { geometry: { type: 'Point', coordinates: at } });
      settle(instance);
    };
    // Few enough writes to be made in place: the row group stays the same
    for (const x of [0.5, 0.6, 0.7]) write(ids[300] as string, [x, 0.5]);
    expect(made.built).toBe(built);
  });

  /** Moves 3 features with a sketch too small to hold a set of motion */
  const moveFew = (instance: Instance, target: readonly string[], x: number): void => {
    instance.draw.sketches.add({
      id: 'few',
      edit: { kind: 'transform', target: [...target], operation: by(x) },
    });
    settle(instance);
  };

  it('makes the instances of a set no more for a sketch without a set of other features', () => {
    const instance = instanceOf();
    const ids = points(instance, 2_500);
    instance.draw.highlights.set({ id: 'a', target: ids.slice(0, 2_000), color: '#ff0000' });
    settle(instance);
    move(instance, ids.slice(0, 2_000), by(0.1));
    settle(instance);
    const { instances: made } = extentsOf(instance).gathers;
    expect(made.built).toBe(2_000);
    const others = ids.slice(2_400, 2_403);
    for (const x of [0.1, 0.2, 0.3, 0.4]) moveFew(instance, others, x);
    expect(made.built).toBe(2_000);
    instance.engine.sketches.remove('few');
    settle(instance);
    expect(made.built).toBe(2_000);
    // A row of the set written is taken in
    instance.draw.features.update(ids[0] as string, {
      geometry: { type: 'Point', coordinates: [0.05, 0.05] },
    });
    settle(instance);
    expect(made.built).toBeGreaterThanOrEqual(4_000);
    // Other features moved by a sketch that holds a set of its own
    const { built } = made;
    instance.engine.sketches.put({
      id: `${DRAW_PROPERTY_PREFIX}other`,
      edit: { kind: 'transform', target: ids.slice(2_000, 2_300), operation: by(0.1) },
    });
    settle(instance);
    expect(made.built).toBe(built);
  });

  it('makes the instances of a set again at each move of a sketch without a set of its rows', () => {
    const instance = instanceOf();
    const ids = points(instance, 200);
    instance.draw.highlights.set({ id: 'a', target: ids.slice(0, 100), color: '#ff0000' });
    settle(instance);
    const { instances: made } = extentsOf(instance).gathers;
    let built = 0;
    for (const x of [0.1, 0.2, 0.3]) {
      moveFew(instance, ids.slice(0, 10), x);
      expect(made.built).toBeGreaterThanOrEqual(built + 10);
      built = made.built;
    }
  });

  it('makes the instances of a few selected no more for sketches and writes of others', () => {
    const instance = instanceOf();
    const ids = points(instance, 2_500);
    const selected = ids.slice(0, 1_000);
    select(instance, selected);
    settle(instance);
    move(instance, selected, by(0.1));
    settle(instance);
    const { gathers } = extentsOf(instance);
    const { instances: made } = gathers;
    expect(made.built).toBe(1_000);
    for (const x of [0.1, 0.2]) moveFew(instance, ids.slice(2_400, 2_403), x);
    const write = (id: string, at: [number, number]): void => {
      instance.draw.features.update(id, { geometry: { type: 'Point', coordinates: at } });
      settle(instance);
    };
    for (const x of [0.5, 0.6]) write(ids[2_300] as string, [x, 0.5]);
    expect(made.built).toBe(1_000);
    // What the instances of its own rows are made from is taken in: a position, then a style
    write(ids[0] as string, [0.05, 0.05]);
    expect(made.built).toBeGreaterThanOrEqual(2_000);
    const { built } = made;
    instance.draw.features.update(ids[1] as string, { style: { pointRadius: 30 } });
    settle(instance);
    expect(made.built).toBeGreaterThanOrEqual(built + 1_000);
    expect(gathers.selection?.few?.moved).toHaveLength(1_000);
  });

  it('makes the instance of a row turned without a set again for a write its turned box hides', () => {
    const instance = instanceOf();
    // Turned by 45 degrees, the corners at the ends of the diagonals alone set the sides of its box
    const shape = (x: number) => ({
      type: 'Polygon' as const,
      coordinates: [
        [
          [0.3, -0.5],
          [x, 0],
          [0.3, 0.5],
          [-0.3, 0.5],
          [-0.3, -0.5],
          [0.3, -0.5],
        ] as Array<[number, number]>,
      ],
    });
    const created = instance.draw.features.createMany([
      { type: 'Polygon', geometry: shape(0.5) },
    ] as never);
    const ids = (created ?? []).map((f) => f.id);
    settle(instance);
    select(instance, ids);
    instance.draw.sketches.add({
      id: 'turned',
      edit: { kind: 'transform', target: ids, operation: turn(45) },
    });
    settle(instance);
    const { instances: made } = extentsOf(instance).gathers;
    /** The east side of the box of the instance, from the origin of its group */
    const east = () => [...(made.of('selection')?.parts.values() ?? [])][0]?.built.data[2] ?? 0;
    const before = east();
    const { built } = made;
    expect(built).toBeGreaterThan(0);
    instance.draw.features.update(ids[0] as string, { geometry: shape(0.35) });
    settle(instance);
    expect(made.built).toBeGreaterThan(built);
    // The box of the document moved by the sketch: 0.15 degrees narrower, turned by 45 degrees
    expect(before - east()).toBeCloseTo(0.15 * Math.SQRT1_2, 2);
  });

  it('keeps nothing read of the sets removed, the sketch still shown', () => {
    const instance = instanceOf();
    const ids = points(instance, 300);
    const { highlights } = instance.draw;
    highlights.set({ id: 'stays', target: ids.slice(0, 10), color: '#00ff00' });
    move(instance, ids, by(0.1));
    settle(instance);
    const { gathers } = extentsOf(instance);
    expect(gathers.keptHolders).toBe(1);
    for (const id of ['a', 'b', 'c']) {
      highlights.set({ id, target: ids.slice(0, 200), color: '#ff0000' });
      settle(instance);
      expect(gathers.keptHolders).toBe(2);
      highlights.remove(id);
      settle(instance);
      expect(gathers.keptHolders).toBe(1);
    }
  });

  it('reads no byte of the rows of many selected for the set they lean with, as some turn', () => {
    const instance = instanceOf();
    const squares = (
      instance.draw.features.createMany(
        Array.from({ length: 200 }, (_, i) => {
          const [x, y] = [-0.5 + (i % 20) * 0.05, -0.5 + Math.floor(i / 20) * 0.05];
          const ring = [
            [x, y],
            [x + 0.02, y],
            [x + 0.02, y + 0.02],
            [x, y],
          ];
          return { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } };
        }) as never,
      ) ?? []
    ).map((f) => f.id);
    const ids = [...squares, ...points(instance, 1_500)];
    select(instance, ids);
    settle(instance);
    // The readback of the tests reads the bytes in place of the GPU
    vi.spyOn(instance.readback, 'latest').mockReturnValue(null);
    const read = vi.spyOn(ExtentMotions.prototype, 'byteOf');
    // The points stay: the selection whole leans with no set, though each square turns
    for (const angle of [10, 20]) {
      move(instance, squares, turn(angle));
      expect(frameOf(instance).gather).toBe(1);
      expect(read).not.toHaveBeenCalled();
      expect(extentsOf(instance).gathers.selection?.tilts).toEqual([0, 0]);
    }
    // Every row turns: both aggregates lean
    move(instance, ids, turn(20));
    settle(instance);
    const tilts = extentsOf(instance).gathers.selection?.tilts ?? [0, 0];
    expect(tilts[0]).toBeGreaterThan(0);
    expect(tilts[1]).toBe(tilts[0]);
  });

  it('makes the instances again for a sketch without a set that moves, not for one with a set', () => {
    const instance = instanceOf();
    const ids = points(instance, 200);
    select(instance, ids);
    settle(instance);
    move(instance, ids, by(0.1));
    settle(instance);
    const { instances: made } = extentsOf(instance).gathers;
    const { built } = made;
    expect(built).toBe(200);
    for (const x of [0.2, 0.3]) {
      move(instance, ids, by(x));
      settle(instance);
    }
    expect(made.built).toBe(built);
    instance.engine.sketches.remove(MOVE);
    settle(instance);
    // Too few features for a sketch of an extension to hold a set
    for (const x of [0.1, 0.2]) {
      instance.draw.sketches.add({
        id: 'few',
        edit: { kind: 'transform', target: ids.slice(0, 10), operation: by(x) },
      });
      settle(instance);
    }
    expect(made.built).toBe(built + 2 * 10);
  });
});

/** The features selected in the scenes of the work, of 1,024 or fewer */
const SELECTED = 500;

/** What a step of a drag did */
interface StepWork {
  rowsTouched: number;
  objectsCreated: number;
  /** The instances the gathering pass reads that were made, and those of the frames of many */
  gathered: number;
  framed: number;
  /** The gathering passes */
  runs: number;
}

const measured = new Map<number, { press: StepWork; move: StepWork }>();

/** The press and a move of a drag of 500 features selected in a layer of `size` */
function dragWork(size: number): { press: StepWork; move: StepWork } {
  const known = measured.get(size);
  if (known) return known;
  const instance = instanceOf();
  const ids = points(instance, size).slice(0, SELECTED);
  select(instance, ids);
  settle(instance);
  const frames = instance.engine.customLayer.getTableRenderer();
  if (!frames) throw new Error('the instance draws no rows');
  const { gathers, extents } = extentsOf(instance);
  const step = (operation: TransformOperation): StepWork => {
    const gathered = gathers.instances.built;
    const runs = extents.passRuns.gather;
    let framed = 0;
    const made = BulkFramesRenderer.prototype.framesOf;
    BulkFramesRenderer.prototype.framesOf = function (...args) {
      framed++;
      return made.apply(this, args);
    };
    let work: ReturnType<typeof workDuring>;
    try {
      work = workDuring(instance.counts, () => {
        move(instance, ids, operation);
        instance.map.render();
      });
    } finally {
      BulkFramesRenderer.prototype.framesOf = made;
    }
    return {
      rowsTouched: work.rowsTouched,
      objectsCreated: work.objectsCreated,
      gathered: gathers.instances.built - gathered,
      framed,
      runs: extents.passRuns.gather - runs,
    };
  };
  const press = step(by(0.01));
  settle(instance);
  const work = { press, move: step(by(0.02)) };
  measured.set(size, work);
  return work;
}

describe(`${WORK_SCENES.select}: the press on a few features selected in a large layer`, () => {
  it('gathers, with the instances of the features selected alone', () => {
    for (const size of [WORK_SIZES.small, WORK_SIZES.large]) {
      const { press } = dragWork(size);
      expect(press).toMatchObject({ gathered: SELECTED, framed: 0 });
      expect(press.runs).toBeGreaterThan(0);
    }
  });

  it('reads as many rows and makes as many objects whatever the layer', () => {
    expectNotProportional((size) => dragWork(size).press.rowsTouched, 'the rows read');
    expectNotProportional((size) => dragWork(size).press.objectsCreated, 'the objects made');
  });
});

describe(`${WORK_SCENES.dragFrame}: a move of a few features selected in a large layer`, () => {
  it('gathers once, and makes no instance', () => {
    for (const size of [WORK_SIZES.small, WORK_SIZES.large]) {
      expect(dragWork(size).move).toMatchObject({ gathered: 0, framed: 0, runs: 1 });
    }
  });

  it('reads as many rows and makes as many objects whatever the layer', () => {
    expectNotProportional((size) => dragWork(size).move.rowsTouched, 'the rows read', {
      zero: true,
    });
    expectNotProportional((size) => dragWork(size).move.objectsCreated, 'the objects made', {
      zero: true,
    });
  });
});
