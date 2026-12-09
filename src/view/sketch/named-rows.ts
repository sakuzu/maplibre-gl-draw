// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { RowBits } from '../layer/row-highlights.js';

/**
 * The rows of the target of a sketch, as `Sketches.targetRows` gives them
 *
 * @internal
 */
export interface TargetRows {
  /** The references of the rows of its target, read once (not written) */
  readonly refs: Int32Array;
  /**
   * The rows it names that the changes of the document created or updated since `refs` were read,
   * by their references: a row whose box a write changed, and a row created with an ID of a target
   * given by IDs (at most `ROWS_KEPT` of `sketches.ts`)
   */
  readonly since: ReadonlySet<number>;
}

/**
 * The references of the rows a sketch names, told apart without an ID read, and those it leaves
 * out (one bit per reference, read once from the set of the features it leaves out)
 *
 * - A target of a set of rows the document made is answered from that set alone, by the
 *   reference of a row (`member`): a row deleted is named no longer, one a restore wrote back with
 *   its reference and its ID is named again, and a row of another feature that took the reference
 *   of one deleted is never named. Nothing is kept of the changes of the document.
 * - A target given by IDs is read once from its set (one bit per reference), then the rows the
 *   changes of the document created, deleted or brought back since are each said named by the set
 *   or not (`set`), and the rows read so that the features left out name are kept apart, until the
 *   features left out change.
 * - The rows of its target are kept as they were read for the rows named (`targetOf`), with the
 *   rows named that the changes created or updated since (`noteTouched`).
 *
 * @internal
 */
export class NamedRows {
  /**
   * The references of the rows read from the set of a target given by IDs, as they were given (not
   * written; null for a set of rows)
   */
  readonly refs: Int32Array | null;
  /** The rows read from the set of a target given by IDs (null for a set of rows) */
  readonly #rows: RowBits | null;
  /** Whether a set of rows holds the row of a reference (null for a target given by IDs) */
  readonly #member: ((ref: number) => boolean) | null;
  /**
   * The rows read from the set of the features it leaves out, or whether a set of rows of them
   * holds a row (null for none)
   */
  #without: RowBits | ((ref: number) => boolean) | null;
  /**
   * The rows created, deleted or brought back since they were read, for a target given by IDs:
   * whether its set names each now (whether it leaves it out is read apart)
   */
  readonly #since = new Map<number, boolean>();
  /**
   * The rows of `#since` read by their IDs: whether the features it leaves out name each, in place
   * of the rows read from their set (whose references may be other rows' now)
   */
  readonly #leftSince = new Map<number, boolean>();
  /** The rows of its target as `targetOf` gives them (null until they are asked) */
  #target: { readonly refs: Int32Array; readonly since: Set<number> } | null = null;

  /**
   * @param rows - The references of the rows of a target given by IDs (not written), or whether a
   *   set of rows the document made holds the row of a reference
   * @param without - The references of the rows it leaves out (null for none; not written), or
   *   whether a set of rows of the features it leaves out holds the row of a reference
   */
  constructor(
    rows: Int32Array | ((ref: number) => boolean),
    without: Int32Array | ((ref: number) => boolean) | null,
  ) {
    this.refs = typeof rows === 'function' ? null : rows;
    this.#rows = typeof rows === 'function' ? null : new RowBits(rows);
    this.#member = typeof rows === 'function' ? rows : null;
    this.#without = NamedRows.#bitsOf(without);
  }

  /** The rows kept of the changes of the document since the rows were read */
  get size(): number {
    return this.#since.size;
  }

  /** Whether the row of a reference is named */
  has(ref: number): boolean {
    const without = this.#without;
    const left =
      this.#leftSince.get(ref) ??
      (typeof without === 'function' ? without(ref) : (without?.has(ref) ?? false));
    if (left) return false;
    if (this.#member) return this.#member(ref);
    const since = this.#since.get(ref);
    if (since !== undefined) return since;
    return (this.#rows as RowBits).has(ref);
  }

  /**
   * Says whether the set of a target given by IDs names the row of a reference, which a change
   * created, deleted or brought back, and whether the features it leaves out name it
   */
  set(ref: number, named: boolean, left: boolean): void {
    this.#since.set(ref, named);
    this.#leftSince.set(ref, left);
  }

  /**
   * Leaves out other rows: the rows of the features it leaves out now, read from their set as
   * they are, in place of those read before and of those read by their IDs since (the work is that
   * of the rows left out)
   *
   * @param without - The references of the rows it leaves out now (null for none; not written), or
   *   whether a set of rows of them holds the row of a reference
   */
  leaveOut(without: Int32Array | ((ref: number) => boolean) | null): void {
    this.#without = NamedRows.#bitsOf(without);
    this.#leftSince.clear();
  }

  /**
   * The rows of its target, read once: those read from the set of a target given by IDs, or those
   * `read` gives for a set of rows; and the rows it names that the changes created or updated since
   * (`noteTouched`). The same object until more rows than `most` of `noteTouched` were noted
   */
  targetOf(read: () => Int32Array): TargetRows {
    this.#target ??= { refs: this.refs ?? read(), since: new Set() };
    return this.#target;
  }

  /**
   * Notes the rows a change created or updated that it names, once the rows of its target were
   * asked (the rows created are to be said named or not first, `set`): past `most` rows, the rows
   * of its target are read again when they are next asked (another object)
   */
  noteTouched(touched: readonly Int32Array[], most: number): void {
    const target = this.#target;
    if (!target) return;
    for (const refs of touched) {
      for (let i = 0; i < refs.length; i++) if (this.has(refs[i])) target.since.add(refs[i]);
    }
    if (target.since.size > most) this.#target = null;
  }

  /** Whether the rows of its target were asked (`targetOf`) */
  get targetRead(): boolean {
    return this.#target !== null;
  }

  static #bitsOf(
    refs: Int32Array | ((ref: number) => boolean) | null,
  ): RowBits | ((ref: number) => boolean) | null {
    if (typeof refs === 'function') return refs;
    return refs && refs.length > 0 ? new RowBits(refs) : null;
  }
}
