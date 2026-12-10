// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A row without a value, in the built-in Store without a map (`createStore`):
 *
 * - A geometry of type 255 is none, read and written: written, it takes the geometry of the row
 *   off, and the row leaves the spatial index; a geometry given to a row without one, written
 *   back from the values before, leaves it without one again
 * - A write that marks the rows its geometry is written to (`RowValues.written`) writes the
 *   geometry of the rows marked alone: a row not marked keeps its own, whatever the values give
 *   it, and is not written. The fields and the deletion go to every row in a first write of the
 *   tables, the shapes of the rows marked, with their deletion, in a second; the rows are counted
 *   once
 * - The values before of a change with rows deleted and brought back, written back with their
 *   marks, put the rows back as they were, their geometries included
 * - `null` is a value of an attribute, read and written back
 * - The style `{}` and no style are one value: a row of no style reads `{}`, and `{}` written is
 *   held as no style (the drawing reads the number -1), from a write or from a page
 */

import type { RowValues as TablesRowValues } from '@sakuzu/kasane';
import { describe, expect, it } from 'vitest';
import type { Layer } from '../../api/model.js';
import { countsOf, workDuring } from '../../test-utils.js';
import { storeOf } from './create-store.js';
import { openDocument } from './document.js';
import { drawnRowsOf } from './drawn-rows.js';
import { createRowPageBuilder } from './pages.js';
import type { FeatureRowField, GeometryColumn, RowValues, Store, StoreChange } from './types.js';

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

/** Points at the x given, as one column; null for a row without a geometry (255) */
function points(xs: readonly (number | null)[]): GeometryColumn {
  const types = new Uint8Array(xs.length).fill(255);
  const coordinates: number[] = [];
  const partStarts = [0];
  let parts = 0;
  xs.forEach((x, i) => {
    if (x !== null) {
      types[i] = 0;
      coordinates.push(x, x);
      parts++;
    }
    partStarts.push(parts);
  });
  const starts = Int32Array.from({ length: parts + 1 }, (_, i) => i);
  return {
    types,
    coordinates: Float64Array.from(coordinates),
    valuesPerPosition: 2,
    partStarts: Int32Array.from(partStarts),
    ringStarts: starts,
    positionStarts: starts,
  };
}

/**
 * A Store with the points a, b and c in the layer `l`, at 1, 2 and 3, the writes of the tables it
 * makes, and the changes it tells (with the values before, the deleted rows kept)
 */
function storeOfThree() {
  const document = openDocument();
  const writes: TablesRowValues[] = [];
  const tablesWrites = document.rowWrites;
  const writeRows = tablesWrites.writeRows.bind(tablesWrites);
  Object.assign(tablesWrites, {
    writeRows: (values: TablesRowValues, options?: Parameters<typeof writeRows>[1]) => {
      writes.push(values);
      return writeRows(values, options);
    },
  });
  const store = storeOf(document);
  store.createLayer(layer('l'));
  const ids = ['a', 'b', 'c'];
  store.createRows({
    ids,
    fields: new Map<FeatureRowField, unknown[]>([
      ['type', ids.map(() => 'Point')],
      ['parent', ids.map(() => 'l')],
      ['orderKey', ['a0', 'a1', 'a2']],
    ]),
    geometry: points([1, 2, 3]),
  });
  const changes: StoreChange[] = [];
  store.subscribe((change) => changes.push(change), {
    previousValues: true,
    keepDeletedRows: true,
  });
  writes.length = 0;
  const ref = (id: string) => store.tables.findRow(id)?.ref as number;
  return { document, store, writes, changes, ref, counts: countsOf(store) };
}

/** The x of the geometry of each row (null for none), read from the Store */
function xsOf(store: Store, refs: readonly number[]): (number | null)[] {
  const geometry = store.tables.readValues(Int32Array.from(refs), ['geometry'])
    .geometry as GeometryColumn;
  return refs.map((_, i) =>
    geometry.types[i] === 255
      ? null
      : geometry.coordinates[
          geometry.positionStarts[geometry.ringStarts[geometry.partStarts[i]]] * 2
        ],
  );
}

/** The rows the spatial index of the layer finds anywhere */
function indexed(store: Store): number[] {
  const found = store.tables.get('l')?.listDrawnRows([-180, -90, 180, 90]) ?? new Int32Array(0);
  return [...found].sort((x, y) => x - y);
}

/** The values before of the layer `l` of the last change */
const lastBefore = (changes: StoreChange[]): RowValues =>
  changes[changes.length - 1]?.previousValues?.get('l') as RowValues;

