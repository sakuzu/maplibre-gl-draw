// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The bulk edits of an instance: edits of any number of features, each one operation written in
 * parts (see `FeaturesCollection`)
 *
 * - An edit takes the number of its operation from the Store, or the number of the transaction of
 *   `draw.transact` it is started in, whose change is then its first part, or a number taken from
 *   the Store before (`takeOperationId`: a drag takes it when it starts). Each other part is one
 *   transaction of the layer over the Store with that number, written in a task of its own, so
 *   that the map draws between two parts. Every part but the last has `hasMoreParts: true`
 *   (turned on from inside the part, once it is known that rows are left); the last part is
 *   written even when it writes nothing, with `stopped: true` when the edit stops.
 * - A part is cut by time (`BULK_PART_BUDGET_MS`), the work of the listeners of its change
 *   included: the time the rows of a part took, with the listeners, gives the number of rows of
 *   the next part, and a part also ends once its writes alone have taken the budget. The first
 *   part, written before the work of the listeners is known, writes `BULK_BATCH_MAX` rows at most.
 *   A part writes one row at least, however long it takes. The first part
 *   of an edit started with `BulkStartOptions.atOnce` is written before `start` returns, when the
 *   target has `BULK_BATCH_MAX` rows at most and nothing else is being written.
 * - An edit that writes several features at a time is given them in batches, the locked ones and
 *   the ones deleted meanwhile left out, and the clock is read after each batch. The first batch
 *   is small (`BULK_FIRST_BATCH`); each next one is as many rows as the time a row of the batch
 *   before took leaves in the budget of the part, at most twice the batch before and at most
 *   `BULK_BATCH_MAX`. A write of a few features that touches a feature first gives it a batch of
 *   its own.
 * - The target is read once, when the edit starts, as a copy of the references of its rows in
 *   typed arrays: no array of IDs, no feature per row. An ID that names nothing then is counted
 *   as missing; a row deleted afterwards leaves the target (the Store tells it), and is not
 *   counted; a locked feature stays as it is and is counted, when the edit starts or meanwhile.
 *   An edit may be given its target as references of rows instead (deleted rows that are kept
 *   among them): they are copied once, none is missing, the locks are read by the references,
 *   and the work writes rows.
 * - The edits of this client are written one at a time, in the order they were started. A write
 *   of a few features of this client does not wait: before it reads a feature to write it, or to
 *   make the values it writes (and, as a net, the layer before it writes the row of a feature),
 *   the edits started before it, the one being written and those that wait, are first applied to
 *   that feature alone, in their order. Outside a transaction, that is a transaction of its own
 *   for each, a part of the operation of the edit; inside one (the fn of `draw.transact`, or the
 *   transaction a write opened before it writes the row), it is written in that transaction. A
 *   change written to the Store directly is not held up: a later part reads the values the
 *   features have then. What a listener writes while a part is told is such a write too. An edit
 *   whose writes depend on more than the feature (`BulkWorkHooks.onlyInTurn`: a `restore`, a
 *   duplication) is applied first only while it is the one being written: while it waits, the
 *   write comes before it. The write comes before the edits after it as well, for a feature of
 *   its target or of a group.
 * - Read-only stops the edits: each writes its last part, with nothing in it and
 *   `stopped: true`. So does a work that met an error it does not throw (a failure, read from
 *   `BulkWorkHooks.outcome` each time the work is called): the part it was met in ends there as
 *   one that more follow, the edit stops at its next turn the same way, and its promise rejects
 *   with the error. Whether an edit stops is held in one place (`Edit.stop`, read through
 *   `stops`). `destroy` writes that part for the edit being written, and for those waiting a part
 *   of which was told (applied first to a feature, or started in a `draw.transact`), and then rejects every edit with `invalidState`; the others
 *   write nothing. In the fn of a `draw.transact`, those parts are written once the transaction
 *   has closed, before
 *   `draw.transact` returns (a transaction of the Store has one number); in a transaction opened
 *   on the Store directly, it folds into that transaction and closes nothing, so that the
 *   operation stays open.
 * - A work that writes several features at a time may ask what it needs before each part,
 *   outside its transaction (`beforePart`), and end a part before a feature it cannot write in
 *   it: the part ends there as one that more follow, and the next part starts at that feature.
 *   It may decide the locks itself, feature by feature (`BulkStartOptions.decidesLocks`): it is
 *   then given the locked features too, and tells which of them it left as they are for their
 *   lock. A target of locked features only is then not refused when the edit starts; the edit
 *   resolves with null when the work left every feature for its lock.
 * - A work may refuse when it is about to write for the first time (`prepare`): the edit then
 *   rejects, nothing of it is written, and a write of this client that touched one of its
 *   features goes on as if it had not been started. It may write besides its target in the
 *   transaction of the last part (`end`, stopped or not), give the IDs of the features it created
 *   (`EditCounts.createdIds`), and not be applied first (a deletion of layers: from its first
 *   part on, the layer refuses the other writes of this client to the layers it deletes).
 *
 * The edits hold their state per instance; nothing is kept at the level of the module.
 */

