// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The positions of the geometry of a feature have the values its axes say (`Feature.axes`)
 *
 * - A feature with a height (three values), a measure (four, the third NaN) or both reads its
 *   geometry with them, and that geometry can be written back as it is read; the features of one
 *   layer have axes of their own
 * - The writes of features (`create`, `createMany`, `update`, `updateMany`) take only positions of
 *   the axes given with them, or those of the feature: another geometry is refused
 *   (`invalidInput`, before anything is written), and the document stays as it was
 * - A patch gives axes with a geometry alone, and `null` takes them off with it
 */

import type { Geometry } from 'geojson';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Store as RowStore } from '../../store/built-in/types.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { createResourceDeps, createTestEdits, testFeatureBulk } from '../../test-utils.js';
import { DrawError } from '../errors.js';
import type { FeaturesCollection } from '../features.js';
import type { PositionAxes } from '../model.js';
import { createFeatures } from './features.js';

let store: InstanceDocument;
let rows: RowStore;
let features: FeaturesCollection;

beforeEach(() => {
  const made = createTestEdits();
  store = made.store;
  rows = made.rows;
  features = createFeatures(createResourceDeps(store), testFeatureBulk(made.edits));
});

/** Creates a layer */
function layer(id: string): void {
  rows.createLayer({
    id,
    name: id,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
}

/** The error a call throws, or undefined */
function errorOf(fn: () => unknown): DrawError | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof DrawError) return error;
    throw error;
  }
  return undefined;
}

/** The axes of features, and the values past the longitude and the latitude */
const KINDS: {
  name: string;
  axes: PositionAxes;
  values: (n: number) => number[];
}[] = [
  { name: 'heights', axes: { z: 'EPSG:6695' }, values: (n) => [10 * n] },
  { name: 'measures', axes: { m: 'km' }, values: (n) => [Number.NaN, n / 2] },
  { name: 'heights and measures', axes: { z: 'h', m: 'km' }, values: (n) => [10 * n, n / 2] },
];

for (const kind of KINDS) {
  describe(`features with ${kind.name}`, () => {
    const { axes } = kind;
    /** A position with the values of the axes */
    const at = (x: number, y: number, n: number) => [x, y, ...kind.values(n)];
    /** A line and a square of the axes */
    const LINE: Geometry = { type: 'LineString', coordinates: [at(0, 0, 1), at(1, 0, 2)] };
    const SQUARE: Geometry = {
      type: 'Polygon',
      coordinates: [[at(0, 0, 1), at(1, 0, 2), at(1, 1, 3), at(0, 1, 4), at(0, 0, 1)]],
    };
    /** Each position of a geometry with one value fewer, and with one more */
    const mapped = (g: Geometry, of: (position: number[]) => number[]): Geometry => {
      const map = (value: unknown[]): unknown[] =>
        typeof value[0] === 'number'
          ? of(value as number[])
          : value.map((v) => map(v as unknown[]));
      const { type, coordinates } = g as { type: string; coordinates: unknown[] };
      return { type, coordinates: map(coordinates) } as Geometry;
    };
    const fewer = (g: Geometry): Geometry => mapped(g, (position) => position.slice(0, -1));
    const more = (g: Geometry): Geometry => mapped(g, (position) => [...position, 7]);

    beforeEach(() => {
      layer('l');
      features.createMany([
        { id: 'ln', type: 'LineString', geometry: LINE, axes, layerId: 'l' },
        { id: 'sq', type: 'Polygon', geometry: SQUARE, axes, layerId: 'l' },
      ]);
    });

    it('read their geometries with the values of their axes, and write them back as read', () => {
      expect(features.get('ln')?.geometry).toEqual(LINE);
      expect(features.get('sq')?.geometry).toEqual(SQUARE);
      expect(features.get('ln')?.axes).toEqual(axes);
      const line = features.get('ln')?.geometry as Geometry;
      expect(features.update('ln', { geometry: line })?.geometry).toEqual(LINE);
      const square = features.get('sq')?.geometry as Geometry;
      expect(
        features.updateMany([
          { id: 'ln', patch: { geometry: line } },
          { id: 'sq', patch: { geometry: square } },
        ]),
      ).toHaveLength(2);
      const moved: Geometry = { type: 'LineString', coordinates: [at(0, 0, 5), at(2, 3, 6)] };
      expect(features.update('ln', { geometry: moved })?.geometry).toEqual(moved);
      expect(features.get('ln')?.geometry).toEqual(moved);
      // A patch without axes keeps those of the feature
      expect(features.get('ln')?.axes).toEqual(axes);
    });

    it('refuse a geometry with another number of values, before anything is written', () => {
      const before = [features.get('ln'), features.get('sq')];
      for (const geometry of [fewer(LINE), more(LINE)]) {
        const created = errorOf(() =>
          features.create({ id: 'x', type: 'LineString', geometry, axes, layerId: 'l' }),
        );
        expect(created?.code).toBe('invalidInput');
        expect(created?.message).toMatch(/^The input has /);
        const updated = errorOf(() => features.update('ln', { geometry }));
        expect(updated?.code).toBe('invalidInput');
        expect(updated?.message).toMatch(/^The patch has /);
      }
      for (const geometry of [fewer(SQUARE), more(SQUARE)]) {
        const many = errorOf(() =>
          features.updateMany([
            { id: 'ln', patch: { geometry: LINE } },
            { id: 'sq', patch: { geometry } },
          ]),
        );
        expect(many?.code).toBe('invalidInput');
        expect(many?.message).toMatch(/^The patch has /);
      }
      // Without axes, a position has two values
      expect(
        errorOf(() =>
          features.create({ id: 'y', type: 'LineString', geometry: LINE, layerId: 'l' }),
        )?.message,
      ).toMatch(/^The input has /);
      expect(features.get('x')).toBeUndefined();
      expect(features.get('y')).toBeUndefined();
      expect([features.get('ln'), features.get('sq')]).toEqual(before);
    });
  });
}

