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
 *
 * What a set holds is its IDs: the references are there to find the row of an ID fast. A row of
 * an ID copied that a change creates again is held by the reference it has from then on
 * (`rowsCreated`, told the rows each change creates while it is followed, for the sets the state
 * of the client holds): one written back with its reference is the row of the set again, its ID
 * no longer copied, whether the change creates it or writes it back as updated (`rowsBack`, told
 * the rows each change updates while the set copies an ID). A set not told so finds a row written
 * back with its reference by its ID when its rows are read. While no row has an ID copied, the set has the ID (`has`) but gives no row
 * for it.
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
  /**
   * How many changes were told so far, for rows whose changes are told to the sets the state of a
   * client holds (see `RowIdSet.follows`); none for other rows
   */
  readonly told?: { readonly count: number };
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
  /** The same IDs, with their references in the set, for `has` and to find an ID created again */
  readonly #copiedIds = new Map<string, number>();
  /**
   * The rows of IDs copied that a change created again with another reference: the reference in
   * the set, and the reference of the row now (until that row is deleted)
   */
  readonly #moved = new Map<number, number>();
  /** The references of the rows now of `#moved` */
  readonly #movedTo = new Set<number>();
  /** What `rowRefs` last gave with rows moved (null for none): see `#withBack` */
  #withMoved: { readonly back: readonly number[]; readonly refs: Int32Array } | null = null;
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
   * The count of the changes told (`RowIds.told`) when the set was last told the rows a change
   * created or wrote back (`follows`), -1 for never: while it is the count now, the set found every row of an ID
   * it copied that came back, and its rows are read without looking any up
   */
  #toldAt = -1;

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
    this.#movedDeleted(deleted);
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
    this.#copiedIds.set(id, ref);
    this.#changedRows();
  }

  /** The rows `rowRefs` gave are no longer those of the set */
  #changedRows(): void {
    this.#kept = null;
    this.#withBack = null;
    this.#withMoved = null;
  }

  /**
   * Holds the rows a change created whose IDs the set copied by the references they have now, while
   * the change is followed: a row back with its reference is no longer copied, one with another
   * reference is held by it. The work is that of the rows created
   *
   * @param refs - The references of the rows created
   * @param ids - Their IDs, in the same order
   * @returns How many rows of the set were found again
   */
  rowsCreated(refs: Int32Array, ids: readonly (string | undefined)[]): number {
    if (this.#copied.size === 0) return 0;
    let found = 0;
    for (let i = 0; i < refs.length; i++) {
      const id = ids[i];
      const at = id === undefined ? undefined : this.#copiedIds.get(id);
      if (id === undefined || at === undefined) continue;
      this.#unmove(at);
      if (refs[i] === at) {
        // Back with its reference: the row of the set again, its ID no longer copied, so that
        // reading the rows does not look for it again
        this.#uncopy(at, id);
      } else {
        this.#moved.set(at, refs[i]);
        this.#movedTo.add(refs[i]);
      }
      this.#changedRows();
      found += 1;
    }
    return found;
  }

  /**
   * Holds again the rows a change wrote back with their references whose IDs the set copied, while
   * the change is followed: a deleted row written back is told as updated, not created. The work is
   * that of the rows updated, and an ID is read only for a row whose ID the set copied
   *
   * @param refs - The references of the rows updated
   * @returns How many rows of the set were found again
   */
  rowsBack(refs: Int32Array): number {
    if (this.#copied.size === 0) return 0;
    let found = 0;
    for (let i = 0; i < refs.length; i++) {
      const at = refs[i];
      const id = this.#copied.get(at);
      if (id === undefined || this.#rows.getRowRef(id) !== at) continue;
      if (this.#rows.getRowId(at) !== id) continue;
      this.#unmove(at);
      this.#uncopy(at, id);
      found += 1;
    }
    return found;
  }

  /**
   * The set is told the rows the change being told creates (`rowsCreated`) and the rows it writes
   * back with their references, told as updated (`rowsBack`), as a set the state of the client
   * holds: from now on until the next change, its rows are read without looking up the
   * IDs it copied. A set that was not told the change before looks each ID it copied up once now: a
   * row back with its reference is no longer copied, and one created again with another reference
   * is held by it. Nothing for rows whose changes are not counted
   *
   * @returns How many IDs copied were looked up
   */
  follows(): number {
    const told = this.#rows.told;
    if (!told) return 0;
    // Told the change before, or this change already (a set held twice)
    const current = this.#toldAt >= told.count - 1;
    this.#toldAt = told.count;
    if (current || this.#copied.size === 0) return 0;
    const looked = this.#copied.size;
    for (const [at, id] of [...this.#copied]) {
      this.#unmove(at);
      const ref = this.#rows.getRowRef(id);
      if (ref === undefined) continue;
      if (ref !== at) {
        this.#moved.set(at, ref);
        this.#movedTo.add(ref);
      } else if (this.#rows.getRowId(ref) === id) {
        this.#uncopy(at, id);
      }
    }
    this.#changedRows();
    return looked;
  }

  /** Whether the set was told the rows the last change told created (see `follows`) */
  #followed(): boolean {
    const told = this.#rows.told;
    return told !== undefined && this.#toldAt === told.count;
  }

  /** A row of the set whose ID was copied is its row again: the ID is no longer copied */
  #uncopy(at: number, id: string): void {
    this.#copied.delete(at);
    this.#copiedIds.delete(id);
    this.#back.delete(at);
    this.#changedRows();
  }

  /** A row of the set created again with another reference is no longer held by it */
  #unmove(at: number): void {
    const now = this.#moved.get(at);
    if (now === undefined) return;
    this.#moved.delete(at);
    this.#movedTo.delete(now);
    this.#changedRows();
  }

  /** The rows created again with another reference that a change deleted are held no more */
  #movedDeleted(deleted: Iterable<Int32Array>): void {
    if (this.#moved.size === 0) return;
    const ends: number[] = [];
    for (const list of deleted) {
      for (let k = 0; k < list.length; k++) if (this.#movedTo.has(list[k])) ends.push(list[k]);
    }
    if (ends.length === 0) return;
    const ended = new Set(ends);
    for (const [at, now] of [...this.#moved]) if (ended.has(now)) this.#unmove(at);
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
    for (const id of this.#copiedIds.keys()) bytes += 2 * id.length;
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
   * The set made again with the IDs `keeps` keeps, in its order, then the rows of `added` it does
   * not hold, each once: the set itself when nothing changes. `keeps` is given, for each ID, the
   * reference of its row now (that of the set for an ID whose row is not there), whether its row is
   * there, the ID (read only when asked for), and the place of the row among those `rowRefs` gives
   * (-1 for a row not there). An ID whose row is not there is kept with the ID copied, by the
   * reference of the set while the new set holds no row by that reference, and by a reference of
   * its own below every reference otherwise (one that names no row), so that the row of another ID
   * is never held for it. No ID is read but those `keeps` asks for
   *
   * @param added - References of rows to add at the end (those the set holds are left out)
   */
  remade(
    keeps: (ref: number, there: boolean, id: () => string | undefined, at: number) => boolean,
    added?: Int32Array,
  ): RowIdSet {
    const refs = this.#refs;
    const extra = added?.length ?? 0;
    const out = new Int32Array(refs.length + extra);
    const copies: [number, string][] = [];
    const backs: number[] = [];
    // A set told the rows each change creates has no row back that it copied
    const followed = this.#followed();
    let count = 0;
    let changed = false;
    let own = 0;
    for (let i = 0; i < refs.length; i++) if (refs[i] < own) own = refs[i];
    // The rows the new set holds by references the set was not made with: those created again
    // with another reference, and those added it does not hold
    const taken = new Set<number>(this.#movedTo);
    const fresh: number[] = [];
    for (let i = 0; i < extra; i++) {
      const ref = (added as Int32Array)[i];
      if (taken.has(ref) || this.holdsRow(ref)) continue;
      taken.add(ref);
      fresh.push(ref);
    }
    let at = 0;
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      const copied = this.#copied.get(ref);
      if (copied === undefined) {
        if (keeps(ref, true, () => this.#rows.getRowId(ref), at++)) out[count++] = ref;
        else changed = true;
        continue;
      }
      if (!followed && this.#isBack(ref)) {
        if (!keeps(ref, true, () => copied, at++)) {
          changed = true;
          continue;
        }
        out[count++] = ref;
        copies.push([ref, copied]);
        if (this.#back.has(ref)) backs.push(ref);
        continue;
      }
      const now = this.#moved.get(ref);
      if (now !== undefined) {
        // Created again with another reference: held by it, as a row there
        changed = true;
        if (keeps(now, true, () => copied, at++)) out[count++] = now;
        continue;
      }
      if (!keeps(ref, false, () => copied, -1)) {
        changed = true;
        continue;
      }
      if (taken.has(ref)) {
        // The new set holds another row by its reference: held by a reference of its own
        own -= 1;
        out[count++] = own;
        copies.push([own, copied]);
        changed = true;
      } else {
        out[count++] = ref;
        copies.push([ref, copied]);
      }
    }
    for (const ref of fresh) out[count++] = ref;
    if (fresh.length > 0) changed = true;
    if (!changed) return this;
    const set = new RowIdSet(this.#rows, out.slice(0, count));
    for (const [ref, id] of copies) set.#copy(ref, id);
    for (const ref of backs) set.#back.add(ref);
    // Made of the rows the set holds now: told the rows created as far as the set was
    set.#toldAt = this.#toldAt;
    return set;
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
      const now = source.#moved.get(ref);
      if (now !== undefined) {
        this.#moved.set(ref, now);
        this.#movedTo.add(now);
      }
    }
    this.#toldAt = source.#toldAt;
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
    if (this.#movedTo.has(ref)) return true;
    if (!this.#holds(ref)) return false;
    return !this.#copied.has(ref) || (!this.#followed() && this.#isBack(ref));
  }

  /**
   * The references of the rows of the IDs of the set now, in its order: a row the set holds that
   * is there as it is, and the row of an ID it copied found by that ID (left out when no row has
   * it). Null when every row of the set is there or back with its reference: the set as it is
   */
  refsFoundByIds(): Int32Array | null {
    const refs = this.#refs;
    if (this.#copied.size === 0) return null;
    const out = new Int32Array(refs.length);
    let count = 0;
    let same = true;
    for (let i = 0; i < refs.length; i++) {
      const id = this.#copied.get(refs[i]);
      const ref = id === undefined ? refs[i] : this.#rows.getRowRef(id);
      if (ref === undefined) continue;
      if (ref !== refs[i] || (id !== undefined && this.#rows.getRowId(ref) !== id)) same = false;
      out[count++] = ref;
    }
    return same && count === refs.length ? null : out.slice(0, count);
  }

  /**
   * The references of the rows of the set that are there, in the order of the set: a row deleted
   * since the set was given is left out (its reference may be another row's now), but one a
   * restore wrote back with its reference and its ID, which is the row of that feature again.
   * Whether a row copied is back is read again at each call (one look up of its ID, and the ID of
   * its row only the first time that ID names it), as a restore copies nothing, nor a row copied
   * deleted again; but not for a set told the rows each change creates or writes back (`follows`),
   * which found them then
   *
   * @returns The references the set holds, as they are when none is deleted, or the same array
   *   while the same rows copied are back and no other ID is copied (not to be written)
   */
  rowRefs(): Int32Array {
    if (this.#copied.size === 0) return this.#refs;
    const back: number[] = [];
    // A set told the rows each change creates found then the rows that came back: none looked up
    if (!this.#followed()) {
      for (const ref of this.#copied.keys()) if (this.#isBack(ref)) back.push(ref);
    }
    if (back.length === 0 && this.#moved.size === 0) {
      this.#kept ??= this.#refsOf(null);
      return this.#kept;
    }
    back.sort((a, b) => a - b);
    if (this.#moved.size > 0) return this.#rowRefsMoved(back);
    const made = this.#withBack;
    if (made && made.back.length === back.length && made.back.every((ref, i) => ref === back[i])) {
      return made.refs;
    }
    const refs = this.#refsOf(new Set(back));
    this.#withBack = { back, refs };
    return refs;
  }

  /**
   * The references of the rows of the set that are there, with the rows created again with another
   * reference at the places of the set they have, made again only when the rows back or moved
   * changed
   */
  #rowRefsMoved(back: readonly number[]): Int32Array {
    const made = this.#withMoved;
    if (made && made.back.length === back.length && made.back.every((ref, i) => ref === back[i])) {
      return made.refs;
    }
    const isBack = new Set(back);
    const refs = this.#refs;
    const out: number[] = [];
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      if (!this.#copied.has(ref) || isBack.has(ref)) out.push(ref);
      else if (this.#moved.has(ref)) out.push(this.#moved.get(ref) as number);
    }
    const given = Int32Array.from(out);
    this.#withMoved = { back, refs: given };
    return given;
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
