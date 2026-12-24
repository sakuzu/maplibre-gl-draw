// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The heights and the measures of the positions in the files read and written (GeoJSON, and a
 * document of the library)
 *
 * GeoJSON (RFC 7946) has a place for one height alone, above the ellipsoid of WGS 84, and none for
 * its meaning nor for a measure. So the positions of a feature with axes are written twice: in the
 * geometry with what the format has a place for, and whole, with the names of the axes, under the
 * key `maplibre-gl-draw:coordinatesWithAxes` of the properties. A reader takes the whole ones only
 * when the geometry is still the one that would be written of them, so that a height changed by
 * another program is not read as the old one.
 *
 * Positions read without names are held with four values while they are read (`WIDE_AXES`): the
 * third is a height and the fourth a measure, NaN for one that is not there. What a feature made of
 * them has is decided last (`nameAxes`), as a feature of the input may be made into several.
 */

import { DRAW_PROPERTY_PREFIX } from '../../../shared/properties.js';
import {
  axesProblem,
  geometryWithNaN,
  HEIGHT_AT,
  heldAxes,
  isSameNumber,
  MEASURE_AT,
  UNKNOWN_AXIS,
  valuesOfAxes,
  withAxes,
} from '../../../shared/utils/position-axes.js';
import type { DocumentFeature, MadeFeature, PositionAxes } from '../../../store/types.js';
import { describeCoordinateProblem } from './geometry-validation.js';

/** The key of the properties of a GeoJSON feature that holds its positions whole */
export const COORDINATES_WITH_AXES_KEY = `${DRAW_PROPERTY_PREFIX}coordinatesWithAxes`;

/** The name of the heights GeoJSON has the third value for: above the ellipsoid of WGS 84 */
const GEOJSON_HEIGHT = 'OGC:CRS84h';

/** The axes of positions held with every value while they are read */
const WIDE_AXES: PositionAxes = Object.freeze({ z: UNKNOWN_AXIS, m: UNKNOWN_AXIS });

/** Nested coordinates of a geometry: a position is an array of numbers */
type Nested = readonly unknown[];

/** Whether an array of nested coordinates is a position */
function isLeaf(value: Nested): value is number[] {
  return typeof value[0] === 'number';
}

/** Nested coordinates with each position replaced by what `make` gives of it */
export function mapPositions(value: Nested, make: (position: number[]) => unknown[]): unknown[] {
  if (isLeaf(value)) return make(value);
  return value.map((item) => (Array.isArray(item) ? mapPositions(item, make) : item));
}

// ============================================================================
// Writing
// ============================================================================

/** The value of the key of the whole positions */
export interface CoordinatesWithAxes {
  readonly axes: PositionAxes;
  readonly coordinates: unknown[];
}

/**
 * The coordinates GeoJSON has a place for, of positions of these axes, rounded and oriented
 * already: the height only when it is one above the ellipsoid, and never the measure
 */
export function geoJSONCoordinates(coordinates: Nested, axes: PositionAxes): unknown[] {
  const hasHeight = axes.z === GEOJSON_HEIGHT;
  return mapPositions(coordinates, (position) =>
    position.slice(
      0,
      hasHeight && Number.isFinite(position[HEIGHT_AT]) ? HEIGHT_AT + 1 : HEIGHT_AT,
    ),
  );
}

/** The value of the key of the whole positions, of the same coordinates as `geoJSONCoordinates` */
export function coordinatesWithAxes(coordinates: Nested, axes: PositionAxes): CoordinatesWithAxes {
  return {
    axes: { ...axes },
    // A value that is not there is null, as `JSON.stringify` writes it
    coordinates: mapPositions(coordinates, (position) =>
      position.map((value) => (Number.isNaN(value) ? null : value)),
    ),
  };
}

/**
 * Why the positions of a feature given from outside a document cannot be written: axes that are
 * not axes, or a position with another number of values than they say (null when they can)
 */
