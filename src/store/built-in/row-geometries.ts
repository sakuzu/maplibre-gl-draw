// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The geometry of one row of a `GeometryColumn`, compared with that of another row and copied:
 * the one place that knows that two columns can hold the positions of the same row with other
 * numbers of values
 *
 * The number of values of a column (`valuesPerPosition`) is that of the rows read together: the
 * positions of a line without a height are read with two values alone, and with three beside a
 * row that has a height, the third NaN. What compares or copies rows of two columns reads each
 * with its own number of values, and takes a value one of them does not hold for NaN.
 */

import { DrawError } from '../../shared/errors.js';
import { isSameAxes, isSamePosition } from '../../shared/utils/position-axes.js';
import type { GeometryColumn } from './types.js';

/**
 * A column of geometries as the code here makes it: a `GeometryColumn` whose axes are written,
 * undefined for none (`axesField`), so that a column made without them does not pass the type
 * check
 *
 * @internal
 */
export type RowGeometries = Omit<GeometryColumn, 'axes'> & {
  readonly axes: GeometryColumn['axes'] | undefined;
};

/**
 * Where the positions of a row start in a column, and where they end, in positions
 *
 * @internal
 */
export function firstPositionOf(geometry: GeometryColumn, row: number): number {
  return geometry.positionStarts[geometry.ringStarts[geometry.partStarts[row]]];
}

/**
 * Whether the geometries of two rows are the same: their types, their axes ({@link PositionAxes}),
 * their parts and rings, and every value of their positions, two values that are not there (NaN)
 * being the same. The columns can hold their positions with other numbers of values: compare rows
 * with this, not their numbers.
 *
 * @param a - The column of the first row
 * @param rowA - The place of the first row in `a`
 * @param b - The column of the second row (the same one, or another)
 * @param rowB - The place of the second row in `b`
 */
export function isSameRowGeometry(
  a: GeometryColumn,
  rowA: number,
  b: GeometryColumn,
  rowB: number,
): boolean {
  if (a.types[rowA] !== b.types[rowB]) return false;
  if (!isSameAxes(a.axes?.[rowA], b.axes?.[rowB])) return false;
  const partA = a.partStarts[rowA];
  const partB = b.partStarts[rowB];
  const parts = a.partStarts[rowA + 1] - partA;
  if (b.partStarts[rowB + 1] - partB !== parts) return false;
  const ringA = a.ringStarts[partA];
  const ringB = b.ringStarts[partB];
  for (let p = 1; p <= parts; p++) {
    if (a.ringStarts[partA + p] - ringA !== b.ringStarts[partB + p] - ringB) return false;
  }
  const rings = a.ringStarts[partA + parts] - ringA;
  const firstA = a.positionStarts[ringA];
  const firstB = b.positionStarts[ringB];
  for (let r = 1; r <= rings; r++) {
    if (a.positionStarts[ringA + r] - firstA !== b.positionStarts[ringB + r] - firstB) return false;
  }
  const n = a.valuesPerPosition;
  const m = b.valuesPerPosition;
  const positions = a.positionStarts[ringA + rings] - firstA;
  for (let i = 0; i < positions; i++) {
    if (!isSamePosition(a.coordinates, (firstA + i) * n, n, b.coordinates, (firstB + i) * m, m)) {
      return false;
    }
  }
  return true;
}

/**
 * Copies the positions of a row with a number of values each, whatever the number its column
 * holds them with: a value the column does not hold is NaN, and one past the number asked for is
 * left out. To copy rows into a column of another number of values, copy them with this.
 *
 * @param geometry - The column of the row
 * @param row - The place of the row in the column
 * @param valuesPerPosition - The number of values to copy of each position: 2, 3 or 4
 * @param target - Where the values are written
 * @param at - The index in `target` of the first value written
 * @returns The number of positions copied
 * @throws `DrawError` with the code `invalidInput` when `target` has no room for them
 */
export function copyRowPositions(
  geometry: GeometryColumn,
  row: number,
  valuesPerPosition: number,
  target: Float64Array,
  at: number,
): number {
  const { coordinates, valuesPerPosition: n } = geometry;
  const from = firstPositionOf(geometry, row);
  const count = firstPositionOf(geometry, row + 1) - from;
  if (at < 0 || at + count * valuesPerPosition > target.length) {
    throw new DrawError('invalidInput', 'copyRowPositions: the target has no room for the row');
  }
  const copied = Math.min(n, valuesPerPosition);
  for (let i = 0; i < count; i++) {
    const source = (from + i) * n;
    const into = at + i * valuesPerPosition;
    for (let k = 0; k < copied; k++) target[into + k] = coordinates[source + k];
    for (let k = copied; k < valuesPerPosition; k++) target[into + k] = Number.NaN;
  }
  return count;
}
