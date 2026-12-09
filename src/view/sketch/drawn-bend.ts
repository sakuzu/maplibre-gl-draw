// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How far the long edges of a feature a sketch moves bend, written back: the widening of the query
 * written back by the inverse of a move (`drawn-inverse.ts`) that finds a feature by the middle of
 * an edge as it is drawn
 *
 * The built-in computation moves the vertices alone, and the edges are drawn straight in
 * longitudes and latitudes between the vertices moved. Such an edge, written back by the inverse,
 * is a curve, which may leave the box the document holds the feature by. How far it may leave it
 * is bounded from the operation, the query, the region written back and the length of the longest
 * edge the box may hold, through the great circle between the ends of the edge:
 *
 * - An edge straight in longitudes and latitudes is within the sag of its curvature
 *   (`curvatureAt`, at most 1.09 tan |φ| / R) of the great circle between its ends, as it is held
 *   and as it is drawn.
 * - A translation and a rotation move great circles to great circles. A scaling, in the gnomonic
 *   chart of its center, is the scaling along the east and the north times a factor of the
 *   distance from the center, whose second derivative bends a great circle by at most `δM`; how
 *   much it may stretch a length (σ) and shrink one (1 / Λ) is bounded from the angle from the
 *   center to the region. The drawn sag is taken back by Λ.
 * - A last term for the ellipsoid, and a factor of 1.25 over all of it.
 *
 * The bound was checked over the operations, the latitudes (0, 35, 60 and 80 degrees), the lengths
 * and the bearings of the edges and the distances of the centers of the scalings: it is about 10
 * to 100 times the bend measured, and 4 times at the worst. It has no value (every feature of the
 * size is a candidate then) beyond 60 degrees from the center of a scaling, where a scaling may
 * fold the angles, and beyond 87 degrees of latitude.
 *
 * The features are put in sizes (`sizeOf`): powers of two of the most length in meters of an edge
 * the box of a feature may hold, so that the bend is worked out for each size and not for each
 * feature.
 *
 * @internal
 */

import type { TransformOperation } from '../../shared/types/model.js';
import type { BoundingBox } from '../../store/types.js';

/** The least radius of the curvature of the earth along a meridian, in meters */
const RADIUS = 6_335_000;
/** The most meters of a degree of latitude (and of longitude at the equator) */
const METERS_PER_DEGREE_MOST = 111_700;
/** The least meters of a degree of latitude */
const METERS_PER_DEGREE_LEAST = 110_570;
/** The latitude beyond which the bend has no bound */
const BEND_LATITUDE = 87;
/** The angle from the center of a scaling beyond which the bend has no bound, in radians */
const SCALING_ANGLE = Math.PI / 3;
/** The factor over the bound */
const SAFETY = 1.25;
/** The term of the ellipsoid, over the squares of the lengths divided by the radius */
const ELLIPSOID = 0.004;
/** The greatest power of two of a size: beyond the length of an edge on the earth */
const MOST_EXPONENT = 26;

/**
 * How far a translation and a rotation may stretch or shrink a length the circles are drawn by
 * (their radius on a sphere): the computation moves the positions on the ellipsoid, about one
 * percent at the worst (from 84 degrees of latitude to the equator)
 */
const CIRCLE_METRIC = 0.012;
/** The sides of the polygon a circle is drawn as, at the least, for the sag of a side */
const CIRCLE_SIDES = 32;

/** The size of the features that need no widening: no edge and no radius */
export const SIZE_NONE = 0;
/** The first size of the circles: by their radius, as the sizes of the edges are by their length */
export const SIZE_CIRCLE = MOST_EXPONENT + 2;
/** The size of the features whose bend has no bound: every one is a candidate */
export const SIZE_UNBOUNDED = SIZE_CIRCLE + MOST_EXPONENT + 1;
/** The number of the sizes */
export const SIZE_COUNT = SIZE_UNBOUNDED + 1;

/** The power of two at or above a length in meters (at least 1, at most 2^MOST_EXPONENT) */
function exponentOf(length: number): number {
  let exponent = Math.max(0, Math.ceil(Math.log2(length)));
  if (2 ** exponent < length) exponent++;
  return Math.min(MOST_EXPONENT, exponent);
}

