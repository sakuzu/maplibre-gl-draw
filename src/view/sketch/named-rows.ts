// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { RowBits } from '../layer/row-highlights.js';

/**
 * The references of the rows a sketch names, told apart without an ID read: the rows of its
 * target and those it leaves out, each read once from its set (one bit per reference), and the
 * rows the changes of the document created or deleted since then, each said named or not
 *
 * @internal
 */
export class NamedRows {
  /** The rows read from the set of the target */
  readonly #rows: RowBits;
  /** The rows read from the set of the features it leaves out (null for none) */
  #without: RowBits | null;
  /** The rows created or deleted since they were read: whether each is named now */
  readonly #since = new Map<number, boolean>();

  /**
   * @param refs - The references of the rows of the target (not written)
   * @param without - The references of the rows it leaves out (null for none; not written)
   */
  constructor(refs: Int32Array, without: Int32Array | null) {
    this.#rows = new RowBits(refs);
    this.#without = NamedRows.#bitsOf(without);
  }

  /** Whether the row of a reference is named */
  has(ref: number): boolean {
    const since = this.#since.get(ref);
    if (since !== undefined) return since;
    return this.#rows.has(ref) && !this.#without?.has(ref);
  }

  /** Says whether the row of a reference, which a change created or deleted, is named now */
  set(ref: number, named: boolean): void {
    this.#since.set(ref, named);
  }

  /**
   * Leaves out other rows, the rows of the target kept (the work is that of the rows left out,
   * and of the rows created or deleted since they were read, which are said named or not again)
   *
   * @param without - The references of the rows it leaves out now (null for none; not written)
   * @param names - Whether the row of a reference, created or deleted since, is named now
   */
  leaveOut(without: Int32Array | null, names: (ref: number) => boolean): void {
    this.#without = NamedRows.#bitsOf(without);
    for (const ref of this.#since.keys()) this.#since.set(ref, names(ref));
  }

  static #bitsOf(refs: Int32Array | null): RowBits | null {
    return refs && refs.length > 0 ? new RowBits(refs) : null;
  }
}
