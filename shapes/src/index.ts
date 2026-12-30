// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: Apache-2.0

/**
 * Geometry calculations that need no map.
 *
 * Measure lengths and areas, build circles and buffers, combine polygons, test whether a
 * point lies in a polygon, and tidy shapes, in a page, a Worker or Node.
 *
 * ```ts
 * import { area, buffer, union } from '@sakuzu/geo-shapes';
 *
 * const merged = union([park, lake]);           // Polygon | MultiPolygon | null
 * const zone = merged && buffer(merged, 300);   // the area within 300 m
 * if (zone) console.log(area(zone) / 1e6, 'km²');
 * ```
 *
 * The functions take GeoJSON geometries, or anything with a `geometry` field whose geometry
 * they use (such as a GeoJSON feature), and return GeoJSON geometries. Lengths, distances, radii
 * and tolerances are in meters, areas in square meters, and bearings and coordinates in degrees. An input whose shape a function
 * cannot take throws a {@link GeometryError}; a computation whose result is empty returns null.
 * Crossing the ±180 degree meridian and the vicinity of the poles are out of scope.
 *
 * The functions used most are {@link area}, {@link length}, {@link buffer} and {@link union}.
 * The functions underneath, which take arrays of coordinates, are at the entry
 * `@sakuzu/geo-shapes/coordinates`.
 *
 * @module geo-shapes
 */

// biome-ignore-all assist/source/organizeImports: the exports are grouped by section

// Measure
export {
  along,
  area,
  bearing,
  centroid,
  destination,
  distance,
  length,
  midpoint,
  nearestPointOnLine,
  perimeter,
  pointOnSurface,
} from './public-measure.js';

// Create
export { buffer, circle } from './public-create.js';

// Combine
export { difference, intersection, split, union } from './public-combine.js';

// Test
export { bboxContains, bboxIntersects } from './bbox.js';
export { contains, overlaps, pointInPolygon } from './public-predicates.js';

// Repair
export { makeValid, rewind, simplify } from './public-repair.js';

// Bounds and units
export { bbox } from './public-bounds.js';
export { metersToDegrees } from './units.js';

// Types and errors
export type { GeometryErrorCode } from './errors.js';
export { GeometryError } from './errors.js';
export type { BBox } from './types.js';
export { EARTH_RADIUS_METERS } from './units.js';
