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
 *   it. The write is one write of the tables, the marks given as the rows each field is written to
 *   (`selected`), the shapes made in the dimensions of all the layers the rows marked go to; a row
 *   the marks write nothing to is left out of it and of the change. A row marked moves to a layer of other dimensions with its geometry,
 *   the values before of such a move written back included. A write the tables refuse writes
 *   nothing and tells no change, a row moved into a layer deleted and created again with other
 *   dimensions included
 * - A write that marks the rows each field is written to writes each field to the rows marked
 *   alone, in one write of the tables, values before of fields written to other rows written back
 *   included: the entries of the rows not marked are neither checked nor written, those of the
 *   keys of the style and of the deletion included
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
  it('writes the geometry of the rows marked alone, in one write of the tables of those rows', () => {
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
    // One write of the tables, of the row marked alone: the rows the marks write nothing to are
    // left out, and are not in the change
    expect(writes).toHaveLength(1);
    expect([...writes[0].rows]).toEqual([ref('a')]);
    expect(writes[0].selected?.get('geometry')).toEqual(Uint8Array.of(1));
    const told = changes[changes.length - 1].rows?.layers.get('l');
    expect([...(told?.fields ?? [])]).toEqual(['geometry']);
    expect([...(told?.updated ?? [])]).toEqual([ref('a')]);
    expect(work.rowsWritten).toBe(1);
  });

  it('writes every field and the shapes of the rows marked in one write of the tables', () => {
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
    expect(writes).toHaveLength(1);
    expect(writes[0].fields.get('properties:n')).toEqual([1, 2, 3]);
    expect([...(writes[0].selected?.keys() ?? [])]).toEqual(['geometry']);
    expect(writes[0].selected?.get('geometry')).toEqual(Uint8Array.of(0, 0, 1));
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

/** Points of three values at the x given, the third value of each `x * 10`, as one column */
function points3(xs: readonly number[]): GeometryColumn {
  const starts = Int32Array.from({ length: xs.length + 1 }, (_, i) => i);
  return {
    types: new Uint8Array(xs.length),
    coordinates: Float64Array.from(xs.flatMap((x) => [x, x, x * 10])),
    valuesPerPosition: 3,
    partStarts: starts,
    ringStarts: starts,
    positionStarts: starts,
  };
}

/**
 * A Store with the layers `a` (xy), `z` (xyz) and `m` (xym), the points p, q and r in the layer
 * given at 1, 2 and 3, the writes of the tables it makes, and the changes it tells (with the
 * values before)
 */
function storeOfDimensions(rowsIn: 'a' | 'z' | 'm') {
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
  store.createLayer(layer('a'));
  store.createLayer(layer('z'), { valuesPerPosition: 3, thirdValue: 'height' });
  store.createLayer(layer('m'), { valuesPerPosition: 3, thirdValue: 'measure' });
  const ids = ['p', 'q', 'r'];
  store.createRows({
    ids,
    fields: new Map<FeatureRowField, unknown[]>([
      ['type', ids.map(() => 'Point')],
      ['parent', ids.map(() => rowsIn)],
      ['orderKey', ['a0', 'a1', 'a2']],
    ]),
    geometry: rowsIn === 'a' ? points([1, 2, 3]) : points3([1, 2, 3]),
  });
  const changes: StoreChange[] = [];
  store.subscribe((change) => changes.push(change), { previousValues: true });
  writes.length = 0;
  const ref = (id: string) => store.tables.findRow(id)?.ref as number;
  return { store, writes, changes, ref };
}

/** The layer of a row and the values of its position, read from the Store */
function placeOf(store: Store, ref: number): { layer: unknown; position: number[] } {
  const read = store.tables.readValues(Int32Array.of(ref), ['parent', 'geometry']);
  const geometry = read.geometry as GeometryColumn;
  const n = geometry.valuesPerPosition;
  return {
    layer: read.fields.get('parent')?.[0],
    position: [...geometry.coordinates.subarray(0, n)],
  };
}

describe('a row marked that moves to a layer of other dimensions', () => {
  it('goes there with its geometry, the rows not marked keeping theirs', () => {
    const { store, writes, ref } = storeOfDimensions('z');
    const [p, q] = [ref('p'), ref('q')];
    expect(
      store.writeRows({
        rows: Int32Array.of(p, q),
        fields: new Map<FeatureRowField, unknown[]>([['parent', ['m', 'z']]]),
        geometry: points3([5, 9]),
        written: new Map([['geometry', Uint8Array.of(1, 0)]]),
      }),
    ).toBe(true);
    expect(placeOf(store, p)).toEqual({ layer: 'm', position: [5, 5, 50] });
    expect(placeOf(store, q)).toEqual({ layer: 'z', position: [2, 2, 20] });
    expect(writes.map((values) => [...values.rows])).toEqual([[p, q]]);
    expect(writes[0].shapes?.get('geometry')?.dimensions).toBe('xym');
  });

  it('comes back with the values before of a transaction that moved it', () => {
    const { store, changes, ref } = storeOfDimensions('m');
    const [p, q] = [ref('p'), ref('q')];
    // q goes to z first, so that the transaction below writes p and q of one layer
    store.writeRows({
      rows: Int32Array.of(q),
      fields: new Map<FeatureRowField, unknown[]>([['parent', ['z']]]),
      geometry: points3([2]),
    });
    // p is moved from m into z with a new geometry, and q is given an attribute
    store.transact(() => {
      store.writeRows({
        rows: Int32Array.of(p),
        fields: new Map<FeatureRowField, unknown[]>([['parent', ['z']]]),
        geometry: points3([7]),
      });
      store.writeRows({
        rows: Int32Array.of(q),
        fields: new Map<FeatureRowField, unknown[]>([['properties:x', [1]]]),
      });
    }, 'local');
    expect(placeOf(store, p)).toEqual({ layer: 'z', position: [7, 7, 70] });
    const before = changes[changes.length - 1].previousValues?.get('z') as RowValues;
    expect(before.written?.get('geometry')).toEqual(Uint8Array.of(1, 0));
    // Undone: p goes back to m with the geometry it had there, and q loses its attribute
    store.transact(() => store.writeRows(before), 'local');
    expect(placeOf(store, p)).toEqual({ layer: 'm', position: [1, 1, 10] });
    expect(placeOf(store, q)).toEqual({ layer: 'z', position: [2, 2, 20] });
    expect(
      store.tables.readValues(Int32Array.of(q), ['properties:x']).fields.get('properties:x'),
    ).toEqual([undefined]);
  });

  it('is written in one write with rows marked to layers of other dimensions, xyz and xym', () => {
    const { store, writes, changes, ref } = storeOfDimensions('a');
    const [p, q, r] = [ref('p'), ref('q'), ref('r')];
    const told = changes.length;
    expect(
      store.writeRows({
        rows: Int32Array.of(p, q, r),
        fields: new Map<FeatureRowField, unknown[]>([
          ['parent', ['m', 'z', 'a']],
          ['properties:n', [1, 2, 3]],
        ]),
        geometry: points3([4, 5, 6]),
        written: new Map([['geometry', Uint8Array.of(1, 1, 0)]]),
      }),
    ).toBe(true);
    expect(placeOf(store, p)).toEqual({ layer: 'm', position: [4, 4, 40] });
    expect(placeOf(store, q)).toEqual({ layer: 'z', position: [5, 5, 50] });
    expect(placeOf(store, r)).toEqual({ layer: 'a', position: [3, 3] });
    // One write, the shapes in the dimensions of both layers (a value a layer has not is NaN)
    expect(writes.map((values) => [...values.rows])).toEqual([[p, q, r]]);
    const shapes = writes[0].shapes?.get('geometry');
    expect(shapes?.dimensions).toBe('xyzm');
    expect([...(shapes?.forms[0].points ?? [])]).toEqual([4, 4, NaN, 40, 5, 5, 50, NaN]);
    expect(changes.length).toBe(told + 1);
  });
});

describe('a write of rows the tables refuse', () => {
  it('writes nothing and tells no change when a row moves to a layer of other dimensions without a geometry', () => {
    const { store, writes, changes, ref } = storeOfDimensions('z');
    const [p, q] = [ref('p'), ref('q')];
    const told = changes.length;
    // q, not marked, moves to a layer of other dimensions without a geometry: refused
    expect(() =>
      store.writeRows({
        rows: Int32Array.of(p, q),
        fields: new Map<FeatureRowField, unknown[]>([
          ['parent', ['m', 'm']],
          ['properties:n', [1, 2]],
        ]),
        geometry: points3([5, 9]),
        written: new Map([['geometry', Uint8Array.of(1, 0)]]),
      }),
    ).toThrow(expect.objectContaining({ code: 'invalidInput' }));
    expect(writes.map((values) => [...values.rows])).toEqual([[p, q]]);
    expect(placeOf(store, p)).toEqual({ layer: 'z', position: [1, 1, 10] });
    expect(placeOf(store, q)).toEqual({ layer: 'z', position: [2, 2, 20] });
    expect(
      store.tables.readValues(Int32Array.of(p, q), ['properties:n']).fields.get('properties:n'),
    ).toEqual([undefined, undefined]);
    expect(changes.length).toBe(told);
  });

  it('writes nothing and tells no change when a row marked has a geometry its layer cannot hold', () => {
    const { store, writes, changes, ref } = storeOfDimensions('a');
    const [p, q, r] = [ref('p'), ref('q'), ref('r')];
    const told = changes.length;
    // q is marked and stays in a, whose positions have two values
    expect(() =>
      store.writeRows({
        rows: Int32Array.of(p, q, r),
        fields: new Map<FeatureRowField, unknown[]>([
          ['parent', ['z', 'a', 'a']],
          ['properties:n', [1, 2, 3]],
        ]),
        geometry: points3([4, 5, 6]),
        written: new Map([['geometry', Uint8Array.of(1, 1, 0)]]),
      }),
    ).toThrow(expect.objectContaining({ code: 'invalidInput' }));
    expect(writes).toHaveLength(0);
    expect(placeOf(store, p)).toEqual({ layer: 'a', position: [1, 1] });
    expect(changes.length).toBe(told);
  });
});

describe('a row moved into a layer deleted and created again with other dimensions', () => {
  it('is refused, nothing written and no change told', () => {
    const { store, writes, changes, ref } = storeOfDimensions('z');
    // x is made of xyz with a row, deleted, and made again of xym: its table keeps xyz
    store.createLayer(layer('x'), { valuesPerPosition: 3, thirdValue: 'height' });
    store.createRows({
      ids: ['s'],
      fields: new Map<FeatureRowField, unknown[]>([
        ['type', ['Point']],
        ['parent', ['x']],
        ['orderKey', ['a0']],
      ]),
      geometry: points3([8]),
    });
    store.deleteLayer('x');
    store.createLayer(layer('x'), { valuesPerPosition: 3, thirdValue: 'measure' });
    writes.length = 0;
    const told = changes.length;
    const [p, q] = [ref('p'), ref('q')];
    expect(() =>
      store.writeRows({
        rows: Int32Array.of(p, q),
        fields: new Map<FeatureRowField, unknown[]>([
          ['parent', ['x', 'z']],
          ['properties:n', [1, 2]],
        ]),
        geometry: points3([5, 9]),
        written: new Map([['geometry', Uint8Array.of(1, 0)]]),
      }),
    ).toThrow(expect.objectContaining({ code: 'invalidInput' }));
    expect(writes).toHaveLength(1);
    expect(placeOf(store, p)).toEqual({ layer: 'z', position: [1, 1, 10] });
    expect(placeOf(store, q)).toEqual({ layer: 'z', position: [2, 2, 20] });
    expect(
      store.tables.readValues(Int32Array.of(p, q), ['properties:n']).fields.get('properties:n'),
    ).toEqual([undefined, undefined]);
    expect(changes.length).toBe(told);
  });
});

/** The values of fields of rows, read from the Store */
function fieldsOf(store: Store, refs: readonly number[], fields: FeatureRowField[]) {
  return store.tables.readValues(Int32Array.from(refs), fields).fields;
}

describe('a write that marks the rows each field is written to', () => {
  it('writes back values before of fields written to other rows in one write of the tables', () => {
    const { store, writes, changes, ref } = storeOfThree();
    const [a, b, c] = [ref('a'), ref('b'), ref('c')];
    store.writeRows({
      rows: Int32Array.of(a, b, c),
      fields: new Map<FeatureRowField, unknown[]>([
        ['style', [{ color: 'red', width: 1 }, { color: 'red', width: 1 }, {}]],
      ]),
    });
    // a is given an attribute, b a geometry and c a key of its style, in three writes
    store.transact(() => {
      store.writeRows({
        rows: Int32Array.of(a),
        fields: new Map<FeatureRowField, unknown[]>([['properties:n', [1]]]),
      });
      store.writeRows({ rows: Int32Array.of(b), fields: new Map(), geometry: points([9]) });
      store.writeRows({
        rows: Int32Array.of(c),
        fields: new Map<FeatureRowField, unknown[]>([['style:color', ['blue']]]),
      });
    }, 'local');
    const before = lastBefore(changes);
    expect(before.written?.get('properties:n')).toEqual(Uint8Array.of(1, 0, 0));
    writes.length = 0;
    const told = changes.length;
    store.transact(() => store.writeRows(before), 'local');
    // One write of the tables, each field to the rows it was written to
    expect(writes).toHaveLength(1);
    expect(writes[0].selected?.get('properties:n')).toEqual(Uint8Array.of(1, 0, 0));
    expect(writes[0].selected?.get('geometry')).toEqual(Uint8Array.of(0, 1, 0));
    expect(writes[0].selected?.get('style')).toEqual(Uint8Array.of(0, 0, 1));
    expect(changes.length).toBe(told + 1);
    expect(xsOf(store, [a, b, c])).toEqual([1, 2, 3]);
    const read = fieldsOf(store, [a, b, c], ['properties:n', 'style']);
    expect(read.get('properties:n')).toEqual([undefined, undefined, undefined]);
    expect(read.get('style')).toEqual([{ color: 'red', width: 1 }, { color: 'red', width: 1 }, {}]);
  });

  it('does not read nor write the entries of the rows not marked', () => {
    const { store, writes, ref } = storeOfThree();
    const [a, b] = [ref('a'), ref('b')];
    expect(
      store.writeRows({
        rows: Int32Array.of(a, b),
        fields: new Map<FeatureRowField, unknown[]>([
          ['properties:n', [1, Symbol('not a value')]],
          ['parent', [42, 'l']],
          ['orderKey', ['a5', '']],
          ['visible', ['yes', false]],
        ]),
        written: new Map([
          ['properties:n', Uint8Array.of(1, 0)],
          ['parent', Uint8Array.of(0, 1)],
          ['orderKey', Uint8Array.of(1, 0)],
          ['visible', Uint8Array.of(0, 1)],
        ]),
      }),
    ).toBe(true);
    expect(writes).toHaveLength(1);
    expect(writes[0].selected?.get('hidden')).toEqual(Uint8Array.of(0, 1));
    expect(writes[0].selected?.get('key')).toEqual(Uint8Array.of(1, 0));
    const read = fieldsOf(store, [a, b], ['properties:n', 'parent', 'orderKey', 'visible']);
    expect(read.get('properties:n')).toEqual([1, undefined]);
    expect(read.get('parent')).toEqual(['l', 'l']);
    expect(read.get('orderKey')).toEqual(['a5', 'a1']);
    expect(read.get('visible')).toEqual([true, false]);
  });

  it('still checks the entries of the rows marked', () => {
    const { store, writes, ref } = storeOfThree();
    expect(() =>
      store.writeRows({
        rows: Int32Array.of(ref('a'), ref('b')),
        fields: new Map<FeatureRowField, unknown[]>([['orderKey', ['a5', '']]]),
        written: new Map([['orderKey', Uint8Array.of(0, 1)]]),
      }),
    ).toThrow(expect.objectContaining({ code: 'invalidInput' }));
    expect(writes).toHaveLength(0);
  });

  it('writes each key of the style to the rows it marks, the other keys kept', () => {
    const { store, ref } = storeOfThree();
    const [a, b] = [ref('a'), ref('b')];
    store.writeRows({
      rows: Int32Array.of(a, b),
      fields: new Map<FeatureRowField, unknown[]>([['style', [{ color: 'red', width: 1 }, {}]]]),
    });
    store.writeRows({
      rows: Int32Array.of(a, b),
      fields: new Map<FeatureRowField, unknown[]>([
        ['style:color', ['blue', 'green']],
        ['style:width', [5, 7]],
      ]),
      written: new Map([
        ['style:color', Uint8Array.of(1, 0)],
        ['style:width', Uint8Array.of(0, 1)],
      ]),
    });
    expect(fieldsOf(store, [a, b], ['style']).get('style')).toEqual([
      { color: 'blue', width: 1 },
      { width: 7 },
    ]);
  });

  it('writes the deletion to the rows it marks alone', () => {
    const { store, ref } = storeOfThree();
    const [a, b] = [ref('a'), ref('b')];
    store.transact(
      () =>
        store.writeRows({ rows: Int32Array.of(a), fields: new Map(), deleted: Uint8Array.of(1) }),
      'local',
    );
    // a is brought back; the entry of b, not marked, would delete it
    store.writeRows({
      rows: Int32Array.of(a, b),
      fields: new Map(),
      deleted: Uint8Array.of(0, 1),
      written: new Map([['deleted', Uint8Array.of(1, 0)]]),
    });
    expect(store.tables.getRowRef('a')).toBe(a);
    expect(store.tables.getRowRef('b')).toBe(b);
    // A deleted row not marked is not brought back
    store.transact(
      () =>
        store.writeRows({ rows: Int32Array.of(a), fields: new Map(), deleted: Uint8Array.of(1) }),
      'local',
    );
    expect(() =>
      store.writeRows({
        rows: Int32Array.of(a, b),
        fields: new Map(),
        deleted: Uint8Array.of(0, 0),
        written: new Map([['deleted', Uint8Array.of(0, 1)]]),
      }),
    ).toThrow(expect.objectContaining({ code: 'notFound' }));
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
    expect(writes).toHaveLength(1);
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
