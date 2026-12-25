// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The locks of the rows of the sets of motion, read at once for the rows whose sets are written,
 * and whether a row keeps its shape, read from its type: a locked row gets no set (by its own
 * flag, its group or its layer), and a row of a set gets the bit of keeping its shape from its
 * type and its feature, as when each row was read alone
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeatureTypeDefinition } from '../../api/extension/feature-type.js';
import type { ExtensionsCollections } from '../../api/extensions.js';
import { registeredTypeOf } from '../../api/impl/extensions.js';
import { type FeatureSample, sampleOf } from '../../shared/feature-sample.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { createFieldsReader, createFieldsResolver } from '../../shared/transform-fields.js';
import { drawnRowsOf, type RowGroup } from '../../store/built-in/drawn-rows.js';
import { type LayerRun, ROW_FREE, ROW_GONE, ROW_LOCKED } from '../../store/document-access.js';
import type { Feature } from '../../store/types.js';
import {
  createCountedInstance,
  createTestEdits,
  documentSketches,
  gridPoints,
  NO_LOCKS,
} from '../../test-utils.js';
import {
  ROW_STATE_KEEPS_SHAPE,
  ROW_STATE_MOTION_MASK,
  ROW_STATE_MOTION_SHIFT,
} from '../renderers/row-state.js';
import { createDrawnShapes } from './drawn-shapes.js';
import { SetLocks } from './set-locks.js';

/** A run of the rows of references (the layer is not read) */
const runOf = (...rows: number[]): LayerRun => ({ layerId: 'l', rows: Int32Array.from(rows) });

/** The locks of runs as `lockedRowsOf` gives them, from the lock of each reference */
function lockedRowsOf(locks: ReadonlyMap<number, number>) {
  return vi.fn((runs: readonly LayerRun[]) =>
    runs.map(({ rows }) => Uint8Array.from(rows, (ref) => locks.get(ref) ?? ROW_FREE)),
  );
}

describe('the locks of the rows of the sets of motion', () => {
  it('read the rows of runs at once, none of them alone, and a row deleted alone', () => {
    const alone = vi.fn((ref: number) => ref === 3);
    const runs = lockedRowsOf(
      new Map([
        [2, ROW_LOCKED],
        [3, ROW_GONE],
      ]),
    );
    const locks = new SetLocks(alone, runs);
    locks.readRuns([runOf(1, 2), runOf(3)], 0);
    expect(runs).toHaveBeenCalledTimes(1);
    expect([locks.locked(1, 0), locks.locked(2, 0)]).toEqual([false, true]);
    expect(alone).not.toHaveBeenCalled();
    // A row deleted is read alone (a deleted row kept has its lock), once
    expect([locks.locked(3, 0), locks.locked(3, 0)]).toEqual([true, true]);
    expect(alone).toHaveBeenCalledTimes(1);
  });

  it('read a row again alone once the locks may have changed, or once cleared', () => {
    const alone = vi.fn(() => true);
    const locks = new SetLocks(alone, lockedRowsOf(new Map()));
    locks.readRuns([runOf(1, 2)], 0);
    expect(locks.locked(1, 1)).toBe(true);
    expect(alone).toHaveBeenCalledTimes(1);
    locks.readRuns([runOf(1, 2)], 1);
    locks.clear();
    expect(locks.locked(2, 1)).toBe(true);
    expect(alone).toHaveBeenCalledTimes(2);
  });

  it('keep the rows read before when more are read, over a wider span or one too wide', () => {
    const alone = vi.fn(() => true);
    const locks = new SetLocks(alone, lockedRowsOf(new Map([[5, ROW_LOCKED]])));
    locks.readRuns([runOf(10, 11)], 0);
    locks.readRuns([runOf(5, 20)], 0);
    locks.readRuns([runOf(50_000_000)], 0);
    expect([5, 10, 11, 20, 50_000_000].map((ref) => locks.locked(ref, 0))).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
    expect(alone).not.toHaveBeenCalled();
  });

  it('read every row alone without the reads at once', () => {
    const alone = vi.fn(() => false);
    const locks = new SetLocks(alone);
    locks.readRuns([runOf(1)], 0);
    expect(locks.locked(1, 0)).toBe(false);
    expect(alone).toHaveBeenCalledTimes(1);
  });
});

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

/** The byte the drawing of the rows wrote into the state of the row of a feature */
function writtenByte(instance: Instance, id: string): number {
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
  return state.cacheOfGroup(place.group)?.bytes[place.row] ?? 0;
}

/** The set of motion of a byte, and whether it keeps its shape */
const bitsOf = (byte: number): [number, boolean] => [
  (byte & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT,
  (byte & ROW_STATE_KEEPS_SHAPE) !== 0,
];

const RADIUS = 'maplibre-gl-draw:radiusMeters';

/**
 * Two layers: in the first, points, a point locked, two points of a locked group, and two circles
 * (one locked); the second layer locked, with points
 */
function lockedScene(points: number) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  const first = draw.layers.list()[0].id;
  const ids = (draw.features.createMany(gridPoints(points)) ?? []).map((f) => f.id);
  const circle = (x: number): string => {
    const made = draw.features.create({
      type: 'Circle',
      geometry: { type: 'Point', coordinates: [x, 0.5] },
      properties: { [RADIUS]: 100 },
    });
    if (!made) throw new Error('the circle was not created');
    return made.id;
  };
  const circles = [circle(0.1), circle(0.2)];
  const layer = draw.layers.create({});
  if (!layer) throw new Error('the layer was not created');
  const second = layer.id;
  const others = (
    draw.features.createMany(gridPoints(4).map((input) => ({ ...input, layerId: second }))) ?? []
  ).map((f) => f.id);
  draw.features.update(ids[0], { locked: true });
  draw.features.update(circles[1], { locked: true });
  const group = draw.groups.create({ featureIds: [ids[1], ids[2]] });
  if (!group) throw new Error('the group was not created');
  draw.groups.update(group.id, { locked: true });
  draw.layers.update(second, { locked: true });
  settle(instance);
  return { instance, ids, circles, others, layerIds: [first, second] };
}

