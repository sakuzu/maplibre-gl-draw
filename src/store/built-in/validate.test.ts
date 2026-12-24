// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `validateRowValues`: the first value of rows that breaks the rule of its field
 * (`FeatureRowField`), without a Store, and `null` for values that keep every rule
 */

import { describe, expect, it } from 'vitest';
import { DrawError } from '../../shared/errors.js';
import type { FeatureRowField, GeometryColumn, NewRows, RowValues } from './types.js';
import { validateRowValues } from './validate.js';

/** A column of the geometries of rows, from its arrays */
function column(
  types: number[],
  partStarts: number[],
  ringStarts: number[],
  positionStarts: number[],
  coordinates: number[],
  valuesPerPosition = 2,
  axes?: GeometryColumn['axes'],
): GeometryColumn {
  return {
    types: Uint8Array.from(types),
    ...(axes && { axes }),
    coordinates: Float64Array.from(coordinates),
    valuesPerPosition,
    partStarts: Int32Array.from(partStarts),
    ringStarts: Int32Array.from(ringStarts),
    positionStarts: Int32Array.from(positionStarts),
  };
}

/** Two points */
const TWO_POINTS = column([0, 0], [0, 1, 2], [0, 1, 2], [0, 1, 2], [0, 0, 1, 1]);

/** A square, closed, and the same square with its last position moved */
const SQUARE = [0, 0, 1, 0, 1, 1, 0, 1, 0, 0];
const OPEN_SQUARE = [0, 0, 1, 0, 1, 1, 0, 1, 0, 0.5];

/** Values written to two rows */
function written(
  fields: ReadonlyArray<[string, unknown[]]>,
  more: { geometry?: GeometryColumn; deleted?: Uint8Array } = {},
): RowValues {
  return {
    rows: Int32Array.of(0, 1),
    fields: new Map(fields as Array<[FeatureRowField, unknown[]]>),
    ...more,
  };
}

/** Two new rows of the layer `a` */
function created(
  fields: ReadonlyArray<[string, unknown[]]> = [],
  geometry: GeometryColumn = TWO_POINTS,
): NewRows {
  return {
    ids: ['x', 'y'],
    fields: new Map([
      ['type', ['Point', 'Point']],
      ['parent', ['a', 'a']],
      ['orderKey', ['k1', 'k2']],
      ...fields,
    ] as Array<[FeatureRowField, unknown[]]>),
    geometry,
  };
}

