// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The convex hull of the positions of a feature, or of several, and the frames of moves that do
 * not turn (moves and scalings alone) made from it: the positions of the hull that can be extreme
 * after the move, moved, and the level box around them
 *
 * The box written after a move is the box of the positions moved, each on its own by the built-in
 * computation. A position extreme after the move is a vertex of the hull of the positions (or one
 * along its edges, which a long move bends outward), but not always one that was extreme before: a
 * scaling far from its center, a move near a pole or a long move north or south leans the axes
 * against the meridians, so that the far end of a side nearly level (a top 0.1 m off level, a
 * rounded side) becomes the extreme one. The hull is built once for a feature (when a sketch is
 * put, not at each move), in the Web Mercator plane of the frames drawn, its longitudes kept
 * continuous within it (each the nearest to the first). At each move:
 *
 * - The lean of the operations at the middle of the hull is read by moving that middle and two
 *   points a step east and north of it with the built-in computation: a local linear map, which
 *   gives the directions of the plane in which the longitude and the latitude after the move grow
 * - For each of the west, the east, the south and the north, the vertices extreme in the
 *   directions within a margin of that direction are the candidates (the directions of the edges
 *   of the hull are read once, so that the candidates are found by a search). The map is not
 *   linear across the hull: the frames of the east and the north the operations are computed in
 *   turn against the meridians by the longitudes the hull spans times the sine of its latitude,
 *   before the move and after it. The margin is half of those turns, and `LEAST_MARGIN`
 * - A side has at most `MOST_A_SIDE` candidates: past that (a round shape of many positions, a
 *   side of many positions in a line), they are thinned evenly, the two ends kept, so that the
 *   frame can fall inside the box written by the height of the arc between two of them
 * - The candidates are moved with the built-in computation, those of all the hulls of one stack
 *   in one computation, and the frame is the level box around them
 *
 * A hull of at most `ALL_VERTICES` vertices moves all of them, without the lean read: its frame is
 * the box written. The work of a move is then three positions for the lean and the candidates, some
 * four to ten for a hull, whatever the number of the positions of the feature.
 *
 * @internal
 */

import type { RowGeometryAt } from '../../store/built-in/drawn-rows.js';
import type { TransformOperation } from '../../store/types.js';
import { movedFeatures } from './drawn-inverse.js';

const DEGREE = Math.PI / 180;
/**
 * The least margin of the directions within which the vertices are candidates for a side, either
 * way, in radians: for what the turn of the frames across the hull does not hold (a scaling, whose
 * map is not linear far from its center)
 */
const LEAST_MARGIN = DEGREE;
/** The most candidates of a side */
export const MOST_A_SIDE = 16;
/** The most vertices of a hull moved all, without the lean read */
const ALL_VERTICES = 8;
/** The step east and north the lean is read by, in degrees (of latitude) */
const STEP = 1e-6;
/** The latitude past which the Web Mercator plane is taken at it */
const LEAST_LATITUDE = 89;
const TURN = 2 * Math.PI;

/**
 * The convex hull of some positions
 *
 * @internal
 */
export interface Hull {
  /** Its vertices, counterclockwise, longitude and latitude one after the other */
  readonly points: Float64Array;
  /** The number of its vertices */
  readonly count: number;
  /**
   * The angles of the outward normals of its edges (edge `i` from vertex `i` to the next), in the
   * Web Mercator plane, rising from the first, within a turn of it
   */
  readonly normals: Float64Array;
  /** The middle of its box */
  readonly middle: readonly [number, number];
  /** Its box, `[minX, minY, maxX, maxY]` */
  readonly box: readonly [number, number, number, number];
}

/** The longitude nearest to `expected` a whole number of turns from `lon` */
function nearest(lon: number, expected: number): number {
  return lon + 360 * Math.round((expected - lon) / 360);
}

/** Whether a value of the coordinates of a feature is one position (its first value a number) */
function isPosition(value: unknown): value is readonly number[] {
  return Array.isArray(value) && typeof value[0] === 'number';
}

/**
 * The hull of the positions of a feature, from its coordinates as the document holds them (null
 * for coordinates of no position): its longitudes kept continuous within it
 *
 * @internal
 */