/**
 * The size of a feature by the box it is held by, `[minX, minY, maxX, maxY]` (`SIZE_NONE` for a
 * box of no extent): 1 + the power of two at or above the most length in meters of an edge
 * straight in longitudes and latitudes the box holds (√2 times the larger of the width, measured
 * at the latitude of the box nearest the equator, and the height)
 *
 * @internal
 */
export function sizeOf(box: ArrayLike<number>): number {
  const width = box[2] - box[0];
  const height = box[3] - box[1];
  if (!(width > 0 || height > 0)) return SIZE_NONE;
  const low = box[1] <= 0 && box[3] >= 0 ? 0 : Math.min(Math.abs(box[1]), Math.abs(box[3]));
  const across = Math.max(width * Math.cos((low * Math.PI) / 180), height);
  return 1 + exponentOf(Math.SQRT2 * METERS_PER_DEGREE_MOST * across);
}

/**
 * The size of a circle by its radius in meters (`SIZE_NONE` for none): `SIZE_CIRCLE` + the power
 * of two at or above the radius. A circle is drawn from its center moved and its radius (times
 * `sizeFactor` for a scaling), not by its positions moved, so what it needs is told by its radius
 *
 * @internal
 */
export function circleSizeOf(radius: number | undefined): number {
  return radius !== undefined && radius > 0 ? SIZE_CIRCLE + exponentOf(radius) : SIZE_NONE;
}

/**
 * The most length of an edge of the features of a size of edges, or the most radius of a size of
 * circles, in meters (0 for `SIZE_NONE`, infinite for `SIZE_UNBOUNDED`)
 *
 * @internal
 */
export function lengthOf(size: number): number {
  if (size === SIZE_NONE) return 0;
  if (size === SIZE_UNBOUNDED) return Number.POSITIVE_INFINITY;
  return size >= SIZE_CIRCLE ? 2 ** (size - SIZE_CIRCLE) : 2 ** (size - 1);
}

/** The most curvature of an edge straight in longitudes and latitudes at a latitude, per meter */
function curvatureAt(latitude: number): number {
  return (1.09 * Math.tan((Math.abs(latitude) * Math.PI) / 180)) / RADIUS;
}

/** How far an arc of a curvature and a length comes from its chord, at most, in meters */
function sagOf(curvature: number, length: number): number {
  if (curvature === 0) return 0;
  if (curvature * length >= Math.PI) return length / 2;
  return (1 - Math.cos((curvature * length) / 2)) / curvature;
}

/** The larger of the absolute latitudes of a box */
function latitudeOf(box: BoundingBox): number {
  return Math.max(Math.abs(box.minY), Math.abs(box.maxY));
}

/** The cosine of the angle between two positions, in degrees */
function cosineBetween(x0: number, y0: number, x1: number, y1: number): number {
  const r = Math.PI / 180;
  return (
    Math.sin(y0 * r) * Math.sin(y1 * r) +
    Math.cos(y0 * r) * Math.cos(y1 * r) * Math.cos((x1 - x0) * r)
  );
}

/**
 * The largest angle from a position to a point of a box, in radians: at a corner, at the point of
 * a side along a meridian whose latitude is the farthest, or at the point of a side along a parallel
 * a half turn of longitude away
 */
function farthestAngle([cx, cy]: readonly number[], box: BoundingBox): number {
  let least = 1;
  const at = (x: number, y: number) => {
    least = Math.min(least, cosineBetween(cx, cy, x, y));
  };
  for (const x of [box.minX, box.maxX]) {
    for (const y of [box.minY, box.maxY]) at(x, y);
    // Along a meridian the cosine is A sin y + B cos y: least at the angle of (A, B) plus a half turn
    const r = Math.PI / 180;
    const a = Math.sin(cy * r);
    const b = Math.cos(cy * r) * Math.cos((x - cx) * r);
    const far = ((Math.atan2(a, b) / r + 360) % 360) - 180;
    if (far >= box.minY && far <= box.maxY) at(x, far);
  }
  // Along a parallel the cosine is least a half turn of longitude away
  const opposite = cx + 180;
  for (const turn of [-360, 0, 360]) {
    if (opposite + turn >= box.minX && opposite + turn <= box.maxX) {
      at(opposite + turn, box.minY);
      at(opposite + turn, box.maxY);
    }
  }
  return Math.acos(Math.max(-1, Math.min(1, least)));
}

