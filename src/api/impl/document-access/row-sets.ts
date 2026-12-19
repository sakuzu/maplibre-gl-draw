// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The sets of IDs the layer over the Store hands out, held weakly and told the rows deleted */

import { countWork, type WorkCounts } from '../../../shared/work-counts.js';
import type { FeatureTables, StoreChange as RowChange } from '../../../store/built-in/types.js';
import type { RowRefBits } from '../../../store/document-access.js';
import type { SelectionType } from '../../../store/types.js';
import type { IdSet } from '../../model.js';
import { makeIdSet } from '../id-set.js';
import { RowIdSet, type RowIds } from '../row-id-set.js';
import type { NotedRows } from './notes.js';

/** A weak reference to an object: it does not keep the object from being collected */
export interface WeakReference<T extends object> {
  deref(): T | undefined;
}

/** The global `WeakRef` of the engines the library runs on (its types come after ES2020) */
export interface WeakReferences {
  readonly WeakRef: new <T extends object>(target: T) => WeakReference<T>;
}

/** Whether a value is a set of IDs read through its methods (not an array or another iterable) */
function isIdSet(value: Iterable<string> | IdSet): value is IdSet {
  return typeof (value as Partial<IdSet>).iterate === 'function' && !Array.isArray(value);
}

/** A set of IDs (a copy of them) without those `leaves` says leave it; the set itself for none */
function idSetWithout(ids: IdSet, leaves: (id: string) => boolean): IdSet {
  const kept: string[] = [];
  for (const id of ids.iterate()) if (!leaves(id)) kept.push(id);
  return kept.length === ids.count() ? ids : makeIdSet(kept);
}

/** References, each once, in the order they come first (the array itself when none repeats) */
export function uniqueRefs(refs: Int32Array): Int32Array {
  if (refs.length < 2) return refs;
  let least = refs[0];
  let most = refs[0];
  for (let i = 1; i < refs.length; i++) {
    if (refs[i] < least) least = refs[i];
    else if (refs[i] > most) most = refs[i];
  }
  const seen = new Uint32Array(((most - least) >>> 5) + 1);
  // Made at the first reference that repeats: until then, the references are the array itself
  let out: Int32Array | null = null;
  let count = 0;
  for (let i = 0; i < refs.length; i++) {
    const at = refs[i] - least;
    const bit = 1 << (at & 31);
    if ((seen[at >>> 5] & bit) !== 0) {
      if (!out) {
        out = new Int32Array(refs.length);
        out.set(refs.subarray(0, count));
      }
      continue;
    }
    seen[at >>> 5] |= bit;
    if (out) out[count] = refs[i];
    count += 1;
  }
  return out ? out.slice(0, count) : refs;
}

/**
 * The sets of the rows the layer hands out: the sets of IDs of the changes and the sets of the
 * features this client selects, held weakly and told the rows each change deletes
 */
