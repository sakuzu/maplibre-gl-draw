// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The motions of the parts after the last scaling of the stacks that turn (`stackParts`)
 *
 * A stack of operations that turns is split after its last scaling: the extents of its rows are
 * those of their positions moved by the part before, a level box, and the part after, moves and
 * rotations alone, moves the corners and the center of that box, which then leans. A move and a
 * rotation move a row that keeps its shape as any other row, so a set has one slot here (the slot of
 * set s is `s - 1`), where the motions of the rows have two (`MotionUniformValues`). The positions
 * moved are offsets from the center the values are written for (the reference point of the
 * extents), and so are those they are moved to: no origin of a chunk is written.
 *
 * @internal
 */

import type { TransformOperation } from '../../shared/types/model.js';
import {
  MOTION_SETS,
  type MotionBankValues,
  motionFrameOf,
  type RowMotionBank,
  writeMotionOrigin,
  writeMotionSlot,
} from '../renderers/row-motion.js';

/**
 * The bank of the motions of the parts after in a shader (`rowMotionBankGlsl`): its uniforms are
 * `u_after_rows`, `u_after_offsets`, `u_after_from` and `u_after_to`
 *
 * @internal
 */
export const AFTER_MOTION_BANK: RowMotionBank = Object.freeze({
  uniforms: 'u_after',
  move: 'rowAfterMove',
  slots: MOTION_SETS,
  slotOf: (set: string) => `${set} - 1`,
});

/**
 * The values of the uniforms of the motions of the parts after
 *
 * @internal
 */
export class AfterMotionValues implements MotionBankValues {
  readonly rows = new Float32Array(MOTION_SETS * 12);
  readonly offsets = new Float32Array(MOTION_SETS * 4);
  readonly from = new Float32Array(MOTION_SETS * 4);
  readonly to = new Float32Array(MOTION_SETS * 4);
  /** The sets whose part after moves positions (bit s for set s) */
  turns = 0;
  /** Advances whenever the values change (what writes them to a program writes them again) */
  revision = 0;

  /**
   * Writes the part after of the stack of a set for the center the positions are offsets from (or
   * takes it away, for none or one that moves no position)
   *
   * @param set 1 to 7
   * @param after The operations after the last scaling, in order (moves and rotations)
   * @param fallback The point they are moved from when no position settles on the center
   *   (`motionFrameOf`)
   * @returns Whether the set has one
   */
  writeSet(
    set: number,
    after: readonly TransformOperation[],
    center: readonly [number, number],
    fallback: readonly [number, number],
  ): boolean {
    const last = after.at(-1);
    const frame = last ? motionFrameOf(last, false, center, fallback, after.slice(0, -1)) : null;
    const bit = 1 << set;
    if (!frame) {
      if ((this.turns & bit) !== 0) this.revision++;
      this.turns &= ~bit;
      return false;
    }
    writeMotionSlot(this, set - 1, frame);
    writeMotionOrigin(this, set - 1, frame, center);
    this.turns |= bit;
    this.revision++;
    return true;
  }
}
