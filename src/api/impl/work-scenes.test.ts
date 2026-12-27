// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of the scenes that does not grow with the number of features
 *
 * Each scene runs on an instance over 1,000 and over 10,000 points, on a map stub that draws on
 * a counting GL, and what it counts must grow less than twice. Only the scenes and the numbers
 * that do not depend on the number of features today are here; a scene whose work grows with
 * them gets its test with the work that makes it not grow.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineModeContext } from '../../modes/handler.js';
import { selectFeaturesInBox } from '../../modes/select/box-selection.js';
import type { WorkCounts } from '../../shared/work-counts.js';
import type { FeatureRowField, Store } from '../../store/built-in/types.js';
import type { BoxSelection } from '../../store/types.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  expectNotProportional,
  expectPartsWithin,
  gridPoints,
  runInParts,
  storeWorkDuring,
  testTimeout,
  WORK_SCENES,
  WORK_SIZES,
  workDuring,
} from '../../test-utils.js';
import { TableLayerRenderer } from '../../view/layer/table-retained.js';
import { Sketches } from '../../view/sketch/sketches.js';
import type { IdSet } from '../model.js';
import { BULK_BATCH_MAX } from './bulk-edits.js';

const instances: ReturnType<typeof createCountedInstance>[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** An instance over `size` points, drawn once (the first frame builds what it draws) */
function instanceOf(size: number) {
  const instance = createCountedInstance();
  instance.draw.features.createMany(gridPoints(size));
  instance.map.render();
  instances.push(instance);
  return instance;
}

/**
 * Writes the attribute `changed` of a feature as a row, as a change made outside the instance:
 * the points of the grid have no other attribute
 */
function writeChanged(store: Store, id: string): void {
  store.writeRows({
    rows: Int32Array.of(store.tables.getRowRef(id) as number),
    fields: new Map<FeatureRowField, unknown[]>([['properties:changed', [true]]]),
  });
}

/** Draws frames until the drawing has no work left */
function settle(instance: ReturnType<typeof instanceOf>): void {
  for (let frame = 0; frame < 20; frame++) {
    if (!instance.draw.hasPendingWork()) return;
    instance.map.render();
  }
  throw new Error('the drawing still has work after 20 frames');
}

/** The draw calls of one frame */
function frameDraws(instance: ReturnType<typeof instanceOf>): number {
  instance.gl.reset();
  instance.map.render();
  return instance.gl.draws();
}

/** The coordinates of a point of the instance, away from the edges of the grid */
function pointOf(instance: ReturnType<typeof instanceOf>): [number, number] {
  const feature = instance.draw.features.list()[5];
  return (feature.geometry as GeoJSON.Point).coordinates as [number, number];
}

/** What a scene measured, built once per size */
function measured<T>(measure: (size: number) => T): (size: number) => T {
  const results = new Map<number, T>();
  return (size) => {
    let result = results.get(size);
    if (result === undefined) {
      result = measure(size);
      results.set(size, result);
    }
    return result;
  };
}

type SceneWork = WorkCounts & { addedDraws: number };

describe(WORK_SCENES.select, () => {
  const scene = measured((size): SceneWork => {
    const instance = instanceOf(size);
    // The rows written are drawn from the frame they are taken into row groups; the pointer comes
    // to the place before it clicks there, as it does on a page (the first event after a change
    // of the document tests what is under the pointer from every feature: its own scene)
    settle(instance);
    const at = pointOf(instance);
    instance.input.move(at);
    const before = frameDraws(instance);
    const work = workDuring(instance.counts, () => instance.input.click(at));
    if (instance.draw.selection.get().ids.count() !== 1) throw new Error('nothing selected');
    return { ...work, addedDraws: frameDraws(instance) - before };
  });

  it('makes no more features for a click on one of 10,000 than of 1,000', () => {
    // A click makes no feature at all
    expectNotProportional((size) => scene(size).objectsCreated, 'the features made', {
      zero: true,
    });
  });

  it('notifies as often', () => {
    expectNotProportional((size) => scene(size).notifications, 'the notifications');
  });

  it('adds as many draw calls to the frame', () => {
    expectNotProportional((size) => scene(size).addedDraws, 'the added draw calls');
  });
});

describe(WORK_SCENES.selectAll, () => {
  /** The calls of a method of the tables of the Store the instance was given, while `fn` runs */
  const callsDuring = (instance: ReturnType<typeof instanceOf>, name: string, fn: () => void) => {
    const before = instance.storeWork.calls.get(name) ?? 0;
    fn();
    return (instance.storeWork.calls.get(name) ?? 0) - before;
  };

  /**
   * Every feature of the layer selected with `{ layerIds }`, with a listener of
   * `selection.changed`, then the set counted, asked and read one at a time
   */
  const scene = measured((size) => {
    const instance = instanceOf(size);
    const layerId = instance.draw.layers.list()[0].id;
    let told: IdSet | null = null;
    instance.draw.on('selection.changed', ({ selection }) => {
      told = selection.ids;
    });
    let idsRead = 0;
    const work = workDuring(instance.counts, () => {
      idsRead = callsDuring(instance, 'getRowId', () => {
        instance.draw.selection.set('feature', { layerIds: [layerId] });
      });
    });
    const { ids } = instance.draw.selection.get();
    if (ids.count() !== size) throw new Error(`${ids.count()} selected of ${size}`);
    const asked = workDuring(instance.counts, () => {
      idsRead += callsDuring(instance, 'getRowId', () => {
        ids.count();
        ids.has('nothing');
      });
    });
    let iterated = 0;
    const read = workDuring(instance.counts, () => {
      for (const _ of ids.iterate()) iterated += 1;
    });
    return { work, idsRead, asked, read, iterated, told: told === ids };
  });

  it('makes as many arrays and features to select every feature of a layer of 10,000 as of 1,000', () => {
    expectNotProportional((size) => scene(size).work.objectsCreated, 'the objects made');
  });

  it('reads no ID of a row to select them, to count them or to ask for one', () => {
    expectNotProportional((size) => scene(size).idsRead, 'the IDs read from the rows', {
      zero: true,
    });
    expectNotProportional((size) => scene(size).asked.objectsCreated, 'the objects made', {
      zero: true,
    });
  });

  it('reads the IDs one at a time without making an array or a feature', () => {
    expect(scene(WORK_SIZES.large).iterated).toBe(WORK_SIZES.large);
    expectNotProportional((size) => scene(size).read.objectsCreated, 'the objects made', {
      zero: true,
    });
  });

  it('tells selection.changed with the set of the selection itself, not a copy of it', () => {
    expect(scene(WORK_SIZES.small).told).toBe(true);
    expect(scene(WORK_SIZES.large).told).toBe(true);
  });

  /** A box over the whole grid: every point lies wholly inside it */
  const box = measured((size) => {
    const instance = instanceOf(size);
    const selection = {
      startPoint: [-1.5, -1.5],
      endPoint: [1.5, 1.5],
    } as unknown as BoxSelection;
    let selected = 0;
    const work = workDuring(instance.counts, () => {
      selected = selectFeaturesInBox(
        selection,
        instance.engine.context as unknown as EngineModeContext,
      ).count();
    });
    return { work, selected };
  });

  it('makes as many arrays and features to select every feature with a box', () => {
    expect(box(WORK_SIZES.small).selected).toBe(WORK_SIZES.small);
    expect(box(WORK_SIZES.large).selected).toBe(WORK_SIZES.large);
    expectNotProportional((size) => box(size).work.objectsCreated, 'the objects made');
  });

  /** Every feature selected, then the layer renamed, then the layer hidden */
  const followed = measured((size) => {
    const instance = instanceOf(size);
    const layerId = instance.draw.layers.list()[0].id;
    instance.draw.selection.set('feature', { layerIds: [layerId] });
    const before = instance.draw.selection.get().ids;
    const renamed = workDuring(instance.counts, () => {
      instance.draw.layers.update(layerId, { name: 'renamed' });
    });
    const kept = instance.draw.selection.get().ids === before;
    const hidden = workDuring(instance.counts, () => {
      instance.draw.layers.update(layerId, { visible: false });
    });
    return { renamed, kept, hidden, left: instance.draw.selection.get().ids.count() };
  });

  it('keeps the selection when the layer is renamed, and makes no feature for it', () => {
    expect(followed(WORK_SIZES.large).kept).toBe(true);
    expectNotProportional((size) => followed(size).renamed.objectsCreated, 'the objects made', {
      zero: true,
    });
  });

  it('empties the selection when the layer is hidden, without a feature for each', () => {
    expect(followed(WORK_SIZES.large).left).toBe(0);
    expectNotProportional((size) => followed(size).hidden.objectsCreated, 'the objects made');
  });
});

describe(WORK_SCENES.summarize, () => {
  /** Every feature summarized, as a panel of the selection does, its color read from a rule */
  const scene = measured((size) => {
    const instance = instanceOf(size);
    const { draw } = instance;
    const layerId = draw.layers.list()[0].id;
    draw.layers.update(layerId, {
      styleRule: { kind: 'categorical', property: 'kind', map: {}, other: '#ff0000' },
    });
    draw.selection.set('feature', { layerIds: [layerId] });
    let count = 0;
    let idsRead = instance.storeWork.calls.get('getRowId') ?? 0;
    const work = workDuring(instance.counts, () => {
      count = draw.features.summarize({ selection: true }).count;
    });
    idsRead = (instance.storeWork.calls.get('getRowId') ?? 0) - idsRead;
    if (count !== size) throw new Error(`${count} summarized of ${size}`);
    return { work, idsRead };
  });

  it('makes as many objects and reads no ID of a row, for 10,000 features as for 1,000', () => {
    expectNotProportional((size) => scene(size).work.objectsCreated, 'the objects made');
    expectNotProportional((size) => scene(size).idsRead, 'the IDs read from the rows', {
      zero: true,
    });
  });
});

describe(`${WORK_SCENES.summarize}, each with a value of its own`, () => {
  it('evaluates the rule up to the first color that differs, for 10,000 features as for 1,000', () => {
    const scene = measured((size) => {
      const instance = createCountedInstance();
      instances.push(instance);
      const { draw } = instance;
      draw.features.createMany(
        gridPoints(size).map((input, i) => ({ ...input, properties: { kind: `kind ${i}` } })),
      );
      const layerId = draw.layers.list()[0].id;
      draw.layers.update(layerId, {
        styleRule: {
          kind: 'categorical',
          property: 'kind',
          map: { 'kind 1': '#00ff00' },
          other: '#ff0000',
        },
      });
      return workDuring(instance.counts, () => {
        const { count, style } = draw.features.summarize({ layerIds: [layerId] });
        if (count !== size || style.pointColor !== undefined) throw new Error('not summarized');
      });
    });
    expectNotProportional((size) => scene(size).objectsCreated, 'the objects made');
  });
});

describe(WORK_SCENES.dragFrame, () => {
  /** The rows the drawing is told were written in place, and those it wrote into its chunks */
  type DragFrameWork = WorkCounts & {
    rowsTold: number;
    rowsWrittenInPlace: number;
    /**
     * The draw calls the frame of the drag adds to a frame of the selection before it, the draws
     * of the passes of the extents of the rows moved left out
     */
    addedDraws: number;
    /** The runs of the passes of the extents in the frame of the drag */
    passRuns: number;
    featuresWritten: number;
  };
  /** The draws and the runs of the passes of the extents of an instance so far */
  const passesOf = (instance: ReturnType<typeof instanceOf>) => {
    const extents = instance.engine.customLayer.getRowExtents();
    if (!extents) return { draws: 0, runs: 0 };
    const { passDraws: d, passRuns: r } = extents;
    return { draws: d.edge + d.gather + d.compact, runs: r.edge + r.gather + r.compact };
  };
  /** The draw calls of one frame, those of the passes of the extents left out, and their runs */
  const frameWithoutPasses = (instance: ReturnType<typeof instanceOf>) => {
    const before = passesOf(instance);
    const draws = frameDraws(instance);
    const after = passesOf(instance);
    return { draws: draws - (after.draws - before.draws), runs: after.runs - before.runs };
  };
  const scene = measured((size): DragFrameWork => {
    const instance = instanceOf(size);
    settle(instance);
    const at = pointOf(instance);
    instance.input.click(at);
    // The draw calls of a frame of the selection before the drag
    const still = frameWithoutPasses(instance).draws;
    const drag = createSyntheticDrag(instance.engine);
    drag.start(at);
    drag.move([at[0] + 0.05, at[1]]);
    instance.map.render();
    const renderer = instance.engine.customLayer.getTableRenderer();
    if (!renderer) throw new Error('the instance draws no rows');
    // The rows the drawing is told were written in place (by the sketch that moves the feature)
    let rowsTold = 0;
    const proto = TableLayerRenderer.prototype as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const rowsWritten = proto.rowsWritten;
    const told = vi.spyOn(proto, 'rowsWritten').mockImplementation(function (
      this: unknown,
      ...args: unknown[]
    ) {
      rowsTold += (args[1] as readonly unknown[]).length;
      return rowsWritten.apply(this, args);
    });
    const inPlace = renderer.stats.rowsWrittenInPlace;
    let store = { featuresRead: 0, featuresWritten: 0, calls: 0 };
    // One frame: a move of the pointer, then the drawing of the frame
    const work = workDuring(instance.counts, () => {
      store = storeWorkDuring(instance.storeWork, () => {
        drag.move([at[0] + 0.1, at[1]]);
        instance.map.render();
      });
    });
    told.mockRestore();
    if (instance.engine.context.store.getDragState()?.operation !== 'move') {
      throw new Error('the drag did not move the feature');
    }
    // The draw calls one more frame of the drag adds, measured without snapping: on the grid of
    // 10,000 points the pointer lands on a point, which draws the mark of the snap besides
    instance.draw.options.update({ snapping: { enabled: false } });
    drag.move([at[0] + 0.15, at[1]]);
    const frame = frameWithoutPasses(instance);
    const result = {
      ...work,
      rowsTold,
      rowsWrittenInPlace: renderer.stats.rowsWrittenInPlace - inPlace,
      addedDraws: frame.draws - still,
      passRuns: frame.runs,
      featuresWritten: store.featuresWritten,
    };
    drag.end([at[0] + 0.15, at[1]]);
    return result;
  });

  it('writes nothing in the middle: no notification and no feature written through the Store', () => {
    for (const size of [WORK_SIZES.small, WORK_SIZES.large]) {
      expect(scene(size).notifications, `the notifications at ${size}`).toBe(0);
      expect(scene(size).featuresWritten, `the features written at ${size}`).toBe(0);
    }
  });

  it('tells the drawing as many rows for a move of one feature', () => {
    expectNotProportional((size) => scene(size).rowsTold, 'the rows told', { zero: true });
  });

  it('writes as many rows in place for a move of one feature', () => {
    expectNotProportional((size) => scene(size).rowsWrittenInPlace, 'the rows written in place', {
      zero: true,
    });
  });

  it('makes as many objects for a move of one feature', () => {
    expectNotProportional((size) => scene(size).objectsCreated, 'the objects made');
  });

  it('adds no draw call to the frame for a move of one feature but those of the passes of the extents, run at most 3 times', () => {
    for (const size of [WORK_SIZES.small, WORK_SIZES.large]) {
      expect(scene(size).addedDraws, `the draw calls added at ${size}`).toBe(0);
      expect(scene(size).passRuns, `the runs of the passes at ${size}`).toBeLessThanOrEqual(3);
    }
  });
});

describe(WORK_SCENES.dragFrame, () => {
  /** What a drag of a layer selected made when it started, at a move of the pointer, and let go */
  interface LayerDragWork {
    start: number;
    move: number;
    release: number;
    /** The rows the drawing was told at the move of the pointer (one object made for each) */
    rowsTold: number;
    /** The features the drag moves, as drag.started names them */
    announced: number;
  }

  /**
   * A drag of the inside of the frame of a layer selected, every tenth feature of the half of it
   * away from where it is pressed locked when `locked` is true: the objects made when it starts, at one move of the pointer and when it is
   * let go of (not the frames drawn between), without snapping (which reads the features near the
   * pointer, as many as the grid puts there). The objects the drawing is told the rows with at the
   * move of the pointer are left out and counted apart (one per row: the drawing writes the rows
   * one at a time); the features drag.started names are counted apart too, by the listener, from
   * the set the event gives (no array of them is made)
   */
  const layerDrag = (locked: boolean) =>
    measured((size): LayerDragWork => {
      const instance = instanceOf(size);
      const { draw } = instance;
      const ids = draw.features.list().map((feature) => feature.id);
      if (locked) {
        draw.transact(() => {
          for (let i = ids.length / 2; i < ids.length; i += 10) {
            draw.features.update(ids[i], { locked: true });
          }
        });
      }
      draw.selection.set('layer', [draw.layers.list()[0].id]);
      draw.options.update({ snapping: { enabled: false } });
      settle(instance);
      // A feature that is not locked
      const pressed = draw.features.get(ids[5]);
      if (!pressed) throw new Error('no feature to press');
      const at = (pressed.geometry as GeoJSON.Point).coordinates as [number, number];
      // The pointer comes to the place before it presses there (the first event after a change
      // of the document tests what is under the pointer from every feature: its own scene)
      instance.input.move(at);
      // The set drag.started gives, counted once the start is measured (reading it is the work
      // of the listener, not of the drag)
      let announcedIds: IdSet | null = null;
      draw.on('drag.started', ({ featureIds }) => {
        announcedIds = featureIds;
      });
      const drag = createSyntheticDrag(instance.engine);
      let rowsTold = 0;
      const proto = TableLayerRenderer.prototype as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      const rowsWritten = proto.rowsWritten;
      const told = vi.spyOn(proto, 'rowsWritten').mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        rowsTold += (args[1] as readonly unknown[]).length;
        return rowsWritten.apply(this, args);
      });
      const start = workDuring(instance.counts, () => drag.start(at));
      const announced = (announcedIds as IdSet | null)?.count() ?? 0;
      const move = workDuring(instance.counts, () => drag.move([at[0] + 0.1, at[1]]));
      told.mockRestore();
      if (instance.engine.context.store.getDragState()?.operation !== 'move') {
        throw new Error('the drag did not move the layer');
      }
      const release = workDuring(instance.counts, () => drag.end([at[0] + 0.1, at[1]]));
      return {
        start: start.objectsCreated,
        move: move.objectsCreated - rowsTold,
        release: release.objectsCreated,
        rowsTold,
        announced,
      };
    });
  const plain = layerDrag(false);
  const withLocked = layerDrag(true);

  for (const [name, scene] of [
    ['a layer selected', plain],
    ['a layer selected with locked features', withLocked],
  ] as const) {
    it(`makes as many objects to start a drag of ${name}`, () => {
      expectNotProportional((size) => scene(size).start, 'the objects made', { zero: true });
    });

    it(`makes as many objects at a move of the pointer of a drag of ${name}`, () => {
      expectNotProportional((size) => scene(size).move, 'the objects made');
      // No row of the layer is told to the drawing: the shader moves the rows of the set
      expect(scene(WORK_SIZES.large).rowsTold).toBe(0);
    });

    it(`makes as many objects to let go of a drag of ${name}`, () => {
      expectNotProportional((size) => scene(size).release, 'the objects made');
    });
  }

  it('names the features that are not locked in drag.started', () => {
    expect(plain(WORK_SIZES.large).announced).toBe(WORK_SIZES.large);
    expect(withLocked(WORK_SIZES.large).announced).toBe(WORK_SIZES.large * 0.95);
  });
});

