// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The extreme positions of a feature: its westmost, eastmost, southmost and northmost positions,
 * what the frame of an area or a line is made from under operations that do not turn it (moves and
 * scalings alone)
 *
 * The box of the positions of a feature is that of its extreme positions. The built-in computation
 * moves each position on its own, so the box of its extreme positions moved is the box of positions
 * the write gives, but for a position that becomes extreme by the move only: under a move or a
 * scaling the shape leans or stretches little, and the position next to an extreme one stays inside
 * by nearly as much as it was. The corners of the box, which are no positions of a diamond, a
 * triangle or most real shapes, swing outward instead, and the box around them moved is wider than
 * the box written (by up to 15 pixels for a diamond of 3 degrees scaled at zoom 5).
 *
 * Where several positions are extreme along one side (the side of a rectangle), the two at the
 * ends of that side are taken, so that the rectangle is framed by its four corners, which lean
 * apart on the globe. A feature has 8 extreme positions at most, the same position once, whatever
 * the number of its positions: the work of a move is that of those, read once per feature (one
 * pass over its positions).
 *
 * @internal
 */

import type { RowGeometryAt } from '../../store/built-in/drawn-rows.js';
import type { TransformOperation } from '../../store/types.js';
import { movedFeatures } from './drawn-inverse.js';

/**
 * The extremes being found: for each side the value along it and the two positions at its ends
 * (west, east, south, north; each `[value, x0, y0, x1, y1]`)
 */
type Sides = Float64Array;

/** The floats of a side in `Sides` */
const SIDE = 5;

/** Starts the extremes of a first position */
function startSides(sides: Sides, x: number, y: number): void {
  for (let side = 0; side < 4; side++) {
    const at = side * SIDE;
    sides[at] = side < 2 ? x : y;
    sides[at + 1] = sides[at + 3] = x;
    sides[at + 2] = sides[at + 4] = y;
  }
}

/**
 * Takes a position into one side: `along` its value along the side, `across` along the other
 * axis, `lower` whether the side keeps the smallest value (west and south)
 */
function takeSide(
  sides: Sides,
  side: number,
  x: number,
  y: number,
  along: number,
  across: number,
  lower: boolean,
): void {
  const at = side * SIDE;
  const value = sides[at];
  if (lower ? along < value : along > value) {
    sides[at] = along;
    sides[at + 1] = sides[at + 3] = x;
    sides[at + 2] = sides[at + 4] = y;
    return;
  }
  if (along !== value) return;
  // On the side: the two ends of it, across it
  const crossAt = side < 2 ? 1 : 0;
  if (across < sides[at + 1 + crossAt]) {
    sides[at + 1] = x;
    sides[at + 2] = y;
  } else if (across > sides[at + 3 + crossAt]) {
    sides[at + 3] = x;
    sides[at + 4] = y;
  }
}

/** Takes a position into the four sides */
function take(sides: Sides, x: number, y: number): void {
  takeSide(sides, 0, x, y, x, y, true);
  takeSide(sides, 1, x, y, x, y, false);
  takeSide(sides, 2, x, y, y, x, true);
  takeSide(sides, 3, x, y, y, x, false);
}

/** Whether a value of the coordinates of a feature is one position (its first value a number) */
function isPosition(value: unknown): value is readonly number[] {
  return Array.isArray(value) && typeof value[0] === 'number';
}

/**
 * The extreme positions of a feature, from its coordinates as the document holds them: longitude
 * and latitude one after the other, each position once (null for coordinates of no position)
 *
 * @internal
 */
export function extremePositions(coordinates: unknown): Float64Array | null {
  const sides: Sides = new Float64Array(4 * SIDE);
  let count = 0;
  const visit = (value: unknown): void => {
    if (isPosition(value)) {
      const x = value[0];
      const y = value[1];
      if (count++ === 0) startSides(sides, x, y);
      else take(sides, x, y);
      return;
    }
    if (!Array.isArray(value)) return;
    for (let i = 0; i < value.length; i++) visit(value[i]);
  };
  visit(coordinates);
  return count === 0 ? null : positionsOfSides(sides);
}

/**
 * The extreme positions of the geometry of a row, from the positions of its row (null for a row
 * of no position): read from the rows, without a feature made
 *
 * @internal
 */
export function extremeRowPositions({ reader, at }: RowGeometryAt): Float64Array | null {
  const first = reader.vertexStart(at);
  const end = reader.depth === 0 ? first + 1 : reader.vertexStart(at + 1);
  return extremesOfRun(reader.coords, reader.stride, first, end);
}

/**
 * The extreme positions of positions one after the other, `stride` numbers each, from the
 * position `first` up to `end` (null for none): of the positions of a row, or of the extreme
 * positions of several features, the extreme positions of all of them
 *
 * @internal
 */
export function extremesOfRun(
  coords: ArrayLike<number>,
  stride: number,
  first: number,
  end: number,
): Float64Array | null {
  if (end <= first) return null;
  const sides: Sides = new Float64Array(4 * SIDE);
  startSides(sides, coords[first * stride], coords[first * stride + 1]);
  for (let v = first + 1; v < end; v++) take(sides, coords[v * stride], coords[v * stride + 1]);
  return positionsOfSides(sides);
}

/** The positions at the ends of the sides found, each once */
function positionsOfSides(sides: Sides): Float64Array {
  const out: number[] = [];
  for (let side = 0; side < 4; side++) {
    for (const end of [1, 3]) {
      const x = sides[side * SIDE + end];
      const y = sides[side * SIDE + end + 1];
      let known = false;
      for (let i = 0; i < out.length && !known; i += 2) known = out[i] === x && out[i + 1] === y;
      if (!known) out.push(x, y);
    }
  }
  return Float64Array.from(out);
}

/**
 * Positions moved by operations applied one after the other with the built-in computation, as the
 * positions of a feature that does not keep its shape (each position is moved on its own)
 *
 * @internal
 */
export function movedThroughAll(
  operations: readonly TransformOperation[],
  positions: Float64Array,
): Float64Array {
  let moved = positions;
  const starts = Int32Array.of(0, positions.length / 2);
  for (const operation of operations) moved = movedFeatures(operation, moved, starts, null);
  return moved;
}
