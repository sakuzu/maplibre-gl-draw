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
 * put, not at each move), in the Web Mercator plane of the frames drawn, its longitudes as the
 * document holds them, as the box written takes them (a feature split at the ±180 degree meridian
 * keeps its box from -180 to 180). At each move:
 *
 * - The lean of the operations is read at the middle of the box of the hull and at its four
 *   corners, by moving each and two points a step east and north of it with the built-in
 *   computation: a local linear map at each, which gives the directions of the plane in which the
 *   longitude and the latitude after the move grow
 * - For each of the west, the east, the south and the north, the directions of that side at the
 *   five places span a range (as wide as the move leans the hull unevenly: next to nothing for a
 *   short drag, wide for a long move near a pole), and `LEAST_MARGIN` either way for what the
 *   linear maps do not hold. The vertices extreme in the directions of the range are the
 *   candidates (the directions of the edges of the hull are read once, so that they are found by a
 *   search)
 * - A side has at most `MOST_A_SIDE` candidates: past that (a round shape of many positions under
 *   a range of some degrees, a straight side of many positions), the vertices extreme at the two
 *   ends of the range are taken, and the others spread evenly round the hull between them, counted
 *   by the turn of the directions and by the length along the edges (`Hull.along`). For a round
 *   shape, they are the vertices extreme in directions split evenly, so the frame can fall inside
 *   the box written by its diameter times one minus the cosine of half a step; a vertex extreme
 *   over a turn wider than a step (a cape, a corner) is always taken, once, the others spread over
 *   what is left; and the positions of a straight side, which holds no turn but which a long move
 *   bends out, are spread along it
 * - The candidates are moved with the built-in computation, those of all the hulls of one stack
 *   in one computation, and the frame is the level box around them
 *
 * A hull of at most `ALL_VERTICES` vertices moves all of them, without the lean read: its frame is
 * the box written. The work of a move is then the fifteen positions of the lean and the
 * candidates, some four to ten for a hull of a short drag, whatever the number of the positions of
 * the feature.
 *
 * @internal
 */

import type { RowGeometryAt } from '../../store/built-in/drawn-rows.js';
import type { TransformOperation } from '../../store/types.js';
import { movedFeatures } from './drawn-inverse.js';

const DEGREE = Math.PI / 180;
/**
 * The margin either way of the range of directions within which the vertices are candidates for a
 * side, in radians: for what the local linear maps do not hold between the places they are read at
 */
const LEAST_MARGIN = DEGREE;
/** The most candidates of a side */
export const MOST_A_SIDE = 16;
/** The places the lean is read at: the middle of the box of a hull and its four corners */
const LEAN_PLACES = 5;
/**
 * The positions moved to read the lean of a hull: a place, a step east of it and a step north
 *
 * @internal
 */
export const LEAN_POSITIONS = 3 * LEAN_PLACES;
/**
 * The most vertices of a hull moved all, without the lean read: no more than the lean and one
 * candidate a side would move
 */
const ALL_VERTICES = LEAN_POSITIONS + 4;
/** The step east and north the lean is read by, in degrees (of latitude) */
const STEP = 1e-6;
/**
 * The latitude past which the height in the Web Mercator plane grows as it grows there (the plane
 * of the frames is not drawn so far north; the heights stay apart and finite to the pole)
 */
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
  /**
   * How far round the hull each vertex begins, counted by the turn of the outward direction (the
   * length round the hull to a whole turn) and by the length of its edges, from the first: the
   * vertex `i` holds from `along[i]` over the turn of its directions, then its edge to the next
   * (the vertices are spread so by direction and by length, a corner by the turn it holds and the
   * positions along a straight side by their places on it)
   */
  readonly along: Float64Array;
  /** The length round the hull, in the Web Mercator plane */
  readonly round: number;
  /** Its box, `[minX, minY, maxX, maxY]` */
  readonly box: readonly [number, number, number, number];
}

/** Whether a value of the coordinates of a feature is one position (its first value a number) */
function isPosition(value: unknown): value is readonly number[] {
  return Array.isArray(value) && typeof value[0] === 'number';
}

/**
 * The hull of the positions of a feature, from its coordinates as the document holds them (null
 * for coordinates of no position)
 *
 * @internal
 */
export function hullOfCoordinates(coordinates: unknown): Hull | null {
  const out: number[] = [];
  const visit = (value: unknown): void => {
    if (isPosition(value)) {
      out.push(value[0], value[1]);
      return;
    }
    if (!Array.isArray(value)) return;
    for (let i = 0; i < value.length; i++) visit(value[i]);
  };
  visit(coordinates);
  return hullOfPoints(out, out.length / 2);
}