export function hullOfCoordinates(coordinates: unknown): Hull | null {
  const out: number[] = [];
  const visit = (value: unknown): void => {
    if (isPosition(value)) {
      const lon = value[0];
      out.push(out.length === 0 ? lon : nearest(lon, out[0]), value[1]);
      return;
    }
    if (!Array.isArray(value)) return;
    for (let i = 0; i < value.length; i++) visit(value[i]);
  };
  visit(coordinates);
  return hullOfPoints(out, out.length / 2, true);
}

/**
 * The hull of the positions of a row, read from its row without a feature made (null for a row of
 * no position): its longitudes kept continuous within it
 *
 * @internal
 */
export function hullOfRow({ reader, at }: RowGeometryAt): Hull | null {
  const first = reader.vertexStart(at);
  const end = reader.depth === 0 ? first + 1 : reader.vertexStart(at + 1);
  const { coords, stride } = reader;
  const points = new Float64Array(Math.max(0, end - first) * 2);
  for (let v = first; v < end; v++) {
    points[(v - first) * 2] = coords[v * stride];
    points[(v - first) * 2 + 1] = coords[v * stride + 1];
  }
  return hullOfPoints(points, end - first, true);
}

/** Twice the signed area of the triangle of three points of `xy` (above 0: counterclockwise) */
function cross(xy: ArrayLike<number>, a: number, b: number, c: number): number {
  return (
    (xy[2 * b] - xy[2 * a]) * (xy[2 * c + 1] - xy[2 * a + 1]) -
    (xy[2 * b + 1] - xy[2 * a + 1]) * (xy[2 * c] - xy[2 * a])
  );
}

/**
 * The height in the Web Mercator plane of a latitude, in degrees (as the longitudes; within 89
 * degrees of latitude)
 *
 * @internal
 */
export function mercatorOf(lat: number): number {
  const at = Math.max(-LEAST_LATITUDE, Math.min(LEAST_LATITUDE, lat)) * DEGREE;
  return Math.log(Math.tan(Math.PI / 4 + at / 2)) / DEGREE;
}

/**
 * The latitude of a height in the Web Mercator plane, in degrees
 *
 * @internal
 */
export function latitudeOf(height: number): number {
  return Math.atan(Math.sinh(height * DEGREE)) / DEGREE;
}

/**
 * The hull of positions, longitude and latitude one after the other (null for none): the
 * vertices of their convex hull in the Web Mercator plane, counterclockwise, the positions along
 * its edges kept (a side along which a long move bends outward). `continuous`: the longitudes are
 * taken each the nearest to the first (those of the positions of one feature); else as they are
 * (those of several rows, which the boxes read hold as they are). `from`, when given, receives the
 * index of the position of each vertex, in order
 *
 * The plane is that of the frames drawn, whose angles are those of the ground: the directions in
 * which a move leans the axes vary little across the hull, where they would vary with the cosine
 * of the latitude in the plane of the longitudes and the latitudes
 *
 * @internal
 */
export function hullOfPoints(
  xy: ArrayLike<number>,
  count: number,
  continuous = false,
  from?: number[],
): Hull | null {
  if (count === 0) return null;
  const at = (i: number): number => (continuous ? nearest(xy[2 * i], xy[0]) : xy[2 * i]);
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  order.sort((a, b) => at(a) - at(b) || xy[2 * a + 1] - xy[2 * b + 1]);
  // The positions in order, each once, longitudes continuous, and in the plane
  const sorted = new Float64Array(count * 2);
  const plane = new Float64Array(count * 2);
  let n = 0;
  for (let k = 0; k < count; k++) {
    const x = at(order[k]);
    const y = xy[2 * order[k] + 1];
    if (n > 0 && sorted[2 * n - 2] === x && sorted[2 * n - 1] === y) continue;
    order[n] = order[k];
    sorted[2 * n] = plane[2 * n] = x;
    sorted[2 * n + 1] = y;
    plane[2 * n + 1] = mercatorOf(y);
    n++;
  }
  // The lower and the upper chains (monotone chains), the positions along an edge kept
  const chain = new Uint32Array(2 * n + 1);
  let m = 0;
  for (let i = 0; i < n; i++) {
    while (m >= 2 && cross(plane, chain[m - 2], chain[m - 1], i) < 0) m--;
    chain[m++] = i;
  }
  const lower = m + 1;
  for (let i = n - 2; i >= 0; i--) {
    while (m >= lower && cross(plane, chain[m - 2], chain[m - 1], i) < 0) m--;
    chain[m++] = i;
  }
  const vertices = n === 1 ? 1 : m - 1;
  const points = new Float64Array(vertices * 2);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < vertices; i++) {
    const x = sorted[2 * chain[i]];
    const y = sorted[2 * chain[i] + 1];
    points[2 * i] = x;
    points[2 * i + 1] = y;
    from?.push(order[chain[i]]);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const normals = new Float64Array(vertices);
  for (let i = 0; i < vertices; i++) {
    const j = (i + 1) % vertices;
    const dx = plane[2 * chain[j]] - plane[2 * chain[i]];
    const dy = plane[2 * chain[j] + 1] - plane[2 * chain[i] + 1];
    // Outward of an edge of a counterclockwise ring: the edge turned clockwise
    let angle = Math.atan2(-dx, dy);
    if (i > 0) while (angle < normals[i - 1]) angle += TURN;
    normals[i] = angle;
  }
  return {
    points,
    count: vertices,
    normals,
    middle: [(minX + maxX) / 2, (minY + maxY) / 2],
    box: [minX, minY, maxX, maxY],
  };
}

