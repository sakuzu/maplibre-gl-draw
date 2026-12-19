// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** What a change told by the layer over the Store did, in the words of the features */

import type {
  DeletedRowsToken,
  LayerRowsChange,
  RowValues,
} from '../../../store/built-in/types.js';
import type { Feature, StoreChange } from '../../../store/types.js';
import type { FixedMoves, MoveIndex, RowPlaces } from './row-places.js';

/**
 * What a change told to the subscribers of the layer did, in the words of the features: kept
 * with the change, in a field that is not enumerable, so that the change reads, copies and
 * compares as before
 */
export const NOTES = Symbol('the notes of a change');

/** A feature a change wrote, by its ID: the reference of its row */
export type NotedRows = Map<string, number>;

/** What the layer notes of a change (see `ChangeSummary`) */
export interface Notes {
  operationId: number | undefined;
  hasMoreParts: boolean;
  stopped: boolean;
  /** Whether the features were noted (only while the changes are read in their words) */
  features: boolean;
  /**
   * Whether the change replaces the whole document: what it took out and what it wrote are
   * noted apart, so that a feature written again with its ID is in both
   */
  reset: boolean;
  readonly created: NotedRows;
  readonly updated: NotedRows;
  readonly moved: NotedRows;
  readonly deleted: Set<string>;
  /** The groups that moved, with the place each had before */
  readonly groupsMoved: Map<string, { layerId: string; key: string }>;
  layerOrder: { order: string[]; previous: string[] } | undefined;
  metadataKeys: Set<string> | undefined;
  valuesBefore: ReadonlyMap<string, RowValues> | undefined;
  askedBy: unknown;
  /**
   * The tokens that keep the rows the change deleted, held until the change is told (for a
   * change whose values before a watcher asked for), and whether one who reads the change took
   * them (see `ChangeSummary.claimDeletedRows`)
   */
  tokens: DeletedRowsToken[];
  claimed: boolean;
  /** Whether the change wrote whole geometries (see `DocumentOperations.markWholeGeometry`) */
  wholeGeometry: boolean;
  /** The rows the change wrote whole geometries of, when not every geometry it wrote */
  wholeRows: Int32Array[];
  /**
   * The rows each transaction of the change wrote, by layer, as the Store told them (the
   * references of the rows created, updated and deleted, and the fields written)
   */
  readonly rowsWritten: { readonly layerId: string; readonly rows: LayerRowsChange }[];
  /** The groups deleted, with the layer and the key of the place each had */
  readonly groupsDeleted: Map<string, { layerId: string; key: string }>;
  /** The groups created (null for none) */
  groupsCreated: Set<string> | null;
  /**
   * Where the rows the change placed or deleted were before it, given to the change when it is
   * told (null for none): what the positions before of its moves are counted from
   */
  places: RowPlaces | null;
  /** The items that entered and left each container, made when a position before is first asked */
  moveIndex: MoveIndex | null;
  /**
   * The positions before and after of the items the change moved, counted before a later write
   * changed the order (null while they are counted from the order now)
   */
  fixedMoves: FixedMoves | null;
}

export function newNotes(): Notes {
  return {
    operationId: undefined,
    hasMoreParts: false,
    stopped: false,
    features: false,
    reset: false,
    created: new Map(),
    updated: new Map(),
    moved: new Map(),
    deleted: new Set(),
    groupsMoved: new Map(),
    layerOrder: undefined,
    metadataKeys: undefined,
    valuesBefore: undefined,
    askedBy: null,
    tokens: [],
    claimed: false,
    wholeGeometry: false,
    wholeRows: [],
    rowsWritten: [],
    groupsDeleted: new Map(),
    groupsCreated: null,
    places: null,
    moveIndex: null,
    fixedMoves: null,
  };
}

/** The notes of a change, or undefined when it has none */
export function notesOf(change: StoreChange): Notes | undefined {
  return (change as { [NOTES]?: Notes })[NOTES];
}

/** The notes of a change, made for it when it has none */
export function notesFor(change: StoreChange): Notes {
  const known = (change as { [NOTES]?: Notes })[NOTES];
  if (known) return known;
  const notes = newNotes();
  Object.defineProperty(change, NOTES, { value: notes, enumerable: false });
  return notes;
}

/**
 * A feature created: one deleted before it in the change and created again is updated, but in a
 * change that replaces the whole document, where it stays deleted and is created too
 */
export function noteCreated(notes: Notes, id: string, ref: number): void {
  if (!notes.reset && notes.deleted.delete(id)) notes.updated.set(id, ref);
  else notes.created.set(id, ref);
}

