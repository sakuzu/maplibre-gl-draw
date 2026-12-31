// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: Apache-2.0

/// <reference types="node" />

/**
 * Public surface check
 *
 * Confirms that the entries export exactly the public functions and constants, and
 * nothing of the internal helpers. Running in a node environment without a DOM is itself the
 * guarantee of being independent of maplibre and the DOM.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as coordinates from './coordinates.js';
import * as geometry from './index.js';

/** The values the entry exports, by section */
const EXPECTED_VALUES = [
  // Measure
  'distance',
  'bearing',
  'destination',
  'midpoint',
  'along',
  'nearestPointOnLine',
  'length',
  'area',
  'perimeter',
  'centroid',
  'pointOnSurface',
  // Create
  'circle',
  'buffer',
  // Combine
  'union',
  'intersection',
  'difference',
  'split',
  // Test
  'pointInPolygon',
  'overlaps',
  'contains',
  'bboxIntersects',
  'bboxContains',
  // Repair
  'makeValid',
  'rewind',
  'simplify',
  // Bounds and units
  'bbox',
  'metersToDegrees',
  // Types and errors
  'EARTH_RADIUS_METERS',
  'GeometryError',
];

/** The types the entry exports */
const EXPECTED_TYPES = ['BBox', 'GeometryErrorCode'];

/** The values of the entry of coordinates */
const EXPECTED_OF_COORDINATES = [
  'EARTH_RADIUS_METERS',
  'GeometryError',
  'bufferCoordinates',
  'circleBoundingBox',
  'destinationPoint',
  'differenceAll',
  'generateCirclePolygon',
  'getPointAtAngle',
  'haversineDistanceMeters',
  'initialBearingDegrees',
  'intersectionAll',
  'normalizeMultiPolygonOrientation',
  'normalizePolygonOrientation',
  'segmentIntersection',
  'splitArea',
  'toDegrees',
  'toRadians',
  'unionAll',
];

/** The types of the entry of coordinates */
const EXPECTED_TYPES_OF_COORDINATES = [
  'AreaCoordinates',
  'BBox',
  'BufferOptions',
  'Coordinate',
  'GeometryErrorCode',
  'GeometryInput',
  'LineStringGeometry',
  'MultiLineStringGeometry',
  'MultiPointGeometry',
  'MultiPolygonCoordinates',
  'MultiPolygonGeometry',
  'PointGeometry',
  'PolygonCoordinates',
  'PolygonGeometry',
  'Ring',
];

/** The names in the export statements of an entry, types included */
function exportedNames(entry: string): string[] {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), entry), 'utf8');
  const names: string[] = [];
  for (const match of source.matchAll(/^export (?:type )?\{([^}]*)\} from/gm)) {
    names.push(
      ...match[1]
        .split(',')
        .map((name) => name.trim().replace(/^type /, ''))
        .filter((name) => name.length > 0),
    );
  }
  return names;
}

describe('public surface of the package', () => {
  it('exports exactly the public values', () => {
    expect(Object.keys(geometry).sort()).toEqual([...EXPECTED_VALUES].sort());
  });

  it('exports exactly the public names, types included', () => {
    const expected = [...EXPECTED_VALUES, ...EXPECTED_TYPES].sort();
    expect(exportedNames('index.ts').sort()).toEqual(expected);
    expect(expected).toHaveLength(31);
  });

  it('exports exactly the names of coordinates, none of them another thing of the same name', () => {
    expect(Object.keys(coordinates).sort()).toEqual([...EXPECTED_OF_COORDINATES].sort());
    const named = [...EXPECTED_OF_COORDINATES, ...EXPECTED_TYPES_OF_COORDINATES].sort();
    expect(exportedNames('coordinates.ts').sort()).toEqual(named);
    const values: Record<string, unknown> = geometry;
    for (const [name, value] of Object.entries(coordinates)) {
      expect(values[name] ?? value).toBe(value);
    }
  });

  it('can compute without using the DOM', () => {
    expect('document' in globalThis).toBe(false);
    const result = geometry.buffer({ type: 'Point', coordinates: [139.7, 35.6] }, 100);
    expect(result?.type).toBe('Polygon');
  });
});