describe(WORK_SCENES.releasePart, () => {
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
  });

  /**
   * A drag of a layer selected let go of: the rows each part of its write wrote, and the
   * notifications of the Store per part. The rows written take their time once they are told
   */
  const release = async (size: number) => {
    const instance = instanceOf(size);
    const { draw, counts } = instance;
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    settle(instance);
    const at = pointOf(instance);
    const drag = createSyntheticDrag(instance.engine);
    drag.start(at);
    drag.move([at[0] + 0.1, at[1]]);
    let written = counts.rowsWritten;
    let parts = 0;
    const stop = draw.document.subscribe(() => {
      parts += 1;
      clock += (counts.rowsWritten - written) * ROW_TIME;
      written = counts.rowsWritten;
    });
    const before = counts.notifications;
    const run = await runInParts({
      counts,
      run: () => {
        drag.end([at[0] + 0.1, at[1]]);
        return draw.waitForWrites();
      },
      frame: () => instance.map.render(),
    });
    stop();
    const moved = draw.features.list()[5].geometry as GeoJSON.Point;
    if (moved.coordinates[0] === at[0]) throw new Error('the layer was not written');
    return { run, perPart: (counts.notifications - before) / Math.max(parts, 1) };
  };

  it('writes at most a batch of rows in a part, and notifies as often in a part, for a layer of 10,000 features as for one of 1,000', {
    timeout: testTimeout(60_000),
  }, async () => {
    const perPart = new Map<number, number>();
    for (const size of [WORK_SIZES.small, WORK_SIZES.large]) {
      const { run, perPart: notified } = await release(size);
      expectPartsWithin(run, BULK_BATCH_MAX);
      expect(run.parts.reduce((sum, part) => sum + part, 0)).toBe(size);
      perPart.set(size, notified);
    }
    expectNotProportional((size) => perPart.get(size) ?? 0, 'the notifications of a part');
  });

  /** The reads of the reader of the rows as drawn that a frame counts */
  const ROW_READS = ['geometryOf', 'boxOf', 'indexedBox', 'numberOf'] as const;

  /**
   * A drag of a layer selected let go of, and the selection cleared at once: each part of its
   * write, then one frame. What the frames after the parts do, per part: the rows the reader of
   * the rows as drawn read, the objects made, and the features the sketches were asked about.
   * Each feature written takes its time, so that the parts are as large at both sizes
   */
  const releaseWithoutSelection = measured(async (size: number) => {
    const instance = instanceOf(size);
    const { draw, counts } = instance;
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    draw.options.update({ snapping: { enabled: false } });
    settle(instance);
    const at = pointOf(instance);
    const drag = createSyntheticDrag(instance.engine);
    drag.start(at);
    drag.move([at[0] + 0.1, at[1]]);
    instance.map.render();
    const document = instance.engine.context.store;
    const update = document.updateFeature.bind(document);
    vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
      clock += ROW_TIME;
      return update(...args);
    });
    const renderer = instance.engine.customLayer.getTableRenderer();
    if (!renderer) throw new Error('the instance draws no rows');
    const rows = renderer.rowsRead;
    let read = 0;
    for (const name of ROW_READS) {
      const own = rows[name] as (...args: unknown[]) => unknown;
      vi.spyOn(rows, name).mockImplementation(function (this: unknown, ...args: unknown[]) {
        read += 1;
        return own.apply(this, args);
      } as never);
    }
    const asked = vi.spyOn(Sketches.prototype, 'drawnEditOf');
    let done = false;
    drag.end([at[0] + 0.1, at[1]]);
    draw.selection.clear();
    void draw.waitForWrites().then(() => {
      done = true;
    });
    let parts = 0;
    const frames = { read: 0, objects: 0, asked: 0 };
    while (!done) {
      if (parts > 1_000) throw new Error('the write did not end');
      await vi.advanceTimersByTimeAsync(1);
      parts += 1;
      const before = { read, asked: asked.mock.calls.length };
      frames.objects += workDuring(counts, () => instance.map.render()).objectsCreated;
      frames.read += read - before.read;
      frames.asked += asked.mock.calls.length - before.asked;
    }
    asked.mockRestore();
    const moved = draw.features.list()[5].geometry as GeoJSON.Point;
    if (moved.coordinates[0] === at[0]) throw new Error('the layer was not written');
    return {
      parts,
      read: frames.read / parts,
      objects: frames.objects / parts,
      asked: frames.asked / parts,
    };
  });

  it('reads as many rows as drawn, makes as many objects and asks the sketches as often in the frame after a part, with the selection cleared, for a layer of 10,000 features as for one of 1,000', {
    timeout: testTimeout(120_000),
  }, async () => {
    const small = await releaseWithoutSelection(WORK_SIZES.small);
    const large = await releaseWithoutSelection(WORK_SIZES.large);
    expect(large.parts).toBeGreaterThan(small.parts);
    const of = (key: 'read' | 'objects' | 'asked') => (size: number) =>
      (size === WORK_SIZES.small ? small : large)[key];
    expectNotProportional(of('read'), 'the rows read through the reader of the rows as drawn');
    expectNotProportional(of('objects'), 'the objects made');
    expectNotProportional(of('asked'), 'the features the sketches were asked about');
  });
});

