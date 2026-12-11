// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The sets of IDs the instance hands out for rows (`IdSet`): a copy of the references of the
 * rows, read as IDs
 *
 * A set keeps the references of its rows, not their IDs: an ID is read from the reference of its
 * row when it is read, so that a set of many rows makes no array of IDs. The reference of a row
 * lasts only as long as the row: once a deleted row is let go of, its reference may be given to
 * another row. The layer over the Store tells every set alive the rows a change deletes, while
 * the change is told (when their IDs are still read from them), and a set then copies the IDs of
 * those of its rows, which it reads from the copy afterwards. So the set stays the set it was
 * when it was given.
 */

import type { RowRefBits } from '../../store/document-access.js';
import { DrawError } from '../errors.js';
import type { IdSet } from '../model.js';

/** The most IDs `toArray` gives in one array */
const ARRAY_LIMIT = 10_000;

/** The most rows a set looks through one by one to find a row, without its bits */
const LOOKED_THROUGH = 16;

/** What a set reads the IDs of its rows from */
export interface RowIds {
  /** The ID of the row of a reference (undefined for none) */
  getRowId(ref: number): string | undefined;
  /** The reference of the row of an ID that is not deleted (undefined for none) */
  getRowRef(id: string): number | undefined;
}

/**
 * A set of the IDs of rows, over a copy of their references, in order, each once
 *
 * @internal
 */
export class RowIdSet implements IdSet {
  readonly #rows: RowIds;
  /** The references, in the order of the set; never changed */
  readonly #refs: Int32Array;
  /**
   * One bit per reference from the least one of the set, to find a row: made at the first time
   * it is asked for, for a set of more rows than are looked through one by one
   */
  #bits: Uint32Array | null = null;
  /** The least reference of the set (the first bit) */
  #least = 0;
  /** The IDs of the rows deleted since the set was given, by their references */
  readonly #copied = new Map<number, string>();
  /** The same IDs, for `has` */
  readonly #copiedIds = new Set<string>();
  /**
   * The rows of `#copied` read back once (a restore wrote each back with its reference and its
   * ID): told back afterwards by the look up of its ID alone, until the row is deleted again
   */
  readonly #back = new Set<number>();
  /**
   * The references of the set never copied, in its order, made once until another ID is copied
   * (null for none made): what `rowRefs` gives while no row copied is back
   */
  #kept: Int32Array | null = null;
  /**
   * What `rowRefs` last gave with rows copied back (null for none): the references back then, in
   * rising order, and the references given, until another ID is copied
   */
  #withBack: { readonly back: readonly number[]; readonly refs: Int32Array } | null = null;

  /**
   * @param refs - The references of the rows, each once (the set keeps them as they are)
   * @param bits - The bits of those references made already (see `#bits`), kept as they are and
   *   never written: so that a set made again and again for the same rows makes none of its own
   */
  constructor(rows: RowIds, refs: Int32Array, bits?: RowRefBits) {
    this.#rows = rows;
    this.#refs = refs;
    if (bits) {
      this.#bits = bits.bits;
      this.#least = bits.least;
    }
  }

  count(): number {
    return this.#refs.length;
  }

