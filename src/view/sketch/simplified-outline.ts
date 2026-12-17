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
 *   can bend out past the edge. A position deeper inside lies under the bend of every move but one
 *   that takes a pole near the shape (below). In scans of scalings about the corners and the handles
 *   of country outlines up to three times, drags of up to 50 degrees and parts spread over the
 *   world, the position extreme after the move lay inside its edge by at most 0.16 times the square
 *   of its length over the size, but for scalings that carried the shape over a pole and strong
 *   shrinks of one as large as a continent (a limit, `docs/internals/rendering.md`)
 * - Douglas-Peucker over them, run by run (a ring, a line, the positions of a multi point), in the
 *   Web Mercator plane, to within `TOLERANCE` of the size of the shape, the westmost, eastmost,
 *   southmost and northmost positions always kept (the frame of a short drag is the box written).
 *   A stretch between two positions kept with positions dropped between them is at most `LONGEST`
 *   of the size long: a long move bends a stretch by the square of its length. A run whose
 *   positions taken lie within the tolerance of each other (a small island) keeps one of them, and
 *   the last position of a ring, the first again, is kept once
 * - No cap of its own but the positions a sketch moves at most, `MOST_OUTLINE_POSITIONS`: a shape
 *   of many parts along its hull (a country with hundreds of islands) keeps them at the tolerance.
 *   Past that, the positions kept that share a cell of a grid of the tolerance are taken once, and
 *   if they are still too many the tolerance and the longest stretch are doubled, until they fit
 *
 * Every position dropped lies within the tolerance of a stretch between two kept or of a position
 * kept, or deeper inside the hull than a move bends it, so the frame is inside the box written by
 * some tenths of a pixel at the zoom where the shape fills 1,000 pixels.
 *
 * The band holds while the lines along which the latitude after the move is the same are nearly
 * straight across the shape. Near the position a move takes to a pole they are circles about it:
 * one at a distance `r` sags by `L² / (8 r)` across an edge of length `L`, past the band once `r`
 * is under `size / (8 BEND)`, and a position deep inside, the nearest to that position, becomes the
 * extreme one (a scaling that carries a shape over a pole). A move that takes a pole that near the
 * hull of the shape, in the plane, or inside it (`Outline.reach`, the positions the operations take
 * to the poles taken back through them, `sourcesOf`) moves all of the positions of the shape, read
 * when the outline is built, in place of the outline (`hullFrames`). A move takes one or two
 * positions to the poles, so only the large shapes near them are moved whole, and their positions
 * are not counted in the positions a sketch moves at most (below): a shape of 100,000 positions
 * moved whole takes 14.6 ms a move.
 *
 * A set of rows of a selection of many features (`ui/bulk-selection-hull.ts`) is framed by the
 * outlines of its large rows, each its own, and by what its small rows give: when the corners of
 * their boxes are as large, those corners, of no order, put in order round their hull and
 * simplified as a ring (`outlineOfSet`).
 *
 * A sketch moves at most `MOST_OUTLINE_POSITIONS` positions of outlines at each move, counted from
 * the outlines it moves (`frame-boxes.ts`, `ui/bulk-selection-moved.ts`); past that, its
 * outlines are simplified again, from the positions they kept, together to one tolerance, the
 * least that fits (`withinPositions`). The positions of an outline are moved from their
 * earth-centred coordinates, read once (`earthCentredOf`).
 *
 * @internal
 */

import { earthCentredOf } from '../../shared/math/enu-transform.js';
import type { RowGeometryAt } from '../../store/built-in/drawn-rows.js';
import {
  type FrameShape,
  hullOfPoints,
  isOutline,
  mercatorOf,
  type Outline,
} from './convex-hull.js';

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
 * times the square of the length of the edge over the size of the shape, but for a move that takes
 * a pole within `size / (8 BEND)` of the hull (`Outline.reach`)
 */
const BEND = 0.2;

/**
 * The most positions of the simplified outlines a sketch moves at each move, in all: the most of
 * one outline too
 *
 * @internal
 */
export const MOST_OUTLINE_POSITIONS = 16_384;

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

/**
 * Positions, longitude and latitude one after the other, and the runs of them (`starts`): rings,
 * lines and the positions of a multi point, in order; or (`ordered` false) candidates of no order,
 * the corners of the boxes of rows and the positions of outlines, put in order round their hull
 */
interface Runs {
  readonly xy: Float64Array;
  readonly count: number;
  /** Where each run begins, and the count after the last */
  readonly starts: readonly number[];
  readonly ordered: boolean;
}

