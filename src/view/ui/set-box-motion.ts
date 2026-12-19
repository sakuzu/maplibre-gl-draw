// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the rows of a set framed in a color (`draw.highlights`) that move with a set of
 * motion
 *
 * While a sketch holds a set of motion, the rows of a set framed in a color that the sketch moves
 * are read as the document holds them (`PlacedRows`), and kept apart from the other rows: a box
 * for the rows of each set of motion, with the rows that set its sides. The box the rows are drawn
 * in while they move comes from the GPU (`layer/read-aggregates.ts`); these boxes are the one they
 * had before, which stands until it comes, and what stands in for it when too many of them are
 * drawn from their features (`SetSides`). A change of an operation alone reads no row.
 *
 * @internal
 */

import { MOTION_SETS } from '../renderers/row-motion.js';
import type { SetSides } from './bulk-selection.js';

/**
 * The rows of a set framed in a color that move with the sets of motion, and the boxes they have
 * where the document holds them
 *
 * @internal
 */
export class SetBoxMotion {
  /** The box of the rows of each set, `[west, south, east, north]` by the number of the set */
  private readonly boxes = new Float64Array(4 * (MOTION_SETS + 1));
  /** The rows that set the sides of the box of each set (-1 for none, or for a feature) */
  private readonly edges = new Int32Array(4 * (MOTION_SETS + 1));
  /** The rows counted in the box of each set */
  private readonly counts = new Int32Array(MOTION_SETS + 1);
  /** The set of each row counted in the box of a set, by its reference */
  private readonly sets = new Map<number, number>();
  /** The sets rows left while their sketch was written, their boxes kept (a bit by set) */
  private leftSets = 0;

  constructor() {
    this.clear();
  }

  /** The rows counted in the boxes of the sets */
  get count(): number {
    let count = 0;
    for (let set = 1; set <= MOTION_SETS; set++) count += this.counts[set];
    return count;
  }

  /** The rows counted in the box of each set of motion, by the number of the set (0: none) */
  get bySet(): ArrayLike<number> {
    return this.counts;
  }

  /**
   * The references of the rows counted in the boxes of the sets (those of the features read from
   * their features are not among them)
   */
  get rows(): IterableIterator<number> {
    return this.sets.keys();
  }

  /** Forgets every row (the set framed in a color is read again whole) */
  clear(): void {
    this.boxes.fill(Number.POSITIVE_INFINITY);
    for (let set = 0; set <= MOTION_SETS; set++) {
      this.boxes[set * 4 + 2] = Number.NEGATIVE_INFINITY;
      this.boxes[set * 4 + 3] = Number.NEGATIVE_INFINITY;
    }
    this.edges.fill(-1);
    this.counts.fill(0);
    this.sets.clear();
    this.leftSets = 0;
  }

  /** The sets rows left while their sketch was written (a bit by set) */
  get left(): number {
    return this.leftSets;
  }

  /** The set of motion of a row counted in a box of a set (0 for none) */
  setOf(ref: number): number {
    return this.sets.size === 0 ? 0 : (this.sets.get(ref) ?? 0);
  }

  /**
   * Counts a row of a set of motion, with its box as the document holds it (`ref` -1 for a feature
   * read from its feature, which is never read alone)
   *
   * @returns false when the row was counted in the box of the set and set a side of it that its box
   *   now moves in (the set framed in a color is to be read whole)
   */
  add(set: number, ref: number, box: ArrayLike<number>): boolean {
    const at = set * 4;
    const boxes = this.boxes;
    const edges = this.edges;
    if (ref >= 0 && this.sets.get(ref) === set) {
      if (
        (edges[at] === ref && box[0] > boxes[at]) ||
        (edges[at + 1] === ref && box[1] > boxes[at + 1]) ||
        (edges[at + 2] === ref && box[2] < boxes[at + 2]) ||
        (edges[at + 3] === ref && box[3] < boxes[at + 3])
      ) {
        return false;
      }
    } else {
      this.counts[set]++;
      if (ref >= 0) this.sets.set(ref, set);
    }
    if (box[0] < boxes[at]) [boxes[at], edges[at]] = [box[0], ref];
    if (box[1] < boxes[at + 1]) [boxes[at + 1], edges[at + 1]] = [box[1], ref];
    if (box[2] > boxes[at + 2]) [boxes[at + 2], edges[at + 2]] = [box[2], ref];
    if (box[3] > boxes[at + 3]) [boxes[at + 3], edges[at + 3]] = [box[3], ref];
    return true;
  }

  /**
   * Takes a row out of the box of its set (it left the set, or the set framed in a color): the box
   * is kept, or forgotten with its last row
   *
   * @returns false when the row set a side of the box of a set that holds other rows (the set
   *   framed in a color is to be read whole)
   */
  remove(ref: number): boolean {
    const set = this.sets.get(ref);
    if (set === undefined) return true;
    this.sets.delete(ref);
    const at = set * 4;
    if (--this.counts[set] === 0) {
      this.boxes[at] = Number.POSITIVE_INFINITY;
      this.boxes[at + 1] = Number.POSITIVE_INFINITY;
      this.boxes[at + 2] = Number.NEGATIVE_INFINITY;
      this.boxes[at + 3] = Number.NEGATIVE_INFINITY;
      this.edges.fill(-1, at, at + 4);
      return true;
    }
    const edges = this.edges;
    return (
      edges[at] !== ref && edges[at + 1] !== ref && edges[at + 2] !== ref && edges[at + 3] !== ref
    );
  }

  /**
   * Takes a row out of its set as a part of the write of the sketch of the set writes it (6.8): the
   * box of the set is kept as it is, not narrowed (the row is drawn where the set moves its place,
   * whose box it is in), until the set framed in a color is read again when the sketch goes
   */
  leave(ref: number): void {
    const set = this.sets.get(ref);
    if (set === undefined) return;
    this.sets.delete(ref);
    this.counts[set]--;
    this.leftSets |= 1 << set;
  }

  /** The boxes of the rows of each set that holds some, where the document holds them */
  get held(): SetSides[] {
    const out: SetSides[] = [];
    for (let set = 1; set <= MOTION_SETS; set++) {
      if (this.counts[set] === 0) continue;
      const at = set * 4;
      const [west, south, east, north] = this.boxes.subarray(at, at + 4);
      out.push({ set, keeps: false, sides: [west, south, east, north] });
    }
    return out;
  }
}