  has(id: string): boolean {
    if (typeof id !== 'string') return false;
    if (this.#copiedIds.has(id)) return true;
    const ref = this.#rows.getRowRef(id);
    return ref !== undefined && this.#holds(ref) && !this.#copied.has(ref);
  }

  *iterate(): IterableIterator<string> {
    const refs = this.#refs;
    for (let i = 0; i < refs.length; i++) {
      const id = this.#idAt(i);
      if (id !== undefined) yield id;
    }
  }

  toArray(): string[] {
    const refs = this.#refs;
    if (refs.length > ARRAY_LIMIT) {
      throw new DrawError(
        'tooManyItems',
        `The set holds ${refs.length} IDs, more than ${ARRAY_LIMIT} for one array; read them with iterate`,
      );
    }
    const out: string[] = [];
    for (let i = 0; i < refs.length; i++) {
      const id = this.#idAt(i);
      if (id !== undefined) out.push(id);
    }
    return out;
  }

  /**
   * Copies the IDs of the rows of the set among the rows a change deleted, while the change is
   * told: the work is that of the smaller of the two
   *
   * @param deleted - The references of the rows deleted, by layer
   * @param count - How many they are
   * @returns How many IDs were copied
   */
  rowsDeleted(deleted: Iterable<Int32Array>, count: number): number {
    let copied = 0;
    const refs = this.#refs;
    if (refs.length <= count) {
      // Each row of the set: a deleted one is no longer found by its ID
      for (let i = 0; i < refs.length; i++) {
        const ref = refs[i];
        if (this.#copied.has(ref)) {
          // A row read back, deleted again: no longer found by its ID
          if (
            this.#back.has(ref) &&
            this.#rows.getRowRef(this.#copied.get(ref) as string) !== ref
          ) {
            this.#back.delete(ref);
          }
          continue;
        }
        const id = this.#rows.getRowId(ref);
        if (id === undefined || this.#rows.getRowRef(id) === ref) continue;
        this.#copy(ref, id);
        copied += 1;
      }
      return copied;
    }
    for (const list of deleted) {
      for (let k = 0; k < list.length; k++) {
        const ref = list[k];
        if (!this.#holds(ref)) continue;
        if (this.#copied.has(ref)) {
          this.#back.delete(ref);
          continue;
        }
        const id = this.#rows.getRowId(ref);
        if (id === undefined) continue;
        this.#copy(ref, id);
        copied += 1;
      }
    }
    return copied;
  }

  #copy(ref: number, id: string): void {
    this.#copied.set(ref, id);
    this.#copiedIds.add(id);
    this.#kept = null;
    this.#withBack = null;
  }

  #idAt(at: number): string | undefined {
    const ref = this.#refs[at];
    // No ID is copied until a row of the set is deleted
    if (this.#copied.size === 0) return this.#rows.getRowId(ref);
    return this.#copied.get(ref) ?? this.#rows.getRowId(ref);
  }

  /** Whether the set holds a reference */
  #holds(ref: number): boolean {
    const refs = this.#refs;
    if (refs.length <= LOOKED_THROUGH) {
      for (let i = 0; i < refs.length; i++) if (refs[i] === ref) return true;
      return false;
    }
    const bits = this.#bits ?? this.#makeBits();
    const at = ref - this.#least;
    if (at < 0 || at >>> 5 >= bits.length) return false;
    return (bits[at >>> 5] & (1 << (at & 31))) !== 0;
  }

  /** Makes the bits of the references (see `#bits`) */
  #makeBits(): Uint32Array {
    const refs = this.#refs;
    let least = refs[0];
    let most = refs[0];
    for (let i = 1; i < refs.length; i++) {
      if (refs[i] < least) least = refs[i];
      else if (refs[i] > most) most = refs[i];
    }
    const bits = new Uint32Array(((most - least) >>> 5) + 1);
    for (let i = 0; i < refs.length; i++) {
      const at = refs[i] - least;
      bits[at >>> 5] |= 1 << (at & 31);
    }
    this.#least = least;
    this.#bits = bits;
    return bits;
  }

