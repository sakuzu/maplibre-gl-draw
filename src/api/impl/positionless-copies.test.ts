// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Rows without a geometry (a row of type 255 in `NewRows.geometry`) where core turns a feature
 * back into a row or a file, on an instance:
 *
 * - A copy (`features.duplicate`, by IDs, by the selection, of a whole group) is a row without a
 *   geometry, with the values of its original
 * - The GeoJSON export writes the geometry `null` and the type in the featureType marker, and
 *   leaves it out of the bbox; the import reads a feature of the geometry `null` back as a row
 *   without a geometry of the type of its marker (a Point without one)
 * - The document of the library (`toJSON`) writes the geometry `null`, and `load` reads it back
 *   as a row without a geometry, on the instance it came from and on another
 * - `featuresToGeoJSON`, `parseGeoJSON` and `parseNative` read a feature without a geometry as
 *   the geometry `null`
 * - No geometry operation takes it (union, split, buffer), and a scale leaves it as it is, the
 *   radius of a circle among its values
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { DocumentFeature } from '../../index.js';
import { featuresToGeoJSON, parseGeoJSON, parseNative } from '../../index.js';
import type { FeatureRowField, GeometryColumn } from '../../store/built-in/types.js';
import { createCountedInstance } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
});

/** The type of a row without a geometry, in `GeometryColumn.types` */
const NO_TYPE = 255;

/** The radius of the circle c, in its values */
const RADIUS = 'maplibre-gl-draw:radiusMeters';

/** The marker of the type of a GeoJSON feature */
const FEATURE_TYPE = 'maplibre-gl-draw:featureType';

/** The geometries of rows none of which has one */
function noGeometries(count: number): GeometryColumn {
  return {
    types: new Uint8Array(count).fill(NO_TYPE),
    coordinates: new Float64Array(0),
    valuesPerPosition: 2,
    partStarts: new Int32Array(count + 1),
    ringStarts: new Int32Array(1),
    positionStarts: new Int32Array(1),
  };
}

/** A fresh instance */
function freshInstance(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}

/**
 * An instance with the layer `a` of the point p at (1, 2), the polygon s, and three rows without
 * a geometry: n of the type Point, c of the type Circle with a radius, and g of the type Polygon
 */
function instanceOf(): Instance {
  const instance = freshInstance();
  const { draw, store } = instance;
  draw.layers.create({ id: 'a', name: 'a' });
  draw.features.createMany([
    { id: 'p', type: 'Point', layerId: 'a', geometry: { type: 'Point', coordinates: [1, 2] } },
    {
      id: 's',
      type: 'Polygon',
      layerId: 'a',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
            [0, 0],
          ],
        ],
      },
    },
  ]);
  const created = store.createRows({
    ids: ['n', 'c', 'g'],
    fields: new Map<FeatureRowField, unknown[]>([
      ['type', ['Point', 'Circle', 'Polygon']],
      ['parent', ['a', 'a', 'a']],
      ['orderKey', ['n0', 'n1', 'n2']],
      [`properties:${RADIUS}`, [undefined, 50_000, undefined]],
      ['properties:name', ['N', 'C', 'G']],
    ]),
    geometry: noGeometries(3),
  });
  expect(created).toBe(true);
  return instance;
}

/** The types of the geometries of rows, read through the tables (255 for none) */
function typesOf(instance: Instance, ids: readonly string[]): number[] {
  const { tables } = instance.store;
  return ids.map((id) => {
    const ref = tables.getRowRef(id);
    if (ref === undefined) throw new Error(`no row ${id}`);
    return tables.readValues(Int32Array.of(ref), ['geometry']).geometry?.types[0] ?? -1;
  });
}

/** The feature of the main entry of an ID, which must be there */
function featureOf(instance: Instance, id: string) {
  const feature = instance.draw.features.get(id);
  if (!feature) throw new Error(`no feature ${id}`);
  return feature;
}

/** The copies of an edit, by the name of their originals */
function copiesByName(instance: Instance, ids: Iterable<string>): Map<string, string> {
  const byName = new Map<string, string>();
  for (const id of ids) byName.set(featureOf(instance, id).properties.name as string, id);
  return byName;
}

const STAND_IN = { type: 'Point', coordinates: [] };

