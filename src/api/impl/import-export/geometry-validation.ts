// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Validation of feature coordinates at the import boundary and at the writes of features
 *
 * Both imports (the native format and GeoJSON) check coordinates with the same rules before
 * anything is written, so that malformed geometry never reaches the store, the spatial index
 * or the renderers. The rules follow docs/reference/data-format.md. The imports and the writes of
 * features (`features.create`, `features.update` and the writes of the drags) take positions of
 * the number of values the axes of the feature say: two to four.
 */

import { builtInGeometryKind } from '../../../shared/utils/coordinates.js';
import { deepFreeze } from '../../../shared/utils/deep-freeze.js';
import {
  coordinatesFitAxes,
  HEIGHT_AT,
  hasValueAt,
  UNKNOWN_AXIS,
  valuesOfAxes,
  valuesOfCoordinates,
} from '../../../shared/utils/position-axes.js';
import type { Coordinate, PositionAxes } from '../../../store/types.js';

/**
 * The nesting depth of the coordinates of each built-in feature type
 * (0 = a single position, 1 = a sequence of positions, and so on).
 * Custom types are accepted at any depth as long as the nesting is regular.
 */
export const COORDINATE_DEPTH: Readonly<Record<string, number>> = deepFreeze({
  Point: 0,
  Image: 0,
  Circle: 0,
  LineString: 1,
  Freehand: 1,
  MultiPoint: 1,
  Polygon: 2,
  MultiLineString: 2,
  MultiPolygon: 3,
});

/** Whether a height or a measure is not there: NaN, or `null`, as `JSON.stringify` writes NaN */
function isNotThere(value: unknown): boolean {
  return value === null || Number.isNaN(value);
}

/**
 * Whether a position of a feature of these axes takes a value at a place (0 to 3): a finite number
 * where there is one, and none (`isNotThere`) past the longitude and the latitude
 */
export function isTaken(value: unknown, axes: PositionAxes | undefined, place: number): boolean {
  if (Number.isFinite(value) && hasValueAt(axes, place)) return true;
  return place >= HEIGHT_AT && isNotThere(value);
}

/**
 * Whether the value is a position of a feature of these axes: a finite longitude and latitude,
 * then a finite height and measure, or none (`isNotThere`) where the position has none
 */
function isPosition(value: unknown, axes: PositionAxes | undefined): value is Coordinate {
  if (!Array.isArray(value) || value.length !== valuesOfAxes(axes)) return false;
  for (let k = 0; k < value.length; k++) {
    if (!isTaken(value[k], axes, k)) return false;
  }
  return true;
}

/**
 * Returns the nesting depth of well-formed coordinates, or -1 when they are malformed
 * (a non-finite number, an empty array or irregular nesting)
 */
function coordinateDepth(value: unknown, axes: PositionAxes | undefined): number {
  if (isPosition(value, axes)) return 0;
  if (!Array.isArray(value) || value.length === 0) return -1;
  const depth = coordinateDepth(value[0], axes);
  if (depth < 0) return -1;
  for (let i = 1; i < value.length; i++) {
    if (coordinateDepth(value[i], axes) !== depth) return -1;
  }
  return depth + 1;
}

/** The number of values of the first position that has another number than expected (0 for none) */
function otherValues(coordinates: unknown, expected: number): number {
  if (!Array.isArray(coordinates)) return 0;
  if (!Array.isArray(coordinates[0])) {
    return coordinates.length === expected ? 0 : coordinates.length;
  }
  for (const item of coordinates) {
    const found = otherValues(item, expected);
    if (found !== 0) return found;
  }
  return 0;
}

/**
 * Why a position has another number of values than the axes say, or a height they do not name, or
 * null when it is not so
 */
function valuesProblem(coordinates: unknown, axes: PositionAxes | undefined): string | null {
  const expected = valuesOfAxes(axes);
  const values = otherValues(coordinates, expected);
  if (values === 0) {
    return coordinatesFitAxes(coordinates, axes) || valuesOfCoordinates(coordinates) === 0
      ? null
      : 'positions with a height where its axes name none (z)';
  }
  if (values < 2 || values > 4) return null;
  if (axes === undefined) {
    const given =
      values === 3 ? `{ z: '${UNKNOWN_AXIS}' }` : `{ z: '${UNKNOWN_AXIS}', m: '${UNKNOWN_AXIS}' }`;
    return `positions of ${values} values and no axes (heights and measures nobody knows the meaning of are given with axes: ${given})`;
  }
  return `positions of ${values} values where its axes take ${expected}`;
}

