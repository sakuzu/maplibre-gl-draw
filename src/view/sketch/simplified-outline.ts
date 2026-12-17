// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the frame of a shape moved without turning is made from: the convex hull of its positions
 * for a small shape, a simplified outline of them for a large one
 *
 * The hull path (`convex-hull.ts`) chooses its candidates by the lean of the operations read at a
 * few places of the hull, which holds where the lean varies little across the shape. Across a
 * shape as large as a country or a continent it does not: a scaling or a long move leans its parts
 * apart, the vertex that becomes extreme is not among the candidates, and positions just inside a
 * long side of the hull, which a long move north or south bends outward, are no vertices of it. A
 * shape whose box is at least `LARGE_SIZE` long in the Web Mercator plane is framed instead by a
 * simplified outline of its positions, built once (when a sketch is put, not at each move) and
 * moved whole at each move, with no lean read:
 *
 * - The positions that can be extreme after a move are taken: the vertices of the convex hull of
 *   the positions (those along its edges among them), and the positions inside a long edge of the
 *   hull by at most `BEND` times the square of its length over the size of the shape, which a move
 *   can bend out past the edge. A position deeper inside lies under the bend of every move short of
 *   one that carries the shape over a pole. In scans of scalings about the corners and the handles
 *   of country outlines up to three times, drags of up to 50 degrees and parts spread over the
 *   world, the position extreme after the move lay inside its edge by at most 0.16 times the square
 *   of its length over the size, but for scalings that carried the shape over a pole
 * - Douglas-Peucker over them, run by run (a ring, a line, the positions of a multi point), in the
 *   Web Mercator plane, to within `TOLERANCE` of the size of the shape, the westmost, eastmost,
 *   southmost and northmost positions always kept (the frame of a short drag is the box written).
 *   A stretch between two positions kept with positions dropped between them is at most `LONGEST`
 *   of the size long: a long move bends a stretch by the square of its length
 * - At most `MOST_POSITIONS` positions. Past that, the positions kept that share a cell of a grid
 *   of the tolerance are taken once (many small parts), and if they are still too many the
 *   tolerance and the longest stretch are doubled, until they fit
 *
 * Every position dropped lies within the tolerance of a stretch between two kept, or deeper inside
 * the hull than a move bends it, so the frame is inside the box written by some tenths of a pixel
 * at the zoom where the shape fills 1,000 pixels; more for a shape so jagged that its tolerance is
 * doubled, or one a scaling carries over a pole.
 *
 * @internal
 */

import type { RowGeometryAt } from '../../store/built-in/drawn-rows.js';
import { type FrameShape, hullOfPoints, mercatorOf, type Outline } from './convex-hull.js';

/**
 * The length, in degrees of the Web Mercator plane (of longitude; heights as `mercatorOf`), of the
 * longer side of the box of a shape from which it is framed by its simplified outline. Below it
 * the hull path holds within a pixel of the box written where the shape fills 1,000 pixels, in
 * scans of scalings about the corners and the handles of country outlines, drags of up to 40
 * degrees north and south and parts spread apart: the first shape off by more than a pixel was
 * 16.2 long (a long drag north of an outline with positions just inside a straight side of its
 * hull), and below 8 none was off by more than 0.3 pixel
 *
 * @internal
 */
export const LARGE_SIZE = 8;
/** The tolerance of the simplification, a part of the size of a shape */
const TOLERANCE = 2e-4;
/** The longest stretch between two positions kept with positions dropped between, a part of it */
const LONGEST = 1 / 32;
/**
 * How far a move can bend an edge of the hull of a shape out past the positions inside it: this
 * times the square of the length of the edge over the size of the shape
 */
const BEND = 0.2;

/**
 * The most positions of a simplified outline
 *
 * @internal
 */
export const MOST_POSITIONS = 512;

/**
 * The length of the longer side of a box of longitudes and latitudes in the Web Mercator plane,
 * in degrees (of longitude)
 *
 * @internal
 */
export function sizeOfBox(minX: number, minY: number, maxX: number, maxY: number): number {
  return Math.max(maxX - minX, mercatorOf(maxY) - mercatorOf(minY));
}

/**
 * Whether a box of longitudes and latitudes is that of a large shape, framed by its simplified
 * outline
 *
 * @internal
 */
export function isLargeBox(minX: number, minY: number, maxX: number, maxY: number): boolean {
  return sizeOfBox(minX, minY, maxX, maxY) >= LARGE_SIZE;
}

/** Positions, longitude and latitude one after the other, and the runs of them (`starts`) */
interface Runs {
  readonly xy: Float64Array;
  readonly count: number;
  /** Where each run begins, and the count after the last */
  readonly starts: readonly number[];
}

/**
 * The frame shape of positions in runs: the hull of a small shape, the simplified outline of a
 * large one (null for none)
 */
