// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows a drag of the selection starts with, read without reading them one by one
 *
 * - The reads are counted by the counting Store under an instance (each method of the Store and of
 *   its tables called by the instance), not by spies on the objects it wraps
 * - When it starts, a drag of a layer or of a group reads no ID and no row one by one (the runs of
 *   one layer of its rows come from the reading of the selection, and their locks are read once a
 *   run); a drag of features named by their IDs of one layer reads their rows at once, as rows of
 *   that layer, and no row one by one and no ID
 * - Over the moves of the pointer, whatever the selection, it reads no ID and no row one by one
 * - After each change of the list of the changes that may change its rows, whatever the selection,
 *   the reads the drag adds do not grow with the rows (the same at twice the rows): it reads no ID
 *   and no row one by one, but the rows a restore brings back. The reads it adds are those of the
 *   instance with the drag less those of the same instance without it, and less the IDs the sets
 *   of IDs copy of their rows deleted (the work of the sets, which the change tells)
 * - After a random list of those changes, a restore of a feature deleted among them, the features
 *   a drag changes are those it started with that are there and not locked, as the document says
 * - A feature deleted and restored comes back into the features a drag changes, and the rows of
 *   that set are as many as its IDs; restored after another feature was taken out of the drag, it
 *   is drawn moved too
 * - A feature taken out of a drag, deleted (and another taken out, or not) and restored stays out
 *   of what its sketch draws moved, of the features it changes and of its write
 * - A selection of features that goes from layer to layer reads the locks of one run of rows per
 *   layer
 * - A feature created while a row of a drag is deleted reads no lock again, unless it brings a row
 *   of the drag back
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { RowIdSet } from '../../api/impl/row-id-set.js';
import type { IdSet } from '../../api/model.js';
import type { Draw, FeatureValues } from '../../index.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  DRAG_ROW_CHANGES,
  type DragRowChange,
  fillDragRowDocument,
  gridPoints,
  testTimeout,
} from '../../test-utils.js';

/** The points of the document: more than a selection of rows drawn one by one holds, by half */
const SIZE = 2_500;

/** How the drag selects what it moves */
const SELECTIONS = {
  'a layer': (draw: Draw) => draw.selection.set('layer', ['la']),
  'a group': (draw: Draw) => draw.selection.set('group', ['g1']),
  'features by their IDs': (draw: Draw, size: number) =>
    draw.selection.set(
      'feature',
      Array.from({ length: size }, (_, i) => `p${i}`),
    ),
} as const;
type SelectionName = keyof typeof SELECTIONS;

/** The method itself: a test makes several scenes, and each puts its spy in place of the last */
const rowsDeleted = RowIdSet.prototype.rowsDeleted;

/** The reads of IDs and of one row, counted */
interface Reads {
  ids: number;
  rows: number;
}

/**
 * An instance with the document of the changes, the selection made and drawn, and what reads its
 * Store, the IDs the sets copy of their rows deleted left out
 */
function scene(selection: SelectionName, size: number) {
  const instance = createCountedInstance();
  const { draw, storeWork } = instance;
  draw.options.update({ snapping: { enabled: false } });
  fillDragRowDocument(draw, size);
  instance.map.render();
  SELECTIONS[selection](draw, size);
  for (let frame = 0; frame < 20 && draw.hasPendingWork(); frame++) instance.map.render();
  const ids = () => storeWork.calls.get('getRowId') ?? 0;
  let copied = 0;
  vi.spyOn(RowIdSet.prototype, 'rowsDeleted').mockImplementation(function (
    this: RowIdSet,
    ...args: Parameters<typeof rowsDeleted>
  ) {
    const before = ids();
    try {
      return rowsDeleted.apply(this, args);
    } finally {
      copied += ids() - before;
    }
  });
  const reads = (): Reads => ({
    ids: ids() - copied,
    rows: storeWork.calls.get('getRowType') ?? 0,
  });
  const at = gridPoints(size)[0].geometry.coordinates;
  return { instance, draw, reads, at, drag: createSyntheticDrag(instance.engine) };
}

/** The reads while `fn` runs */
async function readsDuring(reads: () => Reads, fn: () => unknown): Promise<Reads> {
  const before = reads();
  await fn();
  const after = reads();
  return { ids: after.ids - before.ids, rows: after.rows - before.rows };
}

/** The reads of a change on a document of a size, with a drag going on or not */
async function readsOfChange(
  selection: SelectionName,
  change: DragRowChange,
  size: number,
  dragging: boolean,
): Promise<Reads> {
  const { draw, reads, at, drag } = scene(selection, size);
  try {
    if (dragging) drag.start(at);
    return await readsDuring(reads, () => DRAG_ROW_CHANGES[change](draw, size));
  } finally {
    if (dragging) drag.end([at[0] + 0.01, at[1]]);
    draw.destroy();
  }
}