export function createRowSets(tables: FeatureTables, counts: WorkCounts | undefined) {
  /** How many changes were told, for the sets the state of this client holds */
  const told = { count: 0 };
  const rowIds: RowIds = {
    getRowId: (ref) => tables.getRowId(ref),
    getRowRef: (id) => tables.getRowRef(id),
    told,
  };

  /**
   * The sets of the rows handed out, held weakly: told the rows each change deletes, so that each
   * keeps the IDs it was given
   */
  const liveSets = new Set<WeakReference<RowIdSet>>();

  let setsMade = 0;

  /** The sets handed out that are still there (the others are left out) */
  const forgetGoneSets = (): void => {
    for (const held of liveSets) if (!held.deref()) liveSets.delete(held);
  };

  /** A set of the rows noted, in the order they were noted */
  const setOfRows = (rows: NotedRows): IdSet => {
    const set = new RowIdSet(rowIds, Int32Array.from(rows.values()));
    countWork(counts, 'objectsCreated', 2);
    if (rows.size > 0) {
      setsMade += 1;
      if (setsMade % 256 === 0) forgetGoneSets();
      liveSets.add(new (globalThis as unknown as WeakReferences).WeakRef(set));
    }
    return set;
  };

  /**
   * The rows a change created or wrote back reach the sets of features the state of this client
   * holds (`held`, each once), told of every change (see `RowIdSet.follows`): one that copied the
   * ID of a row created holds it by the reference it has now, or as a row it holds again when the
   * reference is the same, and one that copied the ID of a row written back with its reference
   * (told as updated) holds it again. The IDs of the rows created are read once, and only when a
   * set copied any; the rows updated are looked up in the IDs a set copied
   */
  const rowsArriveInSets = (change: RowChange, held: readonly IdSet[]): void => {
    told.count += 1;
    const copying: RowIdSet[] = [];
    for (const set of new Set(held)) {
      if (!(set instanceof RowIdSet && set.readsFrom(rowIds))) continue;
      countWork(counts, 'rowsTouched', set.follows());
      if (set.holdsCopies) copying.push(set);
    }
    if (copying.length === 0 || !change.rows) return;
    for (const rows of change.rows.layers.values()) {
      if (rows.updated.length > 0) {
        countWork(counts, 'rowsTouched', rows.updated.length);
        for (const set of copying) set.rowsBack(rows.updated);
      }
      if (rows.created.length === 0) continue;
      const ids = Array.from(rows.created, (ref) => tables.getRowId(ref));
      countWork(counts, 'rowsTouched', ids.length);
      for (const set of copying) set.rowsCreated(rows.created, ids);
    }
  };

  /** The rows a change deleted leave the sets handed out: each copies the IDs of its own */
  const rowsLeaveSets = (change: RowChange): void => {
    if (liveSets.size === 0 || !change.rows) return;
    const lists: Int32Array[] = [];
    let count = 0;
    for (const rows of change.rows.layers.values()) {
      if (rows.deleted.length === 0) continue;
      lists.push(rows.deleted);
      count += rows.deleted.length;
    }
    if (count === 0) return;
    for (const held of liveSets) {
      const set = held.deref();
      if (!set) {
        liveSets.delete(held);
        continue;
      }
      countWork(counts, 'objectsCreated', set.rowsDeleted(lists, count));
    }
  };

  /**
   * A set of the rows of features, held weakly as the sets of a change are: told the rows each
   * change deletes, so that it keeps the IDs it was given
   *
   * @param refs - The references of the rows, each once (the set keeps them as they are)
   * @param bits - The bits of those references made already, which the set keeps as they are
   */
  const featureSetOfRows = (refs: Int32Array, bits?: RowRefBits): IdSet => {
    const set = new RowIdSet(rowIds, refs, bits);
    countWork(counts, 'objectsCreated');
    if (refs.length > 0) {
      setsMade += 1;
      if (setsMade % 256 === 0) forgetGoneSets();
      liveSets.add(new (globalThis as unknown as WeakReferences).WeakRef(set));
    }
    return set;
  };

  /** The references of the rows of the features of IDs, in the order given, each once */
  const featureRowsOf = (ids: Iterable<string>): Int32Array => {
    let refs = new Int32Array(16);
    let count = 0;
    for (const id of ids) {
      const ref = typeof id === 'string' ? tables.getRowRef(id) : undefined;
      if (ref === undefined) continue;
      if (count === refs.length) {
        const grown = new Int32Array(refs.length * 2);
        grown.set(refs);
        refs = grown;
      }
      refs[count++] = ref;
    }
    countWork(counts, 'objectsCreated');
    return uniqueRefs(count === refs.length ? refs : refs.slice(0, count));
  };

  /**
   * The references of the rows the features of a set are now, in the order of the set: those of a
   * set of rows this layer made as it holds them, the others read by their IDs
   */
  const rowsOfFeatureSet = (ids: IdSet): Int32Array =>
    ids instanceof RowIdSet && ids.readsFrom(rowIds) ? ids.rowRefs() : featureRowsOf(ids.iterate());

  /**
   * For a set of rows this layer made, the references of its rows that are there now, and the IDs
   * and the references of its rows deleted since it was made; undefined for any other set
   */
  const rowsOfOwnFeatureSet = (
    ids: IdSet,
  ): { refs: Int32Array; copied: readonly string[]; copiedRefs: Int32Array } | undefined =>
    ids instanceof RowIdSet && ids.readsFrom(rowIds)
      ? { refs: ids.rowRefs(), copied: ids.copiedIds(), copiedRefs: ids.copiedRefs() }
      : undefined;

  /** A set of rows this layer made (throws for another set) */
  const ownSet = (ids: IdSet): RowIdSet => {
    if (ids instanceof RowIdSet && ids.readsFrom(rowIds)) return ids;
    throw new Error('Not a set of rows this layer made');
  };

  /**
   * A set of rows this layer made again (see `RowIdSet.remade`): its IDs `keeps` keeps, then the
   * rows added it does not hold, an ID whose row is not there kept with the ID it copied; the set
   * itself when nothing changes
   */
  const ownSetKept = (
    from: RowIdSet,
    keeps: Parameters<RowIdSet['remade']>[0],
    added?: Int32Array,
  ): IdSet => {
    const set = from.remade(keeps, added);
    if (set === from) return from;
    countWork(counts, 'objectsCreated');
    if (set.count() > 0) {
      setsMade += 1;
      if (setsMade % 256 === 0) forgetGoneSets();
      liveSets.add(new (globalThis as unknown as WeakReferences).WeakRef(set));
    }
    return set;
  };

  /**
   * The set of rows of a set this layer made without those of another, in its order: made of the
   * references it was made with (its rows deleted since included, with the IDs it copied of them),
   * so that it holds a row as that set does, one brought back included
   */
  const featureSetWithoutRows = (ids: IdSet, leftOut: IdSet): IdSet => {
    const from = ownSet(ids);
    const set = featureSetOfRows(from.refsWithout(ownSet(leftOut))) as RowIdSet;
    set.takeCopiesOf(from);
    return set;
  };

  /**
   * A set of rows this layer made with the rows added it does not hold, at the end, each once (a
   * new one of the rows added for none): its IDs whose rows are not there kept as `ownSetKept`
   * keeps them
   */
  const featureSetWithRows = (ids: IdSet | null, added: Int32Array): IdSet => {
    if (!ids) return featureSetOfRows(uniqueRefs(added));
    return ownSetKept(ownSet(ids), () => true, added);
  };

  /** For a set of rows this layer made, whether it holds a row by its reference; null otherwise */
  const rowMembershipOf = (ids: IdSet): ((ref: number) => boolean) | null =>
    ids instanceof RowIdSet && ids.readsFrom(rowIds) ? (ref) => ids.holdsRow(ref) : null;

  /**
   * The features of IDs as a set of their rows, in the order given, each once (an ID that names no
   * feature is left out); a set of rows this layer made whose rows are all there is given back
   */
  const featureSetOf = (ids: Iterable<string> | IdSet): IdSet => {
    if (ids instanceof RowIdSet && ids.readsFrom(rowIds)) {
      const refs = ids.rowRefs();
      return refs.length === ids.count() ? ids : featureSetOfRows(refs.slice());
    }
    return featureSetOfRows(featureRowsOf(isIdSet(ids) ? ids.iterate() : ids));
  };

  /**
   * The features of IDs as a set of their rows now, each found by its ID: as `featureSetOf`, but
   * the row of an ID a set of rows this layer made copied is found by that ID, whatever its
   * reference is now (see `RowIdSet.refsFoundByIds`)
   */
  const featureSetFoundByIds = (ids: Iterable<string> | IdSet): IdSet => {
    if (!(ids instanceof RowIdSet && ids.readsFrom(rowIds))) return featureSetOf(ids);
    const refs = ids.refsFoundByIds();
    return refs === null ? ids : featureSetOfRows(uniqueRefs(refs));
  };

  /**
   * The set of features without the IDs `leaves` says leave it, in its order (the set itself when
   * none leaves it). A set of rows this layer made keeps its rows deleted since it was given (see
   * `ownSetKept`); another is read from its rows
   */
  const featureSetWithout = (ids: IdSet, leaves: (id: string) => boolean): IdSet => {
    if (ids instanceof RowIdSet && ids.readsFrom(rowIds)) {
      return ownSetKept(ids, (_ref, _there, idOf) => {
        const id = idOf();
        return id !== undefined && !leaves(id);
      });
    }
    const refs = rowsOfFeatureSet(ids);
    const kept = new Int32Array(refs.length);
    let count = 0;
    for (let i = 0; i < refs.length; i++) {
      const id = tables.getRowId(refs[i]);
      if (id !== undefined && !leaves(id)) kept[count++] = refs[i];
    }
    return featureSetOfRows(kept.slice(0, count));
  };

  /**
   * A set of IDs of a kind of the selection: of the rows of features, or of the IDs given. A set of
   * rows this layer made keeps its rows deleted since it was given (see `ownSetKept`)
   */
  const idSetOf = (type: SelectionType, ids: Iterable<string> | IdSet): IdSet => {
    if (type !== 'feature') return makeIdSet(isIdSet(ids) ? ids.iterate() : ids);
    // A set this layer made is a set of IDs as it is, those whose rows are not there included
    return ids instanceof RowIdSet && ids.readsFrom(rowIds) ? ids : featureSetOf(ids);
  };

  /** A set of IDs of a kind of the selection without the IDs `leaves` says leave it */
  const idSetWithoutOf = (
    type: SelectionType,
    ids: IdSet,
    leaves: (id: string) => boolean,
  ): IdSet => (type === 'feature' ? featureSetWithout(ids, leaves) : idSetWithout(ids, leaves));

  return {
    idSetOf,
    idSetWithoutOf,
    /** How the sets of rows the layer hands out read the IDs of their rows */
    rowIds,
    setOfRows,
    rowsLeaveSets,
    rowsArriveInSets,
    featureSetOfRows,
    featureRowsOf,
    rowsOfFeatureSet,
    rowsOfOwnFeatureSet,
    rowMembershipOf,
    featureSetWithoutRows,
    featureSetWithRows,
    featureSetOf,
    featureSetFoundByIds,
    featureSetWithout,
    ownSetKept,
  };
}

/** The sets of the rows the layer hands out (see `createRowSets`) */
export type RowSets = ReturnType<typeof createRowSets>;
