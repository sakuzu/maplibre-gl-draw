// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The fields of a feature given as it is (`featureTypes.getTransformFields`)
 *
 * - They are the fields the instance rewrites when it scales and turns the feature: the keys of
 *   the properties a scaling and a rotation change, and whether the scaling keeps the shape. For
 *   every built-in type, a custom type that declares fields, and a definition that overrides a
 *   built-in type for the features it takes (`appliesTo`), which leaves the others to the
 *   built-in type
 * - A value that is not a feature is refused with `invalidInput`
 */

import { afterEach, describe, expect, it } from 'vitest';
import { drawPropertyKey } from '../../shared/properties.js';
import { createCountedInstance } from '../../test-utils.js';
import { DrawError } from '../errors.js';
import type { FeatureCandidate, TransformFields } from '../extension/feature-type.js';
import type { Feature, FeatureInput } from '../model.js';

type Position = [number, number];

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

const renderer = { onAdd() {}, draw() {}, onRemove() {} };

/** The feature as `getTransformFields` takes it */
function candidateOf(feature: Feature): FeatureCandidate {
  return {
    type: feature.type,
    style: feature.style,
    getProperty: (key) => feature.properties[key],
  };
}

/** Positions whose first is one degree east of the center of the edits, `[0, 0]` */
const LINE: Position[] = [
  [1, 0],
  [1.1, 0.1],
  [1.2, 0],
];
const RING: Position[] = [...LINE, [1, 0]];

/**
 * A feature of every built-in type, of a custom type that declares fields, and two polygons of
 * which a definition that overrides `Polygon` takes the red one
 */
const INPUTS: FeatureInput[] = [
  { id: 'pt', type: 'Point', geometry: { type: 'Point', coordinates: [1, 0] } },
  { id: 'ln', type: 'LineString', geometry: { type: 'LineString', coordinates: LINE } },
  { id: 'pg', type: 'Polygon', geometry: { type: 'Polygon', coordinates: [RING] } },
  {
    id: 'red',
    type: 'Polygon',
    geometry: { type: 'Polygon', coordinates: [RING] },
    style: { fillColor: '#ff0000' },
  },
  { id: 'mpt', type: 'MultiPoint', geometry: { type: 'MultiPoint', coordinates: LINE } },
  {
    id: 'mln',
    type: 'MultiLineString',
    geometry: { type: 'MultiLineString', coordinates: [LINE] },
  },
  { id: 'mpg', type: 'MultiPolygon', geometry: { type: 'MultiPolygon', coordinates: [[RING]] } },
  {
    id: 'ci',
    type: 'Circle',
    geometry: { type: 'Point', coordinates: [1, 0] },
    properties: { [drawPropertyKey('radiusMeters')]: 100 },
  },
  { id: 'fh', type: 'Freehand', geometry: { type: 'LineString', coordinates: LINE } },
  {
    id: 'im',
    type: 'Image',
    geometry: { type: 'Point', coordinates: [1, 0] },
    properties: {
      [drawPropertyKey('imageWidth')]: 40,
      [drawPropertyKey('imageHeight')]: 20,
      [drawPropertyKey('createdZoom')]: 8,
    },
  },
  { id: 'pin', type: 'pin', geometry: { type: 'Point', coordinates: [1, 0] } },
];

/** An instance with the custom type, the definition that overrides `Polygon`, and the features */
function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  const types = instance.draw.extensions.featureTypes;
  types.add({
    type: 'pin',
    geometry: 'Point',
    renderer,
    transformFields: {
      rotationDegreesKey: 'turn',
      bearingDegreesKey: 'facing',
      sizeKey: 'grow',
      isScaledUniformly: true,
    },
  });
  // It reads the type and the style only
  types.override({
    type: 'Polygon',
    geometry: 'Polygon',
    renderer,
    appliesTo: (feature) => feature.type === 'Polygon' && feature.style.fillColor === '#ff0000',
    transformFields: { rotationDegreesKey: 'tilt', sizeKey: 'grow' },
  });
  instance.draw.features.createMany(INPUTS);
  return instance;
}

/** The keys of the properties that are not the same in the two */
function changedKeys(before: Feature, after: Feature): string[] {
  const keys = new Set([...Object.keys(before.properties), ...Object.keys(after.properties)]);
  return [...keys].filter((key) => before.properties[key] !== after.properties[key]).sort();
}

/** The keys the fields name */
function keysOf(fields: TransformFields): string[] {
  return [fields.rotationDegreesKey, fields.bearingDegreesKey, fields.sizeKey]
    .filter((key): key is string => key !== undefined)
    .sort();
}

/** The longitude of the first position of a feature */
function firstLongitude(feature: Feature): number {
  let value: unknown = (feature.geometry as { coordinates: unknown }).coordinates;
  while (Array.isArray(value)) value = value[0];
  return value as number;
}

describe('featureTypes.getTransformFields', () => {
  it('gives the fields the instance rewrites when it scales and turns the feature', async () => {
    const instance = instanceOf();
    const { draw } = instance;
    const ids = INPUTS.map((input) => input.id as string);
    const before = new Map(ids.map((id) => [id, draw.features.get(id) as Feature]));
    const answers = new Map(
      ids.map((id) => [
        id,
        draw.extensions.featureTypes.getTransformFields(candidateOf(before.get(id) as Feature)),
      ]),
    );
    // The scaling keeps the shape of a feature with `isScaledUniformly`: its first position goes
    // to about 3 degrees east (the factor of the size), not to about 2 (the factor along the
    // east; the computation is on the ground, not on the degrees)
    await draw.features.scale(ids, {
      center: [0, 0],
      eastFactor: 2,
      northFactor: 1,
      sizeFactor: 3,
    });
    const scaled = new Map(ids.map((id) => [id, draw.features.get(id) as Feature]));
    await draw.features.rotate(ids, { center: [0, 0], counterclockwiseDegrees: 30 });
    for (const id of ids) {
      const answer = answers.get(id) as TransformFields;
      const after = draw.features.get(id) as Feature;
      expect([id, keysOf(answer)]).toEqual([id, changedKeys(before.get(id) as Feature, after)]);
      const east = firstLongitude(scaled.get(id) as Feature);
      expect([id, Math.round(east)]).toEqual([id, answer.isScaledUniformly ? 3 : 2]);
    }
    // The fields of the definitions, the built-in ones, and none
    expect(answers.get('pin')).toEqual({
      rotationDegreesKey: 'turn',
      bearingDegreesKey: 'facing',
      sizeKey: 'grow',
      isScaledUniformly: true,
    });
    expect(answers.get('red')).toEqual({ rotationDegreesKey: 'tilt', sizeKey: 'grow' });
    expect(answers.get('pg')).toEqual({});
    expect(answers.get('ci')).toEqual({
      sizeKey: drawPropertyKey('radiusMeters'),
      isScaledUniformly: true,
    });
    expect(answers.get('im')).toEqual({
      rotationDegreesKey: drawPropertyKey('rotation'),
      sizeKey: drawPropertyKey('scale'),
      isScaledUniformly: true,
    });
  });

  it('refuses a value that is not a feature', () => {
    const { draw } = instanceOf();
    for (const value of [null, undefined, 1, {}, { type: 3 }]) {
      let error: unknown;
      try {
        draw.extensions.featureTypes.getTransformFields(value as never);
      } catch (thrown) {
        error = thrown;
      }
      expect(error instanceof DrawError && error.code).toBe('invalidInput');
    }
  });
});