/**
 * The hull of the positions of a row, read from its row without a feature made (null for a row of
 * no position)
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
  return hullOfPoints(points, end - first);
}

/** Twice the signed area of the triangle of three points of `xy` (above 0: counterclockwise) */
function cross(xy: ArrayLike<number>, a: number, b: number, c: number): number {
  return (
    (xy[2 * b] - xy[2 * a]) * (xy[2 * c + 1] - xy[2 * a + 1]) -
    (xy[2 * b + 1] - xy[2 * a + 1]) * (xy[2 * c] - xy[2 * a])
  );
}

/** The height of the latitude `LEAST_LATITUDE` and how it grows there, per degree of latitude */
const TOP = Math.log(Math.tan(Math.PI / 4 + (LEAST_LATITUDE * DEGREE) / 2)) / DEGREE;
const TOP_SLOPE = 1 / Math.cos(LEAST_LATITUDE * DEGREE);

/**
 * The height in the Web Mercator plane of a latitude, in degrees (as the longitudes); past 89
 * degrees of latitude, growing on as it grows there, so that two latitudes never have one height
 *
 * @internal
 */
export function mercatorOf(lat: number): number {
  if (Math.abs(lat) > LEAST_LATITUDE) {
    return Math.sign(lat) * (TOP + (Math.abs(lat) - LEAST_LATITUDE) * TOP_SLOPE);
  }
  return Math.log(Math.tan(Math.PI / 4 + (lat * DEGREE) / 2)) / DEGREE;
}

/**
 * The latitude of a height in the Web Mercator plane, in degrees (that of `mercatorOf`)
 *
 * @internal
 */
export function latitudeOf(height: number): number {
  if (Math.abs(height) > TOP) {
    return Math.sign(height) * (LEAST_LATITUDE + (Math.abs(height) - TOP) / TOP_SLOPE);
  }
  return Math.atan(Math.sinh(height * DEGREE)) / DEGREE;
}

/** How the height in the plane of `mercatorOf` grows with the latitude, at a latitude */
function slopeAt(lat: number): number {
  return 1 / Math.cos(Math.min(LEAST_LATITUDE, Math.abs(lat)) * DEGREE);
}

/**
 * The hull of positions, longitude and latitude one after the other, the longitudes as they are
 * (null for none): the vertices of their convex hull in the Web Mercator plane, counterclockwise,
 * the positions along its edges kept (a side along which a long move bends outward). `from`, when
 * given, receives the index of the position of each vertex, in order
 *
 * The plane is that of the frames drawn, whose angles are those of the ground: the directions in
 * which a move leans the axes vary little across the hull, where they would vary with the cosine
 * of the latitude in the plane of the longitudes and the latitudes
 *
 * @internal
 */
export function hullOfPoints(xy: ArrayLike<number>, count: number, from?: number[]): Hull | null {
  if (count === 0) return null;
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  order.sort((a, b) => xy[2 * a] - xy[2 * b] || xy[2 * a + 1] - xy[2 * b + 1]);
  // The positions in order, each once, and in the plane (two latitudes never at one height)
  const sorted = new Float64Array(count * 2);
  const plane = new Float64Array(count * 2);
  let n = 0;
  for (let k = 0; k < count; k++) {
    const x = xy[2 * order[k]];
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
    // Outward of an edge of a counterclockwise ring: the edge turned clockwise. Each edge turns
    // left from the one before by up to a half turn (a whole one along a line and back), never
    // right: a turn read as almost a whole one is one a little right of a straight on, by rounding
    const angle = Math.atan2(-dx, dy);
    if (i === 0) {
      normals[i] = angle;
      continue;
    }
    const turn = (((angle - normals[i - 1]) % TURN) + TURN) % TURN;
    normals[i] = normals[i - 1] + (turn > 1.5 * Math.PI ? 0 : turn);
  }
  const along = new Float64Array(vertices);
  let round = 0;
  for (let i = 0; i < vertices; i++) {
    const j = (i + 1) % vertices;
    round += Math.hypot(
      plane[2 * chain[j]] - plane[2 * chain[i]],
      plane[2 * chain[j] + 1] - plane[2 * chain[i] + 1],
    );
  }
  for (let i = 1; i < vertices; i++) {
    along[i] =
      along[i - 1] +
      (round * (normals[i - 1] - lowOf(normals, i - 1))) / TURN +
      Math.hypot(
        plane[2 * chain[i]] - plane[2 * chain[i - 1]],
        plane[2 * chain[i] + 1] - plane[2 * chain[i - 1] + 1],
      );
  }
  return { points, count: vertices, normals, along, round, box: [minX, minY, maxX, maxY] };
}

