// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The filters of the rows of the layers (`draw.rowFilters`), and the rows they hide
 *
 * The rows a filter hides are kept as one bit per reference, by layer. The bits are never written
 * once they are made: a change of them makes new ones, in a new map, so that what reads them (the
 * drawing, the boxes, the events) keeps those it read and finds the rows that changed by comparing
 * the two, whatever number of changes there were between. Nothing else tells the rows that changed.
 *
 * A filter is asked about every row of its layer when it is set and when the whole document is
 * replaced, and after any other change only about the rows it may answer otherwise for: those
 * created, brought back or moved into the layer, and those one of its properties was written of.
 * This is done as the Store tells the change, before the state of this client follows it, and for
 * each part of an operation written in parts, so that no row is shown between two parts that the
 * filter hides.
 */

import type { RowFilter } from '../../api/row-filters.js';
import type {
  FeatureRowField,
  FeatureTables,
  LayerRowsChange,
  StoreChange as RowChange,
} from '../built-in/types.js';
import type { RowRefBits } from '../document-access.js';

/** The rows the filters hide, by the ID of the layer (a layer without a filter has no entry) */
export type FilteredRows = ReadonlyMap<string, RowRefBits>;

/** What a change did to the rows the filters hide (null for nothing) */
export type FilteredChange = {
  /** Whether a row that was shown is hidden now */
  readonly hides: boolean;
} | null;

const NO_BITS: RowRefBits = Object.freeze({ least: 0, bits: new Uint32Array(0) });

/** Whether the row of a reference is among some bits */
export function hasRowBit(rows: RowRefBits | undefined, ref: number): boolean {
  if (rows === undefined) return false;
  const at = ref - rows.least;
  if (at < 0 || at >>> 5 >= rows.bits.length) return false;
  return (rows.bits[at >>> 5] & (1 << (at & 31))) !== 0;
}

/** The references whose bits differ between two sets of bits made here (both from a multiple of 32) */
function* bitsChanged(before: RowRefBits, now: RowRefBits): IterableIterator<number> {
  if (before === now) return;
  const from = Math.min(before.least, now.least) >>> 5;
  const wordsBefore = before.least >>> 5;
  const wordsNow = now.least >>> 5;
  const to = Math.max(wordsBefore + before.bits.length, wordsNow + now.bits.length);
  for (let word = from; word < to; word++) {
    let differ = (before.bits[word - wordsBefore] ?? 0) ^ (now.bits[word - wordsNow] ?? 0);
    while (differ !== 0) {
      const bit = 31 - Math.clz32(differ & -differ);
      yield word * 32 + bit;
      differ &= differ - 1;
    }
  }
}

/**
 * The rows the filter of a layer hides in one of two readings and not in the other, layer by layer
 * (a row that went from a layer to another may be given twice)
 */
export function* filteredRowsChanged(
  before: FilteredRows,
  now: FilteredRows,
): IterableIterator<number> {
  if (before === now) return;
  for (const [layerId, bits] of now) yield* bitsChanged(before.get(layerId) ?? NO_BITS, bits);
  for (const [layerId, bits] of before) if (!now.has(layerId)) yield* bitsChanged(bits, NO_BITS);
}

/** The layers whose rows hidden differ between two readings */
export function filteredLayersChanged(before: FilteredRows, now: FilteredRows): string[] {
  const out: string[] = [];
  if (before === now) return out;
  for (const layerId of new Set([...before.keys(), ...now.keys()])) {
    const changed = bitsChanged(before.get(layerId) ?? NO_BITS, now.get(layerId) ?? NO_BITS);
    if (!changed.next().done) out.push(layerId);
  }
  return out;
}

/**
 * Some bits with those of rows written: 1 for a row hidden, 0 for one that is not. The bits given
 * are given back when none of them changes
 */