describe('a geometry of type 255', () => {
  it('takes the geometry of the row off, and the row leaves the spatial index', () => {
    const { store, ref } = storeOfThree();
    expect(
      store.writeRows({
        rows: Int32Array.of(ref('b')),
        fields: new Map(),
        geometry: points([null]),
      }),
    ).toBe(true);
    expect(xsOf(store, [ref('a'), ref('b'), ref('c')])).toEqual([1, null, 3]);
    expect(indexed(store)).toEqual([ref('a'), ref('c')].sort((x, y) => x - y));
    expect(store.tables.get('l')?.getPointPosition(ref('b'))).toBeNull();
    expect(store.tables.get('l')?.getRowType(ref('b'))).toBe('Point');
  });

  it('leaves a row given a geometry without one again once the values before are written back', () => {
    const { store, changes, ref } = storeOfThree();
    store.writeRows({ rows: Int32Array.of(ref('b')), fields: new Map(), geometry: points([null]) });
    store.transact(() => {
      store.writeRows({ rows: Int32Array.of(ref('b')), fields: new Map(), geometry: points([9]) });
    }, 'local');
    expect(xsOf(store, [ref('b')])).toEqual([9]);
    const before = lastBefore(changes);
    expect(before.geometry?.types[0]).toBe(255);
    store.transact(() => store.writeRows(before), 'local');
    expect(xsOf(store, [ref('b')])).toEqual([null]);
    expect(indexed(store)).not.toContain(ref('b'));
  });
});

describe('a write that marks the rows its geometry is written to', () => {
  it('writes the geometry of the rows marked alone, in a write of their own, counting the rows once', () => {
    const { store, writes, changes, ref, counts } = storeOfThree();
    const rows = Int32Array.of(ref('a'), ref('b'), ref('c'));
    const work = workDuring(counts, () => {
      expect(
        store.writeRows({
          rows,
          fields: new Map(),
          // b is given none and c another geometry: neither is marked
          geometry: points([5, null, 7]),
          written: new Map([['geometry', Uint8Array.of(1, 0, 0)]]),
        }),
      ).toBe(true);
    });
    expect(xsOf(store, [ref('a'), ref('b'), ref('c')])).toEqual([5, 2, 3]);
    // No field and no deletion: the shapes of the row marked are the only write of the tables
    expect(writes).toHaveLength(1);
    expect([...writes[0].rows]).toEqual([ref('a')]);
    expect(writes[0].shapes?.get('geometry')?.formIndex.length).toBe(1);
    expect([...(changes[changes.length - 1].rows?.layers.get('l')?.updated ?? [])]).toEqual([
      ref('a'),
    ]);
    expect(work.rowsWritten).toBe(3);
  });

  it('writes the fields to every row first, then the shapes of the rows marked', () => {
    const { store, writes, ref, counts } = storeOfThree();
    const rows = Int32Array.of(ref('a'), ref('b'), ref('c'));
    const work = workDuring(counts, () => {
      store.writeRows({
        rows,
        fields: new Map<FeatureRowField, unknown[]>([['properties:n', [1, 2, 3]]]),
        geometry: points([null, null, 8]),
        written: new Map([['geometry', Uint8Array.of(0, 0, 1)]]),
      });
    });
    expect(xsOf(store, [ref('a'), ref('b'), ref('c')])).toEqual([1, 2, 8]);
    expect(store.tables.readValues(rows, ['properties:n']).fields.get('properties:n')).toEqual([
      1, 2, 3,
    ]);
    expect(writes.map((values) => [...values.rows])).toEqual([[...rows], [ref('c')]]);
    expect(writes[0].shapes).toBeUndefined();
    expect(writes[1].fields.size).toBe(0);
    expect(work.rowsWritten).toBe(3);
  });

  it('is one write of the tables when every row is marked, or no geometry is given', () => {
    const { store, writes, ref } = storeOfThree();
    store.writeRows({
      rows: Int32Array.of(ref('a'), ref('b')),
      fields: new Map(),
      geometry: points([4, null]),
      written: new Map([['geometry', Uint8Array.of(1, 1)]]),
    });
    expect(writes).toHaveLength(1);
    expect(xsOf(store, [ref('a'), ref('b')])).toEqual([4, null]);
  });
});