function shapeOfRuns(runs: Runs): FrameShape | null {
  const { xy, count } = runs;
  if (count === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    minX = Math.min(minX, xy[2 * i]);
    minY = Math.min(minY, xy[2 * i + 1]);
    maxX = Math.max(maxX, xy[2 * i]);
    maxY = Math.max(maxY, xy[2 * i + 1]);
  }
  if (!isLargeBox(minX, minY, maxX, maxY)) return hullOfPoints(xy, count);
  return outlineOf(runs, [minX, minY, maxX, maxY]);
}

/** Whether a value of the coordinates of a feature is one position (its first value a number) */
function isPosition(value: unknown): value is readonly number[] {
  return Array.isArray(value) && typeof value[0] === 'number';
}

/**
 * The frame shape of a feature, from its coordinates as the document holds them: the hull of its
 * positions, or the simplified outline of a large one (null for coordinates of no position)
 *
 * @internal
 */
export function shapeOfCoordinates(coordinates: unknown): FrameShape | null {
  const out: number[] = [];
  const starts: number[] = [];
  const visit = (value: unknown): void => {
    if (isPosition(value)) {
      starts.push(out.length / 2);
      out.push(value[0], value[1]);
      return;
    }
    if (!Array.isArray(value)) return;
    const values: readonly unknown[] = value;
    if (isPosition(values[0])) {
      // A run of positions: a ring, a line, the positions of a multi point
      starts.push(out.length / 2);
      for (const position of values) if (isPosition(position)) out.push(position[0], position[1]);
      return;
    }
    for (let i = 0; i < values.length; i++) visit(values[i]);
  };
  visit(coordinates);
  const count = out.length / 2;
  starts.push(count);
  return shapeOfRuns({ xy: Float64Array.from(out), count, starts });
}

/**
 * The frame shape of a row, read from its row without a feature made: the hull of its positions,
 * or the simplified outline of a large one (null for a row of no position)
 *
 * @internal
 */
export function shapeOfRow({ reader, at }: RowGeometryAt): FrameShape | null {
  const { coords, stride, offsets } = reader;
  // The runs of the row: the elements of the last level of offsets but one
  let from = at;
  let to = at + 1;
  for (let level = 0; level < offsets.length - 1; level++) {
    from = offsets[level][from];
    to = offsets[level][to];
  }
  const last = offsets.length > 0 ? offsets[offsets.length - 1] : null;
  const first = last ? last[from] : at;
  const end = last ? last[to] : at + 1;
  const xy = new Float64Array(Math.max(0, end - first) * 2);
  for (let v = first; v < end; v++) {
    xy[(v - first) * 2] = coords[v * stride];
    xy[(v - first) * 2 + 1] = coords[v * stride + 1];
  }
  const starts: number[] = [];
  if (last) for (let k = from; k <= to; k++) starts.push(last[k] - first);
  else starts.push(0, end - first);
  return shapeOfRuns({ xy, count: Math.max(0, end - first), starts });
}

/** The square of the distance from a point to a segment, in the plane */
function distanceSquared(plane: Float64Array, p: number, a: number, b: number): number {
  const ax = plane[2 * a];
  const ay = plane[2 * a + 1];
  const dx = plane[2 * b] - ax;
  const dy = plane[2 * b + 1] - ay;
  const px = plane[2 * p] - ax;
  const py = plane[2 * p + 1] - ay;
  const length = dx * dx + dy * dy;
  const t = length > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / length)) : 0;
  const ex = px - t * dx;
  const ey = py - t * dy;
  return ex * ex + ey * ey;
}

/**
 * Marks in `keep` the positions of runs kept by Douglas-Peucker to within `tolerance`, no stretch
 * longer than `longest` with positions dropped between, those marked kept already kept: each run
 * the indices of its positions taken, in order
 */
function simplify(
  plane: Float64Array,
  runs: readonly (readonly number[])[],
  keep: Uint8Array,
  tolerance: number,
  longest: number,
): void {
  const near = tolerance * tolerance;
  const short = longest * longest;
  const stack: number[] = [];
  for (const run of runs) {
    keep[run[0]] = 1;
    keep[run[run.length - 1]] = 1;
    // The stretches between the positions kept already, by their places in the run
    let a = 0;
    for (let k = 1; k < run.length; k++) {
      if (!keep[run[k]]) continue;
      stack.push(a, k);
      a = k;
    }
    while (stack.length > 0) {
      const b = stack.pop() as number;
      const s = stack.pop() as number;
      if (b - s < 2) continue;
      let farthest = -1;
      let most = -1;
      for (let k = s + 1; k < b; k++) {
        const d = distanceSquared(plane, run[k], run[s], run[b]);
        if (d > most) {
          most = d;
          farthest = k;
        }
      }
      let split = -1;
      if (most > near) split = farthest;
      else {
        const dx = plane[2 * run[b]] - plane[2 * run[s]];
        const dy = plane[2 * run[b] + 1] - plane[2 * run[s] + 1];
        if (dx * dx + dy * dy > short) split = (s + b) >> 1;
      }
      if (split < 0) continue;
      keep[run[split]] = 1;
      stack.push(s, split, split, b);
    }
  }
}