/** The reads the drag adds to a change, on a document of a size */
async function readsOfDrag(
  selection: SelectionName,
  change: DragRowChange,
  size: number,
): Promise<Reads> {
  const dragging = await readsOfChange(selection, change, size, true);
  const without = await readsOfChange(selection, change, size, false);
  return { ids: dragging.ids - without.ids, rows: dragging.rows - without.rows };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the reads of the rows a drag of the selection starts with', () => {
  for (const selection of Object.keys(SELECTIONS) as SelectionName[]) {
    it(`of ${selection}, when it starts`, async () => {
      const { draw, reads, at, drag } = scene(selection, SIZE);
      let started = 0;
      draw.on('drag.started', ({ featureIds }) => {
        started = featureIds.count();
      });
      const start = await readsDuring(reads, () => drag.start(at));
      drag.end([at[0] + 0.01, at[1]]);
      draw.destroy();
      expect(started).toBeGreaterThan(1_000);
      expect(start.ids).toBe(0);
      // The rows of a selection of features by their IDs, of one layer, read at once
      expect(start.rows).toBe(0);
    });

    it(`of ${selection}, over 100 moves of the pointer`, async () => {
      const { draw, reads, at, drag } = scene(selection, SIZE);
      drag.start(at);
      const moves = await readsDuring(reads, () => {
        for (let i = 1; i <= 100; i++) drag.move([at[0] + i / 1000, at[1]]);
      });
      drag.end([at[0] + 0.2, at[1]]);
      draw.destroy();
      // Its sketch names the set it started with, which the drawing reads the rows of as they are
      expect(moves).toEqual({ ids: 0, rows: 0 });
    });

    for (const change of Object.keys(DRAG_ROW_CHANGES) as DragRowChange[]) {
      it(`of ${selection}, after a change that ${change}`, {
        timeout: testTimeout(30_000),
      }, async () => {
        // What the drag adds does not grow with the rows (the rows a restore brings back, read
        // one by one, are the same at both sizes)
        const small = await readsOfDrag(selection, change, SIZE);
        const large = await readsOfDrag(selection, change, SIZE * 2);
        expect(large.ids).toBeLessThanOrEqual(Math.max(0, small.ids));
        expect(large.rows).toBeLessThanOrEqual(Math.max(0, small.rows));
      });
    }
  }
});

/** A random number from 0 up to 1, from a seed */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What a step that takes a feature out of the drag returns */
const TAKEN_OUT = Symbol('taken out');

/** The values the deletions of a random list kept, which a restore gives back */
type Deleted = FeatureValues[];

/** Deletes a feature, keeping the values a restore gives back */
function deleteKept(draw: Draw, id: string, deleted: Deleted): void {
  const stop = draw.document.subscribe(
    (change) => {
      if (change.previousValues) deleted.push(change.previousValues);
    },
    { previousValues: true },
  );
  try {
    draw.features.delete(id);
  } finally {
    stop();
  }
}

/** The changes of the random lists, each on a feature drawn at random */
const STEPS: readonly ((draw: Draw, id: string, deleted: Deleted) => unknown)[] = [
  (draw, id, deleted) => deleteKept(draw, id, deleted),
  // The feature deleted last given back with its row
  (draw, _id, deleted) => {
    const values = deleted.pop();
    return values && draw.features.restore([values]);
  },
  (draw, id) => draw.features.update(id, { locked: true }),
  (draw, id) => draw.features.update(id, { locked: false }),
  (draw, id) => draw.features.move(id, { layerId: 'lb' }),
  (draw, id) => draw.features.move(id, { layerId: 'la' }),
  (draw, id) => draw.features.move(id, { groupId: 'g1' }),
  (draw, id) => draw.features.move(id, { groupId: null }),
  (draw) => draw.groups.has('g1') && draw.groups.update('g1', { locked: true }),
  (draw) => draw.groups.has('g1') && draw.groups.update('g1', { locked: false }),
  (draw) => draw.groups.has('g1') && draw.groups.move('g1', { layerId: 'lb' }),
  (draw) => draw.groups.has('g1') && draw.groups.move('g1', { layerId: 'la' }),
  (draw) => draw.layers.update('lb', { locked: true }),
  (draw) => draw.layers.update('lb', { locked: false }),
  (draw, id) => draw.features.update(id, { visible: false }),
  (draw) =>
    draw.features.create({
      type: 'Point',
      layerId: 'la',
      geometry: { type: 'Point', coordinates: [0.5, 0.5] },
    }),
  (draw, id) => {
    draw.drag.remove([id]);
    return TAKEN_OUT;
  },
];

