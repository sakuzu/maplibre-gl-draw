// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Where the rows a change placed or deleted were before it, and where the items it moved were:
 * the places of the rows of the change being built (noted while the changes are noted in the
 * words of the features), and the positions before and after of the items moved, counted from
 * the order now
 */

import { countWork, type WorkCounts } from '../../../shared/work-counts.js';
import type {
  FeatureRowField,
  FeatureTables,
  StoreChange as RowChange,
  Store as RowStore,
} from '../../../store/built-in/types.js';
import type { ItemPosition } from '../../../store/document-access.js';
import type { StoreChange } from '../../../store/types.js';
import { type Notes, notesOf } from './notes.js';
import { comparePlaced, type Placed } from './order.js';
import type { OrderReads } from './order-reads.js';
import type { PlaceReads } from './place-reads.js';
import {
  addPlaced,
  countBehind,
  type MoveIndex,
  mergeRowPlaces,
  newRowPlaces,
  notePlaceBefore,
  type PlacedColumns,
  type RowPlaces,
} from './row-places.js';

/** The places before a change, and the positions before of the items it moved (see the head) */
export function createMovesBefore(
  store: RowStore,
  tables: FeatureTables,
  counts: WorkCounts | undefined,
  places: PlaceReads,
  order: OrderReads,
  wanted: () => boolean,
) {
  const { readPlaces } = places;
  const { countMembers, countOf, placedOf, getItemPosition } = order;

  /**
   * Where the rows the change being built placed or deleted were before it, noted while the
   * changes are noted in the words of the features (null while none is noted)
   */
  let rowPlaces: RowPlaces | null = null;

  /**
   * The places the rows given are in now, read at once, for those that `target` has not noted
   * (and that the change being built did not create, as `createdNow` says): null for none
   */
  const readPlacesToNote = (
    refs: ArrayLike<number>,
    target: RowPlaces | null,
    createdNow: ((id: string) => boolean) | null,
  ): {
    rows: Int32Array;
    ids: string[];
    fields: ReadonlyMap<FeatureRowField, readonly unknown[]>;
  } | null => {
    const rows: number[] = [];
    const ids: string[] = [];
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      if (target?.at.has(ref)) continue;
      const id = tables.getRowId(ref);
      if (id === undefined || createdNow?.(id) === true) continue;
      rows.push(ref);
      ids.push(id);
    }
    if (rows.length === 0) return null;
    const read = Int32Array.from(rows);
    return { rows: read, ids, fields: readPlaces(read) };
  };

  /** Notes the places read as where the rows were before the change (see `readPlacesToNote`) */
  const notePlacesRead = (
    read: NonNullable<ReturnType<typeof readPlacesToNote>>,
    target: RowPlaces,
    gone: boolean,
  ): void => {
    const parents = read.fields.get('parent') ?? [];
    const keys = read.fields.get('orderKey') ?? [];
    for (let i = 0; i < read.rows.length; i++) {
      notePlaceBefore(
        target,
        read.rows[i],
        read.ids[i],
        String(parents[i]),
        String(keys[i] ?? ''),
        gone,
      );
    }
  };

  /** Notes where the rows a write placed were before it (see `placesBeforeWrite`) */
  const notePlacesWritten = (read: ReturnType<typeof readPlacesToNote>): void => {
    if (!read) return;
    rowPlaces ??= newRowPlaces();
    notePlacesRead(read, rowPlaces, false);
  };

  /**
   * Notes where the rows a change of the Store deleted were, while they are read by their
   * references: only for a change that moves items (a deletion alone reads nothing)
   */
  const notePlacesDeleted = (
    change: RowChange,
    target: RowPlaces | null,
    moves: boolean,
  ): RowPlaces | null => {
    if (!wanted() || change.reset || !change.rows) return target;
    if (!moves && (target === null || target.refs.length === 0)) return target;
    let out = target;
    for (const rows of change.rows.layers.values()) {
      if (rows.deleted.length === 0) continue;
      out ??= newRowPlaces();
      for (const ref of rows.deleted) {
        const at = out.at.get(ref);
        if (at !== undefined) out.gone[at] = 1;
      }
      const read = readPlacesToNote(rows.deleted, out, null);
      if (read) notePlacesRead(read, out, true);
    }
    return out;
  };

  /** The number of the items of a container now that are behind an item, by its key and its ID */
  const countBehindNow = (container: string, item: Placed): number => {
    let lo = 0;
    let hi = countOf(container);
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const at = placedOf(container, mid, mid + 1)[0];
      if (!at) break;
      if (comparePlaced(at, item) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  /**
   * Where an item was before the change of the notes: its container and its key (undefined for
   * an item the change created, or one that is not there)
   */
  const placeBefore = (
    notes: Notes,
    id: string,
  ): { container: string; key: string } | undefined => {
    const moved = notes.groupsDeleted.get(id) ?? notes.groupsMoved.get(id);
    if (moved) return { container: moved.layerId, key: moved.key };
    const group = store.getGroup(id);
    if (group) {
      if (notes.groupsCreated?.has(id)) return undefined;
      return { container: group.layerId, key: group.orderKey };
    }
    if (notes.created.has(id)) return undefined;
    const ref = tables.getRowRef(id);
    if (ref === undefined) return undefined;
    const places = notes.places;
    const at = places?.at.get(ref);
    if (places && at !== undefined)
      return { container: places.containers[at], key: places.keys[at] };
    // A row the change did not place is where it was
    const fields = tables.readValues(Int32Array.of(ref), ['parent', 'orderKey']).fields;
    return {
      container: String(fields.get('parent')?.[0]),
      key: String(fields.get('orderKey')?.[0] ?? ''),
    };
  };

  /**
   * The items the change of the notes put in each container and took out of it (see
   * `MoveIndex`), made once: from the rows it placed, deleted and created, and from the groups
   * whose place changed or that became items of their layers or stopped being items (a group is
   * an item of its layer while it holds a feature)
   */
  const moveIndexOf = (notes: Notes): MoveIndex => {
    if (notes.moveIndex) return notes.moveIndex;
    const entered = new Map<string, PlacedColumns>();
    const left = new Map<string, PlacedColumns>();
    /** By container: the rows that came in less the rows that went out */
    const gained = new Map<string, number>();
    const gain = (container: string, by: number): void => {
      gained.set(container, (gained.get(container) ?? 0) + by);
    };
    const places = notes.places;
    // The rows there now, whose places are read at once: those placed, and those created
    const refs: number[] = [];
    const ids: string[] = [];
    const from: number[] = [];
    if (places) {
      for (let i = 0; i < places.refs.length; i++) {
        if (places.gone[i] === 1 || tables.getRowId(places.refs[i]) === undefined) {
          // Gone: out of the container it was in
          addPlaced(left, places.containers[i], places.ids[i], places.keys[i]);
          gain(places.containers[i], -1);
          continue;
        }
        refs.push(places.refs[i]);
        ids.push(places.ids[i]);
        from.push(i);
      }
    }
    for (const [id, ref] of notes.created) {
      if (places?.at.has(ref) || tables.getRowId(ref) === undefined) continue;
      refs.push(ref);
      ids.push(id);
      from.push(-1);
    }
    if (refs.length > 0) {
      const now = readPlaces(Int32Array.from(refs));
      const parents = now.get('parent') ?? [];
      const keys = now.get('orderKey') ?? [];
      for (let k = 0; k < refs.length; k++) {
        const container = String(parents[k]);
        const key = String(keys[k] ?? '');
        const i = from[k];
        if (places && i >= 0) {
          const before = places.containers[i];
          if (before === container && places.keys[i] === key) continue;
          addPlaced(left, before, ids[k], places.keys[i]);
          if (before !== container) gain(before, -1);
        }
        addPlaced(entered, container, ids[k], key);
        if (i < 0 || places?.containers[i] !== container) gain(container, 1);
      }
    }
    // The groups: those placed, created or deleted, and those whose features came or went
    const groups = new Set<string>([...notes.groupsMoved.keys(), ...notes.groupsDeleted.keys()]);
    for (const id of notes.groupsCreated ?? []) groups.add(id);
    for (const container of gained.keys()) {
      if (notes.groupsDeleted.has(container) || store.getGroup(container)) groups.add(container);
    }
    for (const id of groups) {
      const now = store.getGroup(id);
      const was =
        notes.groupsDeleted.get(id) ??
        notes.groupsMoved.get(id) ??
        (now && !notes.groupsCreated?.has(id) ? { layerId: now.layerId, key: now.orderKey } : null);
      const membersNow = now ? countMembers(id) : 0;
      const wasItem = was !== null && membersNow - (gained.get(id) ?? 0) > 0;
      const isItem = now !== undefined && membersNow > 0;
      if (wasItem && isItem && was.layerId === now.layerId && was.key === now.orderKey) continue;
      if (wasItem) addPlaced(left, was.layerId, id, was.key);
      if (isItem) addPlaced(entered, now.layerId, id, now.orderKey);
    }
    countWork(counts, 'objectsCreated', 2 + entered.size + left.size);
    notes.moveIndex = { entered, left };
    return notes.moveIndex;
  };

  /**
   * Where an item was before the change of the notes, counted from the order now: the items now
   * behind its place before, less those that came in behind it, and with those that went out
   * from behind it
   */
  const positionBefore = (notes: Notes, id: string): ItemPosition | undefined => {
    const place = placeBefore(notes, id);
    if (!place) return undefined;
    const item: Placed = { id, key: place.key };
    const { entered, left } = moveIndexOf(notes);
    const index =
      countBehindNow(place.container, item) -
      countBehind(entered.get(place.container), item) +
      countBehind(left.get(place.container), item);
    return { containerId: place.container, index };
  };

  /**
   * Counts the positions before and after of the items a change moved now, before a later write
   * changes the order: for a change told after the one being told, or before a write while it is
   * told
   */
  const fixMoves = (change: StoreChange): void => {
    const notes = notesOf(change);
    if (!notes || notes.fixedMoves) return;
    const before = new Map<string, ItemPosition | undefined>();
    const after = new Map<string, ItemPosition | undefined>();
    const fix = (id: string): void => {
      if (before.has(id)) return;
      before.set(id, positionBefore(notes, id));
      after.set(id, getItemPosition(id));
    };
    for (const id of notes.moved.keys()) fix(id);
    for (const { id, feature, previous } of change.features?.updated ?? []) {
      if (previous.layerId !== feature.layerId || previous.groupId !== feature.groupId) fix(id);
    }
    for (const id of notes.groupsMoved.keys()) fix(id);
    notes.fixedMoves = { before, after };
  };

  /**
   * Where the rows a write is about to place are, while the changes are noted in the words of
   * the features (the rows the change being built created left out, as `createdNow` says): read
   * before the write, noted once it applied (see `notePlacesWritten`)
   */
  const placesBefore = (
    refs: ArrayLike<number>,
    createdNow: (id: string) => boolean,
  ): ReturnType<typeof readPlacesToNote> =>
    wanted() ? readPlacesToNote(refs, rowPlaces, createdNow) : null;

  /** The places of the rows of the change being built, taken as it is told (null for none) */
  const takeRowPlaces = (): RowPlaces | null => {
    const places = rowPlaces;
    rowPlaces = null;
    return places;
  };

  /** Adds the places of the rows of a change written elsewhere to those of the change being built */
  const mergeIntoRowPlaces = (from: RowPlaces): void => {
    rowPlaces ??= newRowPlaces();
    mergeRowPlaces(rowPlaces, from);
  };

  /** Notes where the rows a change of the Store of the instance deleted were (see `notePlacesDeleted`) */
  const noteDeletedInRowPlaces = (change: RowChange, moves: boolean): void => {
    rowPlaces = notePlacesDeleted(change, rowPlaces, moves);
  };

  return {
    placesBefore,
    notePlacesWritten,
    notePlacesDeleted,
    takeRowPlaces,
    mergeIntoRowPlaces,
    noteDeletedInRowPlaces,
    positionBefore,
    fixMoves,
  };
}

/** The places before a change (see `createMovesBefore`) */
export type MovesBefore = ReturnType<typeof createMovesBefore>;