describe('a copy of a row without a geometry', () => {
  it('is a row without a geometry, with the values of its original, copied by IDs', async () => {
    const instance = instanceOf();
    const counts = await instance.draw.features.duplicate(['p', 'n', 'c', 'g']);
    expect(counts?.changedCount).toBe(4);
    const copies = copiesByName(instance, counts?.createdIds?.iterate() ?? []);
    expect([...copies.keys()].sort()).toEqual(['C', 'G', 'N', undefined].sort());
    const [n, c, g] = ['N', 'C', 'G'].map((name) => copies.get(name) as string);
    expect(typesOf(instance, [n, c, g])).toEqual([NO_TYPE, NO_TYPE, NO_TYPE]);
    expect(featureOf(instance, c)).toMatchObject({
      type: 'Circle',
      layerId: 'a',
      geometry: STAND_IN,
      properties: { name: 'C', [RADIUS]: 50_000 },
    });
    expect(featureOf(instance, g)).toMatchObject({ type: 'Polygon', geometry: STAND_IN });
    // The original with a geometry is copied with it
    const pCopy = [...(counts?.createdIds?.iterate() ?? [])].find(
      (id) => featureOf(instance, id).type === 'Point' && id !== n,
    ) as string;
    expect(featureOf(instance, pCopy).geometry).toEqual({ type: 'Point', coordinates: [1, 2] });
  });

  it('is a row without a geometry, copied by the selection and moved with an offset', async () => {
    const instance = instanceOf();
    instance.draw.selection.set('feature', ['n', 'p']);
    const counts = await instance.draw.features.duplicate(
      { selection: true },
      { offset: { from: [0, 0], to: [1, 1] } },
    );
    const created = [...(counts?.createdIds?.iterate() ?? [])];
    expect(created).toHaveLength(2);
    const n = created.find((id) => featureOf(instance, id).properties.name === 'N') as string;
    const p = created.find((id) => id !== n) as string;
    expect(typesOf(instance, [n])).toEqual([NO_TYPE]);
    const [lng, lat] = (featureOf(instance, p).geometry as { coordinates: number[] }).coordinates;
    expect(lng).toBeCloseTo(2);
    expect(lat).toBeCloseTo(3);
  });

  it('is a row without a geometry in the new group of the copy of a whole group', async () => {
    const instance = instanceOf();
    const { draw } = instance;
    const groupId = draw.groups.create({ id: 'k', featureIds: ['n', 'c', 'p'] })?.id;
    expect(groupId).toBe('k');
    const counts = await draw.features.duplicate(['n', 'c', 'p']);
    const created = [...(counts?.createdIds?.iterate() ?? [])];
    expect(created).toHaveLength(3);
    const groups = new Set(created.map((id) => featureOf(instance, id).groupId));
    expect(groups.size).toBe(1);
    expect(groups.has('k')).toBe(false);
    expect(groups.has(undefined)).toBe(false);
    const copies = copiesByName(instance, created);
    expect(typesOf(instance, [copies.get('N') as string, copies.get('C') as string])).toEqual([
      NO_TYPE,
      NO_TYPE,
    ]);
  });
});

describe('the GeoJSON of a row without a geometry', () => {
  it('has the geometry null and the type in the marker, and is left out of the bbox', () => {
    const instance = instanceOf();
    const collection = instance.draw.document.toGeoJSON();
    const byId = new Map(collection.features.map((feature) => [feature.id, feature]));
    for (const [id, type] of [
      ['n', 'Point'],
      ['c', 'Circle'],
      ['g', 'Polygon'],
    ]) {
      const feature = byId.get(id);
      expect(feature?.geometry).toBeNull();
      expect(feature?.properties?.[FEATURE_TYPE]).toBe(type);
    }
    expect(byId.get('c')?.properties?.[RADIUS]).toBe(50_000);
    // The bbox of the positions written: p and the square s
    expect(collection.bbox).toEqual([0, 0, 1, 2]);
    // A point with a geometry carries no marker
    expect(byId.get('p')?.properties?.[FEATURE_TYPE]).toBeUndefined();
  });

  it('is read back as a row without a geometry of the type of its marker', async () => {
    const instance = instanceOf();
    const collection = instance.draw.document.toGeoJSON();
    const other = freshInstance();
    other.draw.layers.create({ id: 'b', name: 'b' });
    const result = await other.draw.document.load(collection, { layerId: 'b' });
    expect(result?.skipped ?? []).toEqual([]);
    const ids = result?.featureIds.toArray() ?? [];
    expect(ids).toHaveLength(5);
    const byName = copiesByName(other, ids);
    const [n, c, g] = ['N', 'C', 'G'].map((name) => byName.get(name) as string);
    expect(typesOf(other, [n, c, g])).toEqual([NO_TYPE, NO_TYPE, NO_TYPE]);
    expect(featureOf(other, n)).toMatchObject({ type: 'Point', geometry: STAND_IN });
    expect(featureOf(other, c)).toMatchObject({
      type: 'Circle',
      geometry: STAND_IN,
      properties: { [RADIUS]: 50_000 },
    });
    expect(featureOf(other, g).type).toBe('Polygon');
  });

  it('is read as a Point without a geometry when it has no marker', async () => {
    const instance = freshInstance();
    instance.draw.layers.create({ id: 'b', name: 'b' });
    const result = await instance.draw.document.load(
      {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', geometry: null, properties: { name: 'U' } }],
      },
      { layerId: 'b' },
    );
    const [id] = result?.featureIds.toArray() ?? [];
    expect(featureOf(instance, id)).toMatchObject({
      type: 'Point',
      geometry: STAND_IN,
      properties: { name: 'U' },
    });
    expect(typesOf(instance, [id])).toEqual([NO_TYPE]);
  });

  it('is written by featuresToGeoJSON as the geometry null, from the stand-in and from null', () => {
    const instance = instanceOf();
    const fromStandIn = featuresToGeoJSON([featureOf(instance, 'c')]);
    const fromNull: DocumentFeature = { ...featureOf(instance, 'c'), id: 'd', geometry: null };
    const collection = featuresToGeoJSON([featureOf(instance, 'c'), fromNull]);
    expect(fromStandIn.features[0]?.geometry).toBeNull();
    expect(collection.features.map((feature) => feature.geometry)).toEqual([null, null]);
    expect(collection.features[1]?.properties?.[FEATURE_TYPE]).toBe('Circle');
    expect(collection.bbox).toBeUndefined();
  });

  it('is parsed by parseGeoJSON as the geometry null', async () => {
    const instance = instanceOf();
    const parsed = await parseGeoJSON(instance.draw.document.toGeoJSON());
    const c = parsed.features.find((feature) => feature.properties.name === 'C');
    expect(c).toMatchObject({ type: 'Circle', geometry: null });
    expect(parsed.skipped).toEqual([]);
  });
});