/** Whether a feature is there and not locked, by itself, its group or its layer */
function free(draw: Draw, id: string): boolean {
  const feature = draw.features.get(id);
  if (!feature) return false;
  if (feature.locked) return false;
  if (feature.groupId !== undefined && draw.groups.get(feature.groupId)?.locked) return false;
  return draw.layers.get(feature.layerId)?.locked !== true;
}

describe('the features a drag changes after random changes of its rows', () => {
  const size = 40;
  for (const selection of Object.keys(SELECTIONS) as SelectionName[]) {
    for (let seed = 1; seed <= 20; seed++) {
      it(`of ${selection}, with the seed ${seed}`, async () => {
        const random = mulberry32(seed);
        const { draw, at, drag } = scene(selection, size);
        let started: string[] = [];
        let now: string[] = [];
        draw.on('drag.started', ({ featureIds }) => {
          started = featureIds.toArray();
          now = started;
        });
        draw.on('drag.changed', ({ featureIds }) => {
          now = featureIds.toArray();
        });
        drag.start(at);
        // The features taken out of the drag
        const out = new Set<string>();
        const deleted: Deleted = [];
        const all = Array.from({ length: size }, (_, i) => `p${i}`).filter((id) => id !== 'p0');
        for (let step = 0; step < 6; step++) {
          const id = all[Math.floor(random() * all.length)];
          try {
            const done = await STEPS[Math.floor(random() * STEPS.length)](draw, id, deleted);
            if (done === TAKEN_OUT) out.add(id);
          } catch {
            // A change refused (a feature already deleted) changes nothing
          }
          drag.move([at[0] + (step + 1) / 1000, at[1]]);
          const expected = started.filter((id) => free(draw, id) && !out.has(id));
          if (expected.length === 0) break;
          expect([...now].sort(), `after the change ${step + 1}`).toEqual([...expected].sort());
        }
        drag.end([at[0] + 0.01, at[1]]);
        draw.destroy();
      });
    }
  }
});

