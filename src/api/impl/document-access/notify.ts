// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The notification of the layer over the Store: its subscribers, the transactions of the
 * instance (how deep they are, the parts of the operations and their ends, the transactions of
 * the Store under them), the changes of the document the writes made and those written to the
 * Store directly, told once per transaction as one change, with its summary in the words of the
 * features. The change of the Store is received here: what it did in the words of the features
 * is read by the reading of the changes, and told from here.
 *
 * The changes of the document are followed by the state of this client (`ClientState`, which
 * the instance gives) here too, in the transaction that tells them, once they are in the change
 * being told: so what the state of this client changes in following them is told in the same
 * change. In a part of an operation, the IDs the parts deleted are kept until the operation
 * ends, and leave the state of this client then, at once. An operation a part of which replaced
 * the whole document (`reset`) lets go, at its end, of every ID that no longer names anything,
 * whether the instance wrote it or it was written to the Store directly.
 */

import { DrawError } from '../../../shared/errors.js';
import type { WorkCounts } from '../../../shared/work-counts.js';
import { countWork } from '../../../shared/work-counts.js';
import { onChangeTold } from '../../../store/built-in/changes.js';
import type {
  FeatureTables,
  StoreChange as RowChange,
  Store as RowStore,
  StoreTransactOptions,
} from '../../../store/built-in/types.js';
import type { ItemPosition } from '../../../store/document-access.js';
import type { FilteredChange, RowFilters } from '../../../store/memory/row-filters.js';
import type { ClientState } from '../../../store/memory/ui-state.js';
import type { StoreChange, UpdateSource } from '../../../store/types.js';
import type { ChangedIds } from '../../model.js';
import { makeIdSet } from '../id-set.js';
import {
  appendChange,
  changesDocument,
  foldMadeAgain,
  isEmptyChange,
  newFolds,
} from './change-parts.js';
import type { ChangeReading } from './change-reading.js';
import type { FeatureCache } from './feature-cache.js';
import type { MatchingRows } from './matching-rows.js';
import type { MovesBefore } from './moves-before.js';
import {
  mergeNotes,
  type Notes,
  newNotes,
  noteCreated,
  noteDeleted,
  noteFeaturesWritten,
  noteMoved,
  notesFor,
  notesOf,
  noteTakenOut,
  noteUpdated,
  valuesChanged,
} from './notes.js';
import type { PointMarkers } from './point-markers.js';
import type { RowSets } from './row-sets.js';
import type { StoreEntry } from './store-entry.js';
import { type ChangeSummary, type ChangeWatch, SUMMARY, summaryOfChange } from './summary.js';

/**
 * The notification of the layer over the Store (see the head of the file)
 */
