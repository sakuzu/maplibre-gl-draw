// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the drawing of the rows (`table-retained.ts`) reads of this client to write the bytes of
 * the state of the rows: what it hides and what it selects, read in every frame, and the rows whose
 * bytes that changed
 *
 * @internal
 */

import type { DocumentAccess } from '../../store/document-access.js';
import type { SelectionType } from '../../store/types.js';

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

  constructor(refs: Int32Array) {
    this.refs = refs;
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
}

/**
 * What this client hides and selects: the ids of the features, groups and layers it hides, the
 * rows of the features it selects, and the ids of the groups and layers it selects
 *
 * @internal
 */
export interface ClientState {
  readonly hiddenFeatures: Set<string>;
  readonly hiddenGroups: Set<string>;
  readonly hiddenLayers: Set<string>;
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
    'listHidden' | 'getLayer' | 'getGroup' | 'getSelection' | 'rowsOfFeatureSet'
  >,
  before: ClientState,
  read: SelectionRead,
): { next: ClientState; read: SelectionRead; groupsChanged: boolean } {
  let next = emptyClientState();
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
 * Calls `byId` with the features hidden or shown, and `byRef` with the rows selected or no longer
 * selected, between what this client hid and selected and what it hides and selects now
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

/** Whether two sets hold the same values */
function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}