import type {
  BulkBatchWork,
  BulkEditStarter,
  BulkFeatureWork,
  BulkItemWork,
  BulkRowWork,
  BulkStartOptions,
  BulkWork,
  BulkWorkFactory,
  BulkWorkStart,
} from '../../operations/bulk-work.js';
import { countWork, type WorkCounts, workCountsOf } from '../../shared/work-counts.js';
import type { StoreChange as RowChange, Store as RowStore } from '../../store/built-in/types.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { UpdateSource } from '../../store/types.js';
import { DrawError } from '../errors.js';
import type { EditCounts, EditOptions, FeatureTarget } from '../features.js';
import { BULK_BATCH_MAX, createEditParts, type Edit } from './bulk-edit-parts.js';
import { createTargetReader, findSorted } from './bulk-target.js';
import { makeIdSet } from './id-set.js';
import { invalidInput, isRecord, locksIgnored, withLocksIgnored } from './shared.js';

export { BULK_BATCH_MAX, BULK_FIRST_BATCH } from './bulk-edit-parts.js';

/** The time of one part, the work of the listeners of its change included (ms) */
export const BULK_PART_BUDGET_MS = 50;

/**
 * What one bulk edit does to each feature of its target, one feature at a time
 *
 * @internal
 */
export type BulkEditFeatureWork = BulkFeatureWork;

/**
 * What one bulk edit does to the features of its target, several at a time
 *
 * @internal
 */
export type BulkEditBatchWork = BulkBatchWork;

/**
 * What one bulk edit does to the rows of its target, several at a time, given by their
 * references (an edit started with `BulkStartOptions.targetRows`)
 *
 * @internal
 */
export type BulkEditRowWork = BulkRowWork;

/**
 * What one bulk edit does to the features of its target, or the items it makes
 *
 * @internal
 */
export type BulkEditWork = BulkWork;

/**
 * What the work of an edit is made from, once the target is read and the number of the operation
 * is taken
 *
 * @internal
 */
export type BulkEditStart = BulkWorkStart;

/**
 * Makes the work of an edit once it starts
 *
 * @throws What it throws is thrown by `BulkEdits.start`, and the edit does not start
 * @internal
 */
export type BulkEditWorkFactory = BulkWorkFactory;

/**
 * What the bulk edits are built with: the clock and the tasks, which a test replaces
 *
 * @internal
 */
export interface BulkEditsOptions {
  /** The time of one part (ms); `BULK_PART_BUDGET_MS` when left out */
  readonly budgetMs?: number;
  /** The clock of the budget (ms); `performance.now` when left out */
  readonly now?: () => number;
  /** Runs a function in a later task; `setTimeout` when left out */
  readonly schedule?: (fn: () => void) => void;
}

/**
 * The place a load takes in the queue of the bulk edits when it is called, before it is read and
 * checked: the edits started after it wait for it, and `waitForWrites` waits for it too
 *
 * @internal
 */
export interface LoadSlot {
  /**
   * Starts the edit of the load in the place taken, with a work that makes its items
   * (`BulkEdits.startItems`); once only
   *
   * @returns As `startItems` returns; null at once when the place was let go of because read-only
   *   stopped the edits (`stopAll`)
   * @throws `DrawError` with the code `invalidState` when the instance was destroyed (the promise
   *   rejects)
   */
  begin(
    work: BulkItemWork,
    source: UpdateSource,
    startOptions?: BulkStartOptions,
  ): Promise<EditCounts | null>;
  /** Leaves the queue without an edit: the load failed while it was read or checked */
  abandon(): void;
  /** Whether the instance was destroyed since the place was taken */
  readonly destroyed: boolean;
}

/**
 * The bulk edits of one instance
 *
 * @internal
 */
export interface BulkEdits extends BulkEditStarter {
  /**
   * Starts a bulk edit
   *
   * @returns A promise of what the edit did, once its last change has arrived; null at once when
   *   the document is read-only, every feature of the target is locked, or the edit refuses
   *   (see `BulkStartOptions.decidesLocks` for a work that decides the locks)
   * @param work - The work, or the function that makes it once the target is read; it is not
   *   called when the edit resolves with null at once. Not a work that makes its items
   *   (`startItems` starts that)
   * @param startOptions - What the edit refuses, and how it counts the locks
   * @throws `DrawError` with the code `invalidInput` for a target or options of the wrong shape,
   *   or `invalidState` for a second edit started in the same `draw.transact`, or a source other
   *   than that of the `draw.transact` it is started in; what the function that makes the work
   *   throws
   */
  start(
    target: FeatureTarget,
    options: EditOptions | undefined,
    work: BulkEditWork | BulkEditWorkFactory,
    startOptions?: BulkStartOptions,
  ): Promise<EditCounts | null>;
  /**
   * Starts a bulk edit whose work makes its items, with no target: a load. It writes them in
   * parts cut as those of any edit, with a number of an operation of its own (never the one of a
   * `draw.transact` it is started in), at the end of the queue. A change with `reset` of its own
   * operation does not end it; one of another operation ends it once it has written a part, not
   * before. When it is its turn while read-only, it resolves with null and writes nothing; once a
   * part is written, read-only stops it as any edit
   *
   * @returns A promise of what the edit did, once its last change has arrived; null at once when
   *   the document is read-only
   */
  startItems(
    work: BulkItemWork,
    source: UpdateSource,
    startOptions?: BulkStartOptions,
  ): Promise<EditCounts | null>;
  /**
   * Takes a place in the queue for a load, which begins its edit there once it is read and
   * checked. A place taken in the fn of `draw.transact` is not the edit of that transaction
   */
  reserve(): LoadSlot;
  /**
   * Runs the outermost `draw.transact` of the instance: `run` opens its transaction, and runs
   * `fn` with `asFn` inside it, so that an edit started in `fn` makes the change of the
   * transaction its first part. When `fn` throws, the edit started in it does not start (its
   * promise resolves with null)
   */
  inTransaction<T>(
    source: UpdateSource,
    ignoreLocks: boolean,
    run: (asFn: <R>(fn: () => R) => R) => T,
  ): T;
  /** Resolves once the edits started and the places taken, not ended when it is called, have ended */
  waitForWrites(): Promise<void>;
  /** Stops every edit, and lets go of every place taken: read-only was turned on */
  stopAll(): void;
  /** Ends every edit, and lets go of every place taken: the instance is destroyed */
  destroy(): void;
  /** Runs a function in a later task, as the parts are (for the work cut as they are) */
  readonly schedule: (fn: () => void) => void;
  /** The time of one part (ms) */
  readonly budgetMs: number;
  /** The clock of the budget (ms) */
  readonly now: () => number;
  /** Whether the instance was destroyed */
  isDestroyed(): boolean;
}

