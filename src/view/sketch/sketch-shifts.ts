// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the sketches changed of which set of motion moves rows, for what reads many rows once and
 * keeps what it read while the same sketches hold the same sets of motion (the whole box of a
 * selection of many features, `ui/bulk-selection.ts`)
 *
 * - The arrangement advances whenever which set moves a row may have changed in a way only a
 *   reading of the rows again tells: a sketch with a set added or removed, a sketch stacked on, or
 *   a sketch of a set put again over other rows. What was read is read again then
 * - The compositions: a drag of the select mode started again while the write of the one before
 *   arrives, composed over the set of that one (`StackedMoves`: it names every row of it not
 *   written yet). The rows of that set not written yet stay in it, moved by both operations; the
 *   rows it wrote are moved by the set of the later drag from where the earlier one drew them. What
 *   read the rows of the earlier set as the document held them before its write, moved by its set,
 *   still holds them where they are drawn, moved by the motion of its set now: it is not read again
 *
 * What a sketch without a set changes, and the rows the writes write, are told as the rows written
 * (`PlacedRows.onRowsWritten`), which a reading follows row by row.
 *
 * @internal
 */

/** The most compositions kept */
const COMPOSED_KEPT = 64;

/**
 * What was kept of a change since the arrangement: its entries from the number of the first of them
 * (the numbers go on from one arrangement to the next)
 *
 * @internal
 */
export interface ShiftLog<T> {
  /** The number of the first entry kept */
  readonly from: number;
  readonly entries: readonly T[];
}

/**
 * A later sketch composed over the set of an earlier one being written
 *
 * @internal
 */
export interface Composition {
  /** The set of the earlier sketch, which moves its rows not written yet by both operations */
  readonly over: number;
  /** The set of the later sketch */
  readonly set: number;
}

/** A log that keeps its last entries */
class Log<T> implements ShiftLog<T> {
  from = 0;
  entries: T[] = [];

  constructor(private readonly kept: number) {}

  /** The number of the entry to come */
  get end(): number {
    return this.from + this.entries.length;
  }

  add(entry: T): void {
    this.entries.push(entry);
    if (this.entries.length <= this.kept) return;
    const dropped = this.entries.length - (this.kept >> 1);
    this.entries = this.entries.slice(dropped);
    this.from += dropped;
  }

  clear(): void {
    this.from = this.end;
    this.entries = [];
  }
}

/**
 * What the sketches changed of which set of motion moves rows
 *
 * @internal
 */
export class SketchShifts {
  #arrangement = 0;
  readonly #composed = new Log<Composition>(COMPOSED_KEPT);

  /** Advances whenever which set moves a row may have changed (what read rows reads them again) */
  get arrangement(): number {
    return this.#arrangement;
  }

  /** The compositions since the arrangement */
  get composed(): ShiftLog<Composition> {
    return this.#composed;
  }

  /** Which set moves a row may have changed */
  arranged(): void {
    this.#arrangement++;
    this.#composed.clear();
  }

  /**
   * A drag of the select mode started again (its set `set`) was composed over the set of the one
   * before (`over`), which is being written
   */
  compose(over: number, set: number): void {
    this.#composed.add({ over, set });
  }
}
