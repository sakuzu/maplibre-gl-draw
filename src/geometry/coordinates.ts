// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: Apache-2.0

/**
 * The calculations underneath the functions of GeoJSON, on arrays of coordinates.
 *
 * They are for the parts of the library, which hold coordinates and calculate often, as while
 * something is dragged: nothing is wrapped into GeoJSON and back. The inputs are not checked as
 * those of the entry (`index.ts`) are. Lengths are in meters, and bearings and coordinates in
 * degrees. The library imports the geometry from here and from the entry, and from no other file of
 * this directory. It is no entry of the package.
 */

// biome-ignore-all assist/source/organizeImports: the exports are grouped by section

// Distances and bearings
export { destinationPoint, haversineDistanceMeters, initialBearingDegrees } from './distance.js';
export { getPointAtAngle } from './angle.js';

// Circles
export { circleBoundingBox, generateCirclePolygon } from './circle.js';

// Areas
export { differenceAll, intersectionAll, unionAll } from './boolean.js';
export { type BufferOptions, bufferCoordinates } from './buffer.js';
export { normalizeMultiPolygonOrientation, normalizePolygonOrientation } from './simplify.js';
export { segmentIntersection, splitArea } from './split.js';

// Errors
export { GeometryError, type GeometryErrorCode } from './errors.js';

// Units
export { EARTH_RADIUS_METERS, toDegrees, toRadians } from './units.js';

// Types
export type {
  AreaCoordinates,
  BBox,
  Coordinate,
  GeometryInput,
  LineStringGeometry,
  MultiLineStringGeometry,
  MultiPointGeometry,
  MultiPolygonCoordinates,
  MultiPolygonGeometry,
  PointGeometry,
  PolygonCoordinates,
  PolygonGeometry,
  Ring,
} from './types.js';