/** Why a line (a sequence of positions of depth 1) is unusable, or null */
function lineProblem(line: Coordinate[]): string | null {
  return line.length < 2 ? 'a line with fewer than two positions' : null;
}

/** Why a ring (a sequence of positions of depth 1) is unusable, or null */
function ringProblem(ring: Coordinate[]): string | null {
  if (ring.length < 4) return 'a ring with fewer than four positions';
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    return 'a ring whose first and last positions differ';
  }
  for (let k = HEIGHT_AT; k < first.length; k++) {
    if (first[k] !== last[k] && !(isNotThere(first[k]) && isNotThere(last[k]))) {
      return 'a ring whose first and last positions differ in their heights or measures';
    }
  }
  return null;
}

function firstProblem<T>(parts: T[], check: (part: T) => string | null): string | null {
  for (const part of parts) {
    const problem = check(part);
    if (problem) return problem;
  }
  return null;
}

/** Why a polygon (a list of rings) is unusable, or null */
function polygonProblem(rings: Coordinate[][]): string | null {
  return firstProblem(rings, ringProblem);
}

/**
 * Returns why the coordinates cannot be used for a feature of the type, or null when they
 * can
 *
 * Every position must have the values the axes say (two finite numbers without axes, the
 * heights and the measures finite or not there), and no array may be empty. A
 * built-in type must have its nesting depth, a line has at least two positions, and a ring at
 * least four with the first and the last equal. A custom type may use any regular depth.
 *
 * @param type - the feature type
 * @param coordinates - the coordinates to check
 * @param axes - the axes of the positions, checked (undefined for positions of two values)
 * @returns a short phrase that reads after "has" (for example "malformed coordinates"), or
 *   null
 */
export function describeCoordinateProblem(
  type: string,
  coordinates: unknown,
  axes?: PositionAxes,
): string | null {
  const depth = coordinateDepth(coordinates, axes);
  if (depth < 0) return valuesProblem(coordinates, axes) ?? 'malformed coordinates';
  const expected = COORDINATE_DEPTH[type];
  if (expected !== undefined && depth !== expected) {
    return `coordinates that do not match the type ${type}`;
  }

  switch (type) {
    case 'LineString':
    case 'Freehand':
      return lineProblem(coordinates as Coordinate[]);
    case 'MultiLineString':
      return firstProblem(coordinates as Coordinate[][], lineProblem);
    case 'Polygon':
      return polygonProblem(coordinates as Coordinate[][]);
    case 'MultiPolygon':
      return firstProblem(coordinates as Coordinate[][][], polygonProblem);
    default:
      return null;
  }
}

/** The kinds of GeoJSON geometry a feature can hold */
const GEOMETRY_KINDS: ReadonlySet<string> = new Set([
  'Point',
  'LineString',
  'Polygon',
  'MultiPoint',
  'MultiLineString',
  'MultiPolygon',
]);

/**
 * Returns why a GeoJSON geometry cannot be used for a feature of the type, or null when it
 * can
 *
 * The geometry must be an object of one of the six kinds with coordinates (a
 * GeometryCollection is not a geometry of a feature), a built-in type must hold its own kind
 * (a Circle and an Image a Point, a Freehand a LineString), and the coordinates must pass
 * {@link describeCoordinateProblem} for the kind. A custom type may hold any of the kinds.
 *
 * @param type - the feature type
 * @param geometry - the geometry to check
 * @param axes - the axes of the positions (see {@link describeCoordinateProblem})
 * @returns a short phrase that reads after "has", or null
 */
export function describeGeometryProblem(
  type: string,
  geometry: unknown,
  axes?: PositionAxes,
): string | null {
  if (typeof geometry !== 'object' || geometry === null || Array.isArray(geometry)) {
    return 'no geometry object';
  }
  const { type: kind, coordinates } = geometry as Record<string, unknown>;
  if (typeof kind !== 'string' || !GEOMETRY_KINDS.has(kind)) {
    return `a geometry of the unsupported type "${String(kind)}"`;
  }
  const expected = builtInGeometryKind(type);
  if (expected !== undefined && kind !== expected) {
    return `a ${kind} geometry that does not match the type ${type}`;
  }
  const problem = describeCoordinateProblem(kind, coordinates, axes);
  return problem ? `a ${kind} geometry with ${problem}` : null;
}
