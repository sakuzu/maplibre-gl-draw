// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows a write of rows writes nothing to, and what else a write of rows with marks
 * (`RowValues.written`) is refused or taken for, in a Store without a map (`createStore`):
 *
 * - A row the marks write nothing to (they name every field given, the geometry and the deletion
 *   among them, and mark none for the row) is not written: it is neither in the change nor in its
 *   values before, its reference still checked
 * - A row given twice is refused whatever the marks, nothing written; `validateRowValues` does not
 *   tell it (it does not check the rows named)
 * - A deleted row given without its deletion marked 0 is refused (`notFound`), and a row there not
 *   marked `'deleted'` stays there
 * - A row without a geometry moves to a layer of other values per position, and a column of rows
 *   without one alone is created in a layer of any values per position
 * - `validateRowValues` gives a problem, not an error, for marks that are not marks of the rows
 */

import { describe, expect, it } from 'vitest';
import type { Layer } from '../../api/model.js';
import { createStore } from './create-store.js';
import type { FeatureRowField, GeometryColumn, RowValues, Store, StoreChange } from './types.js';
import { validateRowValues } from './validate.js';

function layer(id: string): Layer {
  return {
    id,
    name: id,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  };
}

/**
 * Points, one per row, as one column, of the values per position given (a row of 255 has no
 * geometry, and no part)
 */
function points(types: readonly number[], valuesPerPosition = 2): GeometryColumn {
  const count = types.filter((type) => type !== 255).length;
  const starts = Int32Array.from({ length: count + 1 }, (_, i) => i);
  let part = 0;
  const partStarts = Int32Array.from({ length: types.length + 1 }, (_, i) => {
    const start = part;
    if (i < types.length && types[i] !== 255) part++;
    return start;
  });
  return {
    types: Uint8Array.from(types),
    coordinates: Float64Array.from({ length: count * valuesPerPosition }, (_, i) => i + 1),
    valuesPerPosition,
    partStarts,
    ringStarts: starts,
    positionStarts: starts,
  };
}

/** A Store with the points a, b and c in the layer `l`, a name each, and its changes */
function storeOfThree(): { store: Store; ref: (id: string) => number; changes: StoreChange[] } {
  const store = createStore();
  store.createLayer(layer('l'));
  const ids = ['a', 'b', 'c'];
  store.createRows({
    ids,
    fields: new Map<FeatureRowField, unknown[]>([
      ['type', ids.map(() => 'Point')],
      ['parent', ids.map(() => 'l')],
      ['orderKey', ['a0', 'a1', 'a2']],
      ['properties:name', ids.map((id) => id.toUpperCase())],
    ]),
    geometry: points([0, 0, 0]),
  });
  const changes: StoreChange[] = [];
  store.subscribe((change) => changes.push(change), { previousValues: true });
  return { store, ref: (id) => store.tables.getRowRef(id) as number, changes };
}

/** The ids of the rows of a change in the layer `l`, and those of its values before */
function told(store: Store, change: StoreChange | undefined) {
  const ids = (refs: Int32Array | undefined) =>
    Array.from(refs ?? [], (ref) => store.tables.getRowId(ref) ?? '');
  const rows = change?.rows?.layers.get('l');
  return {
    updated: ids(rows?.updated),
    deleted: ids(rows?.deleted),
    before: ids(change?.previousValues?.get('l')?.rows),
  };
}

/** The names of rows by their ids */
function names(store: Store, ids: readonly string[]): readonly unknown[] {
  const refs = Int32Array.from(ids, (id) => store.tables.getRowRef(id) as number);
  return store.tables.readValues(refs, ['properties:name']).fields.get('properties:name') ?? [];
}

