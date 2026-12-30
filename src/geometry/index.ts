// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Geometry calculations that need no map.
 *
 * Measure lengths and areas, build circles and buffers, combine polygons, test whether a
 * point lies in a polygon, and tidy shapes. They also work in code that does not use the
 * drawing engine (workers, servers, tests).
 *
 * ```ts
 * import { area, buffer, union } from '@sakuzu/maplibre-gl-draw/geometry';
 *
 * const a = draw.features.get('park');
 * const b = draw.features.get('lake');
 * const merged = union([a, b]);            // Polygon | MultiPolygon | null
 * const zone = buffer(merged, 300);        // the area within 300 m
 * console.log(area(zone) / 1e6, 'km²');
 * ```
 *
 * They are the functions of the package `@sakuzu/geo-shapes`, which this package installs, and are
 * the same ones under either name.
 *
 * The functions take GeoJSON geometries, or anything with a `geometry` field whose geometry
 * they use (GeoJSON features and the features of the drawing), and return GeoJSON geometries. Lengths, distances, radii and tolerances are in meters, areas in
 * square meters, and bearings and coordinates in degrees. An input whose shape a function
 * cannot take throws a {@link GeometryError}; a computation whose result is empty returns null.
 * Crossing the ±180 degree meridian and the vicinity of the poles are out of scope.
 *
 * Read next: the guide
 * [snapping and geometry](https://sakuzu.github.io/maplibre-gl-draw/guides/snapping-geometry),
 * which also shows the operations that change the drawing (`draw.features.union` and the
 * rest). The functions used most are {@link area}, {@link length}, {@link buffer} and
 * {@link union}.
 *
 * @module geometry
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
} from '@sakuzu/geo-shapes';

// Create
export { buffer, circle } from '@sakuzu/geo-shapes';

// Combine
export { difference, intersection, split, union } from '@sakuzu/geo-shapes';

// Test
export {
  bboxContains,
  bboxIntersects,
  contains,
  overlaps,
  pointInPolygon,
} from '@sakuzu/geo-shapes';

// Repair
export { makeValid, rewind, simplify } from '@sakuzu/geo-shapes';

// Bounds and units
export { bbox, metersToDegrees } from '@sakuzu/geo-shapes';

// Types and errors
export type { BBox, GeometryErrorCode } from '@sakuzu/geo-shapes';
export { EARTH_RADIUS_METERS, GeometryError } from '@sakuzu/geo-shapes';
