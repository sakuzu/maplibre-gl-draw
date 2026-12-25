// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of a change of the operation alone of a sketch that holds a set of motion, as a drag of
 * a layer selected makes it at every move of the pointer: on a layer of 1,000 and of 10,000
 * points, the change and the frame drawn after it. The rows of the set keep the shape
 * the document holds in their chunks and the program of the rows moves them, so the rows the
 * Store reads, the objects made, the chunks built and the rows written in place do not grow with
 * the features of the layer. Nor do the instances of the frames of the rows of a selection made
 * again, nor the boxes of the sets framed in a color read again.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import {
  createCountedInstance,
  expectNotProportional,
  gridPoints,
  WORK_SCENES,
  WORK_SIZES,
  workDuring,
} from '../../test-utils.js';
import { BulkFramesRenderer } from '../ui/bulk-frames.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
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

/** What a change of the operation of the sketch, and the frame after it, did */
interface MoveWork {
  rowsTouched: number;
  objectsCreated: number;
  chunksBuilt: number;
  rowsWrittenInPlace: number;
  /** The set the sketch holds */
  set: number;
}

const measured = new Map<number, MoveWork>();

/**
 * The work of a change of the operation alone of a sketch of the select mode (it holds set 1)
 * that moves the layer of `size` points, nothing selected (the frames of a selection are not
 * counted)
 */
function moveWork(size: number): MoveWork {
  const known = measured.get(size);
  if (known) return known;
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  draw.features.createMany(gridPoints(size));
  settle(instance);
  const layerIds = [draw.layers.list()[0].id];
  const put = (x: number): void => {
    engine.sketches.put({
      id: `${DRAW_PROPERTY_PREFIX}move`,
      edit: {
        kind: 'transform',
        target: { layerIds },
        operation: { kind: 'translate', from: [0, 0], to: [x, 0] },
      },
    });
  };
  // Added: its targets are told once
  put(0.1);
  settle(instance);
  const renderer = engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  const { stats } = renderer;
  const built = stats.chunksBuilt;
  const inPlace = stats.rowsWrittenInPlace;
  const work = workDuring(instance.counts, () => {
    put(0.2);
    instance.map.render();
  });
  const result = {
    rowsTouched: work.rowsTouched,
    objectsCreated: work.objectsCreated,
    chunksBuilt: stats.chunksBuilt - built,
    rowsWrittenInPlace: stats.rowsWrittenInPlace - inPlace,
    set: engine.sketches.motionSets.holderOf(1) === `${DRAW_PROPERTY_PREFIX}move` ? 1 : 0,
  };
  measured.set(size, result);
  return result;
}

describe(`${WORK_SCENES.dragFrame}: a change of the operation alone of a sketch with a set`, () => {
  it('holds a set at both sizes (a sketch of the select mode)', () => {
    expect(moveWork(WORK_SIZES.small).set).toBe(1);
    expect(moveWork(WORK_SIZES.large).set).toBe(1);
  });

  it('reads as many rows of the Store', () => {
    expectNotProportional((size) => moveWork(size).rowsTouched, 'the rows read', { zero: true });
  });

  it('makes as many objects', () => {
    expectNotProportional((size) => moveWork(size).objectsCreated, 'the objects made', {
      zero: true,
    });
  });

  it('builds no chunk', () => {
    expectNotProportional((size) => moveWork(size).chunksBuilt, 'the chunks built', {
      zero: true,
    });
  });

  it('writes no row in place', () => {
    expectNotProportional((size) => moveWork(size).rowsWrittenInPlace, 'the rows written', {
      zero: true,
    });
  });
});

/** What a change of the operation of the sketch did to the frames and to the boxes of the sets */
interface FrameWork {
  /** The instances of the frames of the rows made again */
  instancesBuilt: number;
  /** The whole boxes of the sets read again */
  readings: number;
  /** Whether the frames of the rows of the selection were drawn */
  framed: boolean;
}

const framesMeasured = new Map<number, FrameWork>();

/**
 * The frames of the selection and the boxes of the sets at a change of the operation alone of a
 * sketch of the select mode that moves the layer of `size` points, the layer selected and every
 * point in a set framed in a color
 */
function frameWork(size: number): FrameWork {
  const known = framesMeasured.get(size);
  if (known) return known;
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const ids = (draw.features.createMany(gridPoints(size)) ?? []).map((f) => f.id);
  const layerIds = [draw.layers.list()[0].id];
  draw.highlights.set({ id: 'all', target: ids, color: '#ff0000' });
  const draws = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  draw.selection.set('layer', layerIds);
  settle(instance);
  const put = (x: number): void => {
    engine.sketches.put({
      id: `${DRAW_PROPERTY_PREFIX}move`,
      edit: {
        kind: 'transform',
        target: { layerIds },
        operation: { kind: 'translate', from: [0, 0], to: [x, 0] },
      },
    });
  };
  put(0.1);
  settle(instance);
  const renderer = draws.mock.contexts.at(-1) as BulkFramesRenderer | undefined;
  const boxes = engine.customLayer.getSetBoxes();
  if (!boxes) throw new Error('the instance has no sets');
  const built = renderer?.instancesBuilt ?? 0;
  const readings = boxes.readings.get('all') ?? 0;
  put(0.2);
  instance.map.render();
  // The box of the set is read where it is drawn and asked for
  draw.highlights.getBBox('all');
  const result = {
    instancesBuilt: (renderer?.instancesBuilt ?? 0) - built,
    readings: (boxes.readings.get('all') ?? 0) - readings,
    framed: renderer !== undefined && built > 0,
  };
  draws.mockRestore();
  framesMeasured.set(size, result);
  return result;
}