  /** The memory the set takes, in bytes: its references, its bits and the IDs it copied */
  get byteLength(): number {
    let bytes = this.#refs.byteLength + (this.#bits?.byteLength ?? 0);
    for (const id of this.#copiedIds) bytes += 2 * id.length;
    return bytes;
  }

  /** Whether the set copied the ID of a row deleted since it was given */
  get holdsCopies(): boolean {
    return this.#copied.size > 0;
  }

  /** The IDs of the rows of the set deleted since it was given, which it copied */
  copiedIds(): string[] {
    return [...this.#copied.values()];
  }

  /** The references of the rows of the set deleted since it was given, which it copied */
  copiedRefs(): Int32Array {
    return Int32Array.from(this.#copied.keys());
  }

  /**
   * The references the set was made with but those another set was made with, in its order: the
   * rows deleted since included, whose IDs a set made of them takes from this one
   * (`takeCopiesOf`). Those of the set as they are when none is left out (not to be written)
   *
   * @param leftOut - The set whose references are left out
   */
  refsWithout(leftOut: RowIdSet): Int32Array {
    const refs = this.#refs;
    let count = 0;
    for (let i = 0; i < refs.length; i++) if (!leftOut.#holds(refs[i])) count += 1;
    if (count === refs.length) return refs;
    const out = new Int32Array(count);
    let at = 0;
    for (let i = 0; i < refs.length; i++) if (!leftOut.#holds(refs[i])) out[at++] = refs[i];
    return out;
  }

  /**
   * The references the set was made with, then those of `added` it was not made with, each once:
   * the rows deleted since included, whose IDs a set made of them takes from this one
   * (`takeCopiesOf`)
   *
   * @param added - The references to add
   */
  refsWith(added: Int32Array): Int32Array {
    const fresh = new Set<number>();
    for (let i = 0; i < added.length; i++) if (!this.#holds(added[i])) fresh.add(added[i]);
    const refs = this.#refs;
    const out = new Int32Array(refs.length + fresh.size);
    out.set(refs);
    let at = refs.length;
    for (const ref of fresh) out[at++] = ref;
    return out;
  }

  /**
   * The references the set was made with that `keeps` keeps, in its order, each given with whether
   * its row is there and its ID (read only when asked for). A row deleted since the set was given (its ID copied) is given as
   * not there while no other row has its ID: it may come back with its reference (a clear keeps the
   * references of the rows of its operation until the operation ends). One whose ID another row has
   * now never comes back, and is left out. A set made of the references takes the IDs this one
   * copied (`takeCopiesOf`). Those of the set as they are when every one is kept (not to be written)
   */
  refsKept(
    keeps: (ref: number, there: boolean, id: () => string | undefined) => boolean,
  ): Int32Array {
    const refs = this.#refs;
    const out = new Int32Array(refs.length);
    let count = 0;
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      const copied = this.#copied.get(ref);
      let kept: boolean;
      if (copied === undefined) {
        kept = keeps(ref, true, () => this.#rows.getRowId(ref));
      } else if (this.#isBack(ref)) {
        kept = keeps(ref, true, () => copied);
      } else {
        // Away while no other row has its ID: it may come back with its reference
        kept = this.#rows.getRowRef(copied) === undefined && keeps(ref, false, () => copied);
      }
      if (kept) out[count++] = ref;
    }
    return count === refs.length ? refs : out.slice(0, count);
  }

  /**
   * Takes the IDs another set copied of its rows deleted, for the references this set holds: so
   * that a set made of references of another (`refsWithout`) holds a row of them as that one does,
   * a row brought back again and a reference taken by another feature never
   */
  takeCopiesOf(source: RowIdSet): void {
    for (const [ref, id] of source.#copied) {
      if (!this.#holds(ref)) continue;
      this.#copy(ref, id);
      if (source.#back.has(ref)) this.#back.add(ref);
    }
  }

  /** Whether the set reads the IDs of its rows from these (it was made by their layer) */
  readsFrom(rows: RowIds): boolean {
    return this.#rows === rows;
  }

  /**
   * Whether the set holds the row of a reference as the row of one of its features, by the
   * reference alone: a row it was made with that is not deleted, or that a restore wrote back with
   * its reference and its ID; never the row of another feature that took the reference of a row
   * deleted
   */
  holdsRow(ref: number): boolean {
    return this.#holds(ref) && (!this.#copied.has(ref) || this.#isBack(ref));
  }

  /**
   * The references of the rows of the set that are there, in the order of the set: a row deleted
   * since the set was given is left out (its reference may be another row's now), but one a
   * restore wrote back with its reference and its ID, which is the row of that feature again.
   * Whether a row copied is back is read again at each call (one look up of its ID, and the ID of
   * its row only the first time that ID names it), as a restore copies nothing, nor a row copied
   * deleted again
   *
   * @returns The references the set holds, as they are when none is deleted, or the same array
   *   while the same rows copied are back and no other ID is copied (not to be written)
   */
  rowRefs(): Int32Array {
    if (this.#copied.size === 0) return this.#refs;
    const back: number[] = [];
    for (const ref of this.#copied.keys()) if (this.#isBack(ref)) back.push(ref);
    if (back.length === 0) {
      this.#kept ??= this.#refsOf(null);
      return this.#kept;
    }
    back.sort((a, b) => a - b);
    const made = this.#withBack;
    if (made && made.back.length === back.length && made.back.every((ref, i) => ref === back[i])) {
      return made.refs;
    }
    const refs = this.#refsOf(new Set(back));
    this.#withBack = { back, refs };
    return refs;
  }

  /** The references of the set never copied and those of `back`, in the order of the set */
  #refsOf(back: ReadonlySet<number> | null): Int32Array {
    const refs = this.#refs;
    const out = new Int32Array(refs.length - this.#copied.size + (back?.size ?? 0));
    let at = 0;
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      if (!this.#copied.has(ref) || back?.has(ref)) out[at++] = ref;
    }
    return out;
  }

  /**
   * Whether a row the set copied the ID of is the row of that ID again (a restore wrote it back):
   * the ID is looked up first, and the ID of the row read only when the ID names it and the row was
   * not read back before (`#back`)
   */
  #isBack(ref: number): boolean {
    const id = this.#copied.get(ref);
    if (id === undefined || this.#rows.getRowRef(id) !== ref) return false;
    if (this.#back.has(ref)) return true;
    if (this.#rows.getRowId(ref) !== id) return false;
    this.#back.add(ref);
    return true;
  }
}
