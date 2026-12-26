// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the drawing of the rows (`table-retained.ts`) reads of this client to write the bytes of
 * the state of the rows: what it hides and what it selects, read in every frame, the sets of
 * features framed in a color (`RowHighlights`), and the rows whose bytes that changed
 *
 * The rows of a set are read when it is set, and again only when the rows drawn changed (the
 * revision of the rows) and it may have lost or gained a row: a set keeps the rows of its IDs that
 * have one, as a set of rows the layer over the Store tells the rows it deletes, and the IDs that
 * have none (not in the document when it was set, or deleted since). It is read again when the
 * rows it keeps are fewer than they were, or one of the IDs without a row has one: every ID of the
 * set is then looked up again. So a feature that comes into the document after its set was set,
 * or that is deleted and restored, is framed, whether a set of rows gives back the rows restored
 * or not. The number of a row is read from the rows of the sets, never from its ID: that of the
 * set with frames set last that holds it (a set without frames gives its rows no number).
 *
 * One reading of the rows of the sets is shared by the drawing of the rows, which writes the bytes
 * of the rows whose number may have changed, and by the boxes of the sets (`ui/set-boxes.ts`),
 * which read the rows of each set: either may read them again first. The rows whose number may
 * have changed are kept for the drawing of the rows only while one is attached; one attached later
 * makes the bytes of every row. Read again before the drawing of the rows takes them (a box read
 * between two frames, or frames not drawn in a tab in the background), they are kept once each, so
 * that they never outnumber the rows.
 *
 * @internal
 */