/** A place a load took in the queue, before its edit begins */
interface Slot {
  readonly slot: true;
  /** Resolves when the place is let go of, or its edit has ended */
  readonly ended: Promise<void>;
  readonly markEnded: () => void;
  /** Why the place was let go of before the edit began: null while it is in the queue */
  left: 'abandoned' | 'stopped' | 'destroyed' | null;
}

/** What the queue holds: the edits, and the places of the loads not begun */
type Queued = Edit | Slot;

/** Whether what the queue holds is a place of a load not begun */
const isSlot = (queued: Queued): queued is Slot => 'slot' in queued;

/** The `draw.transact` open, while its `fn` runs */
interface TransactionScope {
  readonly source: UpdateSource;
  readonly ignoreLocks: boolean;
  edit: Edit | null;
}

/** The error of an edit the destroy of the instance ends */
function destroyedError(): DrawError {
  return new DrawError(
    'invalidState',
    'The draw instance was destroyed while the edit was written',
  );
}

/** Nothing: the body of a transaction that only carries its options */
const nothing = (): void => {};

/** A promise with its functions, and one that resolves when the edit has ended */
function settlement() {
  let resolve: (counts: EditCounts | null) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<EditCounts | null>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  let markEnded: () => void = () => {};
  const ended = new Promise<void>((res) => {
    markEnded = res;
  });
  return { promise, resolve, reject, ended, markEnded };
}

/**
 * Makes the bulk edits of an instance
 *
 * @param layer - The layer over the Store of the instance, through which the edits write
 * @param store - The Store under it, whose tables the targets are read from
 * @internal
 */