describe('validateRowValues', () => {
  it('is null for values that keep every rule', () => {
    expect(validateRowValues(created())).toBeNull();
    expect(
      validateRowValues(
        written([
          ['type', ['Polygon', 'my-type']],
          ['visible', [true, false]],
          ['locked', [false, true]],
          ['style', [{}, { fillColor: '#f00', strokeWidth: 2, custom: 'kept' }]],
          ['style:fillColor', ['#0f0', undefined]],
          ['properties:name', ['A', undefined]],
          ['properties:nested', [{ a: [1, 'x', null, true, { b: 2.5 }] }, []]],
          ['parent', ['a', 'g']],
          ['orderKey', ['V', 'W1']],
        ]),
      ),
    ).toBeNull();
    // A value undefined of a new row takes the value of a new feature
    expect(
      validateRowValues(
        created([
          ['visible', [undefined, false]],
          ['style', [undefined, {}]],
        ]),
      ),
    ).toBeNull();
  });

  it('tells the first value that breaks a rule: its row, its field and why', () => {
    // An array with no entry 1
    const sparse: unknown[] = [1];
    sparse[2] = 3;
    const cases: Array<[RowValues | NewRows, number, string]> = [
      [written([['type', ['Point', '']]]), 1, 'type'],
      [written([['type', ['Point', 3]]]), 1, 'type'],
      [written([['visible', [true, 'yes']]]), 1, 'visible'],
      [written([['locked', [0, false]]]), 0, 'locked'],
      [written([['style', [{}, { fillColor: Number.NaN }]]]), 1, 'style'],
      [written([['style', [[], {}]]]), 0, 'style'],
      [written([['style', [null, {}]]]), 0, 'style'],
      [written([['style:fillColor', ['#f00', Number.POSITIVE_INFINITY]]]), 1, 'style:fillColor'],
      [written([['properties:f', ['ok', () => 1]]]), 1, 'properties:f'],
      [written([['properties:n', [1, Number.NaN]]]), 1, 'properties:n'],
      [written([['properties:o', [{ when: new Date(0) }, 1]]]), 0, 'properties:o'],
      [written([['properties:o', [{ a: undefined }, 1]]]), 0, 'properties:o'],
      [written([['properties:a', [1, sparse]]]), 1, 'properties:a'],
      [written([['properties:b', [1n, 1]]]), 0, 'properties:b'],
      [written([['parent', ['a', '']]]), 1, 'parent'],
      [written([['orderKey', ['', 'k']]]), 0, 'orderKey'],
      // A value of a row not created is not left out
      [written([['visible', [true, undefined]]]), 1, 'visible'],
      // The first row first, then the fields in their order
      [
        written([
          ['visible', [true, 1]],
          ['type', ['', 'Point']],
        ]),
        0,
        'type',
      ],
    ];
    for (const [values, row, field] of cases) {
      const problem = validateRowValues(values);
      expect(problem, `${field} of row ${row}`).toEqual({ row, field, reason: expect.any(String) });
      expect(problem?.reason.length).toBeGreaterThan(0);
    }
    // A key of the style holds any value JSON holds
    expect(validateRowValues(written([['style', [{}, { fillColor: { r: 1 } }]]]))).toBeNull();
  });

  it('refuses a value of an attribute that is in itself', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const list: unknown[] = [];
    list.push(list);
    expect(validateRowValues(written([['properties:x', [loop, 1]]]))?.row).toBe(0);
    expect(validateRowValues(written([['properties:x', [1, list]]]))?.row).toBe(1);
    // The same object twice side by side is not in itself
    const shared = { a: 1 };
    expect(validateRowValues(written([['properties:x', [[shared, shared], 1]]]))).toBeNull();
  });

  it('tells a field that is not one of a row, the geometry given as a field, and missing fields of new rows', () => {
    expect(validateRowValues(written([['hidden', [true, true]]]))).toEqual(
      expect.objectContaining({ row: 0, field: 'hidden' }),
    );
    expect(validateRowValues(written([['properties:', [1, 1]]]))?.field).toBe('properties:');
    expect(validateRowValues(written([['geometry', [null, null]]]))?.field).toBe('geometry');
    expect(validateRowValues(written([['visible', [true]]]))?.field).toBe('visible');
    const missing = created();
    (missing.fields as Map<FeatureRowField, unknown[]>).delete('orderKey');
    expect(validateRowValues(missing)?.field).toBe('orderKey');
    expect(validateRowValues(created([['parent', ['a', undefined]]]))).toEqual(
      expect.objectContaining({ row: 1, field: 'parent' }),
    );
    expect(
      validateRowValues({ ...created(), geometry: undefined } as unknown as NewRows)?.field,
    ).toBe('geometry');
    expect(validateRowValues(written([], { deleted: new Uint8Array(3) }))?.field).toBe('deleted');
  });

  it('checks the geometries: their types, parts, rings, finite values and closed rings', () => {
    const geometry = (g: GeometryColumn) => validateRowValues(written([], { geometry: g }));
    expect(geometry(TWO_POINTS)).toBeNull();
    // A polygon closed, and one whose ring is not
    const polygon = (coordinates: number[]) =>
      column([0, 2], [0, 1, 2], [0, 1, 2], [0, 1, 6], [5, 5, ...coordinates]);
    expect(geometry(polygon(SQUARE))).toBeNull();
    expect(geometry(polygon(OPEN_SQUARE))).toEqual(
      expect.objectContaining({ row: 1, field: 'geometry' }),
    );
    // A value that is not finite
    expect(
      geometry(column([0, 0], [0, 1, 2], [0, 1, 2], [0, 1, 2], [0, 0, Number.NaN, 1])),
    ).toEqual(expect.objectContaining({ row: 1, field: 'geometry' }));
    // A point of two positions, a point of two parts, a type that is not one
    expect(geometry(column([0, 0], [0, 1, 2], [0, 1, 2], [0, 2, 3], [0, 0, 1, 1, 2, 2]))?.row).toBe(
      0,
    );
    expect(
      geometry(column([0, 0], [0, 2, 3], [0, 1, 2, 3], [0, 1, 2, 3], [0, 0, 1, 1, 2, 2]))?.row,
    ).toBe(0);
    expect(geometry(column([0, 9], [0, 1, 2], [0, 1, 2], [0, 1, 2], [0, 0, 1, 1]))?.row).toBe(1);
    // A row without a geometry has no part, a new row as any other
    expect(geometry(column([0, 255], [0, 1, 1], [0, 1], [0, 1], [0, 0]))).toBeNull();
    expect(geometry(column([0, 255], [0, 1, 2], [0, 1, 2], [0, 1, 2], [0, 0, 1, 1]))?.row).toBe(1);
    expect(
      validateRowValues(created([], column([0, 255], [0, 1, 1], [0, 1], [0, 1], [0, 0]))),
    ).toBeNull();
    expect(
      validateRowValues(
        created([], column([0, 255], [0, 1, 2], [0, 1, 2], [0, 1, 2], [0, 0, 1, 1])),
      ),
    ).toEqual(expect.objectContaining({ row: 1, field: 'geometry' }));
    // The arrays of the column: the starts, the coordinates and the values of a position
    expect(geometry(column([0, 0], [0, 1, 2], [0, 1, 2], [0, 1, 2], [0, 0, 1]))?.field).toBe(
      'geometry',
    );
    expect(geometry(column([0, 0], [0, 2, 1], [0, 1, 2], [0, 1, 2], [0, 0, 1, 1]))?.field).toBe(
      'geometry',
    );
    expect(geometry(column([0], [0, 1], [0, 1], [0, 1], [0, 0]))?.field).toBe('geometry');
    // The multi geometries: parts of one ring (of one position for points), rings closed
    const multi = column(
      [3, 4, 5],
      [0, 2, 4, 5],
      [0, 1, 2, 3, 4, 5],
      [0, 1, 2, 4, 6, 11],
      [0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, ...SQUARE],
    );
    expect(
      validateRowValues({ ...written([]), rows: Int32Array.of(0, 1, 2), geometry: multi }),
    ).toBeNull();
    const openMulti = {
      ...multi,
      coordinates: Float64Array.from([0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, ...OPEN_SQUARE]),
    };
    expect(
      validateRowValues({ ...written([]), rows: Int32Array.of(0, 1, 2), geometry: openMulti }),
    ).toEqual(expect.objectContaining({ row: 2, field: 'geometry' }));
  });

  it('checks the positions by the axes of each row, every value of them', () => {
    const three = column(
      [0, 2],
      [0, 1, 2],
      [0, 1, 2],
      [0, 1, 6],
      [5, 5, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0],
      3,
      [{ z: 'a' }, { z: 'b' }],
    );
    const problem = (geometry: GeometryColumn) => validateRowValues(written([], { geometry }));
    expect(problem(three)).toBeNull();
    // A ring whose last position has another height is not closed, NaN beside a height included
    for (const height of [7, Number.NaN]) {
      const values = Float64Array.from(three.coordinates);
      values[values.length - 1] = height;
      expect(problem({ ...three, coordinates: values })).toEqual(
        expect.objectContaining({ row: 1, field: 'geometry' }),
      );
    }
    // No height at all: the last position is the first
    const none = Float64Array.from(three.coordinates, (v, i) => (i % 3 === 2 ? Number.NaN : v));
    expect(problem({ ...three, coordinates: none })).toBeNull();
    // The axes do not name the heights the positions have
    for (const axes of [undefined, [{ z: 'a' }, undefined]]) {
      const { axes: _, ...rest } = three;
      expect(problem({ ...rest, ...(axes && { axes }) })?.row).toBe(axes ? 1 : 0);
    }
    // Rows of every axes side by side, each value a row has not NaN
    const mixed = [
      ...[0, 0, Number.NaN, Number.NaN],
      ...[1, 1, 10, Number.NaN],
      ...[2, 2, Number.NaN, 20],
      ...[3, 3, 30, 40],
    ];
    const mixedWith = (at: number, value: number) => mixed.map((v, i) => (i === at ? value : v));
    const names = [undefined, { z: 'h' }, { m: 'k' }, { z: 'h', m: 'k' }];
    const starts = [0, 1, 2, 3, 4];
    const four = (coordinates: number[], axes: GeometryColumn['axes'] = names) =>
      validateRowValues({
        rows: Int32Array.of(0, 1, 2, 3),
        fields: new Map(),
        geometry: column([0, 0, 0, 0], starts, starts, starts, coordinates, 4, axes),
      });
    expect(four(mixed)).toBeNull();
    // A height in the row of a measure alone, and a measure in the row of a height alone
    expect(four(mixedWith(10, 5))?.row).toBe(2);
    expect(four(mixedWith(7, 5))?.row).toBe(1);
    // A height may be left out; a longitude, and a value that is infinite, may not
    expect(four(mixedWith(6, Number.NaN))).toBeNull();
    expect(four(mixedWith(4, Number.NaN))?.row).toBe(1);
    expect(four(mixedWith(6, Number.POSITIVE_INFINITY))?.row).toBe(1);
    // Fewer values than the axes of a row need, and axes that are not axes
    expect(
      problem(
        column([0, 0], [0, 1, 2], [0, 1, 2], [0, 1, 2], [0, 0, 1, 1], 2, [undefined, { z: 'h' }]),
      )?.row,
    ).toBe(1);
    for (const bad of [
      {},
      { z: '' },
      { z: 'x'.repeat(257) },
      { z: '\ud800' },
      { t: 'x' },
      'z',
      null,
    ]) {
      const axes = [undefined, bad, names[2], names[3]] as unknown as GeometryColumn['axes'];
      expect(four(mixed, axes), JSON.stringify(bad)).toEqual(
        expect.objectContaining({ row: 1, field: 'geometry' }),
      );
    }
    // The axes of another number of rows
    expect(four(mixed, names.slice(1))?.field).toBe('geometry');
  });

  it('throws for what is not values of rows', () => {
    expect(() => validateRowValues(null as unknown as NewRows)).toThrow(DrawError);
    expect(() =>
      validateRowValues({ rows: Int32Array.of(0), fields: {} } as unknown as RowValues),
    ).toThrow(DrawError);
  });
});