describe('the axes of a feature', () => {
  const FLAT: Geometry = { type: 'Point', coordinates: [1, 2] };
  const HIGH: Geometry = { type: 'Point', coordinates: [1, 2, 3] };

  beforeEach(() => layer('l'));

  /** Creates a point, with axes when they are given */
  const create = (id: string, geometry: Geometry, axes?: PositionAxes | null) =>
    features.create({
      id,
      type: 'Point',
      geometry,
      layerId: 'l',
      ...(axes !== undefined && { axes }),
    });

  it('are those of each feature of a layer', () => {
    create('flat', FLAT);
    create('high', HIGH, { z: 'h' });
    create('measured', { type: 'Point', coordinates: [1, 2, Number.NaN, 4] }, { m: 'km' });
    create('both', { type: 'Point', coordinates: [1, 2, 3, 4] }, { z: 'other', m: 'km' });
    expect(features.list().map((f) => f.axes)).toEqual([
      undefined,
      { z: 'h' },
      { m: 'km' },
      { z: 'other', m: 'km' },
    ]);
    expect(features.get('flat')).not.toHaveProperty('axes');
    expect(Object.isFrozen(features.get('high')?.axes)).toBe(true);
  });

  it('are asked for by a height, the error saying how to give one of an unknown meaning', () => {
    const error = errorOf(() => create('p', HIGH));
    expect(error?.code).toBe('invalidInput');
    expect(error?.message).toContain("{ z: 'unknown' }");
    expect(create('p', HIGH, { z: 'unknown' })?.axes).toEqual({ z: 'unknown' });
  });

  it('are given with a new geometry, kept without, and taken off with null', () => {
    create('p', FLAT);
    expect(errorOf(() => features.update('p', { geometry: HIGH }))?.code).toBe('invalidInput');
    expect(features.update('p', { geometry: HIGH, axes: { z: 'h' } })?.axes).toEqual({ z: 'h' });
    const moved: Geometry = { type: 'Point', coordinates: [5, 6, 7] };
    expect(features.update('p', { geometry: moved })?.axes).toEqual({ z: 'h' });
    // Two values for a feature that has a height are refused, unless its axes go too
    expect(errorOf(() => features.update('p', { geometry: FLAT }))?.code).toBe('invalidInput');
    expect(features.get('p')?.geometry).toEqual(moved);
    expect(features.update('p', { geometry: FLAT, axes: null })).not.toHaveProperty('axes');
    expect(features.get('p')?.geometry).toEqual(FLAT);
  });

  it('are changed by a patch of the same positions under other names', () => {
    create('p', HIGH, { z: 'h' });
    expect(features.update('p', { geometry: HIGH, axes: { z: 'other' } })?.axes).toEqual({
      z: 'other',
    });
    expect(features.get('p')?.axes).toEqual({ z: 'other' });
  });

  it('are refused without a geometry, and when they are not axes', () => {
    create('p', HIGH, { z: 'h' });
    for (const axes of [{ z: 'x' }, null]) {
      expect(errorOf(() => features.update('p', { axes }))?.code).toBe('invalidInput');
    }
    for (const axes of [
      {},
      { z: '' },
      { z: 1 },
      { t: 'x' },
      'z',
      ['z'],
    ] as unknown as PositionAxes[]) {
      expect(errorOf(() => create('x', HIGH, axes))?.code, JSON.stringify(axes)).toBe(
        'invalidInput',
      );
      expect(errorOf(() => features.update('p', { geometry: HIGH, axes }))?.code).toBe(
        'invalidInput',
      );
    }
    expect(features.get('p')?.axes).toEqual({ z: 'h' });
  });

  it('let a height be missing, given as NaN or as null, but not a longitude', () => {
    const line = (...heights: unknown[]) =>
      ({ type: 'LineString', coordinates: heights.map((h, i) => [i, 0, h]) }) as Geometry;
    const input = { type: 'LineString' as const, layerId: 'l', axes: { z: 'h' } };
    const made = features.create({ ...input, id: 'ln', geometry: line(1, null, Number.NaN) });
    expect(made?.geometry).toEqual(line(1, Number.NaN, Number.NaN));
    // What JSON makes of a feature read is taken as it is
    const copy = JSON.parse(JSON.stringify({ ...made, id: 'copy' }));
    expect(features.create({ ...input, id: 'copy', geometry: copy.geometry })?.geometry).toEqual(
      made?.geometry,
    );
    for (const x of [null, Number.NaN]) {
      const geometry = { type: 'Point', coordinates: [x, 0, 1] } as unknown as Geometry;
      expect(errorOf(() => create('x', geometry, { z: 'h' }))?.code).toBe('invalidInput');
    }
    const infinite = line(1, Number.POSITIVE_INFINITY);
    expect(errorOf(() => features.create({ ...input, id: 'x', geometry: infinite }))?.code).toBe(
      'invalidInput',
    );
  });
});