export function writtenAxesProblem(coordinates: unknown, axes: unknown): string | null {
  if (axes !== undefined && axes !== null) {
    const problem = axesProblem(axes);
    if (problem !== null) return problem;
  }
  const values = valuesOfAxes(heldAxes(axes as PositionAxes | null | undefined));
  const other = (value: unknown): number | undefined => {
    if (!Array.isArray(value)) return undefined;
    if (isLeaf(value)) {
      // A position of too few values has always been written as it is
      return value.length === values || (values === HEIGHT_AT && value.length < values)
        ? undefined
        : value.length;
    }
    for (const item of value) {
      const found = other(item);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const found = other(coordinates);
  if (found === undefined) return null;
  return axes === undefined || axes === null
    ? `positions of ${found} values and no axes (heights nobody knows the meaning of are given with axes: { z: '${UNKNOWN_AXIS}' })`
    : `positions of ${found} values where its axes take ${values}`;
}

// ============================================================================
// Reading
// ============================================================================

/** Coordinates read, with what is known of their axes */
export interface ReadCoordinates {
  readonly coordinates: unknown;
  /**
   * The axes the file names; undefined for positions of two values; `'unnamed'` for positions of
   * four values whose axes are those they have values of (`nameAxes`)
   */
  readonly axes: PositionAxes | 'unnamed' | undefined;
  /** Whether a value, or the name of an axis, was left out */
  readonly leftOut: boolean;
}

/** Whether nested coordinates are the same, number by number, as many values to each position */
function isSameNested(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return a === b;
  return a.length === b.length && a.every((item, i) => isSameNested(item, b[i]));
}

/** Whether a position of nested coordinates has more values than a longitude and a latitude */
function hasMore(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return isLeaf(value) ? value.length > HEIGHT_AT : value.some(hasMore);
}

/**
 * The whole positions of a GeoJSON feature (undefined when they are not well formed, or are not
 * those the geometry was written of)
 *
 * @param type - The type of the geometry
 * @param coordinates - Its coordinates, as the file has them
 * @param whole - The value of the key of the whole positions
 */
function wholePositions(
  type: string,
  coordinates: unknown,
  whole: unknown,
): ReadCoordinates | undefined {
  if (typeof whole !== 'object' || whole === null) return undefined;
  const { axes, coordinates: own } = whole as { axes?: unknown; coordinates?: unknown };
  if (axesProblem(axes) !== null) return undefined;
  const named = heldAxes(axes as PositionAxes) as PositionAxes;
  if (describeCoordinateProblem(type, own, named) !== null) return undefined;
  if (!isSameNested(geoJSONCoordinates(own as Nested, named), coordinates)) return undefined;
  const { coordinates: held } = geometryWithNaN({
    type,
    coordinates: own,
  } as GeoJSON.Point) as GeoJSON.Point;
  return { coordinates: held, axes: named, leftOut: false };
}

/**
 * The rings of the areas with the last position the one they start from, when it is at the same
 * longitude and latitude and has another height or measure: a ring is closed there once
 *
 * @returns The coordinates given when no ring has such an end
 */
function withClosedRings(type: string, coordinates: unknown): unknown {
  const closed = (ring: unknown): unknown => {
    if (!Array.isArray(ring) || ring.length < 2) return ring;
    const first: unknown = ring[0];
    const last: unknown = ring[ring.length - 1];
    if (!Array.isArray(first) || !Array.isArray(last)) return ring;
    if (first[0] !== last[0] || first[1] !== last[1] || first.length !== last.length) return ring;
    const isThere = (value: unknown): number => (typeof value === 'number' ? value : Number.NaN);
    if (
      first.every((value, k) => k < HEIGHT_AT || isSameNumber(isThere(value), isThere(last[k])))
    ) {
      return ring;
    }
    return [...ring.slice(0, -1), [...first]];
  };
  const each = (list: unknown, make: (item: unknown) => unknown): unknown => {
    if (!Array.isArray(list)) return list;
    const made = list.map(make);
    return made.some((item, i) => item !== list[i]) ? made : list;
  };
  if (type === 'Polygon') return each(coordinates, closed);
  if (type === 'MultiPolygon') return each(coordinates, (rings) => each(rings, closed));
  return coordinates;
}

/** Positions of any number of values read as a height and a measure nobody named, or neither */
function unnamedPositions(type: string, coordinates: unknown): ReadCoordinates {
  if (!Array.isArray(coordinates) || !hasMore(coordinates)) {
    return { coordinates, axes: undefined, leftOut: false };
  }
  let leftOut = false;
  const wide = mapPositions(coordinates, (position) => {
    // Too short for a position: the check that follows refuses it
    if (position.length < HEIGHT_AT) return position;
    if (position.length > MEASURE_AT + 1) leftOut = true;
    const valueAt = (at: number): number => {
      const value: unknown = position[at];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (value !== undefined && value !== null && !Number.isNaN(value)) leftOut = true;
      return Number.NaN;
    };
    return [position[0], position[1], valueAt(HEIGHT_AT), valueAt(MEASURE_AT)];
  });
  const closed = withClosedRings(type, wide);
  return { coordinates: closed, axes: 'unnamed', leftOut: leftOut || closed !== wide };
}

/**
 * The coordinates of a geometry of GeoJSON as they are read: the whole positions when the feature
 * has them and its geometry is the one written of them, those of the geometry otherwise
 *
 * @param whole - The value of the key of the whole positions (undefined for none)
 */
export function readGeoJSONCoordinates(
  type: string,
  coordinates: unknown,
  whole: unknown,
): ReadCoordinates {
  if (whole === undefined) return unnamedPositions(type, coordinates);
  const read = wholePositions(type, coordinates, whole);
  return read ?? { ...unnamedPositions(type, coordinates), leftOut: true };
}

/** The axes to check coordinates read with (`describeCoordinateProblem`) */
export function axesToCheck({ axes }: Pick<ReadCoordinates, 'axes'>): PositionAxes | undefined {
  return axes === 'unnamed' ? WIDE_AXES : axes;
}

/** The axes of the values nobody named, by which of them there are (`kindOfAxes`) */
const UNNAMED_AXES: readonly (PositionAxes | undefined)[] = [
  undefined,
  Object.freeze({ z: UNKNOWN_AXIS }),
  Object.freeze({ m: UNKNOWN_AXIS }),
  WIDE_AXES,
];

/** Which values the positions of nested coordinates have, as `kindOfAxes` tells axes */
function kindHeld(value: Nested): number {
  if (isLeaf(value)) {
    return (
      (Number.isFinite(value[HEIGHT_AT]) ? 1 : 0) | (Number.isFinite(value[MEASURE_AT]) ? 2 : 0)
    );
  }
  let kind = 0;
  for (const item of value) {
    kind |= kindHeld(item as Nested);
    if (kind === 3) break;
  }
  return kind;
}

/**
 * A feature just made of coordinates read, with its axes: those the file names, or those its own
 * positions have a value of, each position then of the values they take (the parts of a
 * GeometryCollection come with two values or four)
 */
export function nameAxes(
  feature: Omit<DocumentFeature, 'axes'>,
  axes: ReadCoordinates['axes'],
): MadeFeature<DocumentFeature> {
  const { geometry } = feature;
  if (geometry === null || geometry.type === 'GeometryCollection' || axes !== 'unnamed') {
    return withAxes<MadeFeature<DocumentFeature>>(
      feature,
      geometry === null || axes === 'unnamed' ? undefined : axes,
    );
  }
  const coordinates = geometry.coordinates as Nested;
  const named = UNNAMED_AXES[kindHeld(coordinates)];
  const values = valuesOfAxes(named);
  const fitted = mapPositions(coordinates, (position) => {
    if (position.length === values) return position;
    if (position.length > values) return position.slice(0, values);
    return [...position, ...new Array(values - position.length).fill(Number.NaN)];
  });
  feature.geometry = { type: geometry.type, coordinates: fitted } as GeoJSON.Geometry;
  return withAxes<MadeFeature<DocumentFeature>>(feature, named);
}

/**
 * The positions of a feature of a document of the library as they are read: with the axes the
 * feature names, or as those of GeoJSON are when it names none and they have more than two values.
 * They are not checked yet (`axesToCheck`)
 *
 * @returns Why its axes are not axes, or what was read
 */
export function readNativeCoordinates(
  type: string,
  coordinates: unknown,
  axes: unknown,
): string | ReadCoordinates {
  if (axes === undefined || axes === null) return unnamedPositions(type, coordinates);
  const problem = axesProblem(axes);
  if (problem !== null) return problem;
  const closed = withClosedRings(type, coordinates);
  return {
    coordinates: closed,
    axes: heldAxes(axes as PositionAxes),
    leftOut: closed !== coordinates,
  };
}
