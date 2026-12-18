// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The convex hull of the rows of a set of motion, for the box of a selection of many features
 * (`bulk-selection.ts`) under operations that do not turn (moves and scalings alone)
 *
 * The box of the rows of a set moved is the level box around the vertices of the hull of their
 * positions that can be extreme after the move, moved (`sketch/convex-hull.ts`). The hull is that
 * of the corners of the boxes of the rows, built when the rows are read for a sketch put (their
 * boxes are read there): the corners of the boxes are no positions of a diamond, a triangle or most
 * real shapes, so the rows at the vertices of that hull whose boxes are longer in one direction
 * than `1 / SMALL_PARTS` of the box of the set (their corners can lie more than a pixel off their
 * positions where the set fills a screen of that many pixels; a line along a parallel or a
 * meridian, of a box with no height or width, among them) have their positions read from their
 * rows, as the document holds them, and the vertices of the hull of their positions put in place of
 * their corners; the hull is made again until no such row is at its vertices. A row that keeps its
 * shape is moved otherwise, by `sizeFactor`, and is not taken; a row whose box is not that of its
 * positions (an image, a type that gives its box, a circle) gives the corners of its box.
 *
 * A row as large as a shape framed by its simplified outline (`sketch/simplified-outline.ts`,
 * `LARGE_SIZE`: a country, a continent) gives neither its corners nor its hull: its positions are
 * read, and its simplified outline frames it beside the rest, as that of a feature does, with its
 * own reach of a pole (a move that takes a pole near it moves all of its positions, and those of
 * no other large row far from it). When the box of the corners and the vertices of the hulls read
 * of the other rows is as large, they are framed as a large shape: the simplified outline of them
 * (`outlineOfSet`), moved whole at each move, with no lean read, in place of the hull (across a
 * set as wide as a continent the lean read at five places of its hull varies, and misses the
 * corner that becomes extreme); below, the hull.
 *
 * Most rows lie inside: the hull of the positions of a row holds the middle of its box (a convex
 * shape that touches the four sides of a box holds its middle), so the rows whose boxes lie within
 * the ring of the middles of a few rows of the set (those farthest in eight directions), and touch
 * none of its edges, are inside the hull and none of its vertices. They are left out, most by
 * comparing their boxes with a rectangle within that ring, without the plane of the hull computed
 * for them; so they are not among what the outline of a large set is simplified from, nor among
 * what a move that takes a pole near it moves (a row deep inside can become extreme then). The
 * hull is built in the Web Mercator plane, as that of a feature.
 *
 * The hull holds while the box of the set is the box it was read with and no row joined the set
 * (`hullHeld`); otherwise (rows told written since left or came) the corners of the box of the set
 * are moved, as before the hull was built.
 *
 * @internal
 */

import {
  type FrameShape,
  type Hull,
  hullOfPoints,
  isOutline,
  latitudeOf,
  mercatorOf,
  type Outline,
} from '../sketch/convex-hull.js';
import { isLargeBox, outlineOfSet } from '../sketch/simplified-outline.js';
import type { Extent, SetExtents } from './bulk-selection-held.js';

/** The parts of the box of a set a row is small within: its corners are taken for its positions */
const SMALL_PARTS = 2_048;
/** The most times the hull of a set is made again with the positions of the rows at its vertices */
const MOST_ROUNDS = 16;
/** The floats of a row taken: its reference, its box */
const ENTRY = 5;
/** The bits of a row taken: whether its box is that of its positions, whether it has an area */
const POSITIONS = 1;
const AREA = 2;
/** The eight directions the middles of the rows farthest in are found by */
const DIRECTIONS = [1, 0, 1, 1, 0, 1, -1, 1, -1, 0, -1, -1, 0, -1, 1, -1] as const;

/**
 * The hull of the rows of a set as they were read: it holds while the box of the set is that box
 * and the set has the slots it had (no row joined it)
 *
 * @internal
 */
