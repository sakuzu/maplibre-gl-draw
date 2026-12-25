// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The reads of many rows at once of the built-in Store give what the reads of one row at a time
 * give
 *
 * - The box of rows (the selection, a set of rows given back), of a layer and of a group is the
 *   same as the one a Store without those reads gives, with rows deleted, rows deleted and kept,
 *   rows of a group deleted and rows of a layer deleted among them
 * - The places of rows of several layers are read as one row at a time reads them
 * - A set framed in a color of the rows of a set the layer made (the selection, `{ layerIds }`)
 *   has the box and the numbers of a set of the same IDs made with `createIdSet`, and gets back a
 *   feature deleted and restored
 * - A set made with `createIdSet` holds each ID once, in the order given
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import { tableReadsOf } from '../../store/built-in/feature-tables.js';
import type { Store as RowStore } from '../../store/built-in/types.js';
import { createCountingGL, createDrawingMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { DocumentChange } from '../events.js';
import { createIdSet, type IdSet } from '../model.js';
import { createDrawOnEngine } from './create-draw.js';
import { createPlaceReads } from './document-access/place-reads.js';
import { createEngine, type Engine } from './engine.js';
import { checkDrawOptions, toEngineOptions } from './options.js';

/** The rows of each of the two layers */
const ROWS = 3000;

interface Instance {
  draw: Draw;
  engine: Engine;
  store: RowStore;
  render(): void;
}

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
});

/**
 * A built-in Store whose tables do not give their reads of many rows at once, so that the layer
 * over it reads one row at a time as it does a Store of another kind; every other field is the
 * Store's own
 */
