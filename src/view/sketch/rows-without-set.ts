// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows of the sketches that move rows without a set of motion
 *
 * @internal
 */

import { MOTION_SETS } from '../renderers/row-motion.js';
import type { Sketches } from './sketches.js';

/**
 * The references of the rows each sketch that moves rows and holds no set of motion
 * (`motion-sets.ts`) names, one list a sketch (`Sketches.targetRows`: no ID is read, and the rows it
 * leaves out, or wrote, or that are deleted since, may be among them)
 *
 * @internal
 */
export function rowsWithoutSet(
  sketches: Pick<Sketches, 'list' | 'motionSets' | 'targetRows'>,
): readonly Int32Array[] {
  const out: Int32Array[] = [];
  for (const { id, edit } of sketches.list()) {
    if (edit.kind !== 'transform') continue;
    let held = false;
    for (let set = 1; set <= MOTION_SETS; set++) held ||= sketches.motionSets.holderOf(set) === id;
    const rows = held ? null : sketches.targetRows(id);
    if (rows) out.push(rows.refs);
  }
  return out;
}
