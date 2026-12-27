// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of the set of features a drag of a layer of 100,000 points names, on an instance
 *
 * - When it starts, the drag copies the references of the rows of the layer once, into the one
 *   set it makes of them, and makes no feature and no array of IDs
 * - While the pointer moves, it makes no set and reads no ID: each drag.changed carries the set
 *   drag.started gave, and its sketch tells the drawing the set itself
 * - A feature taken out of it (`draw.drag.remove`) is left out of the layer its sketch names
 *   (`exceptIds`), with no set of the IDs of the layer: the rows but that one are copied once into
 *   the set its events carry from then on, and the moves after it make nothing
 * - A feature taken out of a drag of features selected by their IDs makes one array and one set
 *   too: the set its sketch names from then on is the set its events carry
 * - The IDs read are counted by the counting Store under the instance (each method of the Store
 *   and of its tables the instance calls), not by spies on the objects it wraps
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { IdSet } from '../../api/model.js';
import type { Feature } from '../../index.js';
import type { InstanceDocument } from '../../store/document-access.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  type StoreWork,
  testTimeout,
} from '../../test-utils.js';

/** The number of points of the layer */
const SIZE = 100_000;

/** What was made while something ran */
interface Made {
  /** Arrays of 32-bit integers of the length of the layer, made or copied */
  arrays: number;
  /** Sets of features */
  sets: number;
  /** Features */
  features: number;
  /** IDs of rows read one by one, or arrays of IDs */
  ids: number;
}

/**
 * What was made while `fn` ran: the arrays of the length of the layer (the references of its
 * rows), and the calls of the entries of the document that make a set of features, a feature or
 * the IDs of rows
 */
function madeDuring(store: InstanceDocument, work: StoreWork, fn: () => void, size = SIZE): Made {
  const spies = (names: readonly string[], on: object = store) =>
    names.map((name) => vi.spyOn(on as Record<string, () => unknown>, name));
  const sets = spies([
    'featureSetOfRows',
    'featureSetOf',
    'featureSetWithoutRows',
    'shownFeatureSetOf',
  ]);
  const features = spies([
    'getFeature',
    'listFeatures',
    'listFeaturesInOrder',
    'iterateFeatures',
    'featuresMatchingSample',
  ]);
  const ids = spies(['listGroupFeatureIds', 'findFeatureIdsInBox']);
  const rowIds = () => work.calls.get('getRowId') ?? 0;
  const rowIdsBefore = rowIds();
  const Int32 = globalThis.Int32Array;
  const { slice } = Int32.prototype;
  const from = Int32.from.bind(Int32);
  let arrays = 0;
  const counted = <T extends Int32Array>(made: T): T => {
    if (made.length >= size) arrays += 1;
    return made;
  };
  globalThis.Int32Array = new Proxy(Int32, {
    construct: (target, args, newTarget) =>
      counted(Reflect.construct(target, args, newTarget) as Int32Array),
  });
  Int32.prototype.slice = function (this: Int32Array, ...args: [number?, number?]) {
    return counted(slice.apply(this, args));
  };
  Int32.from = ((...args: Parameters<typeof from>) => counted(from(...args))) as typeof from;
  try {
    fn();
  } finally {
    globalThis.Int32Array = Int32;
    Int32.prototype.slice = slice;
    Int32.from = from;
  }
  const calls = (list: { mock: { calls: unknown[] } }[]) =>
    list.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
  const made = {
    arrays,
    sets: calls(sets),
    features: calls(features),
    ids: calls(ids) + rowIds() - rowIdsBefore,
  };
  vi.restoreAllMocks();
  return made;
}