describe(`${WORK_SCENES.dragFrame}: the frames and the boxes of the sets at a change of the operation alone`, () => {
  it('draws the frames of the rows for the selection of the large layer', () => {
    expect(frameWork(WORK_SIZES.large).framed).toBe(true);
  });

  it('makes no instance of the frames again', () => {
    expectNotProportional((size) => frameWork(size).instancesBuilt, 'the instances made', {
      zero: true,
    });
  });

  it('reads no box of a set again', () => {
    expectNotProportional((size) => frameWork(size).readings, 'the boxes read', { zero: true });
    // A reading reads every row of the set: one is as many rows as the set has
    expect(frameWork(WORK_SIZES.small).readings).toBe(0);
    expect(frameWork(WORK_SIZES.large).readings).toBe(0);
  });
});

/** What a change of the operation of a sketch did to the frames of the sets, nothing selected */
interface SetFrameWork {
  /** The instances of the frames of the rows made again */
  instancesBuilt: number;
  /** Whether the frames of the sets were drawn from the rows */
  framed: boolean;
  /** The set the sketch holds */
  set: number;
}

const setFramesMeasured = new Map<string, SetFrameWork>();

/**
 * The frames of a set framed in a color at a change of the operation alone of a sketch that moves
 * the layer of `size` points, every point in the set and nothing selected (the frames are drawn
 * for the set alone): a sketch of the select mode (it holds set 1 at any size), or a sketch of an
 * extension (it holds a set when it names more features than are kept)
 */
function setFrameWork(size: number, id = `${DRAW_PROPERTY_PREFIX}move`): SetFrameWork {
  const name = `${id}@${size}`;
  const known = setFramesMeasured.get(name);
  if (known) return known;
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const ids = (draw.features.createMany(gridPoints(size)) ?? []).map((f) => f.id);
  const layerIds = [draw.layers.list()[0].id];
  draw.highlights.set({ id: 'all', target: ids, color: '#ff0000' });
  const draws = vi.spyOn(BulkFramesRenderer.prototype, 'drawSets');
  settle(instance);
  const put = (x: number): void => {
    engine.sketches.put({
      id,
      edit: {
        kind: 'transform',
        target: { layerIds },
        operation: { kind: 'translate', from: [0, 0], to: [x, 0] },
      },
    });
  };
  put(0.1);
  settle(instance);
  const renderer = draws.mock.contexts.at(-1) as BulkFramesRenderer | undefined;
  const built = renderer?.instancesBuilt ?? 0;
  put(0.2);
  instance.map.render();
  const result = {
    instancesBuilt: (renderer?.instancesBuilt ?? 0) - built,
    framed: renderer !== undefined && built > 0,
    set: [1, 2, 3, 4, 5, 6, 7].find((k) => engine.sketches.motionSets.holderOf(k) === id) ?? 0,
  };
  draws.mockRestore();
  setFramesMeasured.set(name, result);
  return result;
}

describe(`${WORK_SCENES.dragFrame}: the frames of a set at a change of the operation alone, nothing selected`, () => {
  it('draws the frames of the set from the rows', () => {
    expect(setFrameWork(WORK_SIZES.small).framed).toBe(true);
    expect(setFrameWork(WORK_SIZES.large).framed).toBe(true);
  });

  it('makes no instance of the frames again', () => {
    expectNotProportional((size) => setFrameWork(size).instancesBuilt, 'the instances made', {
      zero: true,
    });
    expect(setFrameWork(WORK_SIZES.large).instancesBuilt).toBe(0);
  });

  it('makes no instance again for the sketch of an extension that holds a set', () => {
    const work = setFrameWork(WORK_SIZES.large, 'extension');
    expect(work.set).toBe(3);
    expect(work.framed).toBe(true);
    expect(work.instancesBuilt).toBe(0);
  });
});

const writesMeasured = new Map<number, number>();

/**
 * The boxes of rows the reader of the rows of the document gives in the frame after a write of one
 * feature of another layer, while a sketch of the select mode (it holds set 1) moves the layer of
 * `size` points: the point a set falls back to is decided from the target once, not again at a
 * write of the document
 */
