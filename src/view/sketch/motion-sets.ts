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
 *   still arrives has a set too; a third drag at the same time takes a free set of the extensions,
 *   and has none only when those are all held too
 * - Sets 3 to 7 go to the sketches of the extensions in the order they are added, those whose rows
 *   written at every move would take more than about 2 ms a move: those that name more features
 *   than `EXTENSION_ROWS`, or as many or fewer whose rows hold more positions than
 *   `EXTENSION_VERTICES` in all, as counted when they are added. A sketch of fewer is drawn by
 *   writing its rows. The features are counted without those it leaves out, and the positions are
 *   read only for a sketch within the number of features, so that counting stays as small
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
import { MOTION_SETS } from '../renderers/row-motion.js';
import { SketchShifts } from './sketch-shifts.js';

/** The first of the sets of the sketches of the drags of the select mode (1 and 2) */
const SELECT_FIRST = 1;
/** The first of the sets of the sketches of the extensions (3 to 7), after those of the select mode */
const EXTENSION_FIRST = 3;

/**
 * The most features a sketch of an extension is drawn by writing its rows with, whatever their
 * positions (more take a set). Measured in Node, writing the rows at a move takes about 11 µs a
 * row and 1.1 µs a position, with about 1 ms more a move; a browser takes about twice as long. 64
 * rows of few positions are about 1.4 ms a move there
 *
 * @internal
 */
export const EXTENSION_ROWS = 64;

/**
 * The most positions in all the rows of a sketch of an extension within `EXTENSION_ROWS` features
 * hold, for it to be drawn by writing its rows (more take a set): 512 positions are about 1.1 ms a
 * move in a browser, on top of the rows
 *
 * @internal
 */
export const EXTENSION_VERTICES = 512;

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
   * Gives a set to a sketch added: one of the select mode takes 1 or 2, or a free one of 3 to 7
   * when both are held; one of an extension takes 3 to 7 when it names more features than
   * `EXTENSION_ROWS`, or its rows hold more positions than `EXTENSION_VERTICES`
   *
   * @param count - The number of features it names (read only for a sketch of an extension)
   * @param positions - The number of positions of the rows of the features it names, counted up
   *   to past `most` at least (read only for a sketch of an extension within `EXTENSION_ROWS`;
   *   none for no positions counted)
   * @returns The set (0 for none)
   */
  take(id: string, count: () => number, positions?: (most: number) => number): number {
    const select = isSelectSketch(id);
    if (!select && !this.#heavy(count, positions)) return 0;
    const first = select ? SELECT_FIRST : EXTENSION_FIRST;
    for (let set = first; set <= MOTION_SETS; set++) {
      if (this.#holders[set] !== null || ((this.#kept >> set) & 1) !== 0) continue;
      this.#holders[set] = id;
      this.#held |= 1 << set;
      this.#generation++;
      return set;
    }
    return 0;
  }

  /** Whether the rows of a sketch of an extension would take more than about 2 ms a move written */
  #heavy(count: () => number, positions?: (most: number) => number): boolean {
    if (count() > EXTENSION_ROWS) return true;
    return positions !== undefined && positions(EXTENSION_VERTICES) > EXTENSION_VERTICES;
  }

  /**
   * Gives a free set of the extensions to a sketch that holds one already, for the rows it moves
   * over the moves of an earlier sketch (`stacked-moves.ts`)
   *
   * @returns The set (0 for none)
   */
  takeExtra(id: string): number {
    for (let set = EXTENSION_FIRST; set <= MOTION_SETS; set++) {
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