function bitsWritten(
  before: RowRefBits,
  refs: ArrayLike<number>,
  hidden: (at: number) => boolean,
): { rows: RowRefBits; hides: boolean } {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  let changes = false;
  let hides = false;
  for (let i = 0; i < refs.length; i++) {
    const now = hidden(i);
    if (now === hasRowBit(before, refs[i])) continue;
    changes = true;
    if (!now) continue;
    hides = true;
    const word = refs[i] >>> 5;
    if (word < first) first = word;
    if (word > last) last = word;
  }
  if (!changes) return { rows: before, hides };
  const least = before.least >>> 5;
  if (before.bits.length > 0) {
    first = Math.min(first, least);
    last = Math.max(last, least + before.bits.length - 1);
  }
  const bits = new Uint32Array(last - first + 1);
  bits.set(before.bits, before.bits.length > 0 ? least - first : 0);
  for (let i = 0; i < refs.length; i++) {
    const at = refs[i] - first * 32;
    if (at < 0 || at >>> 5 >= bits.length) continue;
    if (hidden(i)) bits[at >>> 5] |= 1 << (at & 31);
    else bits[at >>> 5] &= ~(1 << (at & 31));
  }
  return { rows: { least: first * 32, bits }, hides };
}

/** A filter as it is kept: the keys of its properties as they were when it was set */
interface KeptFilter {
  readonly filter: RowFilter;
  /** The fields of its properties, one per key */
  readonly fields: readonly FeatureRowField[];
}

/**
 * The filters of the rows of the layers, and the rows they hide (see the head of the file)
 *
 * @internal
 */
export class RowFilters {
  readonly #tables: Pick<FeatureTables, 'get' | 'getRowRef' | 'readValues'>;
  readonly #readDeleted: (refs: Int32Array) => Uint8Array | undefined;
  readonly #filters = new Map<string, KeptFilter>();
  #hidden: FilteredRows = new Map();

  /** @param readDeleted - Whether each row is deleted (1), the rows being those of any layers */
  constructor(
    tables: Pick<FeatureTables, 'get' | 'getRowRef' | 'readValues'>,
    readDeleted: (refs: Int32Array) => Uint8Array | undefined,
  ) {
    this.#tables = tables;
    this.#readDeleted = readDeleted;
  }

  /** The filter of a layer */
  get(layerId: string): RowFilter | undefined {
    return this.#filters.get(layerId)?.filter;
  }

  /** The rows the filters hide: the same map until they change */
  get hidden(): FilteredRows {
    return this.#hidden;
  }

  /** Whether the filter of its layer hides the feature of an ID */
  hidesFeature(id: string): boolean {
    if (this.#filters.size === 0) return false;
    const ref = this.#tables.getRowRef(id);
    return ref !== undefined && this.#hides(ref);
  }

  /** The references whose rows are there and that no filter hides */
  listShown(refs: Int32Array): Int32Array {
    const deleted = this.#readDeleted(refs);
    return refs.filter((ref, i) => !deleted?.[i] && !this.#hides(ref));
  }

  /** Sets the filter of a layer (throws what `isShown` throws, and keeps the one before) */
  set(layerId: string, filter: RowFilter): FilteredChange {
    const kept: KeptFilter = {
      filter,
      fields: filter.propertyKeys.map((key): FeatureRowField => `properties:${key}`),
    };
    const rows = this.#rowsOf(layerId);
    const hidden = this.#ask(kept, rows, (error) => {
      throw error;
    });
    this.#filters.set(layerId, kept);
    return this.#replace(layerId, rows, hidden);
  }