describe('the bytes of the rows of a set written at once', () => {
  it('give a locked row no set, by its own flag, its group or its layer, and a circle of a set the bit of keeping its shape', () => {
    const { instance, ids, circles, others, layerIds } = lockedScene(20);
    instance.engine.sketches.put({
      id: `${DRAW_PROPERTY_PREFIX}a`,
      edit: {
        kind: 'transform',
        target: { layerIds },
        operation: { kind: 'translate', from: [0, 0], to: [0.1, 0] },
      },
    });
    settle(instance);
    const bits = (id: string) => bitsOf(writtenByte(instance, id));
    // Locked by itself, by its group (two), and free
    expect([ids[0], ids[1], ids[2], ids[3]].map(bits)).toEqual([
      [0, false],
      [0, false],
      [0, false],
      [1, false],
    ]);
    // A circle keeps its shape; the one locked has neither its set nor the bit
    expect(circles.map(bits)).toEqual([
      [1, true],
      [0, false],
    ]);
    // Locked by its layer
    expect(others.map(bits)).toEqual(others.map(() => [0, false]));
  });

  it('read the lock of no row alone when the sets of many rows are written', () => {
    const { instance, layerIds } = lockedScene(2_000);
    const store = instance.engine.context.store;
    const alone = vi.spyOn(store, 'isRowLocked');
    instance.engine.sketches.put({
      id: `${DRAW_PROPERTY_PREFIX}a`,
      edit: {
        kind: 'transform',
        target: { layerIds },
        operation: { kind: 'translate', from: [0, 0], to: [0.1, 0] },
      },
    });
    settle(instance);
    expect(alone).not.toHaveBeenCalled();
  });
});

/** A type over the images that takes only some of them (`appliesTo`), and one of its own */
const TYPES = new Map<string, FeatureTypeDefinition>([
  [
    'Image',
    {
      type: 'Image',
      geometry: 'Point',
      appliesTo: (feature: FeatureSample) => feature.getProperty('kind') === 'arrow',
      transformFields: { bearingDegreesKey: 'facing' },
    } as unknown as FeatureTypeDefinition,
  ],
  [
    'sign',
    {
      type: 'sign',
      geometry: 'Point',
      transformFields: { isScaledUniformly: true },
    } as unknown as FeatureTypeDefinition,
  ],
]);

const FEATURE_TYPES = {
  get: (type: string) => TYPES.get(type),
} as unknown as ExtensionsCollections['featureTypes'];

/** Points of the types, by their IDs: whether each keeps its shape */
const KEEPS: ReadonlyArray<[string, string, Record<string, unknown>, boolean]> = [
  ['img', 'Image', {}, true],
  ['arrow', 'Image', { kind: 'arrow' }, false],
  ['cir', 'Circle', { [RADIUS]: 100 }, true],
  ['sign', 'sign', {}, true],
  ['pt', 'Point', {}, false],
];

describe('whether a row of a set keeps its shape', () => {
  it('is read from its type, its ID read only for a type that asks for its feature', () => {
    const { store } = createTestEdits();
    store.createLayer({
      id: 'l1',
      name: 'l1',
      visible: true,
      locked: false,
      opacity: 1,
      styleRule: undefined,
      metadata: undefined,
    });
    KEEPS.forEach(([id, type, properties], i) => {
      store.createFeature({
        id,
        type,
        geometry: { type: 'Point', coordinates: [i * 0.01, 0] },
        layerId: 'l1',
        groupId: undefined,
        properties,
        style: {},
        visible: true,
        locked: false,
      } as Feature);
    });
    const reader = drawnRowsOf(store.getTables());
    if (!reader) throw new Error('the document has no rows');
    const typeOf = registeredTypeOf(FEATURE_TYPES);
    const featureOf = (id: string) => store.getFeature(id);
    const deps = {
      ...NO_LOCKS,
      sketches: documentSketches(store),
      featureOf,
      fieldsOf: createFieldsResolver({
        typeOf,
        sampleOf: (id) => {
          const feature = featureOf(id);
          return feature && sampleOf(feature);
        },
      }),
    };
    const byIds = createDrawnShapes(deps).placed(reader);
    const byTypes = createDrawnShapes({ ...deps, fieldsReader: createFieldsReader(typeOf) }).placed(
      reader,
    );
    const keeps = (placed: typeof byIds) =>
      KEEPS.map(([id]) => {
        const place = reader.placeOf(reader.refOfId(id) as number);
        if (!place) throw new Error(`no row of ${id}`);
        return placed.keepsShapeOf(place.group, place.row);
      });
    const idReads = vi.spyOn(reader, 'idOf');
    expect(keeps(byTypes)).toEqual(KEEPS.map(([, , , keepsShape]) => keepsShape));
    // The images alone ask for their features
    expect(idReads).toHaveBeenCalledTimes(2);
    idReads.mockClear();
    expect(keeps(byIds)).toEqual(keeps(byTypes));
  });
});