function withoutTableReads(store: RowStore): RowStore {
  // A copy of the fields of the tables but that one, the methods called on the tables themselves
  const tables: Record<PropertyKey, unknown> = {};
  for (const key of Reflect.ownKeys(store.tables)) {
    if (typeof key === 'symbol' && key.description === 'table reads') continue;
    const field = Object.getOwnPropertyDescriptor(store.tables, key) as PropertyDescriptor;
    if (typeof field.value === 'function') field.value = field.value.bind(store.tables);
    Object.defineProperty(tables, key, field);
  }
  return new Proxy(store, {
    get(target, prop) {
      if (prop === 'tables') return tables;
      if (prop === 'getTables') return () => tables;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** An instance over a built-in Store, with its reads of many rows or without them */
function instanceOf(withReads: boolean): Instance {
  const gl = createCountingGL();
  const map = createDrawingMapStub(gl.gl);
  const own = createStore();
  const store = withReads ? own : withoutTableReads(own);
  const options = { store };
  checkDrawOptions(options);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(options, () => false),
    {
      deferDefaultMode: true,
    },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  const instance = { draw, engine, store, render: () => map.render() };
  instances.push(instance);
  return instance;
}

function settle(instance: Instance): void {
  for (let frame = 0; frame < 30; frame++) {
    instance.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 30 frames');
}

/** The references of the rows of a layer, in its order */
function refsOf(instance: Instance, layerId: string): Int32Array {
  const view = instance.store.tables.get(layerId);
  if (!view) throw new Error(`no layer ${layerId}`);
  return view.listRowRefs(0, view.rowCount);
}

/** A point of a layer, a line every third */
function inputOf(layerId: string, i: number, shift: number) {
  const x = (i % 100) * 0.01 + shift;
  const y = Math.floor(i / 100) * 0.01;
  return i % 3 === 0
    ? {
        id: `${layerId}-${i}`,
        type: 'LineString' as const,
        layerId,
        geometry: {
          type: 'LineString' as const,
          coordinates: [
            [x, y],
            [x + 0.004, y + 0.006],
          ],
        },
      }
    : {
        id: `${layerId}-${i}`,
        type: 'Point' as const,
        layerId,
        geometry: { type: 'Point' as const, coordinates: [x, y] },
      };
}

/**
 * Two layers of `ROWS` features with a group each, and a third small layer; the references of
 * every row before anything is deleted; then `DELETED` features of each of the two layers deleted
 * (half while nothing keeps them, half kept by a subscriber that asks for the values before: 500 of each),
 * the group of the first layer deleted after some of its features were deleted and kept, and the
 * third layer deleted with its features kept
 */
async function documentOf(instance: Instance) {
  const { draw } = instance;
  draw.layers.createMany([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  for (const [layerId, shift] of [
    ['a', 0],
    ['b', 2],
  ] as const) {
    const inputs = [];
    for (let i = 0; i < ROWS; i++) inputs.push(inputOf(layerId, i, shift));
    draw.features.createMany(inputs);
  }
  const small = [];
  for (let i = 0; i < 100; i++) small.push(inputOf('c', i, -3));
  draw.features.createMany(small);
  const ids = (layerId: string, from: number, to: number): string[] => {
    const out: string[] = [];
    for (let i = from; i < to; i++) out.push(`${layerId}-${i}`);
    return out;
  };
  draw.groups.create({ id: 'ga', name: 'ga', featureIds: ids('a', 0, 100) });
  draw.groups.create({ id: 'gb', name: 'gb', featureIds: ids('b', 0, 100) });
  settle(instance);
  const before = Int32Array.of(
    ...refsOf(instance, 'a'),
    ...refsOf(instance, 'b'),
    ...refsOf(instance, 'c'),
  );
  // Deleted while nothing keeps them
  await draw.features.deleteMany([...ids('a', 2750, 3000), ...ids('b', 2750, 3000)]);
  // Deleted and kept, the first of the group of the first layer among them
  const changes: DocumentChange[] = [];
  draw.document.subscribe((change) => changes.push(change), { previousValues: true });
  await draw.features.deleteMany([
    ...ids('a', 0, 50),
    ...ids('a', 2550, 2750),
    ...ids('b', 0, 50),
    ...ids('b', 2550, 2750),
  ]);
  draw.groups.delete('ga');
  await draw.layers.delete('c');
  settle(instance);
  const live = [...ids('a', 50, 2550), ...ids('b', 50, 2550)];
  return { before, live, changes };
}

describe('the box of rows read a batch at a time', () => {
  it('is the box read one row at a time, with rows deleted, kept, of a group and a layer gone', async () => {
    const boxes = [];
    for (const withReads of [true, false]) {
      const instance = instanceOf(withReads);
      expect(tableReadsOf(instance.store.tables) !== undefined).toBe(withReads);
      const { before, live } = await documentOf(instance);
      const { draw, engine } = instance;
      const access = engine.context.store;
      draw.selection.set('feature', live);
      boxes.push({
        selection: draw.selection.getBBox(),
        // Every row there was, the deleted and the kept ones among them
        rows: access.boxOfFeatureSet(access.featureSetOfRows(before)),
        layerA: draw.features.getBBox({ layerId: 'a' }),
        layerB: draw.features.getBBox({ layerId: 'b' }),
        group: draw.features.getBBox({ groupId: 'gb' }),
        all: draw.features.getBBox(),
      });
    }
    expect(boxes[0].selection).not.toBeNull();
    expect(boxes[0].rows).not.toBeNull();
    expect(boxes[0]).toEqual(boxes[1]);
  });

  it('reads the places of rows of several layers as one row at a time does', async () => {
    const places = [];
    for (const withReads of [true, false]) {
      const instance = instanceOf(withReads);
      const { before } = await documentOf(instance);
      const { store } = instance;
      const reads = createPlaceReads(
        store,
        store.tables,
        undefined,
        {
          placeOf: () => {
            throw new Error('not read');
          },
        } as never,
        { flush: () => {}, fieldOf: () => undefined },
      );
      const read = reads.readPlaces(before);
      places.push({ parents: read.get('parent'), keys: read.get('orderKey') });
    }
    // Some rows are of no layer any longer, some are not there
    expect(places[0].parents).toContain(undefined);
    expect(places[0].parents).toContain('ga');
    expect(places[0]).toEqual(places[1]);
  });
});

describe('a set framed in a color of the rows of a set the layer made', () => {
  /** The number of the set the state of the row of a feature marks (0 for none or no row) */
  const numberOf = (instance: Instance, id: string): number => {
    const table = instance.engine.customLayer.getTableRenderer();
    if (!table) throw new Error('the instance draws no rows');
    const reader = table.rowsRead;
    const ref = reader.refOfId(id);
    const place = ref === undefined ? undefined : reader.placeOf(ref);
    return place ? table.rowHighlight(place.group, place.row) : 0;
  };

  it('has the box and the numbers of a set of the same IDs', async () => {
    const instance = instanceOf(true);
    const { live } = await documentOf(instance);
    const { draw } = instance;
    draw.selection.set('feature', live.slice(0, 3000));
    const own: IdSet = draw.selection.get().ids;
    const sets: Array<[string, IdSet | { layerIds: string[] }]> = [
      ['own', own],
      ['given', createIdSet([...own.iterate()])],
      ['layer', { layerIds: ['b'] }],
      ['layerGiven', createIdSet(live.filter((id) => id.startsWith('b-')))],
    ];
    const results = new Map<string, unknown>();
    for (const [id, target] of sets) {
      draw.highlights.remove('s');
      draw.highlights.set({ id: 's', target, color: '#ff0000' });
      settle(instance);
      const number = instance.engine.highlights.list()[0].number;
      results.set(id, {
        box: draw.highlights.getBBox('s'),
        // A row of the set, the first and the last, a row out of it and a row deleted
        numbers: ['a-50', 'a-2549', 'b-50', 'b-2549', 'b-0', 'a-0', 'a-2999'].map((each) =>
          numberOf(instance, each) === number ? 'set' : numberOf(instance, each),
        ),
      });
    }
    expect(results.get('own')).toEqual(results.get('given'));
    expect(results.get('layer')).toEqual(results.get('layerGiven'));
    expect(results.get('own')).toMatchObject({ numbers: ['set', 'set', 'set', 0, 0, 0, 0] });
    expect(results.get('layer')).toMatchObject({ numbers: [0, 0, 'set', 'set', 0, 0, 0] });
  });

  it('gets back a feature of the layer deleted and restored, and is not read again for nothing', async () => {
    const instance = instanceOf(true);
    await documentOf(instance);
    const { draw, engine } = instance;
    draw.highlights.set({ id: 's', target: { layerIds: ['b'] }, color: '#00ff00' });
    settle(instance);
    const number = engine.highlights.list()[0].number;
    const box = draw.highlights.getBBox('s');
    const changes: DocumentChange[] = [];
    draw.document.subscribe((change) => changes.push(change), { previousValues: true });
    draw.features.update('b-61', { geometry: { type: 'Point', coordinates: [9, 9] } } as never);
    draw.features.delete('b-61');
    settle(instance);
    expect(numberOf(instance, 'b-61')).toBe(0);
    expect(draw.highlights.getBBox('s')).toEqual(box);
    // Restored with the values the deletion kept
    const removal = changes[changes.length - 1]?.previousValues;
    if (!removal) throw new Error('no values of the deletion');
    await draw.features.restore([removal]);
    settle(instance);
    expect(numberOf(instance, 'b-61')).toBe(number);
    expect(draw.highlights.getBBox('s')?.[2]).toBe(9);
    // Changes that touch no row of the set do not read it again
    const readings = engine.customLayer.getSetBoxes()?.readings.get('s') ?? 0;
    for (let i = 0; i < 3; i++) {
      draw.features.update('a-60', { properties: { n: i } } as never);
      settle(instance);
    }
    expect(engine.customLayer.getSetBoxes()?.readings.get('s')).toBe(readings);
  });
});

describe('createIdSet', () => {
  it('holds each ID once, in the order given, and reads as before', () => {
    const set = createIdSet(['b', 'a', 'b', 'c', 'a']);
    expect(set.count()).toBe(3);
    expect([...set.iterate()]).toEqual(['b', 'a', 'c']);
    expect(set.toArray()).toEqual(['b', 'a', 'c']);
    expect(set.has('a')).toBe(true);
    expect(set.has('d')).toBe(false);
    // The array given back is the caller's: changing it does not change the set
    set.toArray().push('d');
    expect(set.count()).toBe(3);
    const many = createIdSet(Array.from({ length: 10_001 }, (_, i) => `f${i}`));
    expect(many.count()).toBe(10_001);
    expect(() => many.toArray()).toThrow(expect.objectContaining({ code: 'tooManyItems' }));
  });
});
