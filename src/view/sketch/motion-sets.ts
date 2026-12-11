// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The sets of motion of the sketches that move features: which sketch holds each of the seven
 * sets the state of a row can name (`renderers/row-state.ts`, bits 1 to 3)
 *
 * The rows of a sketch that holds a set are drawn where the document holds them and moved by the
 * shader with the operation of the sketch (`renderers/row-motion.ts`), so that a change of its
 * operation alone touches no row. The sketches (`sketches.ts`) take a set when a sketch is added and
 * give it back when it is removed:
 *
 * - Sets 1 and 2 are kept for the sketches of the drags of the select mode (their IDs start with
 *   `maplibre-gl-draw:`), used in turn, so that a drag started while the write of the one before
 *   still arrives has a set too; a third drag at the same time has none
 * - Sets 3 to 7 go to the sketches of the extensions in the order they are added, those that name
 *   more features than the layer keeps made (`FEATURES_KEPT`), as counted when they are added: a
 *   sketch of fewer is drawn by writing its rows, whose work stays within that many rows
 * - Whether a sketch holds a set is decided once, when it is added, and kept while it is shown:
 *   another target or another kind of operation takes nor gives back any set, and a sketch without
 *   one takes none when one is given back. Removed and added again, it is decided again
 * - A set given back that the drawing still draws rows with (rows written that wait for their
 *   chunks, `TableWrittenRows`) is kept from the sketches added until it no longer does (`keep`)
 *
 * What the sketches change of where they move rows is told apart (`shifts`), for what reads many
 * rows once and keeps what it read while the same sketches hold the same sets.
 *
 * The generation advances whenever the rows that name a set may change (a set taken or given back,
 * another target of a sketch that holds one, a row of it written), so that what was made of the
 * sets of the rows can tell it is older.
 *
 * @internal
 */

import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { FEATURES_KEPT } from '../../store/document-access.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import { SketchShifts } from './sketch-shifts.js';

/** The sets of the sketches of the drags of the select mode */
const SELECT_FIRST = 1;
const SELECT_LAST = 2;
/** The sets of the sketches of the extensions */
const EXTENSION_FIRST = 3;

/**
 * Whether a sketch is one of a drag of the select mode (an extension cannot give such an ID)
 *
 * @internal
 */
export function isSelectSketch(id: string): boolean {
  return id.startsWith(DRAW_PROPERTY_PREFIX);
}

/**
 * The holders of the sets of motion
 *
 * @internal
 */
export class MotionSets {
  /** What the sketches changed of where they move rows (`SketchShifts`) */
  readonly shifts = new SketchShifts();
  /** The ID of the sketch that holds each set, by its number (null for none; index 0 unused) */
  readonly #holders: Array<string | null> = new Array(MOTION_SETS + 1).fill(null);
  #generation = 0;
  /** The bits of the sets held (bit s for set s) */
  #held = 0;
  /** The bits of the sets the drawing keeps (bit s for set s) */
  #kept = 0;

  /** Advances whenever the rows that name a set may change */
  get generation(): number {
    return this.#generation;
  }

  /** Whether a sketch holds a set */
  get any(): boolean {
    return this.#held !== 0;
  }

  /** The bits of the sets held (bit s for set s) */
  get held(): number {
    return this.#held;
  }

  /** The ID of the sketch that holds a set (null for none) */
  holderOf(set: number): string | null {
    return this.#holders[set] ?? null;
  }

  /**
   * Gives a set to a sketch added: one of the select mode takes 1 or 2, one of an extension 3 to 7
   * when it names more features than `FEATURES_KEPT`
   *
   * @param count - The number of features it names (read only for a sketch of an extension)
   * @returns The set (0 for none)
   */
  take(id: string, count: () => number): number {
    const select = isSelectSketch(id);
    if (!select && count() <= FEATURES_KEPT) return 0;
    const first = select ? SELECT_FIRST : EXTENSION_FIRST;
    const last = select ? SELECT_LAST : MOTION_SETS;
    for (let set = first; set <= last; set++) {
      if (this.#holders[set] !== null || ((this.#kept >> set) & 1) !== 0) continue;
      this.#holders[set] = id;
      this.#held |= 1 << set;
      this.#generation++;
      return set;
    }
    return 0;
  }

  /** Gives a set back (nothing for 0) */
  release(set: number): void {
    if (set === 0) return;
    this.#holders[set] = null;
    this.#held &= ~(1 << set);
    this.#generation++;
  }

  /** The sets the drawing keeps (bit s for set s; `keep`) */
  get kept(): number {
    return this.#kept;
  }

  /**
   * The sets the drawing still draws rows with (bit s for set s): none of them is given to a sketch
   * added until it is no longer kept
   */
  keep(mask: number): void {
    this.#kept = mask;
  }

  /** The rows that name a set may have changed */
  changed(): void {
    this.#generation++;
  }
}