describe('the set of features a drag of a layer of 100,000 points names', () => {
  let instance: ReturnType<typeof createCountedInstance>;
  let started: IdSet | null = null;
  const changed: IdSet[] = [];
  let start: Made;
  let moves: Made;
  let removal: Made;
  let afterRemoval: Made;
  let sketchTarget: unknown = null;

  beforeAll(() => {
    instance = createCountedInstance();
    const { draw } = instance;
    draw.features.createMany(gridPoints(SIZE));
    instance.map.render();
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    draw.options.update({ snapping: { enabled: false } });
    for (let frame = 0; frame < 20 && draw.hasPendingWork(); frame++) instance.map.render();
    const pressed = draw.features.iterate().next().value;
    if (!pressed) throw new Error('no feature to press');
    const at = (pressed.geometry as GeoJSON.Point).coordinates as [number, number];
    instance.input.move(at);
    draw.on('drag.started', ({ featureIds }) => {
      started = featureIds;
    });
    draw.on('drag.changed', ({ featureIds }) => {
      changed.push(featureIds);
    });
    const store = instance.engine.context.store;
    const drag = createSyntheticDrag(instance.engine);
    start = madeDuring(store, instance.storeWork, () => drag.start(at));
    moves = madeDuring(store, instance.storeWork, () => {
      for (let i = 1; i <= 100; i++) drag.move([at[0] + i / 1000, at[1]]);
    });
    // A feature taken out of the drag, then 100 moves more
    removal = madeDuring(store, instance.storeWork, () => {
      draw.drag.remove([pressed.id]);
    });
    const sketch = draw.sketches.list()[0];
    sketchTarget = sketch?.edit.kind === 'transform' ? sketch.edit.target : null;
    afterRemoval = madeDuring(store, instance.storeWork, () => {
      for (let i = 101; i <= 200; i++) drag.move([at[0] + i / 1000, at[1]]);
    });
    drag.end([at[0] + 0.3, at[1]]);
  }, testTimeout(120_000));

  afterAll(() => {
    instance.draw.destroy();
  });

  it('is made once when it starts, from one copy of the references of the rows', () => {
    expect(started?.count()).toBe(SIZE);
    // The copy of the references, read from the layer, and the read of their lock flags (which
    // copies the references it is given)
    expect(start).toEqual({ arrays: 2, sets: 1, features: 0, ids: 0 });
  });

  it('is not made again over 100 moves of the pointer, and each drag.changed carries it', () => {
    expect(changed.slice(0, 100)).toHaveLength(100);
    for (const featureIds of changed.slice(0, 100)) expect(featureIds).toBe(started);
    // The arrays of the moves are those of the drawing, told every row of the layer at each
    expect({ ...moves, arrays: undefined }).toEqual({ sets: 0, features: 0, ids: 0 });
  });

  it('leaves a feature taken out of it with the set of the layer it names, and reads no ID', () => {
    // The sketch names the layer but the feature taken out, with no set of the IDs of the layer
    expect(sketchTarget).toEqual({
      layerIds: [instance.draw.layers.list()[0].id],
      exceptIds: expect.objectContaining({ count: expect.any(Function) }),
    });
    expect((sketchTarget as { exceptIds: IdSet }).exceptIds.count()).toBe(1);
    expect(changed[100]?.count()).toBe(SIZE - 1);
    // The rows but the one taken out, copied once into the one set its events carry from then on
    expect(removal).toEqual({ arrays: 1, sets: 1, features: 0, ids: 0 });
    expect(changed.slice(101)).toHaveLength(100);
    for (const featureIds of changed.slice(101)) expect(featureIds).toBe(changed[100]);
    expect({ ...afterRemoval, arrays: undefined }).toEqual({ sets: 0, features: 0, ids: 0 });
  });
});

describe('the set of features a drag of 20,000 features selected by their IDs names', () => {
  it('is made once when a feature is taken out of it, for its sketch and its events', {
    timeout: testTimeout(120_000),
  }, () => {
    const size = 20_000;
    const instance = createCountedInstance();
    const { draw } = instance;
    try {
      draw.features.createMany(gridPoints(size));
      instance.map.render();
      const ids = [...draw.features.iterate()].map((feature) => feature.id);
      draw.selection.set('feature', ids);
      draw.options.update({ snapping: { enabled: false } });
      for (let frame = 0; frame < 20 && draw.hasPendingWork(); frame++) instance.map.render();
      const pressed = draw.features.get(ids[0]) as Feature;
      const at = (pressed.geometry as GeoJSON.Point).coordinates as [number, number];
      instance.input.move(at);
      const changed: IdSet[] = [];
      draw.on('drag.changed', ({ featureIds }) => {
        changed.push(featureIds);
      });
      const store = instance.engine.context.store;
      const drag = createSyntheticDrag(instance.engine);
      drag.start(at);
      drag.move([at[0] + 0.001, at[1]]);
      const removal = madeDuring(
        store,
        instance.storeWork,
        () => {
          draw.drag.remove([ids[1]]);
        },
        size,
      );
      const sketch = draw.sketches.list()[0];
      const target = sketch?.edit.kind === 'transform' ? sketch.edit.target : null;
      expect(removal).toEqual({ arrays: 1, sets: 1, features: 0, ids: 0 });
      const last = changed[changed.length - 1];
      expect(last.count()).toBe(size - 1);
      expect(target).toBe(last);
      drag.end([at[0] + 0.01, at[1]]);
    } finally {
      draw.destroy();
    }
  });
});