describe('a row the marks write nothing to', () => {
  it('is not in the change nor in its values before, for a geometry and for a field', () => {
    const { store, ref, changes } = storeOfThree();
    store.writeRows({
      rows: Int32Array.of(ref('a'), ref('b')),
      fields: new Map(),
      geometry: points([0, 0]),
      written: new Map([['geometry', Uint8Array.of(1, 0)]]),
    });
    expect(told(store, changes.at(-1))).toEqual({ updated: ['a'], deleted: [], before: ['a'] });
    store.writeRows({
      rows: Int32Array.of(ref('a'), ref('b'), ref('c')),
      fields: new Map<FeatureRowField, unknown[]>([['properties:name', ['A2', 'B2', 'C2']]]),
      written: new Map([['properties:name', Uint8Array.of(0, 1, 0)]]),
    });
    expect(told(store, changes.at(-1))).toEqual({ updated: ['b'], deleted: [], before: ['b'] });
    expect(names(store, ['a', 'b', 'c'])).toEqual(['A', 'B2', 'C']);
  });

  it('leaves the geometries of the rows written as they are given', () => {
    const { store, ref, changes } = storeOfThree();
    // a is given a line, b is written nothing, c a point
    store.writeRows({
      rows: Int32Array.of(ref('a'), ref('b'), ref('c')),
      fields: new Map(),
      geometry: {
        types: Uint8Array.of(1, 0, 0),
        coordinates: Float64Array.of(1, 1, 2, 2, 5, 5, 7, 7),
        valuesPerPosition: 2,
        partStarts: Int32Array.of(0, 1, 2, 3),
        ringStarts: Int32Array.of(0, 1, 2, 3),
        positionStarts: Int32Array.of(0, 2, 3, 4),
      },
      written: new Map([['geometry', Uint8Array.of(1, 0, 1)]]),
    });
    expect(told(store, changes.at(-1))).toEqual({
      updated: ['a', 'c'],
      deleted: [],
      before: ['a', 'c'],
    });
    const read = store.tables.readValues(Int32Array.of(ref('a'), ref('b'), ref('c')), ['geometry'])
      .geometry as GeometryColumn;
    expect(Array.from(read.types)).toEqual([1, 0, 0]);
    expect(Array.from(read.coordinates)).toEqual([1, 1, 2, 2, 3, 4, 7, 7]);
  });

  it('is left out when the deletion is marked, and a write of no row tells nothing', () => {
    const { store, ref, changes } = storeOfThree();
    store.writeRows({
      rows: Int32Array.of(ref('a'), ref('b'), ref('c')),
      fields: new Map<FeatureRowField, unknown[]>([['properties:name', ['A2', 'B2', 'C2']]]),
      deleted: Uint8Array.of(0, 1, 0),
      written: new Map([
        ['properties:name', Uint8Array.of(1, 0, 0)],
        ['deleted', Uint8Array.of(0, 1, 0)],
      ]),
    });
    expect(told(store, changes.at(-1))).toEqual({
      updated: ['a'],
      deleted: ['b'],
      before: ['a', 'b'],
    });
    const count = changes.length;
    store.writeRows({
      rows: Int32Array.of(ref('a'), ref('c')),
      fields: new Map<FeatureRowField, unknown[]>([['properties:name', ['A3', 'C3']]]),
      written: new Map([['properties:name', Uint8Array.of(0, 0)]]),
    });
    expect(changes.length).toBe(count);
    expect(names(store, ['a', 'c'])).toEqual(['A2', 'C']);
  });

  it('is written every field given without its marks, and its reference is checked', () => {
    const { store, ref, changes } = storeOfThree();
    store.writeRows({
      rows: Int32Array.of(ref('a'), ref('b')),
      fields: new Map<FeatureRowField, unknown[]>([
        ['properties:name', ['A2', 'B2']],
        ['locked', [true, true]],
      ]),
      written: new Map([['properties:name', Uint8Array.of(1, 0)]]),
    });
    expect(told(store, changes.at(-1)).updated).toEqual(['a', 'b']);
    expect(() =>
      store.writeRows({
        rows: Int32Array.of(ref('a'), 9999),
        fields: new Map<FeatureRowField, unknown[]>([['properties:name', ['A3', 'X']]]),
        written: new Map([['properties:name', Uint8Array.of(1, 0)]]),
      }),
    ).toThrow(expect.objectContaining({ code: 'notFound' }));
    expect(names(store, ['a'])).toEqual(['A2']);
  });
});

describe('what a write of rows is refused for', () => {
  it('refuses a row given twice and written each time, writing nothing', () => {
    const { store, ref, changes } = storeOfThree();
    const count = changes.length;
    expect(() =>
      store.writeRows({
        rows: Int32Array.of(ref('a'), ref('b'), ref('a')),
        fields: new Map<FeatureRowField, unknown[]>([['properties:name', ['A2', 'B2', 'A3']]]),
      }),
    ).toThrow(expect.objectContaining({ code: 'invalidInput' }));
    expect(changes.length).toBe(count);
    expect(names(store, ['a', 'b'])).toEqual(['A', 'B']);
  });

  it('refuses a row given twice whatever the marks, writing nothing', () => {
    const { store, ref, changes } = storeOfThree();
    const count = changes.length;
    for (const marks of [Uint8Array.of(0, 1, 0), Uint8Array.of(0, 0, 0), Uint8Array.of(1, 0, 1)]) {
      const values: RowValues = {
        rows: Int32Array.of(ref('a'), ref('b'), ref('a')),
        fields: new Map<FeatureRowField, unknown[]>([['properties:name', ['A2', 'B2', 'A3']]]),
        written: new Map([['properties:name', marks]]),
      };
      expect(() => store.writeRows(values)).toThrow(
        expect.objectContaining({ code: 'invalidInput' }),
      );
      // The rows named are not checked by validateRowValues, as a reference to no row is not
      expect(validateRowValues(values, 3)).toBe(null);
    }
    expect(changes.length).toBe(count);
    expect(names(store, ['a', 'b'])).toEqual(['A', 'B']);
  });

  it('refuses a deleted row given without its deletion marked 0, and keeps a row there', () => {
    const store = createStore();
    store.createLayer(layer('l'));
    store.createRows({
      ids: ['a', 'b'],
      fields: new Map<FeatureRowField, unknown[]>([
        ['type', ['Point', 'Point']],
        ['parent', ['l', 'l']],
        ['orderKey', ['a0', 'a1']],
      ]),
      geometry: points([0, 0]),
    });
    const a = store.tables.getRowRef('a') as number;
    const b = store.tables.getRowRef('b') as number;
    // a is deleted and kept by a token
    store.subscribe(() => {}, { keepDeletedRows: true });
    store.writeRows({ rows: Int32Array.of(a), fields: new Map(), deleted: Uint8Array.of(1) });
    const write = (deletedMarks: Uint8Array) =>
      store.writeRows({
        rows: Int32Array.of(a, b),
        fields: new Map<FeatureRowField, unknown[]>([['properties:k', [1, 2]]]),
        deleted: Uint8Array.of(0, 0),
        written: new Map([['deleted', deletedMarks]]),
      });
    expect(() => write(Uint8Array.of(0, 1))).toThrow(expect.objectContaining({ code: 'notFound' }));
    write(Uint8Array.of(1, 0));
    expect(store.tables.findRow('a')?.deleted).toBe(false);
    expect(store.tables.findRow('b')?.deleted).toBe(false);
    const read = store.tables.readValues(Int32Array.of(a, b), ['properties:k']);
    expect(read.fields.get('properties:k')).toEqual([1, 2]);
  });
});