import type { IdSet } from '../../api/model.js';
import type { DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { DocumentAccess, RowRefBits } from '../../store/document-access.js';
import {
  type FilteredRows,
  filteredRowsChanged,
  hasRowBit,
} from '../../store/memory/row-filters.js';
import type { SelectionType } from '../../store/types.js';
import type { HighlightSet, HighlightSets } from '../highlight-sets.js';
import {
  ROW_STATE_HIDDEN,
  ROW_STATE_HIDDEN_HERE,
  ROW_STATE_HIGHLIGHT_MASK,
  ROW_STATE_HIGHLIGHT_SHIFT,
  ROW_STATE_KEEPS_SHAPE,
  ROW_STATE_MOTION_SHIFT,
  ROW_STATE_SELECTED,
} from '../renderers/row-state.js';
import type { PlacedRows } from '../sketch/drawn-shapes.js';

/**
 * The rows of references, with one bit per reference, to tell whether a row is among them
 *
 * @internal
 */
export class RowBits {
  /** The references, as they were given (not written) */
  readonly refs: Int32Array;
  readonly #bits: Uint32Array;
  readonly #least: number;

  /**
   * @param made - The bits of the references made already, kept as they are (never written): the
   *   bits are made from the references when it is left out
   */
  constructor(refs: Int32Array, made?: RowRefBits) {
    this.refs = refs;
    if (made) {
      this.#least = made.least;
      this.#bits = made.bits;
      return;
    }
    let least = refs.length > 0 ? refs[0] : 0;
    let most = least;
    for (let i = 1; i < refs.length; i++) {
      if (refs[i] < least) least = refs[i];
      else if (refs[i] > most) most = refs[i];
    }
    this.#least = least;
    this.#bits = new Uint32Array(refs.length > 0 ? ((most - least) >>> 5) + 1 : 0);
    for (let i = 0; i < refs.length; i++) {
      const at = refs[i] - least;
      this.#bits[at >>> 5] |= 1 << (at & 31);
    }
  }

  /** The number of rows */
  get count(): number {
    return this.refs.length;
  }

  /** Whether the row of a reference is among them */
  has(ref: number): boolean {
    const at = ref - this.#least;
    if (at < 0 || at >>> 5 >= this.#bits.length) return false;
    return (this.#bits[at >>> 5] & (1 << (at & 31))) !== 0;
  }

  /**
   * The bits of some rows without others: a copy of their bits with those of the rows gone cleared,
   * over the same span of references (wider than the rows left need: only `has` reads it)
   */
  static bitsWithout(rows: RowBits, gone: Int32Array): RowRefBits {
    const least = rows.#least;
    const bits = rows.#bits.slice();
    for (let i = 0; i < gone.length; i++) {
      const at = gone[i] - least;
      if (at >= 0 && at >>> 5 < bits.length) bits[at >>> 5] &= ~(1 << (at & 31));
    }
    return { least, bits };
  }
}

/**
 * What this client hides and selects: the ids of the features, groups and layers it hides, the rows
 * the filters of the layers hide, the
 * rows of the features it selects, and the ids of the groups and layers it selects
 *
 * @internal
 */
export interface ClientState {
  readonly hiddenFeatures: Set<string>;
  readonly hiddenGroups: Set<string>;
  readonly hiddenLayers: Set<string>;
  /** The rows the filters of the layers hide, by layer */
  readonly filteredRows: FilteredRows;
  readonly selectedRows: RowBits;
  readonly selectedGroups: Set<string>;
  readonly selectedLayers: Set<string>;
}

/**
 * The selection as last read, and the rows of its features then (null for none)
 *
 * @internal
 */
export type SelectionRead = {
  readonly type: SelectionType | null;
  readonly ids: unknown;
  readonly rows: Int32Array | null;
} | null;

/**
 * What this client hides and selects when it hides and selects nothing
 *
 * @internal
 */
export function emptyClientState(selectedRows = new RowBits(new Int32Array(0))): ClientState {
  return {
    hiddenFeatures: new Set(),
    hiddenGroups: new Set(),
    hiddenLayers: new Set(),
    filteredRows: new Map(),
    selectedRows,
    selectedGroups: new Set(),
    selectedLayers: new Set(),
  };
}

/**
 * Reads what this client hides and selects
 *
 * The selection is read again only when it changed: the same set, whose rows are the same array,
 * selects the same rows (the rows of a feature selection are read without its IDs).
 *
 * @returns What it hides and selects now, the selection as read, and whether what it hides or
 *   selects of a group or a layer changed (every byte is made again then)
 * @internal
 */
export function readClientState(
  store: Pick<
    DocumentAccess,
    | 'listHidden'
    | 'listFilteredRows'
    | 'getLayer'
    | 'getGroup'
    | 'getSelection'
    | 'rowsOfFeatureSet'
  >,
  before: ClientState,
  read: SelectionRead,
): { next: ClientState; read: SelectionRead; groupsChanged: boolean } {
  let next: ClientState = { ...emptyClientState(), filteredRows: store.listFilteredRows() };
  for (const id of store.listHidden()) {
    if (store.getLayer(id)) next.hiddenLayers.add(id);
    else if (store.getGroup(id)) next.hiddenGroups.add(id);
    else next.hiddenFeatures.add(id);
  }
  const selection = store.getSelection();
  const rows = selection.type === 'feature' ? store.rowsOfFeatureSet(selection.ids) : null;
  if (
    read !== null &&
    read.type === selection.type &&
    read.ids === selection.ids &&
    read.rows === rows
  ) {
    next = {
      ...next,
      selectedRows: before.selectedRows,
      selectedGroups: before.selectedGroups,
      selectedLayers: before.selectedLayers,
    };
  } else {
    read = { type: selection.type, ids: selection.ids, rows };
    if (rows) next = { ...next, selectedRows: new RowBits(rows) };
    const target =
      selection.type === 'group'
        ? next.selectedGroups
        : selection.type === 'layer'
          ? next.selectedLayers
          : null;
    if (target) for (const id of selection.ids.iterate()) target.add(id);
  }
  const groupsChanged =
    !sameSet(before.hiddenGroups, next.hiddenGroups) ||
    !sameSet(before.hiddenLayers, next.hiddenLayers) ||
    !sameSet(before.selectedGroups, next.selectedGroups) ||
    !sameSet(before.selectedLayers, next.selectedLayers);
  return { next, read, groupsChanged };
}

/**
 * Calls `byId` with the features hidden or shown, and `byRef` with the rows the filters hide or show
 * and those selected or no longer selected, between what this client hid and selected and what it hides and selects now
 *
 * @internal
 */
export function forEachRowChanged(
  before: ClientState,
  next: ClientState,
  byId: (id: string) => void,
  byRef: (ref: number) => void,
): void {
  for (const id of before.hiddenFeatures) if (!next.hiddenFeatures.has(id)) byId(id);
  for (const id of next.hiddenFeatures) if (!before.hiddenFeatures.has(id)) byId(id);
  for (const ref of filteredRowsChanged(before.filteredRows, next.filteredRows)) byRef(ref);
  if (next.selectedRows === before.selectedRows) return;
  const { selectedRows: was } = before;
  const { selectedRows: now } = next;
  for (let i = 0; i < was.refs.length; i++) {
    if (!now.has(was.refs[i])) byRef(was.refs[i]);
  }
  for (let i = 0; i < now.refs.length; i++) {
    if (!was.has(now.refs[i])) byRef(now.refs[i]);
  }
}

/**
 * The byte of the state of a row, from the state of its copy and from this client: whether it is
 * not drawn, whether it is selected, the number of the set framed in a color it is in, and its set
 * of motion with whether it keeps its shape (6.9)
 *
 * @param gone - Whether the row is of a part of the delta marked gone (read elsewhere now)
 * @internal
 */
export function rowByte(
  reader: DrawnRows,
  client: ClientState,
  lit: RowHighlights,
  layerId: string,
  group: RowGroup,
  row: number,
  gone: boolean,
): number {
  let byte = 0;
  const left = reader.notDrawn(group, row) || gone;
  let hidden = left;
  let selected = client.selectedLayers.has(layerId);
  const needsId =
    client.hiddenFeatures.size > 0 ||
    client.selectedRows.count > 0 ||
    client.hiddenGroups.size > 0 ||
    client.selectedGroups.size > 0;
  if (needsId && (!hidden || !selected)) {
    if (client.hiddenFeatures.size > 0 || client.selectedRows.count > 0) {
      const ref = reader.refOf(group, row);
      if (client.selectedRows.has(ref)) selected = true;
      if (client.hiddenFeatures.size > 0) {
        const id = reader.idOf(ref);
        if (id !== undefined && client.hiddenFeatures.has(id)) hidden = true;
      }
    }
    if (client.hiddenGroups.size > 0 || client.selectedGroups.size > 0) {
      const groupId = reader.groupIdOf(group, row);
      if (groupId !== undefined) {
        if (client.hiddenGroups.has(groupId)) hidden = true;
        if (client.selectedGroups.has(groupId)) selected = true;
      }
    }
  }
  if (!hidden) {
    const filtered = client.filteredRows.get(layerId);
    if (filtered && hasRowBit(filtered, reader.refOf(group, row))) hidden = true;
  }
  if (hidden) byte |= ROW_STATE_HIDDEN;
  if (selected) byte |= ROW_STATE_SELECTED;
  // Hidden by this client alone: the box of the selection holds it
  if (selected && hidden && !left) byte |= ROW_STATE_HIDDEN_HERE;
  // The set of motion of the row and whether it keeps its shape, read from the sketches (never
  // from an ID) only while a sketch holds a set: a reader of the rows as placed only
  const placed = reader as Partial<PlacedRows>;
  const motion = placed.motionOf?.(group, row) ?? 0;
  if (motion !== 0) {
    byte |= motion << ROW_STATE_MOTION_SHIFT;
    if (placed.keepsShapeOf?.(group, row)) byte |= ROW_STATE_KEEPS_SHAPE;
  }
  if (!lit.active) return byte;
  return byte | (lit.numberOf(reader.refOf(group, row)) << ROW_STATE_HIGHLIGHT_SHIFT);
}

/**
 * Whether two sets hold the same values
 *
 * @internal
 */
export function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

/** The rows of a set framed in a color, as last read */
interface SetRows {
  readonly set: HighlightSet;
  /** The rows of its IDs that have one, as a set the layer tells the rows it deletes */
  readonly rows: IdSet;
  /** The references of those rows, as the layer gave them when they were read */
  readonly refs: Int32Array;
  readonly bits: RowBits;
  /** Its IDs that had no row when it was read */
  readonly missing: readonly string[];
  /**
   * When it was read from the rows read before it with rows deleted only: the rows read before
   * (until the rows of the sets are read again, so that no older rows are kept alive)
   */
  previous: SetRows | undefined;
  /** With `previous`: the rows of `previous` deleted since (undefined without it) */
  readonly gone: Int32Array | undefined;
}

/**
 * The rows of a set as last read, as the boxes of the sets take them in
 *
 * @internal
 */
export type SetRowsRead = Readonly<Pick<SetRows, 'refs' | 'bits' | 'gone'>> & {
  readonly previous: SetRowsRead | undefined;
};

/** What the rows of the sets are read through */
type SetRowsStore = Pick<
  DocumentAccess,
  'featureSetOfRows' | 'rowsOfFeatureSet' | 'rowsOfOwnFeatureSet'
>;

/**
 * The number of the set each row of the sets read is framed by: one byte per reference from the
 * least reference of the rows of the sets (a number is 1 to 255), 0 for none
 */
interface SetNumbers {
  readonly least: number;
  readonly numbers: Uint8Array;
}

/** No number for any row (the array is empty: nothing is written to it) */
const NO_NUMBERS: SetNumbers = Object.freeze({ least: 0, numbers: new Uint8Array(0) });

/**
 * The rows of the sets framed in a color, and the number of the set a row is framed by
 *
 * @internal
 */
export class RowHighlights {
  readonly #store: SetRowsStore;
  readonly #reader: DrawnRows;
  readonly #sets: HighlightSets | undefined;
  /** The rows of the sets, in the order of the sets */
  #read: SetRows[] = [];
  /** The version of the sets and the revision of the rows they were read at */
  #version = 0;
  #revision = -1;
  /**
   * The number of the set each row of a set is framed by, by the reference of the row: made again
   * whenever the sets read change, so that `numberOf` looks a row up once, whatever the number of
   * the sets
   */
  #numbers: SetNumbers = NO_NUMBERS;
  /** The rows with a number of the state of each group, by the values of the state */
  readonly #lit = new WeakMap<Uint16Array, number>();
  /**
   * The rows whose number may have changed since the drawing of the rows last wrote them: as read
   * once, or each once when they were read again before they were written
   */
  #pending: Int32Array[] = [];
  #pendingOnce: Set<number> | null = null;
  /** The drawings of the rows attached (the rows are kept for them only while there is one) */
  #attached = 0;

  constructor(store: SetRowsStore, reader: DrawnRows, sets: HighlightSets | undefined) {
    this.#store = store;
    this.#reader = reader;
    this.#sets = sets;
  }

  /** Whether a set holds a row */
  get active(): boolean {
    return this.#read.length > 0;
  }

  /**
   * Attaches a drawing of the rows: the rows whose number may change are kept for it from now on
   *
   * @returns What detaches it
   */
  attach(): () => void {
    this.#attached++;
    let attached = true;
    return () => {
      if (!attached) return;
      attached = false;
      this.#attached--;
      if (this.#attached === 0) {
        this.#pending = [];
        this.#pendingOnce = null;
      }
    };
  }

  /**
   * Reads the rows of the sets again when the sets or the rows changed, and calls `write` with
   * every row whose number may have changed since it was last called (once the new rows are read)
   */
  read(write: (ref: number) => void): void {
    this.refresh();
    const pending = this.#pending;
    const once = this.#pendingOnce;
    this.#pending = [];
    this.#pendingOnce = null;
    for (const refs of pending) for (let i = 0; i < refs.length; i++) write(refs[i]);
    if (once) for (const ref of once) write(ref);
  }

  /**
   * The rows of a set as last read (undefined for a set not read): the same object until the rows
   * of the set are read again
   */
  rowsOf(set: HighlightSet): SetRowsRead | undefined {
    return this.#read.find((read) => read.set === set);
  }

  /**
   * Reads the rows of the sets again when the sets or the rows changed, and keeps the rows whose
   * number may have changed for the drawing of the rows attached
   */
  refresh(): void {
    const sets = this.#sets;
    const revision = this.#reader.revision;
    if (!sets || (sets.version === this.#version && revision === this.#revision)) return;
    const rowsChanged = revision !== this.#revision;
    this.#version = sets.version;
    this.#revision = revision;
    // The rows read before the last reading are let go of: a box not taken in since reads its
    // rows again whole
    for (const read of this.#read) read.previous = undefined;
    const before = new Map(this.#read.map((read) => [read.set, read]));
    const next: SetRows[] = [];
    const changed: Int32Array[] = [];
    for (const set of sets.list()) {
      const known = before.get(set);
      before.delete(set);
      if (known && !(rowsChanged && this.#stale(known))) {
        next.push(known);
        continue;
      }
      const read = this.#rowsOf(set, known);
      next.push(read);
      if (!known) changed.push(read.refs);
      // Rows deleted only: the rows whose number may change are those deleted
      else if (read.previous === known && read.gone) changed.push(read.gone);
      else changed.push(onlyIn(known.refs, read.bits), onlyIn(read.refs, known.bits));
    }
    for (const gone of before.values()) changed.push(gone.refs);
    const same = next.length === this.#read.length && next.every((r, i) => r === this.#read[i]);
    this.#read = next;
    if (!same) this.#numbers = numbersOf(next);
    if (this.#attached > 0) this.#keep(changed);
  }

  /** Keeps rows for the drawing of the rows: each once when some are kept already */
  #keep(changed: Int32Array[]): void {
    if (changed.every((refs) => refs.length === 0)) return;
    if (!this.#pendingOnce && this.#pending.length === 0) {
      this.#pending = changed;
      return;
    }
    const once = this.#pendingOnce ?? new Set<number>();
    for (const refs of [...this.#pending, ...changed]) {
      for (let i = 0; i < refs.length; i++) once.add(refs[i]);
    }
    this.#pending = [];
    this.#pendingOnce = once;
  }

  /** The number of the set a row is framed by: the last set with frames of it (0 for none) */
  numberOf(ref: number): number {
    const { least, numbers } = this.#numbers;
    const at = ref - least;
    return at >= 0 && at < numbers.length ? numbers[at] : 0;
  }

  /** Counts a value of the state of a group written: whether it has a number before and after */
  written(bytes: Uint16Array, before: number, after: number): void {
    const was = (before & ROW_STATE_HIGHLIGHT_MASK) !== 0;
    const now = (after & ROW_STATE_HIGHLIGHT_MASK) !== 0;
    if (was !== now) this.#lit.set(bytes, (this.#lit.get(bytes) ?? 0) + (now ? 1 : -1));
  }

  /** Whether the state of a group marks a row with a number */
  holds(bytes: Uint16Array): boolean {
    return (this.#lit.get(bytes) ?? 0) > 0;
  }

  /**
   * Whether the rows of a set may have changed: the rows it keeps are other than they were (one
   * deleted), or an ID without a row has one now
   */
  #stale(read: SetRows): boolean {
    const now = this.#store.rowsOfFeatureSet(read.rows);
    if (now !== read.refs && !sameRefs(now, read.refs)) return true;
    for (const id of read.missing) if (this.#reader.refOfId(id) !== undefined) return true;
    return false;
  }

  /**
   * Reads the rows of a set: those of a set of rows the layer made as it holds them, with the IDs
   * of its rows deleted since it was made looked up again; every ID of another set looked up. A
   * set read before is read from the rows it was read as (a set of rows the layer made, which
   * keeps the IDs of its rows deleted) and the IDs it had no row for, so that a row deleted from a
   * large set of IDs looks up the IDs of the rows deleted and not every ID of the set. When none of
   * those IDs has a row (rows deleted only), the rows left are those read before without the rows
   * deleted, and their bits those read before with the bits of the rows deleted cleared
   */
  #rowsOf(set: HighlightSet, known?: SetRows): SetRows {
    const missing: string[] = [];
    let found: Int32Array;
    const own = this.#store.rowsOfOwnFeatureSet(known ? known.rows : set.ids);
    if (own) {
      const back: number[] = [];
      for (const id of known ? [...own.copied, ...known.missing] : own.copied) {
        const ref = this.#reader.refOfId(id);
        if (ref === undefined) missing.push(id);
        else back.push(ref);
      }
      if (known && back.length === 0) {
        const gone = own.copiedRefs;
        const kept = RowBits.bitsWithout(known.bits, gone);
        const rows = this.#store.featureSetOfRows(own.refs, kept);
        const refs = this.#store.rowsOfFeatureSet(rows);
        return { set, rows, refs, bits: new RowBits(refs, kept), missing, previous: known, gone };
      }
      found = own.refs;
      if (back.length > 0) {
        found = new Int32Array(own.refs.length + back.length);
        found.set(own.refs);
        found.set(back, own.refs.length);
      }
    } else {
      const refs: number[] = [];
      for (const id of set.ids.iterate()) {
        const ref = this.#reader.refOfId(id);
        if (ref === undefined) missing.push(id);
        else refs.push(ref);
      }
      found = Int32Array.from(refs);
    }
    const rows = this.#store.featureSetOfRows(found);
    const refs = this.#store.rowsOfFeatureSet(rows);
    return {
      set,
      rows,
      refs,
      bits: new RowBits(refs),
      missing,
      previous: undefined,
      gone: undefined,
    };
  }
}

/** The number of the set each row of the sets read is framed by: the last set with frames of it */
function numbersOf(read: readonly SetRows[]): SetNumbers {
  let least = Number.POSITIVE_INFINITY;
  let most = Number.NEGATIVE_INFINITY;
  for (const { set, refs } of read) {
    if (!set.frames) continue;
    for (let i = 0; i < refs.length; i++) {
      if (refs[i] < least) least = refs[i];
      if (refs[i] > most) most = refs[i];
    }
  }
  if (least > most) return NO_NUMBERS;
  const numbers = new Uint8Array(most - least + 1);
  for (const { set, refs } of read) {
    if (!set.frames) continue;
    for (let i = 0; i < refs.length; i++) numbers[refs[i] - least] = set.number;
  }
  return { least, numbers };
}

/** The references of one list that the bits of another do not hold */
function onlyIn(refs: Int32Array, other: RowBits): Int32Array {
  const out: number[] = [];
  for (let i = 0; i < refs.length; i++) if (!other.has(refs[i])) out.push(refs[i]);
  return Int32Array.from(out);
}

/** Whether two lists of references are the same */
function sameRefs(a: Int32Array, b: Int32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