describe('the document of the library of a row without a geometry', () => {
  it('has the geometry null', () => {
    const instance = instanceOf();
    const document = instance.draw.document.toJSON();
    const byId = new Map(document.features.map((feature) => [feature.id, feature]));
    expect(byId.get('n')).toMatchObject({ type: 'Point', geometry: null });
    expect(byId.get('c')).toMatchObject({
      type: 'Circle',
      geometry: null,
      properties: { [RADIUS]: 50_000 },
    });
    expect(byId.get('p')?.geometry).toEqual({ type: 'Point', coordinates: [1, 2] });
  });

  it('is read back as a row without a geometry, on the same instance and on another', async () => {
    const instance = instanceOf();
    const document = instance.draw.document.toJSON();
    for (const target of [instance, freshInstance()]) {
      await target.draw.document.load(document);
      expect(typesOf(target, ['n', 'c', 'g', 'p'])).toEqual([NO_TYPE, NO_TYPE, NO_TYPE, 0]);
      expect(featureOf(target, 'c')).toMatchObject({
        type: 'Circle',
        geometry: STAND_IN,
        properties: { name: 'C', [RADIUS]: 50_000 },
      });
      expect(target.draw.document.toJSON().features).toEqual(document.features);
    }
  });

  it('is parsed by parseNative as the geometry null', async () => {
    const instance = instanceOf();
    const parsed = await parseNative(instance.draw.document.toJSON());
    const g = parsed.features.find((feature) => feature.properties.name === 'G');
    expect(g).toMatchObject({ type: 'Polygon', geometry: null });
  });
});

describe('a geometry operation on a row without a geometry', () => {
  it('is refused: it is no area, no line and nothing to buffer', () => {
    const instance = instanceOf();
    const { features } = instance.draw;
    const refused = expect.objectContaining({ code: 'invalidInput' });
    expect(() => features.union(['s', 'g'])).toThrow(refused);
    expect(() => features.union(['s', 'c'])).toThrow(refused);
    expect(() => features.split('g', 's')).toThrow(refused);
    expect(() => features.buffer(['c'], { distanceMeters: 10 })).toThrow(refused);
    expect(() => features.buffer(['n'], { distanceMeters: 10 })).toThrow(refused);
    expect(typesOf(instance, ['n', 'c', 'g'])).toEqual([NO_TYPE, NO_TYPE, NO_TYPE]);
  });

  it('is left as it is by a scale, the radius of a circle among its values', async () => {
    const instance = instanceOf();
    const counts = await instance.draw.features.scale(['p', 'n', 'c', 'g'], {
      center: [0, 0],
      eastFactor: 2,
      northFactor: 2,
      sizeFactor: 2,
    });
    expect(counts?.changedCount).toBe(1);
    const [lng, lat] = (featureOf(instance, 'p').geometry as { coordinates: number[] }).coordinates;
    expect(lng).toBeCloseTo(2);
    expect(lat).toBeCloseTo(4);
    expect(typesOf(instance, ['n', 'c', 'g'])).toEqual([NO_TYPE, NO_TYPE, NO_TYPE]);
    expect(featureOf(instance, 'c').properties[RADIUS]).toBe(50_000);
  });
});