/** The box `[minX, minY, maxX, maxY]` of positions, longitude and latitude one after the other */
function boxOfPositions(xy: ArrayLike<number>, count: number): [number, number, number, number] {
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
  return [minX, minY, maxX, maxY];
}

/**
 * The frame shape of positions in runs: the hull of a small shape, the simplified outline of a
 * large one (null for none)
 */
function shapeOfRuns(runs: Runs): FrameShape | null {
  const { xy, count } = runs;
  if (count === 0) return null;
  const box = boxOfPositions(xy, count);
  if (!isLargeBox(...box)) return hullOfPoints(xy, count);
  return outlineOf(runs, box, xy, count);
}

/**
 * The simplified outline of the corners of the boxes of the small rows of a set, when they are as
 * large as a large shape (null when they are not): candidates of no order (`ordered` false). A move
 * that takes a pole near it moves all of the corners
 *
 * @param corners - The corners of the boxes of the small rows (and the vertices of the hulls of the
 *   rows whose positions are read in place of them), longitude and latitude one after the other
 * @internal
 */
export function outlineOfSet(corners: readonly number[]): Outline | null {
  const count = corners.length / 2;
  if (count === 0) return null;
  const box = boxOfPositions(corners, count);
  if (!isLargeBox(...box)) return null;
  const xy = Float64Array.from(corners);
  return outlineOf({ xy, count, starts: [0, count], ordered: false }, box, xy, count);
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
  return shapeOfRuns({ xy: Float64Array.from(out), count, starts, ordered: true });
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
  return shapeOfRuns({ xy, count: Math.max(0, end - first), starts, ordered: true });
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

/** Whether the box of the positions of a run, in the plane, lies within a tolerance across */
function withinTolerance(plane: Float64Array, run: readonly number[], tolerance: number): boolean {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const i of run) {
    minX = Math.min(minX, plane[2 * i]);
    minY = Math.min(minY, plane[2 * i + 1]);
    maxX = Math.max(maxX, plane[2 * i]);
    maxY = Math.max(maxY, plane[2 * i + 1]);
  }
  return Math.hypot(maxX - minX, maxY - minY) <= tolerance;
}

/**
 * Marks in `keep` the positions of runs kept by Douglas-Peucker to within `tolerance`, no stretch
 * longer than `longest` with positions dropped between, those marked kept already kept: each run
 * the indices of its positions taken, in order (one of them for a run within the tolerance)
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
    if (withinTolerance(plane, run, tolerance)) {
      // A run whose positions lie within the tolerance of each other (a small island): one of
      // them, an extreme when it holds one
      if (!run.some((i) => keep[i] === 1)) keep[run[0]] = 1;
      continue;
    }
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
 * out past them; the others lie deeper inside the hull than a move bends its sides. `round`
 * receives how far round the hull each is: the place of its vertex, or of its edge and how far
 * along it
 */
function markNear(
  plane: Float64Array,
  count: number,
  from: readonly number[],
  size: number,
  tolerance: number,
  near: Uint8Array,
  round: Float64Array,
): void {
  from.forEach((i, k) => {
    near[i] = 1;
    round[i] = k;
  });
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
      if (py * ux - px * uy > band) continue;
      near[i] = 1;
      round[i] = k + along / length;
    }
  }
}

/** The positions of `xy` that `kept` names, longitude and latitude one after the other */
function pick(xy: ArrayLike<number>, kept: readonly number[]): Float64Array {
  const points = new Float64Array(kept.length * 2);
  kept.forEach((i, k) => {
    points[2 * k] = xy[2 * i];
    points[2 * k + 1] = xy[2 * i + 1];
  });
  return points;
}

/** Positions in the Web Mercator plane: the longitude and the height of `mercatorOf` */
function planeOf(xy: ArrayLike<number>, count: number): Float64Array {
  const plane = new Float64Array(count * 2);
  for (let i = 0; i < count; i++) {
    plane[2 * i] = xy[2 * i];
    plane[2 * i + 1] = mercatorOf(xy[2 * i + 1]);
  }
  return plane;
}

/**
 * The positions `keep` marks, run by run in the order of each, each once: their indices, and where
 * each run begins among them
 */