export interface SetHull {
  readonly extent: Extent;
  readonly slots: number;
  /**
   * What the box of the rows is moved from: the hull of the corners of the small rows, or their
   * simplified outline when they are as large as a large shape (none when every row not inside is
   * large), and the simplified outline of each large row
   */
  readonly shapes: readonly FrameShape[];
}

/**
 * The hulls of all of the rows of a set that do not keep their shape and of those with an area
 *
 * @internal
 */
export interface SetHulls {
  readonly all: SetHull | null;
  readonly areas: SetHull | null;
}

/** The rows farthest in the eight directions: their values and their indices */
interface Farthest {
  readonly values: Float64Array;
  readonly rows: Int32Array;
}

/** Takes the middle of a row into the rows farthest */
function farther(far: Farthest, at: number, x: number, y: number): void {
  const { values, rows } = far;
  for (let d = 0; d < 8; d++) {
    const value = DIRECTIONS[2 * d] * x + DIRECTIONS[2 * d + 1] * y;
    if (value > values[d]) {
      values[d] = value;
      rows[d] = at;
    }
  }
}

/** No row farthest yet */
function newFarthest(): Farthest {
  return {
    values: new Float64Array(8).fill(Number.NEGATIVE_INFINITY),
    rows: new Int32Array(8).fill(-1),
  };
}

/**
 * The rows of a set that do not keep their shape, taken as they are read, of which the hull is built
 *
 * @internal
 */
export class HullRows {
  #rows = new Float64Array(ENTRY * 64);
  #kinds = new Uint8Array(64);
  #count = 0;
  readonly #all = newFarthest();
  readonly #areas = newFarthest();