describe('a row without a geometry', () => {
  it('moves to a layer of other values per position', () => {
    const store = createStore();
    store.createLayer(layer('z'), { valuesPerPosition: 3, thirdValue: 'height' });
    store.createLayer(layer('m'), { valuesPerPosition: 3, thirdValue: 'measure' });
    store.createRows({
      ids: ['p'],
      fields: new Map<FeatureRowField, unknown[]>([
        ['type', ['Point']],
        ['parent', ['z']],
        ['orderKey', ['a0']],
      ]),
      geometry: points([0], 3),
    });
    const p = store.tables.getRowRef('p') as number;
    // Its geometry taken off, it has no positions of the layer z to keep
    store.writeRows({ rows: Int32Array.of(p), fields: new Map(), geometry: points([255], 3) });
    store.writeRows({
      rows: Int32Array.of(p),
      fields: new Map<FeatureRowField, unknown[]>([['parent', ['m']]]),
    });
    const read = store.tables.readValues(Int32Array.of(p), ['parent', 'geometry']);
    expect(read.fields.get('parent')).toEqual(['m']);
    expect(Array.from(read.geometry?.types ?? [])).toEqual([255]);
  });
});

describe('the values per position of a column created', () => {
  it('takes a column of rows without a geometry alone of any values per position', () => {
    const store = createStore();
    store.createLayer(layer('z'), { valuesPerPosition: 3, thirdValue: 'height' });
    store.createRows({
      ids: ['n', 'm'],
      fields: new Map<FeatureRowField, unknown[]>([
        ['type', ['Point', 'Circle']],
        ['parent', ['z', 'z']],
        ['orderKey', ['a0', 'a1']],
      ]),
      geometry: points([255, 255], 2),
    });
    const rows = Int32Array.of(
      store.tables.getRowRef('n') as number,
      store.tables.getRowRef('m') as number,
    );
    expect(Array.from(store.tables.readValues(rows, ['geometry']).geometry?.types ?? [])).toEqual([
      255, 255,
    ]);
  });

  it('refuses a row of a geometry of other values per position than its layer', () => {
    const store = createStore();
    store.createLayer(layer('z'), { valuesPerPosition: 3, thirdValue: 'height' });
    expect(() =>
      store.createRows({
        ids: ['p', 'n'],
        fields: new Map<FeatureRowField, unknown[]>([
          ['type', ['Point', 'Point']],
          ['parent', ['z', 'z']],
          ['orderKey', ['a0', 'a1']],
        ]),
        geometry: points([0, 255], 2),
      }),
    ).toThrow(expect.objectContaining({ code: 'invalidInput' }));
    expect(store.tables.getRowRef('p')).toBe(undefined);
  });
});

describe('validateRowValues', () => {
  it('gives a problem of the marks for marks that are not marks of the rows', () => {
    const values = (written: unknown): RowValues =>
      ({
        rows: Int32Array.of(1, 2),
        fields: new Map<FeatureRowField, unknown[]>([['properties:k', [1, 2]]]),
        written,
      }) as RowValues;
    for (const written of [
      [['properties:k', Uint8Array.of(1, 0)]],
      new Map([['properties:k', [1, 0]]]),
      new Map([['properties:k', Uint8Array.of(1)]]),
      new Map([[1, Uint8Array.of(1, 0)]]),
    ]) {
      expect(validateRowValues(values(written), 2)).toMatchObject({ row: 0, field: 'written' });
    }
    expect(validateRowValues(values(new Map([['properties:k', Uint8Array.of(1, 0)]])), 2)).toBe(
      null,
    );
  });
});
