// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `isSameRowGeometry` and `copyRowPositions`: the rows of two columns compared and copied, whatever
 * the numbers of values their columns hold the positions with
 */

import { describe, expect, it } from 'vitest';
import type { PositionAxes } from '../../api/model.js';
import { copyRowPositions, isSameRowGeometry } from './row-geometries.js';
import type { GeometryColumn } from './types.js';

const NONE = Number.NaN;

/** A column of lines, each given by its positions and its axes, or null for a row without one */
function lines(
  valuesPerPosition: number,
  rows: readonly ({ at: number[][]; axes?: PositionAxes } | null)[],
): GeometryColumn {
  const partStarts = [0];
  const positionStarts = [0];
  const coordinates: number[] = [];
  for (const row of rows) {
    if (row) {
      for (const position of row.at) {
        for (let k = 0; k < valuesPerPosition; k++) coordinates.push(position[k] ?? NONE);
      }
      positionStarts.push(coordinates.length / valuesPerPosition);
    }
    partStarts.push(positionStarts.length - 1);
  }
  return {
    types: Uint8Array.from(rows, (row) => (row ? 1 : 255)),
    axes: rows.map((row) => row?.axes),
    coordinates: Float64Array.from(coordinates),
    valuesPerPosition,
    partStarts: Int32Array.from(partStarts),
    ringStarts: Int32Array.from(positionStarts, (_, i) => i),
    positionStarts: Int32Array.from(positionStarts),
  };
}

const FLAT = [
  [0, 0],
  [1, 1],
];
const HIGH = [
  [0, 0, 5],
  [1, 1, NONE],
];

describe('isSameRowGeometry', () => {
  it('is true for the same row read beside others, with other numbers of values', () => {
    const alone = lines(2, [{ at: FLAT }]);
    const beside = lines(4, [null, { at: HIGH, axes: { z: 'h' } }, { at: FLAT }]);
    expect(isSameRowGeometry(alone, 0, beside, 2)).toBe(true);
    expect(isSameRowGeometry(beside, 2, alone, 0)).toBe(true);
    const high = lines(3, [{ at: HIGH, axes: { z: 'h' } }]);
    expect(isSameRowGeometry(high, 0, beside, 1)).toBe(true);
    expect(isSameRowGeometry(beside, 0, lines(2, [null]), 0)).toBe(true);
  });

  it('is false for another value, other axes, their names included, and another shape', () => {
    const high = lines(3, [{ at: HIGH, axes: { z: 'h' } }]);
    for (const [at, axes] of [
      [FLAT, undefined],
      [HIGH, { z: 'other' }],
      [[HIGH[0], [1, 1, 0]], { z: 'h' }],
      [[HIGH[0], [1, 2, NONE]], { z: 'h' }],
      [[...HIGH, [2, 2, 2]], { z: 'h' }],
    ] as [number[][], PositionAxes | undefined][]) {
      const other = lines(4, [{ at, ...(axes && { axes }) }]);
      expect(isSameRowGeometry(high, 0, other, 0)).toBe(false);
    }
    expect(isSameRowGeometry(high, 0, lines(2, [null]), 0)).toBe(false);
    const points: GeometryColumn = { ...high, types: Uint8Array.of(3) };
    expect(isSameRowGeometry(high, 0, points, 0)).toBe(false);
  });
});

describe('copyRowPositions', () => {
  it('copies the positions with the number of values asked for, NaN for those the column has not', () => {
    const column = lines(3, [{ at: FLAT }, { at: HIGH, axes: { z: 'h' } }]);
    const four = new Float64Array(9).fill(-1);
    expect(copyRowPositions(column, 1, 4, four, 1)).toBe(2);
    expect([...four]).toEqual([-1, 0, 0, 5, NONE, 1, 1, NONE, NONE]);
    const two = new Float64Array(4);
    expect(copyRowPositions(column, 1, 2, two, 0)).toBe(2);
    expect([...two]).toEqual([0, 0, 1, 1]);
    expect(copyRowPositions(lines(2, [null]), 0, 4, two, 4)).toBe(0);
  });

  it('refuses a target without room, writing nothing', () => {
    const column = lines(3, [{ at: HIGH, axes: { z: 'h' } }]);
    const target = new Float64Array(6);
    for (const at of [-1, 1]) {
      expect(() => copyRowPositions(column, 0, 3, target, at)).toThrow(
        expect.objectContaining({ code: 'invalidInput' }),
      );
    }
    expect([...target]).toEqual([0, 0, 0, 0, 0, 0]);
  });
});