function boxesAtWrite(size: number): number {
  const known = writesMeasured.get(size);
  if (known !== undefined) return known;
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  draw.features.createMany(gridPoints(size));
  const layerIds = [draw.layers.list()[0].id];
  draw.layers.create({ id: 'other', name: 'other' });
  const [other] = (draw.features.createMany([
    { type: 'Point', geometry: { type: 'Point', coordinates: [5, 5] }, layerId: 'other' },
  ] as never) ?? []) as Array<{ id: string }>;
  settle(instance);
  engine.sketches.put({
    id: `${DRAW_PROPERTY_PREFIX}move`,
    edit: {
      kind: 'transform',
      target: { layerIds },
      operation: { kind: 'translate', from: [0, 0], to: [0.1, 0] },
    },
  });
  settle(instance);
  const base = drawnRowsOf(engine.context.store.getTables());
  if (!base) throw new Error('the Store hands out no rows');
  const boxes = vi.spyOn(base, 'boxOf');
  draw.features.update(other.id, {
    geometry: { type: 'Point', coordinates: [5.1, 5] },
  } as never);
  instance.map.render();
  const result = boxes.mock.calls.length;
  boxes.mockRestore();
  writesMeasured.set(size, result);
  return result;
}

describe(`${WORK_SCENES.dragFrame}: a write of the document while a sketch with a set moves a layer`, () => {
  it('reads no row of the target again for the point its set falls back to', () => {
    expectNotProportional(boxesAtWrite, 'the boxes of rows read', { zero: true });
  });
});

/** What the frame after each part of the write of the target of a sketch with a set did */
interface PartFrame {
  rowsTouched: number;
  objectsCreated: number;
  /**
   * The numbers copied into new arrays of 32-bit integers: the places of the rows a version merges
   * (two numbers a row) and the ends of its cuts, or sets of rows made of references
   */
  numbersCopied: number;
}

/**
 * The frames after five parts of 500 rows each of the write of the target of a sketch of the select
 * mode (it holds set 1, marked as being written) that moves a layer of 20,000 points: the parts
 * write the rows of the target the sketch draws, as the write after a release does. Without the
 * sketch, the frames after the same parts. The ids are fixed: the rows are cut into row groups by
 * their ids, so random ids would make a next version of another size, or none, after a part from
 * run to run; with these, a next version goes in after every part
 */
function partFrames(sketched: boolean): PartFrame[] {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const points = gridPoints(20_000).map((point, i) => ({ ...point, id: `f11-${i}` }));
  const ids = (draw.features.createMany(points) ?? []).map((f) => f.id);
  const layerIds = [draw.layers.list()[0].id];
  settle(instance);
  const id = `${DRAW_PROPERTY_PREFIX}move`;
  if (sketched) {
    engine.sketches.put({
      id,
      edit: {
        kind: 'transform',
        target: { layerIds },
        operation: { kind: 'translate', from: [0, 0], to: [0.1, 0] },
      },
    });
    settle(instance);
    engine.sketches.markBeingWritten(id);
  }
  const from = Int32Array.from.bind(Int32Array);
  let copied = 0;
  const copies = vi.spyOn(Int32Array, 'from').mockImplementation(((...args: unknown[]) => {
    const out = (from as (...a: unknown[]) => Int32Array)(...args);
    copied += out.length;
    return out;
  }) as typeof Int32Array.from);
  const frames: PartFrame[] = [];
  for (let part = 0; part < 5; part++) {
    draw.features.updateMany(
      ids.slice(part * 4_000, part * 4_000 + 500).map((fid, i) => ({
        id: fid,
        patch: { geometry: { type: 'Point', coordinates: [1 + i * 1e-4, part] } },
      })) as never,
    );
    copied = 0;
    const work = workDuring(instance.counts, () => settle(instance));
    frames.push({
      rowsTouched: work.rowsTouched,
      objectsCreated: work.objectsCreated,
      numbersCopied: copied,
    });
  }
  copies.mockRestore();
  return frames;
}

describe(`${WORK_SCENES.releasePart}: the frames after the parts of the write of a sketch with a set`, () => {
  it('do no more work after a later part than after the second', () => {
    // Each part is followed by the same work of the next version of the group it wrote: what the
    // frames read of the sketch must not add the rows written before. The rows of the set the
    // version put in are not told again (their states are made with the sets of now), so no row of
    // the Store is read. The version copies the places of the rows it merges and the ends of its
    // cuts, the sketch nothing beside them: the numbers are as many without it. They are those of
    // the group written by the part alone: at least the 500 rows of the part, at most the 5,120
    // rows of a group, and not those of the groups written before. With the ids fixed, each part
    // makes one version, so as many objects
    const frames = partFrames(true);
    const alone = partFrames(false);
    for (const [k, frame] of frames.entries()) {
      expect(frame.numbersCopied, `the numbers copied after part ${k + 1}`).toBe(
        alone[k].numbersCopied,
      );
      expect(frame.numbersCopied, `a version after part ${k + 1}`).toBeGreaterThanOrEqual(2 * 500);
      expect(frame.numbersCopied, `one group after part ${k + 1}`).toBeLessThan(2 * 5_120 + 100);
    }
    const [, second, ...later] = frames;
    for (const [k, frame] of later.entries()) {
      expect(frame.rowsTouched, `the rows read after part ${k + 3}`).toBeLessThanOrEqual(
        second.rowsTouched,
      );
      expect(frame.objectsCreated, `the objects made after part ${k + 3}`).toBeLessThanOrEqual(
        second.objectsCreated,
      );
    }
  });
});