function keptInRuns(
  xy: ArrayLike<number>,
  runs: readonly (readonly number[])[],
  keep: Uint8Array,
): { kept: number[]; starts: number[] } {
  const kept: number[] = [];
  const starts: number[] = [];
  const seen = new Uint8Array(keep.length);
  const same = (i: number, j: number): boolean =>
    xy[2 * i] === xy[2 * j] && xy[2 * i + 1] === xy[2 * j + 1];
  for (const run of runs) {
    const first = kept.length;
    starts.push(first);
    for (const i of run) {
      if (!keep[i] || seen[i]) continue;
      seen[i] = 1;
      // The same as the position kept before it, or the last position of a ring, the first again
      const n = kept.length;
      if (n > 0 && same(i, kept[n - 1])) continue;
      if (n > first && same(i, kept[first])) continue;
      kept.push(i);
    }
  }
  starts.push(kept.length);
  return { kept, starts };
}

/**
 * The simplified outline of positions in runs whose box is given: at most
 * `MOST_OUTLINE_POSITIONS`, the westmost, eastmost, southmost and northmost kept. `all` (`allCount`
 * positions) is what a move that takes a pole near it moves in its place: the positions themselves
 */
function outlineOf(
  runs: Runs,
  box: readonly [number, number, number, number],
  all: Float64Array,
  allCount: number,
): Outline {
  const { xy, count, starts } = runs;
  const plane = planeOf(xy, count);
  const [minX, minY, maxX, maxY] = box;
  const size = sizeOfBox(minX, minY, maxX, maxY);
  const bottom = mercatorOf(minY);
  // The positions that can be extreme: the vertices of the hull (the four extremes among them)
  // and those within the bend of a long edge of it, in their runs
  const from: number[] = [];
  hullOfPoints(xy, count, from);
  const near = new Uint8Array(count);
  const round = new Float64Array(count);
  markNear(plane, count, from, size, TOLERANCE * size, near, round);
  const extremes = [from[0], from[0], from[0], from[0]];
  for (const i of from) {
    if (xy[2 * i] < xy[2 * extremes[0]]) extremes[0] = i;
    if (xy[2 * i + 1] < xy[2 * extremes[1] + 1]) extremes[1] = i;
    if (xy[2 * i] > xy[2 * extremes[2]]) extremes[2] = i;
    if (xy[2 * i + 1] > xy[2 * extremes[3] + 1]) extremes[3] = i;
  }
  const taken: number[][] = [];
  if (runs.ordered) {
    for (let r = 0; r + 1 < starts.length; r++) {
      const run: number[] = [];
      for (let i = starts[r]; i < starts[r + 1]; i++) if (near[i]) run.push(i);
      if (run.length > 0) taken.push(run);
    }
  } else {
    // Candidates of no order: in order round the hull, back to the first
    const run: number[] = [];
    for (let i = 0; i < count; i++) if (near[i]) run.push(i);
    run.sort((a, b) => round[a] - round[b]);
    if (run.length > 1) run.push(run[0]);
    taken.push(run);
  }
  const hull = new Float64Array(from.length * 2);
  from.forEach((i, k) => {
    hull[2 * k] = plane[2 * i];
    hull[2 * k + 1] = plane[2 * i + 1];
  });
  const keep = new Uint8Array(count);
  let tolerance = TOLERANCE * size;
  let longest = LONGEST * size;
  for (;;) {
    keep.fill(0);
    for (const i of extremes) keep[i] = 1;
    simplify(plane, taken, keep, tolerance, longest);
    let { kept, starts: runStarts } = keptInRuns(xy, taken, keep);
    if (kept.length > MOST_OUTLINE_POSITIONS) {
      // Many parts: those in one cell of a grid of the tolerance taken once, the extremes first
      const cells = new Set<number>();
      const across = Math.floor(size / tolerance) + 2;
      const cellOf = (i: number) =>
        Math.floor((plane[2 * i] - minX) / tolerance) * across +
        Math.floor((plane[2 * i + 1] - bottom) / tolerance);
      for (const i of extremes) cells.add(cellOf(i));
      const extreme = new Set(extremes);
      const once: number[] = [];
      const onceStarts: number[] = [];
      for (let r = 0; r + 1 < runStarts.length; r++) {
        onceStarts.push(once.length);
        for (let k = runStarts[r]; k < runStarts[r + 1]; k++) {
          const i = kept[k];
          if (!extreme.has(i)) {
            const cell = cellOf(i);
            if (cells.has(cell)) continue;
            cells.add(cell);
          }
          once.push(i);
        }
      }
      onceStarts.push(once.length);
      kept = once;
      runStarts = onceStarts;
    }
    if (kept.length <= MOST_OUTLINE_POSITIONS) {
      const points = pick(xy, kept);
      const outline: Outline = {
        simplified: true,
        points,
        count: kept.length,
        earth: earthCentredOf(points, kept.length),
        box: [minX, minY, maxX, maxY],
        all,
        allCount,
        hull,
        reach: size / (8 * BEND),
        once: {
          allEarth: null,
          built: null,
          starts: runStarts,
          // (a position kept in place of an extreme it is the same as)
          extremes: extremes
            .map((i) =>
              kept.findIndex((k) => xy[2 * k] === xy[2 * i] && xy[2 * k + 1] === xy[2 * i + 1]),
            )
            .filter((k) => k >= 0),
          tolerance,
          longest,
          again: new Map(),
        },
      };
      outline.once.built = outline;
      return outline;
    }
    tolerance *= 2;
    longest *= 2;
  }
}

