// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { RowBits } from '../layer/row-highlights.js';

/**
 * The rows of the target of a sketch, as `Sketches.targetRows` gives them: one object until a change
 * told creates or updates rows (or, asked to leave out the rows deleted, deletes rows), so that what
 * is counted of them is kept by the object
 *
 * @internal
 */
export interface TargetRows {
  /**
   * The references of the rows of its target when the object was made (not written; those it
   * leaves out among them; rows deleted since may be among them): for a set of rows, its rows then;
   * for a target given by IDs, the rows read from its set when the rows it names were read, but
   * those deleted since, with the rows created or brought back since that it names, as the changes
   * told until then say
   */
  readonly refs: Int32Array;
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
 * - The rows of its target are read for the document as the changes told say (`targetOf`), and
 *   read again once a change created or updated rows (`noteChanged`), whichever rows they are, or,
 *   asked to leave out the rows deleted, once a change deleted rows (`noteDeleted`).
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
  /**
   * The rows of its target as `targetOf` gives them (null until they are asked, and once a change
   * created or updated rows)
   */
  #target: TargetRows | null = null;
  /** Whether a change deleted rows since `#target` was made (whichever rows they are) */
  #targetHoldsDeleted = false;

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
   * The rows of its target, for the document as the changes told say: those `read` gives for a set
   * of rows; for a target given by IDs, those read from its set but those deleted since (or given
   * to a feature it does not name), and those created or brought back since that it names (`set`;
   * at most `ROWS_KEPT` of `sketches.ts`). The same object until a change created or updated rows
   * (`noteChanged`), or, asked with `refresh`, until a change deleted rows (`noteDeleted`)
   *
   * @param refresh - Whether the rows a change deleted since they were read are left out (another
   *   object then; for one that counts what it keeps of them anew)
   */
  targetOf(read: () => Int32Array, refresh = false): TargetRows {
    if (refresh && this.#targetHoldsDeleted) this.#target = null;
    if (this.#target === null) {
      this.#target = { refs: this.refs ? this.#namedSince(this.refs) : read() };
      this.#targetHoldsDeleted = false;
    }
    return this.#target;
  }

  /**
   * The references read from the set of a target given by IDs that its set still names, and those
   * it names since: a row read that a change deleted since, or gave to a feature the set does not
   * name, is left out (it moves nothing; brought back, or taken by a feature named, it is told as
   * created or updated, which reads the rows again). The work is that of `#since`, and of the
   * references read when one is left out
   */
  #namedSince(refs: Int32Array): Int32Array {
    const rows = this.#rows as RowBits;
    const since = this.#since;
    const added: number[] = [];
    let gone = 0;
    for (const [ref, named] of since) {
      if (!rows.has(ref)) {
        if (named) added.push(ref);
      } else if (!named) gone++;
    }
    if (added.length === 0 && gone === 0) return refs;
    const out = new Int32Array(refs.length + added.length);
    let at = 0;
    if (gone === 0) {
      out.set(refs);
      at = refs.length;
    } else {
      for (let i = 0; i < refs.length; i++) if (since.get(refs[i]) !== false) out[at++] = refs[i];
    }
    out.set(added, at);
    at += added.length;
    return at === out.length ? out : out.slice(0, at);
  }

  /**
   * Notes a change that created or updated rows, whichever rows they are: the rows of its target
   * are read again when they are next asked (another object), so that nothing counted of them
   * outlives a change told after it was counted
   */
  noteChanged(): void {
    this.#target = null;
  }

  /**
   * Notes a change that deleted rows, whichever rows they are: the rows of its target are read
   * again when they are next asked with `refresh` (`targetOf`), and are the same object until then
   */
  noteDeleted(): void {
    if (this.#target !== null) this.#targetHoldsDeleted = true;
  }

  static #bitsOf(
    refs: Int32Array | ((ref: number) => boolean) | null,
  ): RowBits | ((ref: number) => boolean) | null {
    if (typeof refs === 'function') return refs;
    return refs && refs.length > 0 ? new RowBits(refs) : null;
  }
}