describe('the values before of rows deleted and brought back, written back with their marks', () => {
  it('put the rows back as they were, their geometries included', () => {
    const { store, writes, changes, ref } = storeOfThree();
    const [a, b, c] = [ref('a'), ref('b'), ref('c')];
    // a is given a geometry and deleted, b a name, c is deleted
    store.transact(() => {
      store.writeRows({ rows: Int32Array.of(a), fields: new Map(), geometry: points([6]) });
      store.writeRows({
        rows: Int32Array.of(b),
        fields: new Map<FeatureRowField, unknown[]>([['properties:name', ['B']]]),
      });
      store.writeRows({
        rows: Int32Array.of(a, c),
        fields: new Map(),
        deleted: Uint8Array.of(1, 1),
      });
    }, 'local');
    const done = lastBefore(changes);
    expect(done.written?.get('geometry')).toBeDefined();
    // Undone: a and c come back, a with its geometry of before, b loses its name
    writes.length = 0;
    store.transact(() => store.writeRows(done), 'local');
    expect(store.tables.getRowRef('a')).toBe(a);
    expect(store.tables.getRowRef('c')).toBe(c);
    expect(xsOf(store, [a, b, c])).toEqual([1, 2, 3]);
    expect(
      store.tables.readValues(Int32Array.of(b), ['properties:name']).fields.get('properties:name'),
    ).toEqual([undefined]);
    expect(writes).toHaveLength(2);
    // Redone: a and c are deleted again, a with the geometry it was given, which it has when it
    // comes back
    const undone = lastBefore(changes);
    const again = changes.length;
    store.transact(() => store.writeRows(undone), 'local');
    expect(store.tables.getRowRef('a')).toBeUndefined();
    expect(store.tables.getRowRef('c')).toBeUndefined();
    const told = changes[again].rows?.layers.get('l');
    expect([...(told?.deleted ?? [])].sort()).toEqual([a, c].sort());
    expect([...(told?.updated ?? [])]).toEqual([b]);
    store.transact(
      () =>
        store.writeRows({ rows: Int32Array.of(a), fields: new Map(), deleted: Uint8Array.of(0) }),
      'local',
    );
    expect(xsOf(store, [a])).toEqual([6]);
  });
});

describe('null as the value of an attribute', () => {
  it('is read and written back', () => {
    const { store, changes, ref } = storeOfThree();
    const rows = Int32Array.of(ref('a'), ref('b'));
    store.transact(
      () =>
        store.writeRows({
          rows,
          fields: new Map<FeatureRowField, unknown[]>([['properties:x', [null, 1]]]),
        }),
      'local',
    );
    expect(store.tables.readValues(rows, ['properties:x']).fields.get('properties:x')).toEqual([
      null,
      1,
    ]);
    expect(store.listPropertyKeys(Int32Array.of(ref('a')))).toEqual(['x']);
    const read = store.tables.readValues(rows, ['properties:x']);
    store.transact(
      () => store.writeRows({ ...read, rows: Int32Array.of(ref('b'), ref('c')) }),
      'local',
    );
    expect(
      store.tables
        .readValues(Int32Array.of(ref('b'), ref('c')), ['properties:x'])
        .fields.get('properties:x'),
    ).toEqual([null, 1]);
    // The values before give no value of a row that held none: written back, they take it off
    store.transact(() => store.writeRows(lastBefore(changes)), 'local');
    expect(store.listPropertyKeys(Int32Array.of(ref('c')))).toEqual([]);
  });
});

describe('the style {} and no style', () => {
  /** The number of the style the drawing reads of a row */
  const numberOf = (store: Store, ref: number): number => {
    const rows = drawnRowsOf(store.tables);
    const place = rows?.placeOf(ref);
    return place ? (rows?.styleNumberOf(place.group, place.row) ?? -2) : -2;
  };

  it('are one value: read as {}, and written as no style', () => {
    const { store, ref } = storeOfThree();
    const a = ref('a');
    expect(store.tables.readValues(Int32Array.of(a), ['style']).fields.get('style')).toEqual([{}]);
    expect(store.tables.get('l')?.getRowStyle(a)).toEqual({});
    expect(numberOf(store, a)).toBe(-1);
    const writes = drawnRowsOf(store.tables)?.styleWrites;
    // Read and written back: no style is written
    store.writeRows(store.tables.readValues(Int32Array.of(a), ['style']));
    expect(drawnRowsOf(store.tables)?.styleWrites).toBe(writes);
    expect(numberOf(store, a)).toBe(-1);
    // A style, then {}: no style again
    store.writeRows({
      rows: Int32Array.of(a),
      fields: new Map<FeatureRowField, unknown[]>([['style', [{ fillColor: '#f00' }]]]),
    });
    expect(numberOf(store, a)).toBeGreaterThan(0);
    store.writeRows({
      rows: Int32Array.of(a),
      fields: new Map<FeatureRowField, unknown[]>([['style:fillColor', [undefined]]]),
    });
    expect(numberOf(store, a)).toBe(-1);
    expect(store.tables.get('l')?.getRowStyle(a)).toEqual({});
    expect(
      store.tables
        .readValues(Int32Array.of(a), ['style', 'style:fillColor'])
        .fields.get('style:fillColor'),
    ).toEqual([undefined]);
  });

  it('are one value in a page built in a Worker', () => {
    const { store } = storeOfThree();
    const builder = createRowPageBuilder();
    builder.addRow({
      id: 'p',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [4, 4] },
      orderKey: 'b0',
      style: {},
    });
    expect(store.createRowsFromPages('l', builder.finish())).toBe(true);
    const p = store.tables.findRow('p')?.ref as number;
    expect(numberOf(store, p)).toBe(-1);
    expect(store.tables.readValues(Int32Array.of(p), ['style']).fields.get('style')).toEqual([{}]);
  });
});
