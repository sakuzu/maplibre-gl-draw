// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: Apache-2.0

/**
 * The calculations underneath the functions of GeoJSON, on arrays of coordinates.
 *
 * They are for programs that hold coordinates and calculate often, as while something is
 * dragged: nothing is wrapped into GeoJSON and back. The inputs are not checked as those of
 * `@sakuzu/geo-shapes` are. Lengths are in meters, and bearings and coordinates in degrees.
 *
 * ```ts
 * import { destinationPoint, haversineDistanceMeters } from '@sakuzu/geo-shapes/coordinates';
 *
 * const east = destinationPoint([139.7, 35.7], 500, 90);
 * console.log(haversineDistanceMeters([139.7, 35.7], east)); // 500, but for rounding
 * ```
 *
 * @module coordinates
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