/** How a move stretches and bends, for the bound */
interface Stretch {
  /** How much it may stretch a length */
  readonly sigma: number;
  /** How much it may shrink a length, as its inverse (a drawn length taken back) */
  readonly lambda: number;
  /** How far it bends a great circle of the length, in meters */
  readonly bend: number;
}

/** A translation and a rotation keep the lengths and the great circles */
const RIGID: Stretch = Object.freeze({ sigma: 1, lambda: 1, bend: 0 });

/** How a scaling stretches and bends (null where it has no bound) */
function stretchOf(
  operation: Extract<TransformOperation, { kind: 'scale' }>,
  region: BoundingBox,
  uniform: boolean,
  length: number,
): Stretch | null {
  const sx = uniform ? operation.sizeFactor : operation.eastFactor;
  const sy = uniform ? operation.sizeFactor : operation.northFactor;
  const su = Math.sqrt(sx * sy);
  const most = Math.max(sx, sy);
  const least = Math.min(sx, sy);
  const theta = farthestAngle(operation.center, region) + length / RADIUS;
  if (theta > SCALING_ANGLE) return null;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const below = 1 - su + su * cos;
  if (below < 0.5) return null;
  const turned = Math.atan2(su * sin, below);
  const radial = (su * (su + (1 - su) * cos)) / (su * su * sin * sin + below * below);
  const across = sin > 0 ? Math.sin(turned) / sin : su;
  const squared = sx === sy ? 1 : cos * cos;
  const cos2 = cos * cos;
  return {
    sigma: ((most / su) * Math.max(radial, across, su)) / squared,
    lambda: su / least / Math.min(radial, across, su) / squared,
    bend:
      ((3 / 8) *
        Math.abs(su - 1) *
        (most / least) ** 2 *
        (length / cos2) ** 2 *
        RADIUS *
        Math.tan(theta)) /
      RADIUS ** 2 /
      cos2,
  };
}

/**
 * How far the features of a size a move draws in a query may be, written back, from the box the
 * document holds each by, in degrees (null when it has no bound): `bendOf` for a size of edges,
 * `circleBendOf` for a size of circles
 *
 * @internal
 */
export function widthOf(
  operation: TransformOperation,
  query: BoundingBox,
  region: BoundingBox,
  uniform: boolean,
  size: number,
): number | null {
  const length = lengthOf(size);
  return size >= SIZE_CIRCLE && size !== SIZE_UNBOUNDED
    ? circleBendOf(operation, query, region, uniform, length)
    : bendOf(operation, query, region, uniform, length);
}

/**
 * How far an edge of a length, of a feature a move draws in a query, may be, written back, from
 * the box the document holds the feature by: the widening of the region written back for the
 * features of that size, in degrees (null when it has no bound: beyond 60 degrees from the center
 * of a scaling, or beyond 87 degrees of latitude)
 *
 * @param query - The query, where the features are drawn
 * @param region - The box of the query written back (`InverseRegion.box`)
 * @param uniform - Whether the features keep their shape (a scaling moves them by `sizeFactor`)
 * @param length - The most length of an edge (`lengthOf`), in meters
 * @internal
 */