/** A feature whose values changed (not one the change created) */
export function noteUpdated(notes: Notes, id: string, ref: number): void {
  if (!notes.created.has(id)) notes.updated.set(id, ref);
}

/** A feature put in another place (not one the change created) */
export function noteMoved(notes: Notes, id: string, ref: number): void {
  if (!notes.created.has(id)) notes.moved.set(id, ref);
}

/** A feature deleted: one the change created is in none of the sets */
export function noteDeleted(notes: Notes, id: string): void {
  notes.updated.delete(id);
  notes.moved.delete(id);
  if (!notes.created.delete(id)) notes.deleted.add(id);
}

/**
 * A feature a change that replaces the whole document took out: deleted, whatever the change
 * writes with its ID
 */
export function noteTakenOut(notes: Notes, id: string): void {
  notes.reset = true;
  notes.updated.delete(id);
  notes.moved.delete(id);
  notes.deleted.add(id);
}

/** Adds the notes of a change to those of the change being built */
export function mergeNotes(target: Notes, from: Notes): void {
  if (from.operationId !== undefined) {
    target.operationId = from.operationId;
    target.hasMoreParts = from.hasMoreParts;
    target.stopped = from.stopped;
  }
  if (from.features) target.features = true;
  // What a replacement took out stays deleted, whatever the change being built wrote with its ID
  for (const id of from.deleted) {
    if (from.reset) noteTakenOut(target, id);
    else noteDeleted(target, id);
  }
  // What a replacement of the whole document writes is created, besides what it took out
  if (from.reset) target.reset = true;
  for (const [id, ref] of from.created) noteCreated(target, id, ref);
  for (const [id, ref] of from.updated) noteUpdated(target, id, ref);
  for (const [id, ref] of from.moved) noteMoved(target, id, ref);
  for (const [id, place] of from.groupsMoved) {
    if (!target.groupsMoved.has(id)) target.groupsMoved.set(id, place);
  }
  if (from.layerOrder) {
    target.layerOrder = target.layerOrder
      ? { order: from.layerOrder.order, previous: target.layerOrder.previous }
      : from.layerOrder;
  }
  if (from.metadataKeys) {
    target.metadataKeys ??= new Set();
    for (const key of from.metadataKeys) target.metadataKeys.add(key);
  }
  if (from.valuesBefore) target.valuesBefore = from.valuesBefore;
  if (from.askedBy !== null) target.askedBy = from.askedBy;
  // The tokens go with the notes they are merged into, once
  for (const token of from.tokens.splice(0)) target.tokens.push(token);
  if (from.wholeGeometry) target.wholeGeometry = true;
  for (const rows of from.wholeRows.splice(0)) target.wholeRows.push(rows);
  for (const rows of from.rowsWritten.splice(0)) target.rowsWritten.push(rows);
  for (const [id, place] of from.groupsDeleted) {
    if (!target.groupsDeleted.has(id)) target.groupsDeleted.set(id, place);
  }
  if (from.groupsCreated) {
    target.groupsCreated ??= new Set();
    for (const id of from.groupsCreated) target.groupsCreated.add(id);
  }
}

/** Whether a feature changed in a value other than its place */
export function valuesChanged(feature: Feature, previous: Feature): boolean {
  const a = feature as unknown as Record<string, unknown>;
  const b = previous as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (key === 'layerId' || key === 'groupId') continue;
    if (a[key] !== b[key]) return true;
  }
  return false;
}

/**
 * Notes the features a change of the instance wrote (`features` of the change) in the notes of
 * the change being built, while the changes are noted in the words of the features
 *
 * @param rowRefOf - The reference of the row of a feature now
 */
export function noteFeaturesWritten(
  change: StoreChange,
  target: StoreChange,
  rowRefOf: (id: string) => number | undefined,
): void {
  if (!change.features) return;
  const notes = notesFor(target);
  notes.features = true;
  for (const feature of change.features.created ?? []) {
    const ref = rowRefOf(feature.id);
    if (ref !== undefined) noteCreated(notes, feature.id, ref);
  }
  for (const { id, feature, previous } of change.features.updated ?? []) {
    const ref = rowRefOf(id);
    if (ref === undefined) continue;
    const placeChanged =
      previous.layerId !== feature.layerId || previous.groupId !== feature.groupId;
    if (placeChanged) noteMoved(notes, id, ref);
    if (valuesChanged(feature, previous) || (!placeChanged && !notes.moved.has(id))) {
      noteUpdated(notes, id, ref);
    }
  }
  for (const feature of change.features.deleted ?? []) noteDeleted(notes, feature.id);
}