/** The most outlines simplified again an outline keeps (`simplifiedAgain`) */
const AGAIN_KEPT = 64;

/**
 * An outline simplified again from the positions of the outline it was built as, to a multiple of
 * the tolerance and of the longest stretch that was simplified to (that outline for a multiple of
 * 1), its extremes kept: read once for an outline and a multiple (those of the last
 * `AGAIN_KEPT` multiples kept)
 */
function simplifiedAgain(outline: Outline, multiple: number): Outline {
  const simplified = outline.once;
  const built = simplified.built ?? outline;
  if (multiple <= 1) return built;
  const found = simplified.again.get(multiple);
  if (found) return found;
  const { points, count } = built;
  const plane = planeOf(points, count);
  const runs: number[][] = [];
  for (let r = 0; r + 1 < simplified.starts.length; r++) {
    const run: number[] = [];
    for (let k = simplified.starts[r]; k < simplified.starts[r + 1]; k++) run.push(k);
    if (run.length > 0) runs.push(run);
  }
  const keep = new Uint8Array(count);
  for (const k of simplified.extremes) keep[k] = 1;
  simplify(plane, runs, keep, simplified.tolerance * multiple, simplified.longest * multiple);
  const { kept } = keptInRuns(points, runs, keep);
  const fewer = pick(points, kept);
  const again: Outline = {
    ...built,
    points: fewer,
    count: kept.length,
    earth: earthCentredOf(fewer, kept.length),
  };
  // The search of a budget reads the same multiples at each move of a sketch, and others for another
  if (simplified.again.size >= AGAIN_KEPT) simplified.again.clear();
  simplified.again.set(multiple, again);
  return again;
}

/**
 * How near the tolerance the outlines of a sketch are simplified again to comes to the least that
 * fits (`withinPositions`): the most ratio of the tolerance taken to one tried that does not fit
 */
const TOLERANCE_STEP = 1.02;

/**
 * The frame shapes of a sketch with their outlines within a number of positions in all: past it,
 * every outline simplified again together to one tolerance in the Web Mercator plane (an outline
 * built to a coarser one keeps its own), the least that fits within `TOLERANCE_STEP`. One
 * tolerance is the same part of a pixel for every shape where the whole selection fills a screen,
 * so each frame and the box of all of them hold to a pixel there (many large shapes selected
 * together are small on it; a tolerance relative to each shape leaves a small, jagged one coarse).
 * The tolerances are tried by doubling, then by halving the ratio between the last that did not
 * fit and the first that did; an outline is simplified again once for each tolerance tried
 *
 * @internal
 */
export function withinPositions<T extends FrameShape | null>(
  shapes: readonly T[],
  most: number,
): T[] {
  let total = 0;
  let finest = Number.POSITIVE_INFINITY;
  let coarsest = 0;
  for (const shape of shapes) {
    if (!(shape && isOutline(shape))) continue;
    total += shape.count;
    finest = Math.min(finest, shape.once.tolerance);
    coarsest = Math.max(coarsest, shape.once.tolerance);
  }
  if (total <= most) return [...shapes];
  const at = (tolerance: number): { shapes: T[]; total: number } => {
    let count = 0;
    const out = shapes.map((shape) => {
      if (!(shape && isOutline(shape))) return shape;
      const again = simplifiedAgain(shape, tolerance / shape.once.tolerance);
      count += again.count;
      return again as T;
    });
    return { shapes: out, total: count };
  };
  let low = finest;
  let high = 2 * coarsest;
  let fits = at(high);
  for (let tries = 0; fits.total > most && tries < 32; tries++) {
    low = high;
    high *= 2;
    fits = at(high);
  }
  if (fits.total > most) return fits.shapes;
  while (high / low > TOLERANCE_STEP) {
    const middle = Math.sqrt(low * high);
    const tried = at(middle);
    if (tried.total <= most) {
      high = middle;
      fits = tried;
    } else low = middle;
  }
  return fits.shapes;
}
