// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows the changes of the document updated while sketches are shown, kept in the order they
 * were told, so that what is counted of the rows of the targets of the sketches (the sizes of the
 * hits, `drawn-sizes.ts`) is brought up to date by reading the rows updated since, and not every
 * row of a target, after a change that only updated rows (a part of a write).
 *
 * The log holds the changes that updated rows and did nothing else. A change that created or
 * deleted rows, that may have brought rows back, or that replaced the document breaks it: what was
 * counted before it is counted again whole. So does a log longer than `UPDATED_KEPT` rows, and no
 * sketch shown.
 *
 * @internal
 */

import type { SketchChange } from './sketches.js';

/** The most rows the log holds: past it, the oldest changes are let go of (counted again whole) */
export const UPDATED_KEPT = 1 << 17;

/** A change of the log: its number and the rows it updated, by layer */
interface Logged {
  readonly mark: number;
  readonly refs: readonly Int32Array[];
}

/**
 * The rows updated since a mark
 *
 * @internal
 */
export class UpdatedRows {
  /** @param kept - The most rows the log holds ({@link UPDATED_KEPT}; fewer for the tests) */
  constructor(readonly kept = UPDATED_KEPT) {}

  /** The number of the last change logged (or of the last break) */
  #mark = 0;
  /** The number of the last break: the log holds nothing before it */
  #broken = 0;
  #log: Logged[] = [];
  /** The rows the log holds */
  #rows = 0;
  /** The rows the write of a sketch wrote in the change read last (`wrote`) */
  readonly #written = new Set<number>();

  /** The mark of now: `since` gives the rows updated after it */
  get mark(): number {
    return this.#mark;
  }

  /**
   * Reads a change of the document: the rows it updated are logged, or the log is broken (see the
   * module)
   */
  read(change: SketchChange): void {
    this.#written.clear();
    if (change.reset || change.createsFeatures !== false) {
      this.break();
      return;
    }
    const refs: Int32Array[] = [];
    for (const layer of change.layers()) {
      if (layer.created.length > 0 || layer.deleted.length > 0) {
        this.break();
        return;
      }
      if (layer.updated.length > 0) refs.push(layer.updated.slice());
    }
    if (refs.length === 0) return;
    this.#mark++;
    this.#log.push({ mark: this.#mark, refs });
    for (const each of refs) this.#rows += each.length;
    while (this.#rows > this.kept && this.#log.length > 0) {
      const dropped = this.#log.shift() as Logged;
      for (const each of dropped.refs) this.#rows -= each.length;
      this.#broken = dropped.mark;
    }
  }

  /**
   * Notes a row the write of a sketch wrote in the change read last (`Sketches.noteChange`), or
   * asks whether it did, until the next change is read
   */
  wrote(ref: number, note = false): boolean {
    if (note) this.#written.add(ref);
    return this.#written.has(ref);
  }

  /** Lets go of the log: nothing updated before now is given */
  break(): void {
    this.#written.clear();
    this.#mark++;
    this.#broken = this.#mark;
    this.#log = [];
    this.#rows = 0;
  }

  /**
   * The rows updated after a mark, by change and layer (a row may be in several); null when the
   * log does not reach back to it
   */
  since(mark: number): readonly Int32Array[] | null {
    if (mark < this.#broken) return null;
    const out: Int32Array[] = [];
    for (let i = this.#log.length - 1; i >= 0 && this.#log[i].mark > mark; i--) {
      out.push(...this.#log[i].refs);
    }
    return out;
  }
}