/** The direction from which the vertex `i` of a hull is extreme (the normal of the edge before) */
function lowOf(normals: Float64Array, i: number): number {
  return i > 0 ? normals[i - 1] : normals[normals.length - 1] - TURN;
}

/** A direction a whole number of turns away, within the turn that ends at the last normal */
function withinTurn(hull: Hull, angle: number): number {
  return angle - TURN * Math.ceil((angle - hull.normals[hull.count - 1]) / TURN);
}

/** The vertex of a hull extreme in a direction (an angle in the Web Mercator plane) */
function vertexAt(hull: Hull, angle: number): number {
  const { normals, count } = hull;
  // The vertex `i` is extreme from the normal of the edge before it to that of its edge
  const t = withinTurn(hull, angle);
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (normals[mid] >= t) high = mid;
    else low = mid + 1;
  }
  return low;
}

/** How far round a hull (`Hull.along`) its vertex extreme in a direction is, at that direction */
function alongAt(hull: Hull, angle: number): number {
  const i = vertexAt(hull, angle);
  const t = withinTurn(hull, angle);
  return hull.along[i] + (hull.round * (t - lowOf(hull.normals, i))) / TURN;
}

/** Where round a hull (`Hull.along`) the turn of the directions of its vertex `i` ends */
function turnEndOf(hull: Hull, i: number): number {
  return hull.along[i] + (hull.round * (hull.normals[i] - lowOf(hull.normals, i))) / TURN;
}

/** Where round a hull the vertex after `i` begins (twice its length after the last) */
function nextOf(hull: Hull, i: number): number {
  return i + 1 < hull.count ? hull.along[i + 1] : 2 * hull.round;
}

/**
 * The vertex of a hull nearest to a place round it (`Hull.along`; a place past twice its length is
 * as far round again), and where round it, as far round, that vertex stops being the nearest: the
 * middle of the edge after it
 */
function vertexAlong(hull: Hull, place: number): [number, number] {
  const { along, count } = hull;
  const twice = 2 * hull.round;
  const base = twice * Math.floor(place / twice);
  const u = place - base;
  // The last vertex that begins at it or before
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (along[mid] <= u) low = mid;
    else high = mid - 1;
  }
  // Within the turn of its directions, or along the nearer half of its edge
  const half = (turnEndOf(hull, low) + nextOf(hull, low)) / 2;
  if (u <= half) return [low, base + half];
  const next = (low + 1) % count;
  const after = (turnEndOf(hull, next) + nextOf(hull, next)) / 2;
  return [next, base + after + (next === 0 ? twice : 0)];
}

/** Where round a hull its vertex `i` begins to be the nearest: the middle of the edge before it */
function startOf(hull: Hull, i: number): number {
  if (i > 0) return (turnEndOf(hull, i - 1) + hull.along[i]) / 2;
  const last = hull.count - 1;
  return (turnEndOf(hull, last) + 2 * hull.round) / 2 - 2 * hull.round;
}

/**
 * Puts into `out` the vertices of a hull extreme in the directions from `low` to `high` (angles,
 * `high` above `low`; the whole turn when they are a turn or more apart). Past `MOST_A_SIDE`, the
 * vertices extreme at the two ends and the others spread evenly round the hull between them, by the
 * turn of the directions and by the length along the edges (`Hull.along`): the vertex extreme in
 * each of directions split evenly for a round shape, and positions spread evenly along a straight
 * side, which a long move bends out. A vertex that holds a wide turn (a corner, a cape) is taken
 * once, and the rest are spread over what is left
 */