/**
 * Marks in `near` the positions that can be extreme after a move: the vertices of the hull of the
 * positions (`from`, those along its edges among them), and the positions within the bend of a long
 * edge of the hull (`BEND` times the square of its length over the size), which a move can bend
 * out past them; the others lie deeper inside the hull than a move bends its sides
 */
function markNear(
  plane: Float64Array,
  count: number,
  from: readonly number[],
  size: number,
  tolerance: number,
  near: Uint8Array,
): void {
  for (const i of from) near[i] = 1;
  // An edge shorter than this bends by less than the tolerance
  const least = Math.sqrt((tolerance * size) / BEND);
  for (let k = 0; k < from.length; k++) {
    const a = from[k];
    const b = from[(k + 1) % from.length];
    const x = plane[2 * a];
    const y = plane[2 * a + 1];
    const dx = plane[2 * b] - x;
    const dy = plane[2 * b + 1] - y;
    const length = Math.hypot(dx, dy);
    if (length < least) continue;
    const ux = dx / length;
    const uy = dy / length;
    const band = (BEND * length * length) / size;
    for (let i = 0; i < count; i++) {
      if (near[i]) continue;
      const px = plane[2 * i] - x;
      const py = plane[2 * i + 1] - y;
      const along = px * ux + py * uy;
      if (along < 0 || along > length) continue;
      // Inside the hull, counterclockwise, is to the left of its edges
      if (py * ux - px * uy <= band) near[i] = 1;
    }
  }
}

/**
 * The simplified outline of positions in runs whose box is given: at most `MOST_POSITIONS`, the
 * westmost, eastmost, southmost and northmost kept
 */
function outlineOf(runs: Runs, box: readonly [number, number, number, number]): Outline {
  const { xy, count, starts } = runs;
  const plane = new Float64Array(count * 2);
  for (let i = 0; i < count; i++) {
    plane[2 * i] = xy[2 * i];
    plane[2 * i + 1] = mercatorOf(xy[2 * i + 1]);
  }
  const [minX, minY, maxX, maxY] = box;
  const size = sizeOfBox(minX, minY, maxX, maxY);
  const bottom = mercatorOf(minY);
  // The positions that can be extreme: the vertices of the hull (the four extremes among them)
  // and those within the bend of a long edge of it, in their runs
  const from: number[] = [];
  hullOfPoints(xy, count, from);
  const near = new Uint8Array(count);
  markNear(plane, count, from, size, TOLERANCE * size, near);
  const extremes = [from[0], from[0], from[0], from[0]];
  for (const i of from) {
    if (xy[2 * i] < xy[2 * extremes[0]]) extremes[0] = i;
    if (xy[2 * i + 1] < xy[2 * extremes[1] + 1]) extremes[1] = i;
    if (xy[2 * i] > xy[2 * extremes[2]]) extremes[2] = i;
    if (xy[2 * i + 1] > xy[2 * extremes[3] + 1]) extremes[3] = i;
  }
  const taken: number[][] = [];
  for (let r = 0; r + 1 < starts.length; r++) {
    const run: number[] = [];
    for (let i = starts[r]; i < starts[r + 1]; i++) if (near[i]) run.push(i);
    if (run.length > 0) taken.push(run);
  }
  const keep = new Uint8Array(count);
  let tolerance = TOLERANCE * size;
  let longest = LONGEST * size;
  for (;;) {
    keep.fill(0);
    for (const i of extremes) keep[i] = 1;
    simplify(plane, taken, keep, tolerance, longest);
    let kept: number[] = [];
    for (let i = 0; i < count; i++) {
      // Each once (the last position of a ring is its first)
      if (!keep[i]) continue;
      const n = kept.length;
      if (n > 0 && xy[2 * i] === xy[2 * kept[n - 1]] && xy[2 * i + 1] === xy[2 * kept[n - 1] + 1]) {
        continue;
      }
      kept.push(i);
    }
    if (kept.length > MOST_POSITIONS) {
      // Many parts: those in one cell of a grid of the tolerance taken once, the extremes first
      const cells = new Set<number>();
      const across = Math.floor(size / tolerance) + 2;
      const cellOf = (i: number) =>
        Math.floor((plane[2 * i] - minX) / tolerance) * across +
        Math.floor((plane[2 * i + 1] - bottom) / tolerance);
      for (const i of extremes) cells.add(cellOf(i));
      const once: number[] = [...new Set(extremes)];
      for (const i of kept) {
        const cell = cellOf(i);
        if (cells.has(cell)) continue;
        cells.add(cell);
        once.push(i);
      }
      kept = once;
    }
    if (kept.length <= MOST_POSITIONS) {
      const points = new Float64Array(kept.length * 2);
      kept.forEach((i, k) => {
        points[2 * k] = xy[2 * i];
        points[2 * k + 1] = xy[2 * i + 1];
      });
      return { simplified: true, points, count: kept.length, box: [minX, minY, maxX, maxY] };
    }
    tolerance *= 2;
    longest *= 2;
  }
}
