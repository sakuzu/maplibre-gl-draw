// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The locks of the rows of the sets of motion, as the shapes as they are drawn read them
 * (`drawn-shapes.ts`): a row of a set that is locked has no set (it is drawn as the document holds
 * it). The lock of a row is read once and kept until the locks may have changed (the count of the
 * changes that may change them is given at each read) or no sketch holds a set (`clear`).
 *
 * The locks of the rows whose sets are written are read at once, one read of the values of each run
 * of rows of one layer (`readRuns`, `lockedRowsOf`), and kept by reference in an array over the span
 * of their references, so that writing the bytes of 100,000 rows reads no lock of a row alone; a row
 * read alone (`isRowLocked`), or one of a span too wide for the array, is kept in a map. A row the
 * runs give as deleted is left to be read alone: `isRowLocked` reads the lock of a deleted row kept.
 *
 * @internal
 */

import {
  type DocumentPlaces,
  type LayerRun,
  ROW_GONE,
  ROW_LOCKED,
} from '../../store/document-access.js';

/** A row whose lock was not read, in the array of the locks read at once */
const UNREAD = 0;
/** A row that is not locked, in the array of the locks read at once */
const FREE = 1;
/** A row that is locked, in the array of the locks read at once */
const LOCKED = 2;

/** The widest span of references the array is made over, past the number of the rows it holds */
const SPAN_SLACK = 65_536;

/**
 * The locks of the rows of the sets of motion, read once each
 *
 * @internal
 */
export class SetLocks {
  /** The count of the changes that may change the locks the locks kept were read at */
  #at = -1;
  /** The locks read at once, by reference from `#least` */
  #least = 0;
  #read = new Uint8Array(0);
  /** The number of the rows read at once (the array is made no wider than a span of them) */
  #rows = 0;
  /** The locks read alone, and those of the rows outside the array */
  readonly #alone = new Map<number, boolean>();

  /**
   * @param isRowLocked - Whether the row of a reference is locked, read alone
   * @param lockedRowsOf - The locks of the rows of runs of one layer, read at once (none: each row
   *   is read alone)
   */
  constructor(
    private readonly isRowLocked: (ref: number) => boolean,
    private readonly lockedRowsOf?: DocumentPlaces['lockedRowsOf'],
  ) {}

  /** Forgets every lock read */
  clear(): void {
    if (this.#rows > 0) {
      this.#read = new Uint8Array(0);
      this.#least = 0;
      this.#rows = 0;
    }
    if (this.#alone.size > 0) this.#alone.clear();
  }

  /**
   * Whether the row of a reference is locked: read once until the locks may have changed
   *
   * @param changes - The count of the changes that may change the locks
   */
  locked(ref: number, changes: number): boolean {
    this.#since(changes);
    const at = ref - this.#least;
    const read = at >= 0 && at < this.#read.length ? this.#read[at] : UNREAD;
    if (read !== UNREAD) return read === LOCKED;
    let locked = this.#alone.get(ref);
    if (locked === undefined) {
      locked = this.isRowLocked(ref);
      this.#alone.set(ref, locked);
    }
    return locked;
  }

  /**
   * Reads the locks of the rows of runs of one layer at once (nothing without `lockedRowsOf`)
   *
   * @param changes - The count of the changes that may change the locks
   */
  readRuns(runs: readonly LayerRun[], changes: number): void {
    let count = 0;
    for (const { rows } of runs) count += rows.length;
    if (!this.lockedRowsOf || count === 0) return;
    this.#since(changes);
    const locks = this.lockedRowsOf(runs);
    let least = this.#rows > 0 ? this.#least : Number.POSITIVE_INFINITY;
    let most = this.#rows > 0 ? this.#least + this.#read.length - 1 : Number.NEGATIVE_INFINITY;
    for (const { rows } of runs) {
      for (let i = 0; i < rows.length; i++) {
        if (rows[i] < least) least = rows[i];
        if (rows[i] > most) most = rows[i];
      }
    }
    const inArray = most - least + 1 <= 8 * (this.#rows + count) + SPAN_SLACK;
    if (inArray) this.#widen(least, most, count);
    for (let r = 0; r < runs.length; r++) {
      const { rows } = runs[r];
      const lock = locks[r];
      for (let i = 0; i < rows.length; i++) {
        if (lock[i] === ROW_GONE) continue;
        const locked = lock[i] === ROW_LOCKED;
        if (inArray) this.#read[rows[i] - this.#least] = locked ? LOCKED : FREE;
        else this.#alone.set(rows[i], locked);
      }
    }
  }

  /** Forgets the locks read before a change that may have changed them */
  #since(changes: number): void {
    if (changes === this.#at) return;
    this.clear();
    this.#at = changes;
  }

  /** Makes the array over a span of references, the locks read before kept */
  #widen(least: number, most: number, count: number): void {
    if (this.#rows === 0 || least < this.#least || most >= this.#least + this.#read.length) {
      const read = new Uint8Array(most - least + 1);
      if (this.#rows > 0) read.set(this.#read, this.#least - least);
      this.#read = read;
      this.#least = least;
    }
    this.#rows += count;
  }
}