/** The vertex of a hull extreme in a direction (an angle in the Web Mercator plane) */
function vertexAt(hull: Hull, angle: number): number {
  const { normals, count } = hull;
  const last = normals[count - 1];
  // Within the turn that ends at the last normal: the vertex `i` is extreme from the normal of the
  // edge before it to that of its edge
  const t = angle - TURN * Math.ceil((angle - last) / TURN);
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (normals[mid] >= t) high = mid;
    else low = mid + 1;
  }
  return low;
}

/**
 * Puts into `out` the vertices of a hull extreme in the directions within a margin of an angle,
 * thinned evenly to `MOST_A_SIDE` (the vertices whose directions span the whole turn when the
 * angle is not finite)
 */
function candidatesAt(hull: Hull, angle: number, margin: number, out: number[]): void {
  const { count } = hull;
  let first = 0;
  let run = count;
  if (Number.isFinite(angle) && margin < Math.PI / 2) {
    first = vertexAt(hull, angle - margin);
    const end = vertexAt(hull, angle + margin);
    run = ((end - first + count) % count) + 1;
  }
  if (run <= MOST_A_SIDE) {
    for (let k = 0; k < run; k++) out.push((first + k) % count);
    return;
  }
  for (let k = 0; k < MOST_A_SIDE; k++) {
    out.push((first + Math.round((k * (run - 1)) / (MOST_A_SIDE - 1))) % count);
  }
}

/** Positions moved by operations one after the other, all in one computation per operation */
function movedThrough(
  chain: readonly TransformOperation[],
  positions: Float64Array,
  starts: Int32Array,
  keeps: Uint8Array | null,
): Float64Array {
  let moved = positions;
  for (const operation of chain) moved = movedFeatures(operation, moved, starts, keeps);
  return moved;
}

/** The middle of a hull and the points a step east and a step north of it (south near the pole) */
function leanPoints(hull: Hull, out: Float64Array, at: number): void {
  const [x, y] = hull.middle;
  const north = y > 0 ? -STEP : STEP;
  out[at] = x;
  out[at + 1] = y;
  out[at + 2] = x + STEP;
  out[at + 3] = y;
  out[at + 4] = x;
  out[at + 5] = y + north;
}

/**
 * The candidates of a hull under a local linear map read from its middle and the two points by
 * it moved (`lean` from `at`): the vertices that can be extreme west, east, south and north after
 * the move, each once, in the order of the hull
 */