export function createNotify(
  store: RowStore,
  tables: FeatureTables,
  counts: WorkCounts | undefined,
  client: ClientState,
  storeEntry: StoreEntry,
  sets: RowSets,
  features: FeatureCache,
  markers: PointMarkers,
  matching: MatchingRows,
  movesBefore: MovesBefore,
  reading: ChangeReading,
  filters: RowFilters,
) {
  const { setOfRows, rowsLeaveSets, rowsArriveInSets } = sets;
  const { trimCache } = features;
  const { followMarkers } = markers;
  const { rowsLeaveIterators } = matching;
  const { positionBefore, fixMoves } = movesBefore;
  /** The reference of the row of a feature now */
  const rowRefOf = (id: string): number | undefined => tables.getRowRef(id);

  /** The listeners of `onReset` to call once the Store has told its change to all of its listeners */
  const afterReset: Array<() => void> = [];

  // The change the Store has told is told to the subscribers of the layer once every listener of the
  // Store was told it, unless it is told as the transaction that made it ends (throws `invalidInput`
  // for a Store whose tables are not those of a built-in Store)
  onChangeTold(tables, () => {
    storeTelling = false;
    releaseAwaiting();
    if (arrived && !arrived.unwinds) {
      const { source, follow } = arrived;
      arrived = null;
      busTransact(follow, source);
    }
    // Not while one the instance opened has yet to end: what it made is told then
    if (busDepth === 0 && unwinding === 0) flush();
    for (let next = afterReset.shift(); next; next = afterReset.shift()) next();
  });

  const listeners = new Set<(change: StoreChange) => void>();

  /** How deep the transactions of the layer are */
  let busDepth = 0;

  /** How deep the calls are during which the layer opens no transaction (see `withoutWrites`) */
  let closedDepth = 0;

  /** What the transaction under way changed, told when it ends */
  let pending: StoreChange = {};

  let pendingFolds = newFolds();

  let busSource: UpdateSource = 'local';

  /**
   * What the writes of the instance changed in the document since it was last followed: told
   * with the change of the Store it belongs to, as one change of the document
   */
  let documentPending: StoreChange = {};

  let documentFolds = newFolds();

  /** Whether the writes of the instance wait for the change of a transaction of the Store */
  let awaitingRows = false;

  /**
   * The change the Store told last, which the instance has not followed yet (null for none). What a
   * listener writes meanwhile is another change: this one ends before it, as a change of its own
   * with its own source (see `closeArrived`)
   */
  let arrived: {
    readonly source: UpdateSource;
    /** Takes it into the change being built, and follows it */
    readonly follow: () => void;
    /** Whether the instance opened its transaction, and tells it as that transaction ends */
    readonly unwinds: boolean;
  } | null = null;

  /** Whether the Store is telling its change to its listeners, or to what waits for them */
  let storeTelling = false;

  /**
   * How many transactions the instance opened have had their change told by the Store and have not
   * ended: what the listeners of others write then through the instance is not inside them
   */
  let unwinding = 0;

  /** Whether the instance opened the outermost transaction of the Store under way, or told */
  let openedHere = false;

  /** The change being told to the listeners of the layer */
  let told: StoreChange | null = null;

  /** Who reads the changes in the words of the features */
  let watch: ChangeWatch | null = null;

  /** Whether the features the changes write are noted */
  const wanted = (): boolean => watch?.wanted() === true;

  /** What the watcher answered for the transaction under way, and its operation */
  let askedNow: unknown = null;

  let operationNow: number | undefined;

  /** The sets of IDs of a change whose features were not noted, read from its features */
  const notesOfFeatures = (change: StoreChange): Notes => {
    const notes = newNotes();
    // A replacement of the whole document: what it took out, then what it wrote
    const reset = change.reset === true;
    if (reset) {
      for (const feature of change.features?.deleted ?? []) noteTakenOut(notes, feature.id);
    }
    for (const feature of change.features?.created ?? []) {
      const ref = tables.getRowRef(feature.id);
      if (ref !== undefined) noteCreated(notes, feature.id, ref);
    }
    for (const { id, feature, previous } of change.features?.updated ?? []) {
      const ref = tables.getRowRef(id);
      if (ref === undefined) continue;
      const placeChanged =
        previous.layerId !== feature.layerId || previous.groupId !== feature.groupId;
      if (placeChanged) noteMoved(notes, id, ref);
      if (!placeChanged || valuesChanged(feature, previous)) noteUpdated(notes, id, ref);
    }
    if (!reset) {
      for (const feature of change.features?.deleted ?? []) noteDeleted(notes, feature.id);
    }
    return notes;
  };

  /** The summary of a change told (see `ChangeSummary`) */
  const summaryOf = (notes: Notes, change: StoreChange): ChangeSummary => {
    let ids: ChangedIds | null = null;
    const metadataKeys = notes.metadataKeys ? Object.freeze([...notes.metadataKeys]) : undefined;
    return {
      operationId: notes.operationId ?? operationNow ?? 0,
      hasMoreParts: notes.hasMoreParts,
      stopped: notes.stopped,
      ids() {
        if (ids) return ids;
        const noted = notes.features || !change.features ? notes : notesOfFeatures(change);
        ids = Object.freeze({
          created: setOfRows(noted.created),
          updated: setOfRows(noted.updated),
          deleted: makeIdSet(noted.deleted),
          moved: setOfRows(noted.moved),
        });
        return ids;
      },
      groupsMoved: notes.groupsMoved,
      layerOrder: notes.layerOrder,
      metadataKeys,
      valuesBefore: notes.valuesBefore,
      askedBy: notes.askedBy,
      claimDeletedRows() {
        if (notes.claimed || notes.tokens.length === 0) return undefined;
        notes.claimed = true;
        const tokens = notes.tokens.splice(0);
        let released = false;
        return () => {
          if (released) return;
          released = true;
          for (const token of tokens) store.releaseDeletedRows(token);
        };
      },
      wholeGeometry: notes.wholeGeometry,
      wholeRows: notes.wholeRows,
      rowsWritten: notes.rowsWritten,
      groupsDeleted: notes.groupsDeleted,
      positionAfter(id: string) {
        const fixed = notes.fixedMoves;
        if (!fixed?.after.has(id)) return undefined;
        return fixed.after.get(id) ?? null;
      },
    };
  };

  /** Lets go of the rows the tokens of a change keep, unless one who read it took them */
  const releaseTokensOf = (change: StoreChange): void => {
    const notes = notesOf(change);
    if (!notes) return;
    for (const token of notes.tokens.splice(0)) store.releaseDeletedRows(token);
  };

  /** What a change of the Store did that the changes of the layer do not say, noted with it */
  const notesOfRows = (change: RowChange): Notes => {
    const notes = newNotes();
    notes.operationId = change.operationId;
    notes.hasMoreParts = change.hasMoreParts;
    notes.stopped = change.stopped;
    if (change.layers?.orderChanged) {
      notes.layerOrder = {
        order: [...change.layers.orderChanged.order],
        previous: [...change.layers.orderChanged.previous],
      };
    }
    if (change.metadata) notes.metadataKeys = new Set(change.metadata.keys);
    const createdGroups = new Set((change.groups?.created ?? []).map((group) => group.id));
    if (createdGroups.size > 0) notes.groupsCreated = createdGroups;
    for (const { id, group, previous } of change.groups?.updated ?? []) {
      if (createdGroups.has(id)) continue;
      if (group.layerId === previous.layerId && group.orderKey === previous.orderKey) continue;
      notes.groupsMoved.set(id, { layerId: previous.layerId, key: previous.orderKey });
    }
    for (const group of change.groups?.deleted ?? []) {
      notes.groupsDeleted.set(group.id, { layerId: group.layerId, key: group.orderKey });
    }
    if (askedNow !== null) {
      notes.askedBy = askedNow;
      notes.valuesBefore = change.previousValues;
    }
    askedNow = null;
    if (storeEntry.takeWholeGeometry()) notes.wholeGeometry = true;
    for (const rows of storeEntry.takeWholeRows()) notes.wholeRows.push(rows);
    for (const [layerId, rows] of change.rows?.layers ?? [])
      notes.rowsWritten.push({ layerId, rows });
    return notes;
  };

  /** Adds what a write of the instance did to the changes of the document it made */
  const mergeDocument = (change: StoreChange): void => {
    if (change.features && wanted()) noteFeaturesWritten(change, documentPending, rowRefOf);
    appendChange(documentPending, change, documentFolds);
  };

  const merge = (change: StoreChange): void =>
    busTransact(() => appendChange(pending, change, pendingFolds), busSource);

  /**
   * The operations a part was told of that more parts follow: their last part is told even when
   * it changes nothing, so that the subscribers of the layer see each operation end
   */
  const partsTold = new Set<number>();

  /**
   * Whether a change that holds nothing is told all the same: the last change of an operation
   * that stopped, and the last part of an operation a part of which was told
   */
  const toldWhenEmpty = (notes: Notes | undefined): boolean => {
    if (notes?.operationId === undefined) return false;
    return notes.stopped || (!notes.hasMoreParts && partsTold.has(notes.operationId));
  };

  /** Keeps or forgets the operation of a change told (a replacement forgets the others) */
  const partTold = (notes: Notes, reset: boolean): void => {
    const { operationId } = notes;
    if (reset) {
      for (const open of partsTold) if (open !== operationId) partsTold.delete(open);
    }
    if (operationId === undefined) return;
    if (notes.hasMoreParts) partsTold.add(operationId);
    else partsTold.delete(operationId);
  };

  /**
   * The outermost transaction of the instance under way: the number of the operation it was given,
   * when it writes a part of one, and whether more parts follow it, as the transactions inside it
   * say
   */
  let partScope: { readonly operationId: number | undefined; more: boolean } | null = null;

  /**
   * The operations written in parts that are under way, by their number, whoever writes them (the
   * instance, or another, writing to the Store directly): `replaced` says a part replaced the whole
   * document (`reset`), and `gone` holds the IDs the parts of an operation that did not deleted,
   * let go of when it ends. An operation ends with its last part, or with a change with `reset` of
   * another operation (the Store takes one left open as ended then)
   */
  const openOperations = new Map<number, { gone: Set<string> | null; replaced: boolean }>();

  /** Notes the IDs a part deleted, for the end of its operation */
  const noteGoneInPart = (open: { gone: Set<string> | null }, change: StoreChange): void => {
    for (const list of [change.features?.deleted, change.groups?.deleted, change.layers?.deleted]) {
      if (!list || list.length === 0) continue;
      open.gone ??= new Set();
      for (const item of list) open.gone.add(item.id);
    }
  };

  /** Whether a replacement of the whole document written in parts is under way */
  const replacing = (): boolean => {
    for (const open of openOperations.values()) if (open.replaced) return true;
    return false;
  };

  /**
   * An operation ends with its last part: a replacement makes the state of this client agree with
   * the document once no replacement is under way, another lets go of the IDs its parts deleted
   */
  const endOperation = (operationId: number): void => {
    const open = openOperations.get(operationId);
    openOperations.delete(operationId);
    if (open?.replaced) {
      if (!replacing()) client.reconcile();
    } else if (open?.gone && open.gone.size > 0) {
      client.forgetAll(open.gone);
    }
  };

  /**
   * A change with `reset` ends the other operations under way. One that did not replace the whole
   * document lets go of the IDs its parts deleted; a replacement is dropped, the state of this
   * client made to agree with the document when the operation of the change ends
   */
  const endOthers = (operationId: number): void => {
    for (const [other, open] of [...openOperations]) {
      if (other === operationId) continue;
      openOperations.delete(other);
      if (!open.replaced && open.gone && open.gone.size > 0) client.forgetAll(open.gone);
    }
  };

  /**
   * Follows a change in the state of this client, by the operation and the part the change of the
   * Store says it is of, whoever wrote it. A change of an operation in one part is followed as it
   * is (one with `reset` makes the state agree with the document at once). A part of an operation
   * written in parts is followed without what it deleted, which the end of the operation lets go
   * of, and without `reset`: a part with `reset` marks its operation as a replacement and ends the
   * vertex selection, and nothing is let go of for not being in the document until the operation
   * ends
   */
  const followChange = (
    change: StoreChange,
    part: { readonly operationId: number; readonly more: boolean },
  ): void => {
    const reset = change.reset === true;
    if (reset) endOthers(part.operationId);
    let open = openOperations.get(part.operationId);
    if (!part.more && !open) {
      client.followDocument(change);
      return;
    }
    open ??= { gone: null, replaced: false };
    if (reset) {
      open.replaced = true;
      open.gone = null;
      if (client.getVertexSelection()) client.setSelectedVertices(null);
    } else if (!open.replaced) {
      noteGoneInPart(open, change);
    }
    openOperations.set(part.operationId, open);
    client.followDocument(withoutDeleted(change));
    if (!part.more) endOperation(part.operationId);
  };

  /**
   * A change as the state of this client follows it in a part of an operation: without what it
   * deleted and without `reset`, which the end of the operation lets go of. The updates of groups
   * and layers stay (what is not in the document is not looked at)
   */
  const withoutDeleted = (change: StoreChange): StoreChange => {
    const followed: StoreChange = { ...change };
    delete followed.reset;
    if (change.features?.deleted) followed.features = { ...change.features, deleted: undefined };
    if (change.groups?.deleted) followed.groups = { ...change.groups, deleted: undefined };
    if (change.layers?.deleted) followed.layers = { ...change.layers, deleted: undefined };
    return followed;
  };

  /**
   * The operation and the part of the change of the Store the writes of the instance belong to,
   * as the Store told it (null before it is told, or when it told none)
   */
  let ownPart: { readonly operationId: number; readonly more: boolean } | null = null;

  /** What the changes of the Store not followed yet did to the rows the filters hide */
  let filteredNow: FilteredChange = null;

  /** Whether a row updated was deleted before a change of the Store */
  const broughtBackBy = (change: RowChange): ((layerId: string, ref: number) => boolean) => {
    const back = new Set<number>();
    for (const { rows, deleted } of change.previousValues?.values() ?? []) {
      if (!deleted) continue;
      for (let i = 0; i < rows.length; i++) if (deleted[i] !== 0) back.add(rows[i]);
    }
    return (_layerId, ref) => back.has(ref) || storeEntry.isBroughtBack(ref);
  };

  /** Asks the filters about the rows a change of the Store wrote */
  const followFilters = (change: RowChange): void => {
    const done = withoutWrites(() => filters.follow(change, broughtBackBy(change)));
    if (done) filteredNow = { hides: done.hides || filteredNow?.hides === true };
  };

  /**
   * Tells what the filters hide now with the change being told, and forgets the filters of the
   * layers gone once no operation that may bring them back is under way
   */
  const tellFilters = (part: { readonly more: boolean } | null): void => {
    const change = filteredNow;
    filteredNow = null;
    if (change) client.filteredRowsChanged(change.hides);
    if (part && !part.more && !replacing()) {
      filters.forgetGone((layerId) => store.getLayer(layerId) !== undefined);
    }
  };

  /** Takes the changes of the document the writes made into the change, and follows them */
  const followDocument = (): void => {
    const part = ownPart;
    ownPart = null;
    if (part === null && partScope !== null && !isEmptyChange(documentPending)) {
      // The Store told no change, as the writes left its rows as they were (features made and
      // deleted again): the change is a part of the operation all the same
      const notes = notesFor(documentPending);
      notes.operationId = partScope.operationId ?? operationNow;
      notes.hasMoreParts = partScope.more;
    }
    if (isEmptyChange(documentPending)) {
      const ends = part && !part.more && openOperations.has(part.operationId);
      if (ends || filteredNow) {
        busTransact(() => {
          if (ends) endOperation(part.operationId);
          tellFilters(part);
        }, busSource);
      }
      return;
    }
    const change = documentPending;
    documentPending = {};
    documentFolds = newFolds();
    busTransact(() => {
      appendChange(pending, change, pendingFolds);
      if (part) followChange(change, part);
      else client.followDocument(change);
      tellFilters(part);
    }, busSource);
  };

  /** Ends the change being built: the change to tell, or null for none */
  const takePending = (): StoreChange | null => {
    if (isEmptyChange(pending) && !toldWhenEmpty(notesOf(pending))) {
      movesBefore.takeRowPlaces();
      releaseTokensOf(pending);
      return null;
    }
    const change = pending;
    change.source = busSource;
    pending = {};
    pendingFolds = newFolds();
    // A replacement of the whole document tells what it took out and what it wrote as both
    if (change.features && change.reset !== true) foldMadeAgain(change.features);
    const places = movesBefore.takeRowPlaces();
    if (changesDocument(change) || toldWhenEmpty(notesOf(change))) {
      const notes = notesFor(change);
      notes.places = places;
      Object.defineProperty(change, SUMMARY, { value: summaryOf(notes, change) });
      partTold(notes, change.reset === true);
    }
    return change;
  };

  /**
   * Tells a change once those before it have reached every listener. The sets of its IDs are made
   * now, so that they follow the rows deleted meanwhile, and the positions of its moves are
   * counted now, before later writes change the order
   */
  const tellLater = (change: StoreChange): void => {
    if (wanted()) {
      summaryOfChange(change)?.ids();
      fixMoves(change);
    }
    toTell.push(change);
  };

  /**
   * Ends the change the Store told last as a change of its own, if the instance has not followed it
   * yet: before another write starts, or the state of this client changes. It is told after those
   * before it, once the Store and the transactions of the instance are done
   */
  const closeArrived = (): void => {
    if (!arrived) return;
    const { source, follow } = arrived;
    arrived = null;
    const sourceBefore = busSource;
    busSource = source;
    busDepth += 1;
    try {
      follow();
      const change = takePending();
      if (change) tellLater(change);
    } finally {
      busDepth -= 1;
      busSource = sourceBefore;
    }
  };

  /** Keeps the change the Store tells now until the instance follows it */
  const arrive = (source: UpdateSource, follow: () => void, unwinds: boolean): void => {
    markTold();
    arrived = { source, follow, unwinds };
    storeTelling = true;
    if (!unwinds) return;
    // The transaction is over for what the listeners write: it is taken up again as it ends
    unwinding += 1;
    busDepth = 0;
  };

  const flush = (): void => {
    if (awaitingRows) return;
    const change = takePending();
    if (delivering || storeTelling || unwinding > 0) {
      // Written while a change is told, here or by the Store
      if (change) tellLater(change);
      return;
    }
    if (!change && toTell.length === 0) return;
    delivering = true;
    try {
      // Those ended before it first (see `closeArrived`)
      if (change && toTell.length > 0) tellLater(change);
      else if (change) tell(change);
      // The changes the listeners wrote, in the order they were written
      for (let next = toTell.shift(); next; next = toTell.shift()) tell(next);
    } finally {
      delivering = false;
      toTell.length = 0;
    }
  };

  /** Whether a change is being told to the listeners of the layer */
  let delivering = false;

  /** The changes ended and not told yet: those written while a change is told, to tell after it */
  const toTell: StoreChange[] = [];

  /**
   * How many writes of the Store the instance had applied when an outermost transaction of the
   * instance last opened with every earlier write told (none queued): what it writes from there is
   * not told until its change is (see `writesUntold`)
   */
  let toldMark = 0;

  /** Whether a transaction of the instance is under way, or its change is not told yet */
  const inTransaction = (): boolean =>
    busDepth > 0 || awaitingRows || storeTelling || unwinding > 0;

  /** Notes that every write was told, when none waits: the writes not told are counted from here */
  const markTold = (): void => {
    if (!inTransaction() && toTell.length === 0) toldMark = storeEntry.applied;
  };

  /** Tells a change to every listener of the layer */
  const tell = (change: StoreChange): void => {
    told = change;
    // A notification of the state of this client alone is counted as the Store counts its own
    // (one that tells a change of the document follows the notification of the Store)
    if (!changesDocument(change)) countWork(counts, 'notifications');
    try {
      for (const listener of [...listeners]) {
        try {
          listener(change);
        } catch (error) {
          console.error('Error in a store listener:', error);
        }
      }
    } finally {
      told = null;
      trimCache();
      // The rows the change deleted that no one took go once it has been told
      releaseTokensOf(change);
    }
  };

  /**
   * A transaction of this client: a write of the document or a change of its state, refused while
   * the layer opens none (see `withoutWrites`). What the layer follows of a change of the Store
   * made elsewhere is not one
   */
  function ownTransact<T>(fn: () => T, source: UpdateSource): T {
    if (closedDepth > 0) {
      throw new DrawError(
        'invalidState',
        'The document is not written, nor the state of this client changed, while a function given to a bulk edit or a filter of rows is called',
      );
    }
    return busTransact(fn, source);
  }

  function withoutWrites<T>(fn: () => T): T {
    closedDepth += 1;
    try {
      return fn();
    } finally {
      closedDepth -= 1;
    }
  }

  function busTransact<T>(fn: () => T, source: UpdateSource): T {
    if (busDepth === 0) {
      closeArrived();
      busSource = source;
      markTold();
    }
    busDepth += 1;
    try {
      return fn();
    } finally {
      busDepth -= 1;
      if (busDepth === 0) flush();
    }
  }

  /** Asked by the Store at the start of each outermost transaction */
  const asksValuesBefore = (change: {
    readonly source: UpdateSource;
    readonly operationId: number;
  }): boolean => {
    // A new outermost transaction: the one the writes of the instance waited for has ended
    // without a change, and what waited is a change of its own
    releaseAwaiting();
    // A listener writes as it is told the change the Store told last: that change ends before it
    closeArrived();
    // A write while a change is told: the positions of its moves are counted before it
    if (told && wanted()) fixMoves(told);
    storeEntry.outerTransactionStarts(change.source);
    operationNow = change.operationId;
    askedNow = watch ? (watch.asksValues(change) ?? null) : null;
    // The values before of the writes of the instance only for the watcher that asks for them
    openedHere = storeEntry.openedAsOutermost();
    if (openedHere) return askedNow !== null;
    return true;
  };

  /** Tells what waited for a change of the Store that did not come */
  const releaseAwaiting = (): void => {
    if (!awaitingRows) return;
    awaitingRows = false;
    storeEntry.clearMarks();
    const source = storeEntry.lastOuterSource ?? storeEntry.source;
    arrived = { source, follow: followDocument, unwinds: false };
    // Not a part of the transaction of the instance about to start, or that has been told
    const scope = partScope;
    partScope = null;
    try {
      closeArrived();
    } finally {
      partScope = scope;
    }
  };

  /** Runs `fn` in a transaction of the Store, folding into one of the Store already open */
  function rowTransact<T>(fn: () => T, source: UpdateSource, options?: StoreTransactOptions): T {
    const nested = storeEntry.depth > 0;
    const result = storeEntry.transact(fn, source, options);
    if (!nested && storeEntry.wroteInOuterTransaction() && !awaitingRows) {
      // The change of the Store comes when the transaction opened from elsewhere ends: what
      // the writes made is held back until then (once, however many writes there are)
      awaitingRows = true;
    }
    return result;
  }

  /**
   * Runs `fn` in one transaction of the instance; when it is the outermost one, the Store refused
   * a write in it and applied none, nothing of it is told (what the writes of the layer noted
   * before the refusal names nothing the Store holds)
   */
  const transactRefusable = <T>(fn: () => T, source: UpdateSource): T => {
    const outermost = busDepth === 0 && storeEntry.depth === 0 && !awaitingRows;
    const mark = storeEntry.refusals;
    const writes = storeEntry.applied;
    return transact(() => {
      try {
        return fn();
      } finally {
        if (outermost && storeEntry.refusals !== mark && storeEntry.applied === writes) {
          documentPending = {};
          documentFolds = newFolds();
        }
      }
    }, source);
  };

  /**
   * Runs one write of the layer: false when the Store refused one of its writes (what it applied
   * before is kept and told), or when the transaction that stops at a refusal has stopped
   */
  const attempt = (fn: () => void, source: UpdateSource): boolean =>
    storeEntry.attempt(() => {
      transactRefusable(fn, source);
    });

  /**
   * Runs `fn` as one transaction that stops at the first write the Store refuses: the writes of
   * the layer after it are not written. Null once a write was refused
   */
  const transactUntilRefused = <T>(fn: () => T, source: UpdateSource): T | null =>
    storeEntry.untilRefused(() => transactRefusable(fn, source));

  /**
   * Runs one transaction of the instance: the writes, then the change they make, told once. The
   * options go to the transaction of the Store as they are
   */
  function transact<T>(
    fn: () => T,
    source: UpdateSource = 'local',
    options?: StoreTransactOptions,
  ): T {
    if (storeEntry.depth > 0) {
      // Inside another: one that says more parts follow makes the change of the outermost a part
      if (partScope !== null && options?.hasMoreParts === true) partScope.more = true;
      return transactOnce(fn, source, options);
    }
    // One a listener opens while the change of another is told is an outermost one of its own
    const outer = partScope;
    partScope = { operationId: options?.operationId, more: options?.hasMoreParts === true };
    try {
      return transactOnce(fn, source, options);
    } finally {
      partScope = outer;
    }
  }

  /** Runs one transaction of the instance (see `transact`) */
  function transactOnce<T>(fn: () => T, source: UpdateSource, options?: StoreTransactOptions): T {
    return client.hold(() =>
      ownTransact(() => {
        const depth = busDepth;
        const outerSource = busSource;
        const ending = unwinding;
        try {
          return rowTransact(fn, busDepth > 1 ? busSource : source, options);
        } finally {
          if (unwinding > ending) {
            // The Store told its change, and the listeners are done (see `arrive`)
            unwinding = ending;
            busDepth = depth;
            busSource = outerSource;
          }
          // What was written before a throw stays, and is told
          if (storeEntry.depth === 0 && !awaitingRows) {
            storeEntry.clearMarks();
            const follow = arrived?.follow ?? followDocument;
            arrived = null;
            follow();
          }
        }
      }, source),
    );
  }

  /** A change of the Store: what the instance wrote is told as it wrote it, the rest read here */
  const onRowChange = (change: RowChange): void => {
    /** Whether the token of the change goes with its notes, until the change is told */
    let held = false;
    try {
      const own = storeEntry.wroteRows;
      // The operation and the part of the writes of the instance, before anything else is read
      if (own) ownPart = { operationId: change.operationId, more: change.hasMoreParts };
      followMarkers(change);
      rowsLeaveIterators(change);
      rowsLeaveSets(change);
      rowsArriveInSets(change, client.heldFeatureSets());
      // Before the marks of the writes of the instance are cleared, and before anything reads them
      followFilters(change);
      const read = reading.readChange(change);
      const foreign = read.change;
      let places = read.places;
      reading.forgetEndKeys(change, foreign);
      storeEntry.clearMarks();
      // What the change of the Store says besides its rows, with the change it belongs to
      const rowNotes = notesOfRows(change);
      // Where the rows it deleted were, while they are read by their references
      const moves =
        rowNotes.groupsMoved.size > 0 ||
        (notesOf(foreign)?.moved.size ?? 0) > 0 ||
        (own && (notesOf(documentPending)?.moved.size ?? 0) > 0);
      if (own) {
        if (places) {
          movesBefore.mergeIntoRowPlaces(places);
          places = null;
        }
        movesBefore.noteDeletedInRowPlaces(change, moves);
      } else {
        places = movesBefore.notePlacesDeleted(change, places, moves);
      }
      // The rows deleted are kept until the change is told, for one who reads the values before
      if (change.deletedRowsToken !== undefined && rowNotes.askedBy !== null) {
        rowNotes.tokens.push(change.deletedRowsToken);
        held = true;
      }
      mergeNotes(notesFor(own ? documentPending : foreign), rowNotes);
      if (own && awaitingRows) {
        // The writes of the instance in a transaction opened from elsewhere end with it: told
        // once the Store has told its change (the layer holds its change back until then)
        if (!isEmptyChange(foreign)) appendChange(documentPending, foreign, documentFolds);
        arrive(change.source, followDocument, false);
        awaitingRows = false;
        return;
      }
      if (own) {
        if (!isEmptyChange(foreign)) appendChange(documentPending, foreign, documentFolds);
        arrive(change.source, followDocument, true);
        return;
      }
      // An empty change is told when it ends an operation (see `toldWhenEmpty`), and followed
      // when it ends one under way
      const ends = !change.hasMoreParts && openOperations.has(change.operationId);
      if (isEmptyChange(foreign) && !toldWhenEmpty(rowNotes) && !ends && !filteredNow) {
        releaseTokensOf(foreign);
        return;
      }
      const { source } = change;
      const placed = places;
      const part = { operationId: change.operationId, more: change.hasMoreParts };
      const take = (): void =>
        client.hold(() =>
          busTransact(() => {
            if (placed) movesBefore.mergeIntoRowPlaces(placed);
            appendChange(pending, foreign, pendingFolds);
            followChange(foreign, part);
            tellFilters(part);
          }, source),
        );
      // Written only as columns by the instance, or elsewhere
      arrive(source, take, openedHere);
    } finally {
      if (change.deletedRowsToken !== undefined && !held) {
        store.releaseDeletedRows(change.deletedRowsToken);
      }
    }
  };

  /** Where an item was before the change being told (see `DocumentPlaces.getItemPositionBefore`) */
  const getItemPositionBefore = (id: string): ItemPosition | undefined => {
    if (told === null || typeof id !== 'string') return undefined;
    const notes = notesOf(told);
    if (!notes) return undefined;
    if (notes.fixedMoves) return notes.fixedMoves.before.get(id);
    return positionBefore(notes, id);
  };

  /** Whether the change being built created a feature (as its notes say) */
  const createdNow = (id: string): boolean =>
    notesOf(documentPending)?.created.has(id) === true ||
    notesOf(pending)?.created.has(id) === true;

  /** Whether the change being built deleted a feature (as its notes say) */
  const deletedNow = (id: string): boolean =>
    notesOf(documentPending)?.deleted.has(id) === true ||
    notesOf(pending)?.deleted.has(id) === true;

  return {
    wanted,
    /** Whether the features a replacement of the whole document takes out are made */
    deletedFeatures: (): boolean => watch?.deletedFeatures() === true,
    /**
     * Whether what the features were before a write is read before it: they are told one by one,
     * and the change of the Store does not carry the values before
     */
    readsFeaturesBefore: (deletes: boolean): boolean =>
      askedNow === null &&
      (watch?.updatedFeatures() === true || (deletes && watch?.deletedFeatures() === true)),
    /** Sets who reads the changes in the words of the features */
    setWatch: (given: ChangeWatch | null): void => {
      watch = given;
    },
    merge,
    mergeDocument,
    /** Adds what the writes did while the places of many rows waited to the change being built */
    appendDocument: (change: StoreChange): void =>
      appendChange(documentPending, change, documentFolds),
    /**
     * Drops what the writes of the instance made in the change being built: a clear takes out what
     * they wrote, and its change (with `reset`) tells what was there before the transaction
     */
    dropDocument: (): void => {
      releaseTokensOf(documentPending);
      documentPending = {};
      documentFolds = newFolds();
    },
    /** Notes a feature a write put in another place, in the change being built */
    noteMovedInDocument: (id: string, ref: number): void =>
      noteMoved(notesFor(documentPending), id, ref),
    createdNow,
    deletedNow,
    /**
     * Whether the change of the transaction of the Store under way may come without the values
     * before: the instance opened it, and asks for them only for the watcher
     */
    mayLackValuesBefore: (): boolean => openedHere,
    ownTransact,
    /**
     * Runs `fn` while the layer opens no transaction: a write of the document or a change of the
     * state of this client made then throws `invalidState`, as a write of a listener of the Store
     * does while it is told a change
     */
    withoutWrites,
    transact,
    transactUntilRefused,
    attempt,
    /** The source of a write: that of the transaction of the instance open, or `local` */
    writeSource: (): UpdateSource => (busDepth > 0 ? busSource : 'local'),
    /**
     * Whether a transaction of the instance is under way (its change not told yet). A transaction
     * opened on the Store directly is one once the instance writes in it (what the writes wait for)
     */
    inTransaction,
    /**
     * How many writes of the Store the instance applied whose change is not told yet: inside a
     * transaction of the instance, or after a write made while a change is told, which waits for
     * that change to reach every listener (0 outside them)
     */
    writesUntold: (): number =>
      inTransaction() || toTell.length > 0 ? storeEntry.applied - toldMark : 0,
    /**
     * Whether the writes of the instance are a part of an operation whose change comes when the
     * part ends: not in a transaction of the Store opened from elsewhere, which goes on after it
     */
    inPart: (): boolean => partScope?.operationId !== undefined && storeEntry.outermostOpen,
    currentOperationId: (): number | undefined => (storeEntry.depth > 0 ? operationNow : undefined),
    currentSource: (): UpdateSource | undefined =>
      storeEntry.depth > 0 ? storeEntry.source : undefined,
    subscribe(listener: (changes: StoreChange) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    releaseOpenOperations(): void {
      partsTold.clear();
      openOperations.clear();
    },
    /** Calls a listener once the Store has told a replacement, after the subscribers of the layer */
    onReset: (listener: () => void): (() => void) =>
      store.subscribe((change) => {
        if (change.reset) afterReset.push(listener);
      }),
    asksValuesBefore,
    onRowChange,
    getItemPositionBefore,
  };
}

/** The notification of the layer over the Store (see `createNotify`) */
export type Notify = ReturnType<typeof createNotify>;