describe('the rows of a drag of the selection', () => {
  for (const selection of Object.keys(SELECTIONS) as SelectionName[]) {
    it(`of ${selection} give back a feature deleted and restored, with as many rows as IDs`, async () => {
      const { instance, draw, at, drag } = scene(selection, 40);
      const store = instance.engine.context.store;
      let now: IdSet | null = null;
      draw.on('drag.started', ({ featureIds }) => {
        now = featureIds;
      });
      draw.on('drag.changed', ({ featureIds }) => {
        now = featureIds;
      });
      try {
        drag.start(at);
        await DRAG_ROW_CHANGES['deletes a feature and restores it'](draw, 40);
        drag.move([at[0] + 0.001, at[1]]);
        const featureIds = now as IdSet | null;
        expect(featureIds?.has('p1')).toBe(true);
        const rows = store.rowsOfFeatureSet(featureIds as IdSet);
        expect(rows.length).toBe(featureIds?.count());
        expect(Array.from(rows)).toContain(store.getTables().getRowRef('p1'));
        drag.end([at[0] + 0.01, at[1]]);
      } finally {
        draw.destroy();
      }
    });
  }

  for (const selection of Object.keys(SELECTIONS) as SelectionName[]) {
    it(`of ${selection} draw moved a feature deleted, then restored after another was taken out`, async () => {
      const { instance, draw, at, drag } = scene(selection, 40);
      let now: IdSet | null = null;
      draw.on('drag.changed', ({ featureIds }) => {
        now = featureIds;
      });
      try {
        drag.start(at);
        const values: FeatureValues[] = [];
        const stop = draw.document.subscribe(
          (change) => {
            if (change.previousValues) values.push(change.previousValues);
          },
          { previousValues: true },
        );
        draw.features.delete('p1');
        stop();
        drag.move([at[0] + 0.001, at[1]]);
        expect(draw.drag.remove(['p2'])).toBe(true);
        await draw.features.restore(values);
        drag.move([at[0] + 0.002, at[1]]);
        const featureIds = now as IdSet | null;
        // The feature restored is in the features it changes and in what its sketch draws moved
        expect(featureIds?.has('p1')).toBe(true);
        expect(featureIds?.has('p2')).toBe(false);
        expect(instance.engine.drawn.drawsElsewhere('p1')).toBe(true);
        expect(instance.engine.drawn.drawsElsewhere('p2')).toBe(false);
        drag.end([at[0] + 0.01, at[1]]);
      } finally {
        draw.destroy();
      }
    });
  }

  for (const selection of Object.keys(SELECTIONS) as SelectionName[]) {
    for (const again of [false, true]) {
      const name = again
        ? 'taken out, deleted, another taken out, then restored'
        : 'taken out, deleted, then restored';
      it(`of ${selection} leave out of the sketch, the events and the write a feature ${name}`, async () => {
        const { instance, draw, at, drag } = scene(selection, 40);
        let operationId: number | null = null;
        let now: IdSet | null = null;
        let ended: IdSet | null = null;
        draw.on('drag.started', (payload) => {
          operationId = payload.operationId;
          now = payload.featureIds;
        });
        draw.on('drag.changed', ({ featureIds }) => {
          now = featureIds;
        });
        draw.on('drag.ended', ({ featureIds }) => {
          ended = featureIds;
        });
        const written = new Set<string>();
        draw.document.subscribe((change) => {
          if (change.operationId !== operationId) return;
          for (const id of change.features.updated.iterate()) written.add(id);
        });
        try {
          drag.start(at);
          drag.move([at[0] + 0.001, at[1]]);
          expect(draw.drag.remove(['p2'])).toBe(true);
          const values: FeatureValues[] = [];
          const stop = draw.document.subscribe(
            (change) => {
              if (change.previousValues) values.push(change.previousValues);
            },
            { previousValues: true },
          );
          draw.features.delete('p2');
          stop();
          if (again) expect(draw.drag.remove(['p3'])).toBe(true);
          // A frame reads the rows its sketch names while the feature is deleted
          instance.map.render();
          await draw.features.restore(values);
          drag.move([at[0] + 0.002, at[1]]);
          const { drawn } = instance.engine;
          const featureIds = now as IdSet | null;
          expect(drawn.drawsElsewhere('p2'), 'p2 drawn moved').toBe(false);
          expect(featureIds?.has('p2'), 'p2 changed').toBe(false);
          expect(drawn.drawsElsewhere('p5'), 'p5 drawn moved').toBe(true);
          expect(featureIds?.has('p5'), 'p5 changed').toBe(true);
          if (again) {
            expect(drawn.drawsElsewhere('p3')).toBe(false);
            expect(featureIds?.has('p3')).toBe(false);
          }
          drag.end([at[0] + 0.01, at[1]]);
          await draw.waitForWrites();
          const told = (ended as IdSet | null)?.toArray() ?? [];
          expect([...written].sort(), 'written').toEqual([...told].sort());
          expect(written.has('p2')).toBe(false);
          expect(written.has('p5')).toBe(true);
        } finally {
          draw.destroy();
        }
      });
    }
  }

  it('read no lock again for a feature created while a row of them is deleted', () => {
    const { instance, draw, at, drag } = scene('a layer', 40);
    try {
      drag.start(at);
      draw.features.delete('p1');
      const store = instance.engine.context.store;
      const locks = vi.spyOn(store, 'lockedRowsOf');
      draw.features.create({
        type: 'Point',
        layerId: 'lb',
        geometry: { type: 'Point', coordinates: [0.5, 0.5] },
      });
      expect(locks).not.toHaveBeenCalled();
      drag.end([at[0] + 0.01, at[1]]);
    } finally {
      draw.destroy();
    }
  });

  it('of features that go from layer to layer read the locks of one run per layer', () => {
    const size = 400;
    const instance = createCountedInstance();
    const { draw } = instance;
    try {
      draw.options.update({ snapping: { enabled: false } });
      fillDragRowDocument(draw, size);
      // Every other feature in the layer lb: the selection goes from layer to layer
      for (let i = 1; i < size; i += 2) draw.features.move(`p${i}`, { layerId: 'lb' });
      instance.map.render();
      draw.selection.set(
        'feature',
        Array.from({ length: size }, (_, i) => `p${i}`),
      );
      const store = instance.engine.context.store;
      const runs: number[] = [];
      const lockedRowsOf = store.lockedRowsOf.bind(store);
      vi.spyOn(store, 'lockedRowsOf').mockImplementation((list) => {
        runs.push(list.length);
        return lockedRowsOf(list);
      });
      let started = 0;
      draw.on('drag.started', ({ featureIds }) => {
        started = featureIds.count();
      });
      const at = gridPoints(size)[0].geometry.coordinates;
      const drag = createSyntheticDrag(instance.engine);
      drag.start(at);
      drag.end([at[0] + 0.01, at[1]]);
      expect(started).toBe(size);
      expect(runs[0]).toBe(2);
    } finally {
      draw.destroy();
    }
  });
});