export function createBulkEdits(
  layer: InstanceDocument,
  store: RowStore,
  options: BulkEditsOptions = {},
): BulkEdits {
  const { tables } = store;
  const counts: WorkCounts | undefined = workCountsOf(store);
  /** The target of an edit whose work makes its items */
  const NO_ROWS = new Int32Array(0);
  const budget = options.budgetMs ?? BULK_PART_BUDGET_MS;
  const now = options.now ?? (() => performance.now());
  const schedule = options.schedule ?? ((fn: () => void) => void setTimeout(fn, 0));

  /**
   * The edits started and not ended, and the places of the loads not begun, in the order they were
   * started or taken: the first is written (a place first holds the others up)
   */
  const queue: Queued[] = [];
  /** Whether a task that writes the next part is waiting */
  let waiting = false;
  /**
   * Whether the edits write now (the writes of the layer then do not call back): not while the
   * change of a part is told, as what a listener writes then is a write of this client
   */
  let writing = false;
  /** How many writes have the edits under way applied first to a feature now, listeners included */
  let applyingFirst = 0;
  let destroyed = false;
  let scope: TransactionScope | null = null;
  /** How many `draw.transact` are open or being told (a listener told of one may open another) */
  let transactions = 0;
  /**
   * The edits to end when the instance was destroyed in the fn of `draw.transact`: the last part
   * of each is written once the transaction has closed
   */
  let closeAfterTransaction: Edit[] = [];
  let stopListening: (() => void) | null = null;

  const { readTarget, indexTarget, kindsOf } = createTargetReader(layer, counts);

  const {
    everyLocked,
    stops,
    stopAt,
    callWork,
    asksBefore,
    nextIds,
    visit,
    batchSizeOf,
    writeBatch,
    writeItemBatch,
    notReached,
  } = createEditParts(
    layer,
    tables,
    (layerId, groupId) =>
      (groupId !== undefined && store.getGroup(groupId)?.locked === true) ||
      store.getLayer(layerId)?.locked === true,
    counts,
    budget,
    now,
  );

  /** The edit written next: the first of the queue, unless a place of a load holds it up */
  const head = (): Edit | undefined => {
    const first = queue[0];
    return first && !isSlot(first) ? first : undefined;
  };

  /** Runs `fn`, which the edits write in: the writes of the layer do not call back then */
  const asWriting = <T>(fn: () => T): T => {
    const was = writing;
    writing = true;
    try {
      return fn();
    } finally {
      writing = was;
    }
  };

  /**
   * Gives the work of an edit that asks before its parts (`beforePart`) the features it may write
   * next, outside any transaction of the edit. The writes of the layer do not call back then, as
   * in a part
   */
  const askBefore = (edit: Edit, ids: readonly string[]): void => {
    const { work } = edit;
    if (!('writeFeatures' in work) || !work.beforePart || ids.length === 0) return;
    asWriting(() => callWork(edit, () => work.beforePart?.(ids)));
  };

  /**
   * Runs `fn` with the locks ignored when the edit ignores them: around what the edit writes only,
   * as what a listener writes when it is told keeps to the locks
   */
  const withLocksOf = <T>(edit: Edit, fn: () => T): T =>
    edit.ignoreLocks ? withLocksIgnored(layer, fn) : fn();

  // ==========================================================================
  // What the edits follow while some is under way
  // ==========================================================================

  /**
   * Called by the layer before a write of this client reads a feature to write it or to make the
   * values it writes, and before it writes the row of a feature: every edit started before that
   * write and not applied to the feature yet is applied to it first, in the order the edits were
   * started, those that wait for their turn included. So the write comes after all of them, as it
   * was made after them
   */
  const beforeFeatureWrite = (ids: readonly string[]): void => {
    if (writing) return;
    // Those the write comes after, the same for each of its features: not what a listener starts
    const edits = [...queue];
    applyingFirst += 1;
    try {
      for (const id of ids) {
        const ref = tables.getRowRef(id);
        if (ref !== undefined) applyEditsFirst(edits, id, ref);
      }
    } finally {
      applyingFirst -= 1;
    }
  };

  const isInGroup = (id: string): boolean => layer.getFeaturePlace(id)?.groupId !== undefined;

  /** Applies edits to a feature they have not reached, in their order */
  const applyEditsFirst = (edits: readonly Queued[], id: string, ref: number): void => {
    const place = layer.getFeaturePlace(id);
    // Its layer is being deleted: the write is refused, and so would be what the edits write
    if (place && layer.isLayerBeingDeleted(place.layerId)) return;
    for (const queued of edits) {
      // Started while a write of this client had the edits applied first (by a listener, or the
      // function of an edit): that write, whose values may be read already, comes before it
      if (!isSlot(queued) && queued.late && layer.currentOperationId() !== undefined) return;
      // A load writes features that are not there yet, an edit that stops (read-only included)
      // writes nothing more, and one before it may have ended some meanwhile (the destroy all)
      if (isSlot(queued) || queued.items || queued.closed) continue;
      if (stops(queued) || !queue.includes(queued)) continue;
      const left = notReached(queued, ref);
      // What the edit writes depends on what the edits before it leave, in the groups of its
      // features as well: it waits for its turn, and the edits after it are not applied before it
      const { onlyInTurn } = queued.work;
      if (onlyInTurn && queued !== queue[0] && left) return;
      if (!left) {
        if (onlyInTurn && isInGroup(id)) return;
        continue;
      }
      // The edit deletes the feature with its layer: the edits after it have nothing to write to it
      if (queued.work.appliesFirst === false) return;
      applyFirst(queued, id, ref);
      // The edit deleted the feature: it leaves the targets now, as a transaction that creates it
      // again (with the same row) tells no deletion
      if (tables.getRowRef(id) !== ref) {
        leaveTargets(ref);
        return;
      }
      // It stopped, or ended, as it was about to write: it holds up none of the edits after it
      if (stops(queued) || !queue.includes(queued)) continue;
      // Read now, as the edit may have brought the feature back to its group
      if (onlyInTurn && isInGroup(id)) return;
    }
  };

  /**
   * Applies an edit to one feature it has not reached yet. Outside a transaction, in a transaction
   * of its own with the number of the edit, a part that more follow; inside one, in that
   * transaction (a transaction of the Store has one number)
   */
  const applyFirst = (edit: Edit, id: string, ref: number): void => {
    // An edit that refuses when it is about to write ends as if it had not been started
    if (!prepareEdit(edit)) {
      next();
      return;
    }
    // What the work asks before it writes, outside the transaction it is written in when that is
    // one of its own; the edit may stop, or end, meanwhile
    if (asksBefore(edit)) {
      askBefore(edit, [id]);
      if (!queue.includes(edit) || stops(edit)) return;
    }
    edit.early.add(ref);
    try {
      const write = () => asWriting(() => withLocksOf(edit, () => visit(edit, id, ref)));
      const through =
        layer.currentOperationId() !== undefined
          ? write()
          : layer.transact(
              () => {
                // A part that more follow, the last one of the edit being written later; only in a
                // transaction of its own, not one of the Store opened elsewhere that it folded into
                if (layer.currentOperationId() === edit.operationId) {
                  edit.opened = true;
                  layer.transact(nothing, edit.source, { hasMoreParts: true });
                }
                return write();
              },
              edit.source,
              { operationId: edit.operationId },
            );
      // A feature the work could not write then is written by a later part
      if (!through) edit.early.delete(ref);
    } catch (error) {
      // A write that threw is not taken as applied (the Store refused it): a later part writes it
      edit.early.delete(ref);
      throw error;
    }
  };

  /**
   * Prepares the work of an edit about to write for the first time; an edit whose work throws
   * then ends, rejected with what it threw, and nothing of it is written. One started in a
   * `draw.transact`, whose change was told as its first part, ends at its turn with its last part
   *
   * @returns False when the edit ended, or ends at its turn
   */
  const prepareEdit = (edit: Edit): boolean => {
    if (edit.prepared) return true;
    edit.prepared = true;
    try {
      edit.work.prepare?.();
    } catch (error) {
      if (edit.opened) {
        stopAt(edit, { error });
        return false;
      }
      leave(edit);
      edit.reject(error);
      return false;
    }
    return true;
  };

  /** Runs `fn`, as a write of the deletion of the layers of the edit when it marks them */
  const asWritesOf = <T>(edit: Edit, fn: () => T): T =>
    edit.marking ? layer.asLayerDeletion(fn) : fn();

  /** Calls the end of the work of an edit, in the transaction of its last part */
  const endWork = (edit: Edit, stopped: boolean): void => {
    const more = edit.work.end?.(stopped);
    if (typeof more === 'number') edit.counts.changedCount += more;
  };

  /** Takes a row deleted out of the targets of the edits */
  const leaveTargets = (ref: number): void => {
    for (const queued of queue) {
      if (isSlot(queued) || queued.items) continue;
      if (findSorted(queued.sorted, ref) >= 0) queued.gone.add(ref);
    }
  };

  /**
   * A change of the Store: the rows of the targets it deleted leave them. A change with `reset`
   * ends every edit of a target (its rows are gone), whether it started or not, and every edit
   * that makes its items and has written a part, unless the change is of its own operation (the
   * clear of a replacement); an edit that makes its items and has not written yet goes on, as it
   * writes what is not there
   */
  const onStoreChange = (change: RowChange): void => {
    if (change.reset) {
      for (const queued of queue) {
        if (isSlot(queued)) continue;
        if (queued.items && (!queued.started || change.operationId === queued.operationId)) {
          continue;
        }
        queued.at = queued.size;
      }
      return;
    }
    if (!change.rows) return;
    for (const rows of change.rows.layers.values()) {
      const { deleted } = rows;
      for (let i = 0; i < deleted.length; i++) {
        leaveTargets(deleted[i]);
      }
    }
  };

  /** Follows the writes and the deletions while some edit is under way, and stops after */
  const follow = (): void => {
    if (queue.length > 0 && stopListening === null && !destroyed) {
      layer.setBeforeFeatureWrite(beforeFeatureWrite);
      const unsubscribe = store.subscribe(onStoreChange);
      stopListening = () => {
        unsubscribe();
        layer.setBeforeFeatureWrite(null);
      };
    } else if (queue.length === 0 && stopListening !== null) {
      const stop = stopListening;
      stopListening = null;
      stop();
    }
  };

  // ==========================================================================
  // The parts
  // ==========================================================================

  /** Writes the next batch of a part, by the rows of the target or by the items of the work */
  const writeNext = (edit: Edit, size: number): { rows: number; cut: boolean } => {
    const { work } = edit;
    if ('writeItems' in work) return writeItemBatch(edit, work, size);
    if ('writeFeatures' in work || 'writeRows' in work) return writeBatch(edit, work, size);
    const ref = edit.order[edit.at];
    edit.at += 1;
    if (ref < 0 || edit.early.has(ref) || edit.gone.has(ref)) return { rows: 0, cut: false };
    const id = tables.getRowId(ref);
    if (id === undefined) return { rows: 0, cut: false };
    visit(edit, id, ref);
    return { rows: 1, cut: false };
  };

  /**
   * Writes the next part of the edit; true when it was its last. Nothing is written when the edit
   * stops, or ends, while its work asks what it needs before the part: the next turn stops it
   */
  const writePart = (edit: Edit): boolean => {
    const started = now();
    const limit = edit.rowsPerPart;
    if (asksBefore(edit)) {
      // At most a batch of the most rows, so that no part reads ahead more than that: the work may
      // end the part before a feature after them that it needs to ask about
      askBefore(edit, nextIds(edit, Math.min(limit, BULK_BATCH_MAX)));
      if (queue[0] !== edit || stops(edit)) return false;
    }
    edit.started = true;
    // A work of one feature at a time is given one at a time; any other, a batch
    const batched = !('writeFeature' in edit.work);
    let rows = 0;
    /** Writes the features of the part, in its transaction */
    const write = (): void => {
      while (edit.at < edit.size) {
        const size = batched
          ? Math.max(1, Math.min(batchSizeOf(edit, now() - started), limit - rows))
          : 1;
        const batch = writeNext(edit, size);
        rows += batch.rows;
        // The part ends where the work stopped before a feature, or the edit stops
        if (batch.cut || rows >= limit || now() - started >= budget || stops(edit)) break;
      }
      // Rows are left, or the edit stops at its next turn: the change of this part is one
      // that more follow
      if (edit.at < edit.size || stops(edit)) {
        layer.transact(nothing, edit.source, { hasMoreParts: true });
      } else {
        endWork(edit, false);
        edit.closed = true;
      }
    };
    asWritesOf(edit, () =>
      layer.transact(
        () => {
          try {
            asWriting(() => withLocksOf(edit, write));
          } catch (error) {
            // The change of the part is the last of the edit, which ends where it failed
            edit.closed = true;
            throw error;
          }
        },
        edit.source,
        { operationId: edit.operationId },
      ),
    );
    if (rows > 0) {
      // The rows of the next part, from the time a row took in this one, listeners included
      const perRow = (now() - started) / rows;
      edit.rowsPerPart =
        perRow > 0 ? Math.max(1, Math.floor(budget / perRow)) : Number.POSITIVE_INFINITY;
    }
    return edit.closed;
  };

  /** The counts of an edit, as its promise gives them */
  const resultOf = (edit: Edit, stopped: boolean): EditCounts => {
    const result: EditCounts = {
      operationId: edit.operationId,
      changedCount: edit.counts.changedCount,
      lockedCount: edit.counts.lockedCount,
      missingCount: edit.counts.missingCount,
      stopped,
    };
    const created = edit.work.createdIds?.();
    if (created) result.createdIds = makeIdSet(created);
    // The vertices left as they are, for a work that counts them
    const skipped = edit.work.skippedVertexCount?.();
    if (skipped !== undefined) result.skippedVertexCount = skipped;
    return result;
  };

  /** Takes an edit, or a place of a load, out of the queue once it has ended */
  const leave = (queued: Queued): void => {
    const at = queue.indexOf(queued);
    if (at >= 0) queue.splice(at, 1);
    if (!isSlot(queued) && queued.marking) {
      queued.marking = false;
      layer.setLayersBeingDeleted(null);
    }
    queued.markEnded();
    follow();
  };

  /**
   * Writes the last part of an edit that stops, with nothing in it, and resolves its promise, or
   * rejects it with the error its work met. An edit that makes its items and has written nothing
   * writes no part, and resolves with null, as read-only gives at its start
   *
   * @returns False when the Store cannot be written now (its listeners are told a change): the
   *   edit stops in a later task
   */
  const stopEdit = (edit: Edit): boolean => {
    const failure = edit.stop?.failure;
    if (edit.items && !edit.started && !failure) {
      leave(edit);
      edit.resolve(null);
      return true;
    }
    edit.closed = true;
    try {
      asWritesOf(edit, () =>
        layer.transact(() => withLocksOf(edit, () => endWork(edit, true)), edit.source, {
          operationId: edit.operationId,
          stopped: true,
        }),
      );
    } catch (error) {
      if (error instanceof DrawError && error.code === 'invalidState') {
        edit.closed = false;
        return false;
      }
      leave(edit);
      edit.reject(error);
      return true;
    }
    leave(edit);
    if (failure) edit.reject(failure.error);
    else edit.resolve(resultOf(edit, true));
    return true;
  };

  /** Writes the next part of the edit being written, in a task of its own */
  const step = (): void => {
    waiting = false;
    if (destroyed) return;
    const edit = head();
    if (!edit || edit.inTransaction) return;
    if (stops(edit)) {
      if (!stopEdit(edit)) {
        waiting = true;
        schedule(step);
        return;
      }
    } else {
      if (!prepareEdit(edit)) {
        next();
        return;
      }
      if (edit.work.deletesLayers && !edit.marking) {
        // From its first part on, the layers it deletes take no other write of this client
        layer.setLayersBeingDeleted(new Set(edit.work.deletesLayers));
        edit.marking = true;
      }
      let last = false;
      try {
        last = writePart(edit);
      } catch (error) {
        // The edit ends where it failed: the change of the part closed its operation
        leave(edit);
        edit.reject(error);
        next();
        return;
      }
      if (last) {
        leave(edit);
        // A write of the last part the Store refused ends the edit as one that stopped, or as one
        // refused when nothing of it was written; an edit of locked features only whose work left
        // each of them for its lock is refused as well
        const outcome = edit.work.outcome?.();
        const refused = outcome === 'refused' || (edit.allLocked && !edit.passed);
        edit.resolve(refused ? null : resultOf(edit, outcome === 'stopped'));
      }
    }
    next();
  };

  /** Whether an edit just started may be written now, in no task of its own */
  const writesNow = (edit: Edit): boolean =>
    edit.size <= BULK_BATCH_MAX &&
    head() === edit &&
    !waiting &&
    !writing &&
    applyingFirst === 0 &&
    transactions === 0 &&
    layer.currentOperationId() === undefined;

  /** Waits for a later task to write the next part, when one is to be written */
  const next = (): void => {
    if (waiting || destroyed) return;
    const edit = head();
    if (!edit || edit.inTransaction) return;
    waiting = true;
    schedule(step);
  };

  // ==========================================================================
  // The members
  // ==========================================================================

  /** Throws unless the options of an edit are options */
  const checkOptions = (given: unknown): EditOptions => {
    if (given === undefined) return {};
    if (!isRecord(given)) throw invalidInput('The options must be an object');
    if (given.source !== undefined && typeof given.source !== 'string') {
      throw invalidInput('source must be a string');
    }
    if (given.ignoreLocks !== undefined && typeof given.ignoreLocks !== 'boolean') {
      throw invalidInput('ignoreLocks must be a boolean');
    }
    return given as EditOptions;
  };

  /** An edit, with its promise, in the shape the queue holds it */
  const newEdit = (
    fields: Pick<
      Edit,
      | 'operationId'
      | 'source'
      | 'ignoreLocks'
      | 'work'
      | 'decidesLocks'
      | 'allLocked'
      | 'byRows'
      | 'order'
      | 'sorted'
      | 'places'
      | 'inTransaction'
    > & { readonly lockedBefore: number; readonly missing: number },
  ): { edit: Edit; promise: Promise<EditCounts | null> } => {
    const { promise, resolve, reject, ended, markEnded } = settlement();
    const { lockedBefore, missing, ...given } = fields;
    const items = 'writeItems' in given.work;
    const edit: Edit = {
      ...given,
      items,
      size: 'writeItems' in given.work ? given.work.itemCount : given.order.length,
      passed: false,
      at: 0,
      started: false,
      opened: false,
      closed: false,
      late: applyingFirst > 0,
      early: new Set(),
      gone: new Set(),
      // The work of the listeners is not known before the first part: it writes a batch at most
      rowsPerPart: BULK_BATCH_MAX,
      batchRows: 0,
      batchRowMs: Number.NaN,
      counts: { changedCount: 0, lockedCount: lockedBefore, missingCount: missing },
      stop: null,
      prepared: false,
      marking: false,
      resolve,
      reject,
      ended,
      markEnded,
    };
    countWork(counts, 'objectsCreated', 4);
    if (edit.late) {
      schedule(() => {
        edit.late = false;
      });
    }
    return { edit, promise };
  };

  const start = (
    target: FeatureTarget,
    given: EditOptions | undefined,
    makeWork: BulkEditWork | BulkEditWorkFactory,
    startOptions: BulkStartOptions = {},
  ): Promise<EditCounts | null> => {
    if (destroyed) throw destroyedError();
    const editOptions = checkOptions(given);
    const open = scope;
    if (open) {
      if (open.edit) {
        throw new DrawError(
          'invalidState',
          'One bulk edit at most can be started in one draw.transact',
        );
      }
      if (editOptions.source !== undefined && editOptions.source !== open.source) {
        throw new DrawError(
          'invalidState',
          `A bulk edit of the source ${JSON.stringify(editOptions.source)} cannot be started in a draw.transact of the source ${JSON.stringify(open.source)}`,
        );
      }
    }
    // A target given as references of rows is read in place of the target (copied once)
    const byRows = startOptions.targetRows !== undefined;
    const { refs, missing } = startOptions.targetRows
      ? { refs: startOptions.targetRows, missing: 0 }
      : readTarget(target);
    if (layer.isReadOnly()) return Promise.resolve(null);
    const { order, sorted, places } = indexTarget(refs);
    const ignoreLocks =
      startOptions.writesLocked === true ||
      (editOptions.ignoreLocks ?? open?.ignoreLocks ?? locksIgnored(layer));
    if (startOptions.refuses?.(ignoreLocks)) return Promise.resolve(null);
    const decidesLocks = !ignoreLocks && startOptions.decidesLocks === true;
    // A work that decides the locks is given a target of locked features only, and may write some
    const allLocked = !ignoreLocks && everyLocked(order, byRows);
    if (allLocked && !decidesLocks) return Promise.resolve(null);
    const operationId =
      (open ? layer.currentOperationId() : undefined) ??
      startOptions.operationId ??
      store.createOperationId();
    const work =
      typeof makeWork === 'function'
        ? makeWork(
            {
              operationId,
              featureCount: sorted.length,
              onlyId: sorted.length === 1 ? tables.getRowId(sorted[0]) : undefined,
            },
            {
              ignoreLocks,
              targets: (id) => {
                const ref = tables.getRowRef(id);
                return ref !== undefined && findSorted(sorted, ref) >= 0;
              },
              targetKinds: (withAxes) => kindsOf(sorted, withAxes),
            },
          )
        : makeWork;
    if ('writeItems' in work) {
      throw new Error('A work that makes its items is started by startItems');
    }
    // An edit of a target of rows writes rows, and no other edit does
    if (byRows !== 'writeRows' in work) {
      throw new Error(
        byRows
          ? 'An edit of a target of rows needs a work that writes rows'
          : 'A work that writes rows needs a target of rows',
      );
    }
    const { edit, promise } = newEdit({
      operationId,
      source: editOptions.source ?? open?.source ?? 'local',
      ignoreLocks,
      work,
      decidesLocks,
      allLocked,
      byRows,
      order,
      sorted,
      places,
      inTransaction: open !== null,
      lockedBefore: startOptions.lockedBefore ?? 0,
      missing,
    });
    if (open) open.edit = edit;
    queue.push(edit);
    follow();
    if (startOptions.atOnce && writesNow(edit)) step();
    else next();
    return promise;
  };

  /**
   * An edit whose work makes its items, put in the queue where `at` says (at its end when left
   * out), or null when the document is read-only
   */
  const queueItems = (
    work: BulkItemWork,
    source: UpdateSource,
    startOptions: BulkStartOptions,
    at?: number,
  ): Promise<EditCounts | null> => {
    if (layer.isReadOnly()) return Promise.resolve(null);
    const { edit, promise } = newEdit({
      operationId: startOptions.operationId ?? store.createOperationId(),
      source,
      ignoreLocks: false,
      work,
      decidesLocks: false,
      allLocked: false,
      byRows: false,
      order: NO_ROWS,
      sorted: NO_ROWS,
      places: NO_ROWS,
      inTransaction: false,
      lockedBefore: 0,
      missing: 0,
    });
    if (at === undefined) queue.push(edit);
    else queue[at] = edit;
    follow();
    next();
    return promise;
  };

  const startItems = (
    work: BulkItemWork,
    source: UpdateSource,
    startOptions: BulkStartOptions = {},
  ): Promise<EditCounts | null> => {
    if (destroyed) throw destroyedError();
    return queueItems(work, source, startOptions);
  };

  const reserve = (): LoadSlot => {
    if (destroyed) throw destroyedError();
    let markEnded: () => void = () => {};
    const ended = new Promise<void>((res) => {
      markEnded = res;
    });
    const slot: Slot = { slot: true, ended, markEnded, left: null };
    queue.push(slot);
    follow();
    let begun = false;
    return {
      begin(work, source, startOptions = {}) {
        if (begun) throw new Error('A load begins its edit once');
        begun = true;
        if (slot.left === 'destroyed') return Promise.reject(destroyedError());
        if (slot.left !== null) return Promise.resolve(null);
        const at = queue.indexOf(slot);
        const promise = queueItems(work, source, startOptions, at);
        // Read-only: the place is let go of, and the edit writes nothing
        if (queue[at] === slot) {
          slot.left = 'abandoned';
          leave(slot);
          next();
        }
        // The edit ends the place when it ends
        promise.then(markEnded, markEnded);
        return promise;
      },
      abandon() {
        if (begun || slot.left !== null) return;
        begun = true;
        slot.left = 'abandoned';
        leave(slot);
        next();
      },
      get destroyed() {
        return destroyed;
      },
    };
  };

  const inTransaction = <T>(
    source: UpdateSource,
    ignoreLocks: boolean,
    run: (asFn: <R>(fn: () => R) => R) => T,
  ): T => {
    const own: TransactionScope = { source, ignoreLocks, edit: null };
    transactions += 1;
    try {
      return run((fn) => {
        // Only while `fn` runs: what the listeners start when they are told of the change is an
        // edit of its own, after the one started in `fn`
        scope = own;
        let returned = false;
        try {
          const result = fn();
          returned = true;
          return result;
        } finally {
          scope = null;
          const { edit } = own;
          if (edit && !returned) {
            // `fn` threw: the edit does not start, and nothing is applied of it any more
            leave(edit);
            edit.resolve(null);
          } else if (edit && !destroyed && queue.includes(edit)) {
            // The change of the transaction is its first part, unless `fn` destroyed the instance
            // (destroy rejected it), or a write in `fn` had it applied first and it refused
            edit.opened = true;
            layer.transact(nothing, source, { hasMoreParts: true });
          }
        }
      });
    } finally {
      transactions -= 1;
      if (own.edit) own.edit.inTransaction = false;
      next();
      // The instance was destroyed before the change was told: the edits under way end their
      // operations now that the transaction has closed, and then reject
      if (transactions === 0) {
        const closing = closeAfterTransaction;
        closeAfterTransaction = [];
        for (const each of closing) writeLastPartOnDestroy(each);
        for (const each of closing) {
          each.markEnded();
          each.reject(destroyedError());
        }
      }
    }
  };

  const waitForWrites = (): Promise<void> => {
    if (queue.length === 0) return Promise.resolve();
    return Promise.all(queue.map((queued) => queued.ended)).then(nothing);
  };

  /** Lets go of every place of a load not begun, for read-only or the destroy of the instance */
  const letGoOfSlots = (why: 'stopped' | 'destroyed'): void => {
    for (const queued of [...queue]) {
      if (!isSlot(queued)) continue;
      queued.left = why;
      leave(queued);
    }
  };

  const stopAll = (): void => {
    if (queue.length === 0) return;
    letGoOfSlots('stopped');
    for (const queued of queue) if (!isSlot(queued)) stopAt(queued);
    // They stop now, one after another, in their order; in a transaction, whose one change could
    // not be the last part of each, once it has closed
    const inTransaction = layer.currentOperationId() !== undefined;
    for (let edit = inTransaction ? undefined : head(); edit && stops(edit); ) {
      // One whose last part is being told, or whose `draw.transact` is, ends by itself
      if (edit.closed || edit.inTransaction || !stopEdit(edit)) break;
      edit = head();
    }
    next();
  };

  /** Writes the last part of an edit under way when the instance is destroyed */
  const writeLastPartOnDestroy = (edit: Edit): void => {
    try {
      asWritesOf(edit, () =>
        layer.transact(nothing, edit.source, { operationId: edit.operationId, stopped: true }),
      );
    } catch (error) {
      console.error('Error while the last part of a bulk edit was written:', error);
    } finally {
      if (edit.marking) {
        edit.marking = false;
        layer.setLayersBeingDeleted(null);
      }
    }
  };

  const destroy = (): void => {
    if (destroyed) return;
    letGoOfSlots('destroyed');
    // One whose last part is being told ends once it is told, as it has written everything it was to
    const edits = (queue as Edit[]).filter((edit) => !edit.closed);
    queue.length = 0;
    // The edit being written, and those a part of which was told, end their operations for the
    // subscribers of the Store first; in the fn of draw.transact, once its transaction has closed
    // (they would fold into it, their numbers and `stopped` unused). An edit that makes its items
    // and has written nothing has no part to end
    const open = edits.filter(
      (edit, i) => edit.opened || (!edit.inTransaction && i === 0 && (edit.started || !edit.items)),
    );
    // Before the last parts are told, so that a listener starts no edit that would never end
    destroyed = true;
    if (transactions > 0) closeAfterTransaction = open;
    else for (const edit of open) writeLastPartOnDestroy(edit);
    for (const edit of edits) {
      if (closeAfterTransaction.includes(edit)) continue;
      edit.markEnded();
      edit.reject(destroyedError());
    }
    follow();
  };

  const takeOperationId = (): number => store.createOperationId();

  return {
    layer,
    takeOperationId,
    start,
    startItems,
    reserve,
    inTransaction,
    waitForWrites,
    stopAll,
    destroy,
    schedule,
    budgetMs: budget,
    now,
    isDestroyed: () => destroyed,
  };
}

/** The field of a draw instance that holds its bulk edits */
const BULK_EDITS = Symbol('the bulk edits');

/**
 * Gives a draw instance its bulk edits, in a field no other module can name
 *
 * @internal
 */
export function holdBulkEdits(draw: object, edits: BulkEdits): void {
  Object.defineProperty(draw, BULK_EDITS, { value: edits });
}

/**
 * The bulk edits of a draw instance (undefined for an object that holds none)
 *
 * @internal
 */
export function bulkEditsOf(draw: unknown): BulkEdits | undefined {
  if (typeof draw !== 'object' || draw === null) return undefined;
  return (draw as { [BULK_EDITS]?: BulkEdits })[BULK_EDITS];
}