describe(WORK_SCENES.receiveChange, () => {
  const scene = measured((size): WorkCounts => {
    const instance = instanceOf(size);
    const id = instance.draw.features.list()[5].id;
    // Written to the Store directly, as a change made outside the instance
    return workDuring(instance.counts, () => writeChanged(instance.store, id));
  });

  it('makes as many features for a change of one feature', () => {
    expectNotProportional((size) => scene(size).objectsCreated, 'the features made');
  });

  it('notifies as often', () => {
    expectNotProportional((size) => scene(size).notifications, 'the notifications');
  });
});

describe(WORK_SCENES.deleteLayer, () => {
  it('notifies as often in a part for a layer of 10,000 features as for one of 1,000', async () => {
    // The deletion is written in parts, whose number grows with the features: what does not grow
    // is the number of notifications a part gives
    const perPart = new Map<number, number>();
    for (const size of [WORK_SIZES.small, WORK_SIZES.large]) {
      const instance = instanceOf(size);
      const layer = instance.draw.layers.list()[0];
      let parts = 0;
      const stop = instance.draw.document.subscribe(() => {
        parts += 1;
      });
      const before = instance.counts.notifications;
      await instance.draw.layers.delete(layer.id);
      stop();
      perPart.set(size, (instance.counts.notifications - before) / Math.max(parts, 1));
    }
    expectNotProportional((size) => perPart.get(size) ?? 0, 'the notifications of a part');
  });
});

// The features the instance reads and writes through its Store, counted by the Store it is given
// (`createCountingStore`) whatever the marks of the library count. Only the amounts that do not
// grow with the number of features today are here.

describe(WORK_SCENES.receiveChange, () => {
  const scene = measured((size) => {
    const instance = instanceOf(size);
    const id = instance.draw.features.list()[5].id;
    // Written to the Store itself, not through the wrapper the instance was given
    return storeWorkDuring(instance.storeWork, () => writeChanged(instance.store, id));
  });

  it('reads as many features through the Store for a change of one feature', () => {
    expectNotProportional(
      (size) => scene(size).featuresRead,
      'the features read through the Store',
    );
  });
});
