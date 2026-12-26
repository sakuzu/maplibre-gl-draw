// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.features.getMany` and `draw.rendered.getMany` give what `get` gives of each ID, and read
 * the rows many at a time
 *
 * - The features of several layers and groups, an ID given twice (the same object), an ID that is
 *   not there and a value that is not a string, in the order given, for more IDs than the layer
 *   keeps features of, also while a write in parts is under way
 * - The same over a Store without the reads of many rows at once of the built-in one
 * - The rows are read in batches of one layer, with the attributes of that layer only
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { FeatureRowField, Store as RowStore } from '../../store/built-in/types.js';
import { FEATURES_KEPT } from '../../store/document-access.js';
import { createCountingGL, createDrawingMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import { createDrawOnEngine } from './create-draw.js';
import { createEngine, type Engine } from './engine.js';
import { checkDrawOptions, toEngineOptions } from './options.js';

/** The features of each of the two layers: more than a batch, without the half of those kept made */
const SIZE = 2_100;
/** The most rows of a batch */
const BATCH = 1_024;

/** A read of the values of rows: how many rows, and the fields */
interface Read {
  rows: number;
  fields: readonly FeatureRowField[];
}

const engines: { engine: Engine; draw: Draw }[] = [];

afterEach(() => {
  for (const { engine, draw } of engines.splice(0)) if (!engine.isDestroyed()) draw.destroy();
});

/**
 * An instance over a built-in Store whose reads of rows are noted, with its reads of many rows at
 * once (`tableReadsOf`) or without them, as a Store of another kind
 */
function instanceOf(withReads: boolean) {
  const own = createStore();
  const reads: Read[] = [];
  const tables: Record<PropertyKey, unknown> = {};
  for (const key of Reflect.ownKeys(own.tables)) {
    if (!withReads && typeof key === 'symbol' && key.description === 'table reads') continue;
    const field = Object.getOwnPropertyDescriptor(own.tables, key) as PropertyDescriptor;
    if (typeof field.value === 'function') {
      const method = field.value.bind(own.tables);
      field.value = method;
      if (key === 'readValues') {
        field.value = (
          rows: Int32Array,
          fields: readonly FeatureRowField[],
          ...more: unknown[]
        ) => {
          reads.push({ rows: rows.length, fields });
          return method(rows, fields, ...more);
        };
      }
    }
    Object.defineProperty(tables, key, field);
  }
  const store = new Proxy(own, {
    get(target, prop) {
      if (prop === 'tables') return tables;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as RowStore;
  const map = createDrawingMapStub(createCountingGL().gl);
  const options = { store };
  checkDrawOptions(options);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(options, () => false),
    { deferDefaultMode: true },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  engines.push({ engine, draw });
  return { draw, reads };
}

/** Points in the layers `a` and `b` in turn, some of each in a group, each layer with its own key */
function fill(draw: Draw): string[] {
  draw.layers.createMany([{ id: 'a' }, { id: 'b' }]);
  const ids: string[] = [];
  const inputs = [];
  for (let i = 0; i < SIZE * 2; i++) {
    const layerId = i % 2 === 0 ? 'a' : 'b';
    const id = `${layerId}${i}`;
    ids.push(id);
    inputs.push({
      id,
      type: 'Point' as const,
      layerId,
      geometry: { type: 'Point' as const, coordinates: [i * 0.0001, 0.5] },
      properties: { [`key-${layerId}`]: i },
      style: i % 5 === 0 ? { pointRadius: 9 } : {},
    });
  }
  draw.features.createMany(inputs);
  draw.groups.create({ id: 'ga', name: 'ga', featureIds: ['a0', 'a2', 'a4'] });
  draw.groups.create({ id: 'gb', name: 'gb', featureIds: ['b1', 'b3'] });
  return ids;
}

for (const withReads of [true, false]) {
  describe(`getMany over ${withReads ? 'the built-in Store' : 'another Store'}`, () => {
    it('gives what get gives of each ID, in the order of the IDs', () => {
      expect(SIZE * 2).toBeGreaterThan(FEATURES_KEPT);
      const { draw } = instanceOf(withReads);
      const ids = fill(draw);
      draw.features.update('b3', { visible: false });
      const asked = [...ids, 'none', 'a0', 7 as never, 'b1', 'a0'].reverse();
      for (const resource of [draw.features, draw.rendered]) {
        const many = resource.getMany(asked);
        expect(many).toHaveLength(asked.length);
        const one = asked.map((id) => resource.get(id));
        expect(many).toEqual(one);
        expect(many.filter((feature) => feature === undefined)).toHaveLength(
          resource === draw.rendered ? 3 : 2,
        );
      }
      expect(draw.rendered.getMany(['b3', 'b1']).map((f) => f?.id)).toEqual([undefined, 'b1']);
      expect(draw.features.getMany([])).toEqual([]);
    });

    it('gives one object for an ID given twice, and that kept made', () => {
      const { draw } = instanceOf(withReads);
      const ids = fill(draw);
      const last = ids.at(-1) as string;
      const kept = draw.features.get(last);
      // The features before it are more than are kept, so those read must not take its place first
      const many = draw.features.getMany([ids[0], ...ids, ids[0]]);
      expect(many.at(-2)).toBe(kept);
      expect(many[0]).toBe(many[1]);
      expect(many.at(-1)).toBe(many[0]);
      expect(draw.features.get(last)).toBe(kept);
    });

    it('gives what get gives between the parts of a write', async () => {
      const { draw } = instanceOf(withReads);
      const ids = fill(draw);
      const some = ids.filter((id) => id.startsWith('a'));
      let compared = 0;
      const stop = draw.document.subscribe(() => {
        const many = draw.features.getMany(ids);
        // Read again, not from the features the read of many kept
        for (const i of [0, 1, 6, 1_000, ids.length - 1]) {
          expect(many[i]).toEqual(draw.features.get(ids[i]));
        }
        expect(many.filter((f) => f?.groupId === 'ga').length).toBe(
          draw.features.count({ groupId: 'ga' }),
        );
        compared += 1;
      });
      const writing = draw.features.translate(some, { from: [0, 0], to: [1, 0] });
      expect(draw.features.getMany(ids)).toEqual(ids.map((id) => draw.features.get(id)));
      await writing;
      stop();
      expect(compared).toBeGreaterThan(1);
    });

    it('gives the features as a transaction under way has written them', () => {
      const { draw } = instanceOf(withReads);
      const ids = fill(draw);
      draw.transact(() => {
        // Few are written, so that most of those asked for are read from their rows
        draw.features.moveMany(['a6', 'a8'], { groupId: 'ga' });
        draw.features.moveMany(['b5'], { layerId: 'a' });
        draw.features.delete('b7');
        draw.features.create({
          id: 'new',
          type: 'Point',
          layerId: 'b',
          geometry: { type: 'Point', coordinates: [3, 4] },
          properties: { made: true },
        });
        const many = draw.features.getMany([...ids, 'new']);
        const placeOf = (id: string) => {
          const feature = many[id === 'new' ? ids.length : ids.indexOf(id)];
          return feature && [feature.id, feature.layerId, feature.groupId];
        };
        expect(['a4', 'a6', 'a8', 'a10', 'b1', 'b5', 'b7', 'b9', 'new'].map(placeOf)).toEqual([
          ['a4', 'a', 'ga'],
          ['a6', 'a', 'ga'],
          ['a8', 'a', 'ga'],
          ['a10', 'a', undefined],
          ['b1', 'b', 'gb'],
          ['b5', 'a', undefined],
          undefined,
          ['b9', 'b', undefined],
          ['new', 'b', undefined],
        ]);
        expect(many[ids.length]?.properties).toEqual({ made: true });
        // Every other one is there, with its own values
        many.slice(0, ids.length).forEach((feature, i) => {
          if (ids[i] === 'b7') return;
          expect(feature?.properties).toEqual({ [`key-${ids[i][0]}`]: i });
        });
      });
      // More moved than are kept made, so that their new places are read from their rows too
      const moved = ids.filter((id) => id.startsWith('a'));
      expect(moved.length).toBeGreaterThan(FEATURES_KEPT);
      draw.transact(() => draw.features.moveMany(moved, { groupId: 'ga' }));
      expect(new Set(draw.features.getMany(moved).map((f) => f?.groupId))).toEqual(new Set(['ga']));
    });
  });
}

describe('the reads of getMany', () => {
  it('are batches of one layer, with the attributes of that layer only', () => {
    const { draw, reads } = instanceOf(true);
    const ids = fill(draw);
    for (const resource of [draw.features, draw.rendered]) {
      reads.length = 0;
      expect(resource.getMany(ids)).not.toContain(undefined);
      expect(reads.length).toBeLessThanOrEqual(2 * Math.ceil(SIZE / BATCH));
      // Each layer took more than one batch, the first of them full
      expect(reads.filter(({ rows }) => rows === BATCH).length).toBeGreaterThanOrEqual(2);
      expect(reads.length).toBeGreaterThanOrEqual(4);
      for (const { rows, fields } of reads) {
        expect(rows).toBeLessThanOrEqual(BATCH);
        expect(fields.filter((field) => field.startsWith('properties:'))).toHaveLength(1);
      }
    }
  });
});