  /** Takes the filter of a layer away */
  remove(layerId: string): FilteredChange {
    if (!this.#filters.delete(layerId)) return null;
    const before = this.#hidden;
    const next = new Map(before);
    next.delete(layerId);
    this.#hidden = next;
    return filteredLayersChanged(before, next).length > 0 ? { hides: false } : null;
  }

  /** Forgets the filters of the layers that are not there: their rows went with them */
  forgetGone(isThere: (layerId: string) => boolean): void {
    for (const layerId of [...this.#filters.keys()]) if (!isThere(layerId)) this.remove(layerId);
  }

  /**
   * Follows a change the Store tells (see the head of the file). A filter that throws shows the
   * row, and the first error of the change is logged
   *
   * @param broughtBack - Whether a row updated was deleted before the change
   */
  follow(
    change: RowChange,
    broughtBack: (layerId: string, ref: number) => boolean,
  ): FilteredChange {
    if (this.#filters.size === 0 || (!change.rows && !change.reset)) return null;
    let failed = false;
    const report = (error: unknown): void => {
      if (!failed) console.error('Error in the filter of the rows of a layer:', error);
      failed = true;
    };
    let result: FilteredChange = null;
    const add = (done: FilteredChange): void => {
      if (done) result = { hides: done.hides || result?.hides === true };
    };
    if (change.reset) {
      for (const [layerId, kept] of [...this.#filters]) {
        const rows = this.#rowsOf(layerId);
        add(this.#replace(layerId, rows, this.#ask(kept, rows, report)));
      }
      return result;
    }
    for (const [layerId, rows] of change.rows?.layers ?? []) {
      // The rows deleted, whose references may be given to other rows, are hidden by no filter, and
      // those new in the layer by none of another
      const moved = rows.fields.has('parent');
      for (const other of this.#filters.keys()) {
        if (rows.deleted.length > 0) add(this.#write(other, rows.deleted, () => false));
        if (other === layerId) continue;
        if (rows.created.length > 0) add(this.#write(other, rows.created, () => false));
        if (moved && rows.updated.length > 0) add(this.#write(other, rows.updated, () => false));
      }
      const kept = this.#filters.get(layerId);
      if (!kept) continue;
      const asked = this.#rowsToAsk(kept, rows, (ref) => broughtBack(layerId, ref));
      if (asked.length === 0) continue;
      const hidden = this.#ask(kept, asked, report);
      add(this.#write(layerId, asked, (at) => hidden[at] === 1));
    }
    return result;
  }

  #hides(ref: number): boolean {
    for (const rows of this.#hidden.values()) if (hasRowBit(rows, ref)) return true;
    return false;
  }

  #rowsOf(layerId: string): Int32Array {
    const view = this.#tables.get(layerId);
    if (!view || view.rowCount === 0) return new Int32Array(0);
    return view.listRowRefs(0, view.rowCount);
  }

  /** The rows of a change a filter may answer otherwise for */
  #rowsToAsk(
    kept: KeptFilter,
    rows: LayerRowsChange,
    broughtBack: (ref: number) => boolean,
  ): Int32Array {
    // The place written: a row may have come from another layer. No field written: the deletion was
    const every =
      rows.fields.size === 0 ||
      rows.fields.has('parent') ||
      kept.fields.some((field) => rows.fields.has(field));
    const updated = every ? rows.updated : rows.updated.filter(broughtBack);
    if (updated.length === 0) return rows.created;
    if (rows.created.length === 0) return updated;
    const out = new Int32Array(rows.created.length + updated.length);
    out.set(rows.created);
    out.set(updated, rows.created.length);
    return out;
  }

  /** Asks a filter about rows of its layer: 1 for a row it hides (0 for a row not there) */
  #ask(kept: KeptFilter, rows: Int32Array, failed: (error: unknown) => void): Uint8Array {
    const out = new Uint8Array(rows.length);
    if (rows.length === 0) return out;
    const { filter, fields } = kept;
    const read = this.#tables.readValues(rows, [...new Set(fields)], { deleted: true });
    const columns = fields.map((field) => read.fields.get(field));
    for (let i = 0; i < rows.length; i++) {
      if (read.deleted?.[i] === 1) continue;
      try {
        out[i] = filter.isShown(columns.map((column) => column?.[i])) ? 0 : 1;
      } catch (error) {
        failed(error);
      }
    }
    return out;
  }

  /** Takes the rows a filter hides of every row of its layer, in place of those it hid */
  #replace(layerId: string, rows: Int32Array, hidden: Uint8Array): FilteredChange {
    const before = this.#hidden.get(layerId);
    const now = bitsWritten(NO_BITS, rows, (at) => hidden[at] === 1).rows;
    let changes = false;
    let hides = false;
    for (const ref of bitsChanged(before ?? NO_BITS, now)) {
      changes = true;
      if (!hasRowBit(now, ref)) continue;
      hides = true;
      break;
    }
    if (changes || !before) this.#hidden = new Map(this.#hidden).set(layerId, now);
    return changes ? { hides } : null;
  }

  /** Writes whether rows are hidden by the filter of a layer (nothing for a layer without one) */
  #write(
    layerId: string,
    refs: ArrayLike<number>,
    hidden: (at: number) => boolean,
  ): FilteredChange {
    const before = this.#hidden.get(layerId);
    if (!before) return null;
    const { rows, hides } = bitsWritten(before, refs, hidden);
    if (rows === before) return null;
    this.#hidden = new Map(this.#hidden).set(layerId, rows);
    return { hides };
  }
}