export function bendOf(
  operation: TransformOperation,
  query: BoundingBox,
  region: BoundingBox,
  uniform: boolean,
  length: number,
): number | null {
  if (length === 0) return 0;
  if (!Number.isFinite(length)) return null;
  const stretch =
    operation.kind === 'scale' ? stretchOf(operation, region, uniform, length) : RIGID;
  if (!stretch) return null;
  const drawnLength = 1.02 * stretch.sigma * length;
  const drawnLatitude = latitudeOf(query) + drawnLength / METERS_PER_DEGREE_LEAST;
  if (drawnLatitude > BEND_LATITUDE) return null;
  const heldLatitude = latitudeOf(region) + length / METERS_PER_DEGREE_MOST;
  const drawnSag = stretch.lambda * sagOf(curvatureAt(drawnLatitude), drawnLength);
  const ellipsoid = (ELLIPSOID * (length * length + drawnLength * drawnLength)) / RADIUS;
  // Twice: the latitude of the box held, widened by the bend, bends it more
  let meters = 0;
  let latitude = heldLatitude;
  for (let pass = 0; pass < 2; pass++) {
    latitude = heldLatitude + meters / METERS_PER_DEGREE_LEAST;
    if (latitude > BEND_LATITUDE) return null;
    meters = SAFETY * (sagOf(curvatureAt(latitude), length) + drawnSag + stretch.bend + ellipsoid);
  }
  latitude = heldLatitude + meters / METERS_PER_DEGREE_LEAST;
  if (latitude > BEND_LATITUDE) return null;
  // In degrees of longitude, the more of the two
  return meters / (METERS_PER_DEGREE_LEAST * Math.cos((latitude * Math.PI) / 180));
}

/**
 * How far a circle of a radius a move draws in a query may be, written back, from the box the
 * document holds it by, in degrees (null when it has no bound: beyond 60 degrees from the center
 * of a scaling, or beyond 87 degrees of latitude)
 *
 * It is drawn about its center moved, its radius times `sizeFactor` for a scaling (`s`), on a
 * sphere. A point of it is no farther from its center moved than s r; written back, no farther
 * from its center than Λ s r, Λ being the most the inverse stretches a length there (one and
 * `CIRCLE_METRIC` for a translation and a rotation, which move the positions on the ellipsoid); and
 * the box of the circle holds the points r from its center. So it may come Λ s r - r out of the
 * box, with the sag of a side of the polygon it is drawn as, the term of the ellipsoid and the
 * factor of the bound
 *
 * @param uniform - Whether it is written back for the features that keep their shape
 * @param radius - The most radius of a circle (`lengthOf`), in meters
 * @internal
 */
export function circleBendOf(
  operation: TransformOperation,
  query: BoundingBox,
  region: BoundingBox,
  uniform: boolean,
  radius: number,
): number | null {
  if (radius === 0) return 0;
  if (!Number.isFinite(radius)) return null;
  let factor = 1;
  let lambda = 1;
  if (operation.kind === 'scale') {
    const { eastFactor, northFactor, sizeFactor } = operation;
    factor = uniform ? sizeFactor : Math.max(eastFactor, northFactor, sizeFactor);
    // Λ where the circle written back may be: within Λ s r of the region, Λ taken at most `reach`
    let found = false;
    for (const reach of [2, 4, 8, 16]) {
      const stretch = stretchOf(operation, region, uniform, reach * factor * radius);
      if (!stretch) return null;
      lambda = stretch.lambda;
      if (lambda * (1 + CIRCLE_METRIC) <= reach) {
        found = true;
        break;
      }
    }
    if (!found) return null;
  }
  lambda *= 1 + CIRCLE_METRIC;
  const drawnRadius = factor * radius;
  const drawnLatitude = latitudeOf(query) + (2 * drawnRadius) / METERS_PER_DEGREE_LEAST;
  if (drawnLatitude > BEND_LATITUDE) return null;
  const side = (2 * Math.PI * drawnRadius) / CIRCLE_SIDES;
  const out = Math.max(0, lambda * drawnRadius - radius);
  const sag = lambda * sagOf(curvatureAt(drawnLatitude), side);
  const ellipsoid = (ELLIPSOID * (lambda * drawnRadius) ** 2) / RADIUS;
  const meters = SAFETY * (out + sag + ellipsoid);
  const latitude = latitudeOf(region) + (lambda * drawnRadius + meters) / METERS_PER_DEGREE_LEAST;
  if (latitude > BEND_LATITUDE) return null;
  return meters / (METERS_PER_DEGREE_LEAST * Math.cos((latitude * Math.PI) / 180));
}
