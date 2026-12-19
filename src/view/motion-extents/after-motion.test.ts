// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The values of the motions of the parts after the last scaling of the stacks that turn
 * (`after-motion.ts`)
 *
 * - The corners of a box given as offsets from a reference point and moved by the values of a set as
 *   the GPU moves them (`moveOffsetFloat32`, the JavaScript of the function of the bank) lie within
 *   a hundredth of a pixel at zoom 18 of the corners moved by the built-in computation in float64:
 *   for a rotation, for a move and a rotation one after the other, and for a rotation and a move
 * - The slot of set s is `s - 1`, and the sets written are told; none is for no operation, nor for a
 *   rotation by nothing, and the revision advances when the values change
 */

import { describe, expect, it } from 'vitest';
import type { TransformOperation } from '../../shared/types/model.js';
import { MOTION_SETS, moveOffsetFloat32 } from '../renderers/row-motion.js';
import { movedPositions } from '../sketch/drawn-inverse.js';
import { AfterMotionValues } from './after-motion.js';

/** The reference point, and a pixel at zoom 18 (degrees) */
const A: [number, number] = [139.7, 35.68];
const PIXEL = 360 / (512 * 2 ** 18);

/** The corners of a box about 300 pixels from the reference point (offsets from it) */
const CORNERS: ReadonlyArray<[number, number]> = [
  [200 * PIXEL, 100 * PIXEL],
  [300 * PIXEL, 100 * PIXEL],
  [300 * PIXEL, 180 * PIXEL],
  [200 * PIXEL, 180 * PIXEL],
];

const TURN: TransformOperation = {
  kind: 'rotate',
  center: [A[0] + 50 * PIXEL, A[1] - 20 * PIXEL],
  counterclockwiseDegrees: 30,
};
const MOVE: TransformOperation = {
  kind: 'translate',
  from: A,
  to: [A[0] + 80 * PIXEL, A[1] + 40 * PIXEL],
};

describe('the motions of the parts after the last scaling', () => {
  for (const [name, after] of [
    ['a rotation', [TURN]],
    ['a move, then a rotation', [MOVE, TURN]],
    ['a rotation, then a move', [TURN, MOVE]],
  ] as ReadonlyArray<readonly [string, TransformOperation[]]>) {
    it(`move the corners of a box as the built-in computation: ${name}`, () => {
      const values = new AfterMotionValues();
      const set = 3;
      expect(values.writeSet(set, after, A, A)).toBe(true);
      expect(values.turns).toBe(1 << set);
      for (const [dx, dy] of CORNERS) {
        let expected: Float64Array = Float64Array.of(A[0] + dx, A[1] + dy);
        for (const operation of after) expected = movedPositions(operation, expected, false);
        const [x, y] = moveOffsetFloat32(values, set - 1, [Math.fround(dx), Math.fround(dy)]);
        expect(Math.abs(x - ((expected[0] as number) - A[0])) / PIXEL).toBeLessThan(0.01);
        expect(Math.abs(y - ((expected[1] as number) - A[1])) / PIXEL).toBeLessThan(0.01);
      }
    });
  }

  it('hold no motion for no operation, nor for a rotation by nothing', () => {
    const values = new AfterMotionValues();
    expect(values.writeSet(1, [], A, A)).toBe(false);
    expect(values.writeSet(2, [{ ...TURN, counterclockwiseDegrees: 0 }], A, A)).toBe(false);
    expect([values.turns, values.revision]).toEqual([0, 0]);
    for (let set = 1; set <= MOTION_SETS; set++) values.writeSet(set, [TURN], A, A);
    expect(values.turns).toBe(0b1111_1110);
    const { revision } = values;
    values.writeSet(MOTION_SETS, [], A, A);
    expect(values.turns).toBe(0b0111_1110);
    expect(values.revision).toBeGreaterThan(revision);
  });
});