function candidatesAt(hull: Hull, low: number, high: number, out: number[]): void {
  const { count } = hull;
  const twice = 2 * hull.round;
  const whole = high - low >= TURN;
  const first = vertexAt(hull, low);
  const last = whole ? first : vertexAt(hull, high);
  const run = whole ? count : ((last - first + count) % count) + 1;
  if (run <= MOST_A_SIDE) {
    for (let k = 0; k < run; k++) out.push((first + k) % count);
    return;
  }
  const from = alongAt(hull, low);
  let to = whole ? from + twice : alongAt(hull, high);
  if (to < from) to += twice;
  out.push(first);
  if (!whole) out.push(last);
  // From where the first stops being the nearest to where the last begins to be, as far round
  let at = vertexAlong(hull, from)[1];
  const end = to - (to - twice * Math.floor(to / twice) - startOf(hull, last));
  let left = MOST_A_SIDE - (whole ? 1 : 2);
  let previous = first;
  for (let tries = 0; left > 0 && tries < 2 * MOST_A_SIDE; tries++) {
    const next = at + (end - at) / (left + 1);
    if (!(next < end)) break;
    const [vertex, past] = vertexAlong(hull, next);
    if (vertex !== previous && vertex !== last) {
      out.push(vertex);
      left--;
    }
    previous = vertex;
    at = Math.max(next, past);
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

/** The places the lean of a hull is read at: the middle of its box and its four corners */
function leanPlaces(hull: Hull): number[] {
  const [minX, minY, maxX, maxY] = hull.box;
  const x = (minX + maxX) / 2;
  const y = (minY + maxY) / 2;
  return [x, y, minX, minY, maxX, minY, maxX, maxY, minX, maxY];
}

/** The step north a lean is read by at a latitude (south in the north, away from the pole) */
function northOf(lat: number): number {
  return lat > 0 ? -STEP : STEP;
}

/** Puts the places of the lean of a hull and the points a step east and north of each in `out` */
function leanPoints(hull: Hull, out: Float64Array, at: number): void {
  const places = leanPlaces(hull);
  for (let p = 0; p < LEAN_PLACES; p++) {
    const x = places[2 * p];
    const y = places[2 * p + 1];
    const k = at + 6 * p;
    out[k] = x;
    out[k + 1] = y;
    out[k + 2] = x + STEP;
    out[k + 3] = y;
    out[k + 4] = x;
    out[k + 5] = y + northOf(y);
  }
}

/** `angle` a whole number of turns away, within a half turn of `about` */
function near(angle: number, about: number): number {
  return angle - TURN * Math.round((angle - about) / TURN);
}

/**
 * The candidates of a hull under the local linear maps read at the places of its lean and the
 * points by them moved (`lean` from `at`): the vertices that can be extreme west, east, south and
 * north after the move, each once, in the order of the hull
 */
function candidatesOf(hull: Hull, lean: Float64Array, at: number): number[] {
  const places = leanPlaces(hull);
  // The directions of the plane in which the longitude and the latitude after the move grow, at
  // each place (a step north in the plane is the step of latitude times the slope of the height)
  const east: number[] = [];
  const up: number[] = [];
  for (let p = 0; p < LEAN_PLACES; p++) {
    const lat = places[2 * p + 1];
    const across = northOf(lat) * slopeAt(lat);
    const [x0, y0, x1, y1, x2, y2] = lean.subarray(at + 6 * p, at + 6 * p + 6);
    const lonEast = (x1 - x0) / STEP;
    const lonNorth = (x2 - x0) / across;
    const latEast = (y1 - y0) / STEP;
    const latNorth = (y2 - y0) / across;
    east.push(Math.atan2(lonNorth, lonEast));
    up.push(Math.atan2(latNorth, latEast));
  }
  const out: number[] = [];
  for (const directions of [east, up]) {
    // The range of the directions at the places, about that at the middle
    let low = directions[0];
    let high = directions[0];
    for (let p = 1; p < LEAN_PLACES; p++) {
      const angle = near(directions[p], directions[0]);
      low = Math.min(low, angle);
      high = Math.max(high, angle);
    }
    low -= LEAST_MARGIN;
    high += LEAST_MARGIN;
    candidatesAt(hull, low, high, out);
    candidatesAt(hull, low + Math.PI, high + Math.PI, out);
  }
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
  let lean: Float64Array = new Float64Array(leaned.length * 2 * LEAN_POSITIONS);
  if (leaned.length > 0) {
    leaned.forEach((i, k) => {
      leanPoints(hulls[i], lean, k * 2 * LEAN_POSITIONS);
    });
    const starts = Int32Array.from({ length: leaned.length + 1 }, (_, k) => k * LEAN_POSITIONS);
    const keepsOf = keeps ? Uint8Array.from(leaned, (i) => keeps[i]) : null;
    lean = movedThrough(chain, lean, starts, keepsOf);
  }
  // The candidates of each hull, all moved in one computation
  const starts = new Int32Array(hulls.length + 1);
  const chosen: (number[] | null)[] = [];
  let k = 0;
  hulls.forEach((hull, i) => {
    const each =
      hull.count > ALL_VERTICES ? candidatesOf(hull, lean, 2 * LEAN_POSITIONS * k++) : null;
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