  /** Takes a row: its reference, its box, whether its box is that of its positions, its area */
  add(
    ref: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    positions: boolean,
    area: boolean,
  ): void {
    const at = this.#count++;
    if (at === this.#kinds.length) {
      const rows = new Float64Array(this.#rows.length * 2);
      rows.set(this.#rows);
      this.#rows = rows;
      const kinds = new Uint8Array(this.#kinds.length * 2);
      kinds.set(this.#kinds);
      this.#kinds = kinds;
    }
    const rows = this.#rows;
    const e = at * ENTRY;
    rows[e] = ref;
    rows[e + 1] = x0;
    rows[e + 2] = y0;
    rows[e + 3] = x1;
    rows[e + 4] = y1;
    this.#kinds[at] = (positions ? POSITIONS : 0) | (area ? AREA : 0);
    const x = (x0 + x1) / 2;
    const y = (y0 + y1) / 2;
    farther(this.#all, at, x, y);
    if (area) farther(this.#areas, at, x, y);
  }

  /**
   * The hulls of the rows taken, of all of them and of those with an area
   *
   * @param shapeOf - The hull of the positions of a row where the document holds it, or their
   *   simplified outline for a large row (`shapeOfRow`), by its reference (null for none), read once
   *   for a row
   * @param extents - The boxes of the rows of the set that do not keep their shape, as read
   * @param slots - The slots of the set, as read
   */
  hulls(shapeOf: (ref: number) => FrameShape | null, extents: SetExtents, slots: number): SetHulls {
    const build = (areas: boolean, extent: Extent): SetHull | null => {
      if (!Number.isFinite(extent.minX)) return null;
      const shapes = this.#shapesOf(areas, extent, shapeOf);
      return shapes ? { extent: { ...extent }, slots, shapes } : null;
    };
    return { all: build(false, extents.all), areas: build(true, extents.areas) };
  }

  /**
   * What the box of the rows taken (those with an area for `areas`) is moved from: the hull of the
   * small rows, or their simplified outline, and the outlines of the large rows
   */
  #shapesOf(
    areas: boolean,
    extent: Extent,
    shapeOfRow: (ref: number) => FrameShape | null,
  ): FrameShape[] | null {
    const rows = this.#rows;
    const kinds = this.#kinds;
    const inner = innerOf(rows, areas ? this.#areas : this.#all);
    const tall = mercatorOf(extent.maxY) - mercatorOf(extent.minY);
    const small = Math.max(extent.maxX - extent.minX, tall) / SMALL_PARTS;
    const outlines: Outline[] = [];
    /**
     * Puts the positions of a row read in place of its corners: the vertices of its hull, or its
     * simplified outline beside them for a large row (its corners for no position)
     */
    const readInto = (at: number, xy: number[], rowsAt: number[]): void => {
      const own = shapeOfRow(rows[at * ENTRY]);
      if (own && isOutline(own)) {
        outlines.push(own);
        return;
      }
      const e = at * ENTRY;
      const corners = own?.points ?? [
        rows[e + 1],
        rows[e + 2],
        rows[e + 3],
        rows[e + 4],
        rows[e + 3],
        rows[e + 2],
        rows[e + 1],
        rows[e + 4],
      ];
      for (const value of corners) xy.push(value);
      for (let k = 0; k < corners.length / 2; k++) rowsAt.push(-1);
    };
    // The corners of the rows not inside, with the row each is of and whether its positions are
    // read; the positions of the large rows
    const xy: number[] = [];
    const rowsAt: number[] = [];
    for (let at = 0; at < this.#count; at++) {
      if (areas && !(kinds[at] & AREA)) continue;
      const e = at * ENTRY;
      const [x0, y0, x1, y1] = [rows[e + 1], rows[e + 2], rows[e + 3], rows[e + 4]];
      if (inner?.holds(x0, y0, x1, y1)) continue;
      if (kinds[at] & POSITIONS && isLargeBox(x0, y0, x1, y1)) {
        readInto(at, xy, rowsAt);
        continue;
      }
      xy.push(x0, y0);
      rowsAt.push(at);
      if (x0 === x1 && y0 === y1) continue;
      xy.push(x1, y1);
      rowsAt.push(at);
      if (x0 === x1 || y0 === y1) continue;
      xy.push(x1, y0, x0, y1);
      rowsAt.push(at, at);
    }
    /**
     * Whether the positions of a row at a vertex are read in place of its corners: its box long in
     * one direction at least (a line along a parallel, whose middle a long move north bends out,
     * has a box of no height)
     */
    const large = (at: number): boolean => {
      if (!(kinds[at] & POSITIONS)) return false;
      const e = at * ENTRY;
      const [x0, y0, x1, y1] = [rows[e + 1], rows[e + 2], rows[e + 3], rows[e + 4]];
      return Math.max(x1 - x0, mercatorOf(y1) - mercatorOf(y0)) > small;
    };
    /**
     * The hull of the corners, or their simplified outline when they are as large as a large shape,
     * and the outlines of the large rows
     */
    const shapesWith = (hull: Hull | null, corners: readonly number[]): FrameShape[] | null => {
      const small = outlineOfSet(corners) ?? hull;
      const shapes: FrameShape[] = small ? [small, ...outlines] : [...outlines];
      return shapes.length > 0 ? shapes : null;
    };
    let points = xy;
    let from = rowsAt;
    for (let round = 0; round < MOST_ROUNDS; round++) {
      const vertices: number[] = [];
      const hull = hullOfPoints(points, points.length / 2, vertices);
      if (!hull) return shapesWith(null, points);
      // The large rows at its vertices: their positions in place of their corners
      const read = new Set<number>();
      for (const k of vertices) if (from[k] >= 0 && large(from[k])) read.add(from[k]);
      if (read.size === 0 || round === MOST_ROUNDS - 1) return shapesWith(hull, points);
      const nextPoints: number[] = [];
      const nextFrom: number[] = [];
      for (let k = 0; k < from.length; k++) {
        if (read.has(from[k])) continue;
        nextPoints.push(points[2 * k], points[2 * k + 1]);
        nextFrom.push(from[k]);
      }
      for (const at of read) readInto(at, nextPoints, nextFrom);
      points = nextPoints;
      from = nextFrom;
    }
    return null;
  }
}

/**
 * What tells a box inside the hull of the middles of the rows farthest in the eight directions,
 * in the Web Mercator plane: a rectangle within it, compared in degrees, then its edges (null when
 * those middles have no area)
 */
function innerOf(
  rows: Float64Array,
  far: Farthest,
): { holds(x0: number, y0: number, x1: number, y1: number): boolean } | null {
  // The middles of their boxes in the plane: within the hull of the positions of each
  const ring: number[] = [];
  for (let d = 0; d < 8; d++) {
    const at = far.rows[d];
    if (at < 0) return null;
    const e = at * ENTRY;
    const x = (rows[e + 1] + rows[e + 3]) / 2;
    const y = (mercatorOf(rows[e + 2]) + mercatorOf(rows[e + 4])) / 2;
    const n = ring.length;
    if (n >= 2 && ring[n - 2] === x && ring[n - 1] === y) continue;
    ring.push(x, y);
  }
  if (ring.length >= 4 && ring[0] === ring[ring.length - 2] && ring[1] === ring[ring.length - 1]) {
    ring.length -= 2;
  }
  const count = ring.length / 2;
  if (count < 3) return null;
  // Twice the area, counterclockwise (the directions turn so): none for a line or a point
  let area = 0;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    area += ring[2 * i] * ring[2 * j + 1] - ring[2 * j] * ring[2 * i + 1];
  }
  if (!(area > 0)) return null;
  /** How far inside the edge from `i` a point is (at least 0 inside) */
  const inside = (i: number, x: number, y: number): number => {
    const j = (i + 1) % count;
    return (
      (ring[2 * j] - ring[2 * i]) * (y - ring[2 * i + 1]) -
      (ring[2 * j + 1] - ring[2 * i + 1]) * (x - ring[2 * i])
    );
  };
  // A rectangle within it: its box shrunk about the middle of its corners until its corners are in
  let cx = 0;
  let cy = 0;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    cx += ring[2 * i] / count;
    cy += ring[2 * i + 1] / count;
    minX = Math.min(minX, ring[2 * i]);
    minY = Math.min(minY, ring[2 * i + 1]);
    maxX = Math.max(maxX, ring[2 * i]);
    maxY = Math.max(maxY, ring[2 * i + 1]);
  }
  // (none when the middle is out of an edge, as of a ring the plane bent out of convex)
  let shrink = 1;
  for (const [qx, qy] of [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ]) {
    for (let i = 0; i < count; i++) {
      const start = inside(i, cx, cy);
      if (start < 0) shrink = Number.NaN;
      const toward = inside(i, qx, qy) - start;
      if (toward < 0) shrink = Math.min(shrink, start / -toward);
    }
  }
  const within = shrink > 0;
  shrink *= 1 - 1e-9;
  const west = cx + shrink * (minX - cx);
  const east = cx + shrink * (maxX - cx);
  const south = latitudeOf(cy + shrink * (minY - cy));
  const north = latitudeOf(cy + shrink * (maxY - cy));
  return {
    holds(x0, y0, x1, y1) {
      if (within && x0 >= west && x1 <= east && y0 >= south && y1 <= north) return true;
      // Near the edges: the box in the plane, its corner farthest out of each edge
      const low = mercatorOf(y0);
      const high = mercatorOf(y1);
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        const dx = ring[2 * j] - ring[2 * i];
        const dy = ring[2 * j + 1] - ring[2 * i + 1];
        // Outward is where `dx * y - dy * x` falls: the corner of the least
        const x = dy > 0 ? x1 : x0;
        const y = dx > 0 ? low : high;
        if (!(inside(i, x, y) > 0)) return false;
      }
      return true;
    },
  };
}

/**
 * The hull of the rows of a set, when the box of the set is still the box it was read with and no
 * row joined it (null otherwise: rows told written since left or came)
 *
 * @internal
 */
export function hullHeld(
  read: SetHull | null | undefined,
  extent: Extent,
  slots: number,
): readonly FrameShape[] | null {
  if (!read || read.slots !== slots) return null;
  const was = read.extent;
  if (
    was.minX !== extent.minX ||
    was.minY !== extent.minY ||
    was.maxX !== extent.maxX ||
    was.maxY !== extent.maxY
  ) {
    return null;
  }
  return read.shapes;
}
