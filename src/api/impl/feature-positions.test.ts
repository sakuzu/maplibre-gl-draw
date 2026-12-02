// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The positions of the geometries of features have as many values as those of their layer
 *
 * - A feature of a layer of three values (a height, or a measure) or of four reads its geometry
 *   with that number of values, and that geometry can be written back as it is read
 * - The writes of features (`create`, `createMany`, `update`, `updateMany`) take only positions of
 *   that number: a geometry with another number is refused (`invalidInput`, by the check of the
 *   input or of the patch, before anything is written), and the document stays as it was
 */

import type { Geometry } from 'geojson';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Store as RowStore } from '../../store/built-in/types.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { createResourceDeps, createTestEdits, testFeatureBulk } from '../../test-utils.js';
import { DrawError } from '../errors.js';
import type { FeaturesCollection } from '../features.js';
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

/** Creates a layer whose positions have the values given */
function layer(id: string, valuesPerPosition: 2 | 3 | 4, thirdValue?: 'measure'): void {
  rows.createLayer(
    {
      id,
      name: id,
      visible: true,
      locked: false,
      opacity: 1,
      styleRule: undefined,
      metadata: undefined,
    },
    { valuesPerPosition, ...(thirdValue && { thirdValue }) },
  );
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

/** The layers of more than two values, and the values past the longitude and the latitude */
const LAYERS: {
  name: string;
  valuesPerPosition: 3 | 4;
  thirdValue?: 'measure';
  values: (n: number) => number[];
}[] = [
  { name: 'heights', valuesPerPosition: 3, values: (n) => [10 * n] },
  { name: 'measures', valuesPerPosition: 3, thirdValue: 'measure', values: (n) => [n / 2] },
  { name: 'heights and measures', valuesPerPosition: 4, values: (n) => [10 * n, n / 2] },
];

for (const kind of LAYERS) {
  describe(`the features of a layer with ${kind.name}`, () => {
    /** A position with the values of the layer */
    const at = (x: number, y: number, n: number) => [x, y, ...kind.values(n)];
    /** A line and a square of the layer */
    const LINE: Geometry = { type: 'LineString', coordinates: [at(0, 0, 1), at(1, 0, 2)] };
    const SQUARE: Geometry = {
      type: 'Polygon',
      coordinates: [[at(0, 0, 1), at(1, 0, 2), at(1, 1, 3), at(0, 1, 4), at(0, 0, 1)]],
    };
    /** Each position of a geometry with one value fewer, and with one more */
    const fewer = (g: Geometry): Geometry =>
      JSON.parse(JSON.stringify(g), (_key, value) =>
        Array.isArray(value) && typeof value[0] === 'number' ? value.slice(0, -1) : value,
      );
    const more = (g: Geometry): Geometry =>
      JSON.parse(JSON.stringify(g), (_key, value) =>
        Array.isArray(value) && typeof value[0] === 'number' ? [...value, 7] : value,
      );

    beforeEach(() => {
      layer('l', kind.valuesPerPosition, kind.thirdValue);
      features.createMany([
        { id: 'ln', type: 'LineString', geometry: LINE, layerId: 'l' },
        { id: 'sq', type: 'Polygon', geometry: SQUARE, layerId: 'l' },
      ]);
    });

    it('read their geometries with the values of the layer, and write them back as read', () => {
      expect(features.get('ln')?.geometry).toEqual(LINE);
      expect(features.get('sq')?.geometry).toEqual(SQUARE);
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
    });

    it('refuse a geometry with another number of values, before anything is written', () => {
      const before = [features.get('ln'), features.get('sq')];
      for (const geometry of [fewer(LINE), more(LINE)]) {
        const created = errorOf(() =>
          features.create({ id: 'x', type: 'LineString', geometry, layerId: 'l' }),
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
      // A feature created in the layer of the group given takes the values of that layer
      store.createGroup({ id: 'g', name: 'g', layerId: 'l' } as never);
      expect(
        errorOf(() =>
          features.create({ id: 'y', type: 'LineString', geometry: fewer(LINE), groupId: 'g' }),
        )?.message,
      ).toMatch(/^The input has /);
      expect(features.get('x')).toBeUndefined();
      expect(features.get('y')).toBeUndefined();
      expect([features.get('ln'), features.get('sq')]).toEqual(before);
    });
  });
}

describe('the features of a layer of two values', () => {
  it('refuse a geometry with a height, and take one without', () => {
    layer('flat', 2);
    const flat: Geometry = { type: 'Point', coordinates: [1, 2] };
    const high: Geometry = { type: 'Point', coordinates: [1, 2, 3] };
    expect(
      errorOf(() => features.create({ id: 'p', type: 'Point', geometry: high, layerId: 'flat' }))
        ?.code,
    ).toBe('invalidInput');
    expect(
      features.create({ id: 'p', type: 'Point', geometry: flat, layerId: 'flat' })?.geometry,
    ).toEqual(flat);
    expect(errorOf(() => features.update('p', { geometry: high }))?.code).toBe('invalidInput');
    expect(features.get('p')?.geometry).toEqual(flat);
  });
});