function candidatesOf(hull: Hull, lean: Float64Array, at: number): number[] {
  const north = hull.middle[1] > 0 ? -STEP : STEP;
  const [x0, y0, x1, y1, x2, y2] = lean.subarray(at, at + 6);
  // How the longitude and the latitude after the move grow east and north in the Web Mercator
  // plane (a step north there is the step of latitude over its cosine)
  const cosine = Math.cos((Math.min(LEAST_LATITUDE, Math.abs(hull.middle[1])) * Math.PI) / 180);
  const lonEast = (x1 - x0) / STEP;
  const lonNorth = ((x2 - x0) * cosine) / north;
  const latEast = (y1 - y0) / STEP;
  const latNorth = ((y2 - y0) * cosine) / north;
  const east = Math.atan2(lonNorth, lonEast);
  const up = Math.atan2(latNorth, latEast);
  // The turn of the frames of east and north across the hull, before and after the move
  const [minX, minY, maxX, maxY] = hull.box;
  const wide = maxX - minX;
  const tall = mercatorOf(maxY) - mercatorOf(minY);
  const sineOf = (low: number, high: number) =>
    Math.max(Math.abs(Math.sin(low * DEGREE)), Math.abs(Math.sin(high * DEGREE)));
  const before = wide * DEGREE * sineOf(minY, maxY);
  const wideAfter = Math.abs(lonEast) * wide + Math.abs(lonNorth) * tall;
  const tallAfter = Math.abs(latEast) * wide + Math.abs(latNorth) * tall;
  const after = wideAfter * DEGREE * sineOf(y0 - tallAfter / 2, y0 + tallAfter / 2);
  // Half of it either way from the middle, and the least margin
  const margin = LEAST_MARGIN + (before + after) / 2;
  const out: number[] = [];
  candidatesAt(hull, east, margin, out);
  candidatesAt(hull, east + Math.PI, margin, out);
  candidatesAt(hull, up, margin, out);
  candidatesAt(hull, up + Math.PI, margin, out);
  out.sort((a, b) => a - b);
  let n = 0;
  for (let i = 0; i < out.length; i++) if (i === 0 || out[i] !== out[i - 1]) out[n++] = out[i];
  out.length = n;
  return out;
}

/**
 * The frames of hulls moved by operations that do not turn, one after the other: for each, the
 * level box around its vertices that can be extreme after the move, moved, as
 * `[minX, minY, maxX, maxY]` from `4 * i` (the lean read in one computation per operation for every
 * hull, and the candidates moved in one more)
 *
 * @param keeps - Which hulls are of features that keep their shape (a scaling moves them by
 *   `sizeFactor`), one entry per hull, 1 for one that does; null for none
 * @internal
 */
export function hullFrames(
  chain: readonly TransformOperation[],
  hulls: readonly Hull[],
  keeps: Uint8Array | null,
): Float64Array {
  const boxes = new Float64Array(hulls.length * 4);
  if (hulls.length === 0) return boxes;
  // The lean of the hulls of more vertices than are moved all
  const leaned: number[] = [];
  hulls.forEach((hull, i) => {
    if (hull.count > ALL_VERTICES) leaned.push(i);
  });
  let lean: Float64Array = new Float64Array(leaned.length * 6);
  if (leaned.length > 0) {
    leaned.forEach((i, k) => {
      leanPoints(hulls[i], lean, k * 6);
    });
    const starts = Int32Array.from({ length: leaned.length + 1 }, (_, k) => k * 3);
    const keepsOf = keeps ? Uint8Array.from(leaned, (i) => keeps[i]) : null;
    lean = movedThrough(chain, lean, starts, keepsOf);
  }
  // The candidates of each hull, all moved in one computation
  const starts = new Int32Array(hulls.length + 1);
  const chosen: (number[] | null)[] = [];
  let k = 0;
  hulls.forEach((hull, i) => {
    const each = hull.count > ALL_VERTICES ? candidatesOf(hull, lean, 6 * k++) : null;
    chosen.push(each);
    starts[i + 1] = starts[i] + (each ? each.length : hull.count);
  });
  let points: Float64Array = new Float64Array(starts[hulls.length] * 2);
  hulls.forEach((hull, i) => {
    const each = chosen[i];
    if (!each) {
      points.set(hull.points, starts[i] * 2);
      return;
    }
    each.forEach((vertex, j) => {
      points[(starts[i] + j) * 2] = hull.points[vertex * 2];
      points[(starts[i] + j) * 2 + 1] = hull.points[vertex * 2 + 1];
    });
  });
  points = movedThrough(chain, points, starts, keeps);
  for (let i = 0; i < hulls.length; i++) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (let p = starts[i]; p < starts[i + 1]; p++) {
      minX = Math.min(minX, points[p * 2]);
      minY = Math.min(minY, points[p * 2 + 1]);
      maxX = Math.max(maxX, points[p * 2]);
      maxY = Math.max(maxY, points[p * 2 + 1]);
    }
    boxes.set([minX, minY, maxX, maxY], i * 4);
  }
  return boxes;
}
