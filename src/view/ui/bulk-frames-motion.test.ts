// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of a selection of many features and its whole box while sketches move its rows
 *
 * The instances of the frames are made from the rows as placed: a row of a set of motion where the
 * document holds it (the program of the frames moves it by the set written into its state), a row
 * moved by a sketch without a set where it is drawn, made again when that sketch moves it. The
 * whole box is the box of the corners of the box of the rows of each set moved by its operation,
 * with the rows that do not move (the locked features) where they are.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SketchEdit } from '../../index.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, createSyntheticDrag, gridPoints } from '../../test-utils.js';
import type { DrawnRowGroup } from '../layer/table-retained.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import { type BulkFrameRows, BulkFramesRenderer, buildFrameInstances } from './bulk-frames.js';
import { movedCorners } from './bulk-frames-motion.js';

/** The floats of an instance: its box, its row, the half extent of its marker, its kind */
const FLOATS = 8;

/** The features of the scenes: more than are framed one by one */
const COUNT = 1_100;

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

function instanceOf(): Instance {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle({ map, draw }: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    map.render();
    if (!draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

function idsOf(made: unknown): string[] {
  return (made as Array<{ id: string }>).map((feature) => feature.id);
}

/** A move of features to the east (a target of IDs, or of the layers given) */
function moveOf(target: string[] | { layerIds: string[] }, x: number): SketchEdit {
  return { kind: 'transform', target, operation: { kind: 'translate', from: [0, 0], to: [x, 0] } };
}

/** Watches the draws of the frames of the rows */
function watchFrames() {
  const draws = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  return {
    /** The renderer of the frames of the last draw */
    renderer(): BulkFramesRenderer {
      const renderer = draws.mock.contexts.at(-1) as BulkFramesRenderer | undefined;
      if (!renderer) throw new Error('no frame of the rows was drawn');
      return renderer;
    },
    /** What the frames of the rows were drawn from in the last draw */
    rows(): BulkFrameRows {
      const call = draws.mock.calls.at(-1);
      if (!call) throw new Error('no frame of the rows was drawn');
      return call[1] as BulkFrameRows;
    },
  };
}

/** The point the instance of the row of each feature frames, by the ID of its feature */
function framedPoints(instance: Instance, rows: BulkFrameRows): Map<string, [number, number]> {
  const groups: DrawnRowGroup[] = [];
  instance.engine.customLayer.getTableRenderer()?.forEachDrawnGroup((entry) => {
    groups.push(entry);
  });
  const out = new Map<string, [number, number]>();
  for (const entry of groups) {
    const built = buildFrameInstances(entry.group, rows, (row) => entry.drawnAtOnce(row));
    for (let i = 0; i < built.count; i++) {
      const values = built.data.subarray(i * FLOATS, (i + 1) * FLOATS);
      const ref = rows.reader.refOf(entry.group, values[4]);
      if (rows.reader.placeOf(ref)?.group !== entry.group) continue;
      const from = values[7] >= 2 ? built.second : built.origin;
      out.set(rows.reader.idOf(ref) as string, [values[0] + from[0], values[1] + from[1]]);
    }
  }
  return out;
}

/** Where a feature is drawn */
function renderedAt(instance: Instance, id: string): [number, number] {
  const geometry = instance.draw.rendered.get(id)?.geometry as unknown as {
    coordinates: [number, number];
  };
  return geometry.coordinates;
}

/** Where the document holds a feature */
function heldAt(instance: Instance, id: string): [number, number] {
  const feature = instance.draw.features.get(id);
  if (!feature) throw new Error(`no feature ${id}`);
  return (feature.geometry as GeoJSON.Point).coordinates as [number, number];
}

/** The set of motion the drawing of the rows wrote into the state of the row of a feature */
function writtenSet(instance: Instance, id: string): number {
  const renderer = instance.engine.customLayer.getTableRenderer();
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  if (!renderer || !base) throw new Error('the instance draws no rows');
  const place = base.placeOf(base.refOfId(id) as number);
  if (!place) throw new Error('the feature has no row');
  const state = (
    renderer as unknown as {
      state: { cacheOfGroup(group: RowGroup): { bytes: Uint16Array } | undefined };
    }
  ).state;
  const byte = state.cacheOfGroup(place.group)?.bytes[place.row] ?? 0;
  return (byte & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
}

function expectAt(actual: readonly number[] | undefined, expected: readonly number[]): void {
  expect(actual).toBeDefined();
  // The instance holds Float32 offsets from its origin
  for (let i = 0; i < 2; i++) expect(actual?.[i]).toBeCloseTo(expected[i], 5);
}

/** A layer of points, all of it selected and drawn with the frames of the rows */
function selectedLayer() {
  const instance = instanceOf();
  const { draw } = instance;
  const ids = idsOf(draw.features.createMany(gridPoints(COUNT) as never));
  const layerIds = [draw.layers.list()[0].id];
  settle(instance);
  const frames = watchFrames();
  draw.selection.set('layer', layerIds);
  settle(instance);
  return { instance, ids, layerIds, frames };
}

describe('the frames of a selection of many features moved by a sketch without a set', () => {
  it('are made again where the sketch draws the rows, at each move of the sketch', () => {
    const { instance, ids, frames } = selectedLayer();
    const sketches = instance.engine.sketches;
    const moved = ids.slice(0, 10);
    const before = frames.renderer().instancesBuilt;
    // An extension that names fewer features than are kept takes no set
    sketches.put({ id: 'few', edit: moveOf(moved, 0.3) });
    settle(instance);
    expect(sketches.motionSets.holderOf(3)).toBeNull();
    const built = frames.renderer().instancesBuilt;
    expect(built).toBeGreaterThan(before);
    let framed = framedPoints(instance, frames.rows());
    for (const id of moved) {
      expect(renderedAt(instance, id)[0]).toBeCloseTo(heldAt(instance, id)[0] + 0.3, 6);
      expectAt(framed.get(id), renderedAt(instance, id));
    }
    expectAt(framed.get(ids[20]), heldAt(instance, ids[20]));

    sketches.put({ id: 'few', edit: moveOf(moved, 0.5) });
    settle(instance);
    expect(frames.renderer().instancesBuilt).toBeGreaterThan(built);
    framed = framedPoints(instance, frames.rows());
    for (const id of moved) {
      expect(renderedAt(instance, id)[0]).toBeCloseTo(heldAt(instance, id)[0] + 0.5, 6);
      expectAt(framed.get(id), renderedAt(instance, id));
    }
  });

  it('are not made again at a move of a sketch that holds a set', () => {
    const { instance, ids, layerIds, frames } = selectedLayer();
    const sketches = instance.engine.sketches;
    sketches.put({ id: 'many', edit: moveOf({ layerIds }, 0.3) });
    settle(instance);
    expect(sketches.motionSets.holderOf(3)).toBe('many');
    const built = frames.renderer().instancesBuilt;
    sketches.put({ id: 'many', edit: moveOf({ layerIds }, 0.5) });
    settle(instance);
    expect(frames.renderer().instancesBuilt).toBe(built);
    // Made where the document holds the rows: the program of the frames moves them by the set
    const framed = framedPoints(instance, frames.rows());
    for (const id of [ids[0], ids[500], ids[COUNT - 1]]) {
      expect(writtenSet(instance, id)).toBe(3);
      expectAt(framed.get(id), heldAt(instance, id));
    }
  });
});

describe('the frames of a selection of many features after the sets of their rows are written again', () => {
  it('frame a row covered by a later sketch without a set where that sketch draws it', () => {
    const { instance, ids, layerIds, frames } = selectedLayer();
    const sketches = instance.engine.sketches;
    sketches.put({ id: 'many', edit: moveOf({ layerIds }, 0.3) });
    settle(instance);
    const covered = ids.slice(0, 5);
    const built = frames.renderer().instancesBuilt;
    sketches.put({ id: 'few', edit: moveOf(covered, 0.5) });
    settle(instance);
    expect(frames.renderer().instancesBuilt).toBeGreaterThan(built);
    let framed = framedPoints(instance, frames.rows());
    for (const id of covered) {
      expect(writtenSet(instance, id)).toBe(0);
      expectAt(framed.get(id), renderedAt(instance, id));
    }
    expect(writtenSet(instance, ids[10])).toBe(3);
    expectAt(framed.get(ids[10]), heldAt(instance, ids[10]));

    // The later sketch removed: the rows are in the set of the first again
    sketches.remove('few');
    settle(instance);
    framed = framedPoints(instance, frames.rows());
    for (const id of covered) {
      expect(writtenSet(instance, id)).toBe(3);
      expectAt(framed.get(id), heldAt(instance, id));
    }
  });

  it('frame a row locked where it stays, and moved by its set once unlocked', () => {
    const { instance, ids, layerIds, frames } = selectedLayer();
    const { draw, engine } = instance;
    engine.sketches.put({ id: 'many', edit: moveOf({ layerIds }, 0.3) });
    settle(instance);
    const id = ids[7];
    draw.features.update(id, { locked: true });
    settle(instance);
    expect(writtenSet(instance, id)).toBe(0);
    expect(renderedAt(instance, id)).toEqual(heldAt(instance, id));
    expectAt(framedPoints(instance, frames.rows()).get(id), heldAt(instance, id));
    draw.features.update(id, { locked: false });
    settle(instance);
    expect(writtenSet(instance, id)).toBe(3);
    expectAt(framedPoints(instance, frames.rows()).get(id), heldAt(instance, id));
  });
});

/** The box of a selection of many features, as `[west, south, east, north]` */
function wholeBoxOf(instance: Instance): number[] {
  const box = instance.engine.customLayer.getManySelection()?.bbox;
  if (!box) throw new Error('no box of a selection of many features');
  return [box.topLeft[0], box.bottomRight[1], box.bottomRight[0], box.topLeft[1]];
}

/** The box of points, as `[west, south, east, north]` */
function boxOfPoints(points: readonly (readonly number[])[]): number[] {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

describe('the whole box of a selection of many features with locked features', () => {
  it('is the box of the moved corners of the features that move and of the locked ones', async () => {
    const instance = instanceOf();
    const { draw, engine } = instance;
    const points = gridPoints(COUNT);
    const ids = idsOf(draw.features.createMany(points as never));
    // The column on the west: locked, it stays where the others move from
    const side = Math.ceil(Math.sqrt(COUNT));
    const locked = new Set(ids.filter((_, i) => i % side === 0));
    draw.transact(() => {
      for (const id of locked) draw.features.update(id, { locked: true });
    });
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    draw.options.update({ snapping: { enabled: false } });
    settle(instance);
    const at = points[5].geometry.coordinates;
    instance.input.move(at);
    const drag = createSyntheticDrag(engine);
    drag.start(at);
    const to: [number, number] = [at[0] + 0.3, at[1] + 0.2];
    drag.move(to);
    settle(instance);

    const holder = engine.sketches.motionSets.holderOf(1);
    const edit = holder ? engine.sketches.get(holder)?.edit : undefined;
    if (edit?.kind !== 'transform') throw new Error('the drag holds no set');
    const moving = boxOfPoints(
      points.filter((_, i) => !locked.has(ids[i])).map((p) => p.geometry.coordinates),
    );
    const corners = movedCorners(edit.operation, moving[0], moving[1], moving[2], moving[3]);
    const cornerPoints = [0, 1, 2, 3].map((k) => [corners[k * 2], corners[k * 2 + 1]]);
    const stays = boxOfPoints([...locked].map((id) => heldAt(instance, id)));
    const expected = boxOfPoints([...cornerPoints, [stays[0], stays[1]], [stays[2], stays[3]]]);
    const during = wholeBoxOf(instance);
    for (let k = 0; k < 4; k++) expect(during[k]).toBeCloseTo(expected[k], 9);
    // The locked column keeps the west where it was, the others move the east
    expect(during[0]).toBeCloseTo(-1, 9);
    expect(during[2]).toBeGreaterThan(moving[2] + 0.29);

    drag.end(to);
    await draw.waitForWrites();
    await new Promise((resolve) => setTimeout(resolve, 0));
    settle(instance);
    // Written: the box of the features as written, within a pixel of the box during the drag
    const written = boxOfPoints(ids.map((id) => heldAt(instance, id)));
    const after = wholeBoxOf(instance);
    for (let k = 0; k < 4; k++) {
      expect(after[k]).toBeCloseTo(written[k], 9);
      expect(Math.abs(after[k] - during[k])).toBeLessThan(1e-5);
    }
  });
});

describe('the sets of the pictures of a move of many features', () => {
  it('leave the move without a set after five extensions that name many features', () => {
    const { instance, layerIds } = selectedLayer();
    const sketches = instance.engine.sketches;
    for (let k = 0; k < 5; k++) sketches.put({ id: `filler-${k}`, edit: moveOf({ layerIds }, 0) });
    sketches.put({ id: 'move', edit: moveOf({ layerIds }, 0.3) });
    expect([3, 4, 5, 6, 7].map((set) => sketches.motionSets.holderOf(set))).toEqual(
      [0, 1, 2, 3, 4].map((k) => `filler-${k}`),
    );
    sketches.remove('filler-0');
    // A set freed: the move added without one keeps none
    expect(sketches.motionSets.holderOf(3)).toBeNull();
  });
});
