// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The extreme positions of the rows of a set of motion along the sides of their box, for the box
 * of a selection of many features (`bulk-selection.ts`) under operations that do not turn (moves
 * and scalings alone)
 *
 * The box of the rows of a set moved is the level box around the extreme positions of those rows
 * moved (`extreme-positions.ts`: the westmost, eastmost, southmost and northmost of their
 * positions, the two ends of a side where several are extreme, eight at most): the corners of the
 * box of the set are no positions of a diamond, a triangle or most real shapes, and swing outward
 * when moved, so that the box around them is wider than the box written. The extreme positions
 * are those of the rows whose box touches a side of the box of the set: while the rows are read
 * (when a sketch of a set is put), the rows along each side are followed, the rows of a side found
 * farther out taking the place of those before, and the positions of those rows alone are read
 * then, from their rows, each row once (`SideRows.extremes`). A move reads the eight positions,
 * whatever the rows. A row that keeps its shape is moved otherwise, by `sizeFactor`, and is not
 * followed; a row whose box is not that of its positions (an image, a type that gives its box)
 * gives the corners of its box.
 *
 * @internal
 */

import { extremesOfRun } from '../sketch/extreme-positions.js';
import type { Extent } from './bulk-selection-held.js';

/**
 * The most rows followed along one side: past it (a side shared by very many rows), the corners of
 * the box of the set are moved, as before the rows were followed
 */
const MOST_ROWS_A_SIDE = 4_096;

/** The floats of a row followed: its reference, its box, whether its box is that of its positions */
const ENTRY = 6;

/**
 * The extreme positions of the rows along the sides of the box of the rows of a set, with that box
 * as they were read: they hold while the box of the set is that box
 *
 * @internal
 */
export interface SideExtremes {
  readonly extent: Extent;
  /** Longitudes and latitudes, one pair after the other */
  readonly points: Float64Array;
}

/**
 * The rows along the sides of the box of some rows (west, south, east, north), as the rows are read
 *
 * @internal
 */
export class SideRows {
  /** The box of the rows read */
  readonly #extent: Extent = {
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  };
  /** The rows along each side, `ENTRY` floats each */
  readonly #sides: number[][] = [[], [], [], []];
  /** Whether each side has more rows than are followed */
  readonly #over = [false, false, false, false];

  /**
   * Reads a row: its reference, its box, and whether its box is that of its positions (else its
   * corners are taken)
   */
  add(ref: number, x0: number, y0: number, x1: number, y1: number, positions: boolean): void {
    const extent = this.#extent;
    // Nothing to follow for a row inside the box read so far (most rows)
    if (x0 > extent.minX && y0 > extent.minY && x1 < extent.maxX && y1 < extent.maxY) return;
    this.#side(0, x0, extent.minX, true, ref, x0, y0, x1, y1, positions);
    this.#side(1, y0, extent.minY, true, ref, x0, y0, x1, y1, positions);
    this.#side(2, x1, extent.maxX, false, ref, x0, y0, x1, y1, positions);
    this.#side(3, y1, extent.maxY, false, ref, x0, y0, x1, y1, positions);
    if (x0 < extent.minX) extent.minX = x0;
    if (y0 < extent.minY) extent.minY = y0;
    if (x1 > extent.maxX) extent.maxX = x1;
    if (y1 > extent.maxY) extent.maxY = y1;
  }

  /**
   * Follows a row along one side: `value` its value along the side, `now` that of the side,
   * `lower` whether the side keeps the smallest value (west and south)
   */
  #side(
    side: number,
    value: number,
    now: number,
    lower: boolean,
    ref: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    positions: boolean,
  ): void {
    const rows = this.#sides[side];
    if (lower ? value < now : value > now) {
      rows.length = 0;
      this.#over[side] = false;
    } else if (value !== now) return;
    if (rows.length >= MOST_ROWS_A_SIDE * ENTRY) {
      this.#over[side] = true;
      return;
    }
    rows.push(ref, x0, y0, x1, y1, positions ? 1 : 0);
  }

  /**
   * The extreme positions of the rows along the sides (null for none read, or a side of more rows
   * than are followed)
   *
   * @param extremesOf - The extreme positions of a row where the document holds it (null for
   *   none)
   * @param known - The extreme positions read already, by the reference of the row (a row along
   *   the sides of two boxes is read once)
   */
  extremes(
    extremesOf: (ref: number) => Float64Array | null,
    known: Map<number, Float64Array>,
  ): SideExtremes | null {
    if (this.#over.includes(true) || !Number.isFinite(this.#extent.minX)) return null;
    const points: number[] = [];
    const taken = new Set<number>();
    for (const rows of this.#sides) {
      for (let at = 0; at < rows.length; at += ENTRY) {
        const ref = rows[at];
        if (taken.has(ref)) continue;
        taken.add(ref);
        let extremes = known.get(ref);
        if (!extremes) {
          extremes = extremesOfRow(rows, at, extremesOf);
          known.set(ref, extremes);
        }
        for (const value of extremes) points.push(value);
      }
    }
    // The extreme positions of all of them: eight at most, whatever the rows along the sides
    const extremes = extremesOfRun(points, 2, 0, points.length / 2);
    return extremes ? { extent: { ...this.#extent }, points: extremes } : null;
  }
}

/**
 * The extreme positions of a row followed: those of its positions for a row whose box is that of
 * its positions and has an area; else the corners of its box (those of a point, a line along a
 * meridian or a parallel, are its positions)
 */
function extremesOfRow(
  rows: readonly number[],
  at: number,
  extremesOf: (ref: number) => Float64Array | null,
): Float64Array {
  const [x0, y0, x1, y1] = [rows[at + 1], rows[at + 2], rows[at + 3], rows[at + 4]];
  const positions = rows[at + 5] === 1;
  if (positions && x0 !== x1 && y0 !== y1) {
    const extremes = extremesOf(rows[at]);
    if (extremes) return extremes;
  }
  if (x0 === x1 || y0 === y1) return Float64Array.of(x0, y0, x1, y1);
  return Float64Array.of(x0, y0, x1, y0, x1, y1, x0, y1);
}

/**
 * The extreme positions of the rows along the sides of the box of a set, when that box is still
 * the box they were read with (null otherwise: rows followed since left or came)
 *
 * @internal
 */
export function sidesHeld(
  sides: SideExtremes | null | undefined,
  extent: Extent,
): Float64Array | null {
  if (!sides) return null;
  const read = sides.extent;
  if (
    read.minX !== extent.minX ||
    read.minY !== extent.minY ||
    read.maxX !== extent.maxX ||
    read.maxY !== extent.maxY
  ) {
    return null;
  }
  return sides.points;
}
