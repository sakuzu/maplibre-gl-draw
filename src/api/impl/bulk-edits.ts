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
 *   A part writes one row at least, however long it takes.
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
 *   the edit being written is first applied to that feature alone. Outside a transaction, that is a transaction of its own, a
 *   part of the operation of the edit; inside one (the fn of `draw.transact`, or the transaction
 *   a write opened before it writes the row), it is written in that transaction. A change written
 *   to the Store directly is not held up: a later part reads the values the features have then.
 * - Read-only stops the edits: each writes its last part, with nothing in it and
 *   `stopped: true`. So does a work that met an error it does not throw (a failure, read from
 *   `BulkWorkHooks.outcome` each time the work is called): the part it was met in ends there as
 *   one that more follow, the edit stops at its next turn the same way, and its promise rejects
 *   with the error. Whether an edit stops is held in one place (`Edit.stop`, read through
 *   `stops`). `destroy` writes that part for the edit being written, and then rejects every
 *   edit with `invalidState`; the edits waiting write nothing. In the fn of a
 *   `draw.transact`, that part is written once the transaction has closed, before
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
  BulkRowWork,
  BulkStartOptions,
  BulkWork,
  BulkWorkFactory,
  BulkWorkFailure,
  BulkWorkStart,
} from '../../operations/bulk-work.js';
import { countWork, type WorkCounts, workCountsOf } from '../../shared/work-counts.js';
import type { StoreChange as RowChange, Store as RowStore } from '../../store/built-in/types.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { UpdateSource } from '../../store/types.js';
import { DrawError } from '../errors.js';
import type { EditCounts, EditOptions, FeatureTarget } from '../features.js';
import { createTargetReader, findSorted } from './bulk-target.js';
import { makeIdSet } from './id-set.js';
import { invalidInput, isRecord, locksIgnored, withLocksIgnored } from './shared.js';

/** The time of one part, the work of the listeners of its change included (ms) */
export const BULK_PART_BUDGET_MS = 50;

/** The features of the first batch of an edit that writes several features at a time */
export const BULK_FIRST_BATCH = 16;

/** The most features one batch of an edit that writes several features at a time is given */
export const BULK_BATCH_MAX = 1024;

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
 * What one bulk edit does to the features of its target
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
   *   called when the edit resolves with null at once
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
   * Runs the outermost `draw.transact` of the instance: `run` opens its transaction, and calls
   * `endOfFn` at the end of `fn`, inside the transaction, so that an edit started in `fn` makes
   * the change of the transaction its first part. When `run` throws, the edit started in `fn`
   * does not start (its promise resolves with null)
   */
  inTransaction<T>(source: UpdateSource, ignoreLocks: boolean, run: (endOfFn: () => void) => T): T;
  /** Resolves once the edits started and not ended when it is called have ended */
  waitForWrites(): Promise<void>;
  /** Stops every edit: read-only was turned on */
  stopAll(): void;
  /** Ends every edit: the instance is destroyed */
  destroy(): void;
}

/**
 * Why an edit stops at its next turn: read-only was turned on, or its work met an error it does
 * not throw (`failure`, which its promise rejects with)
 */
interface EditStop {
  readonly failure?: BulkWorkFailure;
}

/** The counts of an edit as they grow */
interface Counts {
  changedCount: number;
  lockedCount: number;
  missingCount: number;
}

/** One bulk edit, from its start to its last change */
interface Edit {
  readonly operationId: number;
  readonly source: UpdateSource;
  readonly ignoreLocks: boolean;
  readonly work: BulkEditWork;
  /** Whether its work decides the locks, feature by feature (never when it ignores them) */
  readonly decidesLocks: boolean;
  /**
   * Whether every feature of its target was locked when it started, for a work that decides the
   * locks: it then resolves with null unless some feature passed (`passed`)
   */
  readonly allLocked: boolean;
  /** Whether its work went through a feature it did not leave as it is for its lock */
  passed: boolean;
  /** Whether the target was given as references of rows (the work then writes rows) */
  readonly byRows: boolean;
  /** The references of the rows of the target, in its order; -1 for one given again */
  readonly order: Int32Array;
  /** The same references, each once, in rising order */
  readonly sorted: Int32Array;
  /** The position in `order` of each reference of `sorted` */
  readonly places: Int32Array;
  /** The position in `order` of the next row a part writes */
  at: number;
  /** The rows a write of this client touched first, to which the edit was applied then */
  readonly early: Set<number>;
  /** The rows of the target deleted since the edit started */
  readonly gone: Set<number>;
  /** How many rows the next part writes at most (`BULK_BATCH_MAX` for the first) */
  rowsPerPart: number;
  /** How many rows the last batch had (a work that writes several features at a time) */
  batchRows: number;
  /** The time a row of the last batch took (ms); NaN before the first batch */
  batchRowMs: number;
  readonly counts: Counts;
  /** Whether it waits for the transaction of `draw.transact` it was started in to end */
  inTransaction: boolean;
  /**
   * Why it stops at its next turn; null while it goes on. Set by `stopAt` only; whether it stops
   * is read through `stops` only, and the error it rejects with by `stopEdit`
   */
  stop: EditStop | null;
  /** Whether its work was prepared (see `BulkWorkHooks.prepare`) */
  prepared: boolean;
  /** Whether the layers it deletes refuse the other writes of this client now */
  marking: boolean;
  readonly resolve: (counts: EditCounts | null) => void;
  readonly reject: (error: unknown) => void;
  /** Resolves when the edit has ended, however it ended */
  readonly ended: Promise<void>;
  readonly markEnded: () => void;
}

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
  const budget = options.budgetMs ?? BULK_PART_BUDGET_MS;
  const now = options.now ?? (() => performance.now());
  const schedule = options.schedule ?? ((fn: () => void) => void setTimeout(fn, 0));

  /** The edits started and not ended, in the order they were started: the first is written */
  const queue: Edit[] = [];
  /** Whether a task that writes the next part is waiting */
  let waiting = false;
  /** Whether the edits write a part now (the writes of the layer then do not call back) */
  let writing = false;
  let destroyed = false;
  let scope: TransactionScope | null = null;
  /**
   * The edit being written when the instance was destroyed in the fn of `draw.transact`: its last
   * part is written once the transaction has closed
   */
  let closeAfterTransaction: Edit | null = null;
  let stopListening: (() => void) | null = null;

  const { readTarget, indexTarget, kindsOf } = createTargetReader(layer, counts);

  // ==========================================================================
  // The features
  // ==========================================================================

  /** Whether a feature is locked: itself, its group or its layer */
  const isLocked = (id: string): boolean => {
    const place = layer.getFeaturePlace(id);
    if (!place) return false;
    if (place.locked) return true;
    if (place.groupId !== undefined && store.getGroup(place.groupId)?.locked === true) return true;
    return store.getLayer(place.layerId)?.locked === true;
  };

  /**
   * Whether the row of a feature is locked: by its ID, or by its reference for a target given as
   * references of rows (a deleted row kept included)
   */
  const rowLocked = (byRows: boolean, id: string, ref: number): boolean =>
    byRows ? layer.isRowLocked(ref) : isLocked(id);

  /** Whether every feature of a target is locked (false for a target of no feature) */
  const everyLocked = (order: Int32Array, byRows: boolean): boolean => {
    let any = false;
    for (let i = 0; i < order.length; i++) {
      const ref = order[i];
      if (ref < 0) continue;
      const id = tables.getRowId(ref);
      if (id === undefined) continue;
      if (!rowLocked(byRows, id, ref)) return false;
      any = true;
    }
    return any;
  };

  // ==========================================================================
  // Whether an edit stops
  // ==========================================================================

  /** Whether an edit stops at its next turn: the one state of it, or read-only */
  const stops = (edit: Edit): boolean => edit.stop !== null || layer.isReadOnly();

  /** Makes an edit stop at its next turn (the first reason given is kept) */
  const stopAt = (edit: Edit, failure?: BulkWorkFailure): void => {
    edit.stop ??= failure ? { failure } : {};
  };

  /**
   * Calls the work of an edit (the one way it is called), and reads once after the call whether
   * it met an error it does not throw: the edit then stops at its next turn
   */
  const callWork = <T>(edit: Edit, call: (work: BulkEditWork) => T): T => {
    const result = call(edit.work);
    const outcome = edit.work.outcome?.();
    if (typeof outcome === 'object') stopAt(edit, outcome);
    return result;
  };

  /** Whether the work of an edit asks what it needs before its parts (`beforePart`) */
  const asksBefore = (edit: Edit): boolean =>
    'writeFeatures' in edit.work && edit.work.beforePart !== undefined;

  /**
   * The next features of the target of an edit, at most `max` of them: the rows deleted or
   * written first passed over, the locked ones given
   */
  const nextIds = (edit: Edit, max: number): string[] => {
    const { order } = edit;
    const ids: string[] = [];
    for (let i = edit.at; i < order.length && ids.length < max; i++) {
      const ref = order[i];
      if (ref < 0 || edit.early.has(ref) || edit.gone.has(ref)) continue;
      const id = tables.getRowId(ref);
      if (id !== undefined) ids.push(id);
    }
    countWork(counts, 'objectsCreated');
    return ids;
  };

  /**
   * Gives the work of an edit that asks before its parts (`beforePart`) the features it may write
   * next, outside any transaction of the edit. The writes of the layer do not call back then, as
   * in a part
   */
  const askBefore = (edit: Edit, ids: readonly string[]): void => {
    const { work } = edit;
    if (!('writeFeatures' in work) || !work.beforePart || ids.length === 0) return;
    const was = writing;
    writing = true;
    try {
      callWork(edit, () => work.beforePart?.(ids));
    } finally {
      writing = was;
    }
  };

  /**
   * Counts what a work said of a feature it was given (`changed`: 1 changed, 2 left locked; below
   * 0 when it did not go through it)
   */
  const countWritten = (edit: Edit, written: number): void => {
    if (written < 0) return;
    if (written === 2) {
      edit.counts.lockedCount += 1;
      return;
    }
    edit.passed = true;
    if (written === 1) edit.counts.changedCount += 1;
  };

  /**
   * Writes the edit to one feature, whatever the work writes at a time
   *
   * @returns What the work said of it (0, 1 changed, 2 left locked), or -1 when it did not go
   *   through it
   */
  const writeOne = (work: BulkEditWork, id: string, ref: number, locked: boolean): number => {
    if ('writeRows' in work) {
      const changed = new Uint8Array(1);
      countWork(counts, 'objectsCreated', 2);
      work.writeRows(Int32Array.of(ref), changed);
      return changed[0];
    }
    if (!('writeFeatures' in work)) return work.writeFeature(id) ? 1 : 0;
    const changed = new Uint8Array(1);
    countWork(counts, 'objectsCreated', locked ? 3 : 2);
    work.writeFeatures([id], changed, locked ? Uint8Array.of(1) : undefined);
    return changed[0] === 3 ? -1 : changed[0];
  };

  /**
   * Applies the edit to one feature: a locked one stays as it is, and is counted, unless the work
   * decides the locks
   *
   * @returns False when the work did not go through it (a later part writes it)
   */
  const visit = (edit: Edit, id: string, ref: number): boolean => {
    const locked = !edit.ignoreLocks && rowLocked(edit.byRows, id, ref);
    if (locked && !edit.decidesLocks) {
      edit.counts.lockedCount += 1;
      return true;
    }
    const written = callWork(edit, (work) => writeOne(work, id, ref, locked));
    countWritten(edit, written);
    return written >= 0;
  };

  /**
   * The rows of the next batch: as many as the time a row of the batch before took leaves in the
   * budget of the part, at most twice the batch before and `BULK_BATCH_MAX`; one at least
   */
  const batchSizeOf = (edit: Edit, elapsed: number): number => {
    if (Number.isNaN(edit.batchRowMs)) return BULK_FIRST_BATCH;
    const growth = Math.min(BULK_BATCH_MAX, edit.batchRows * 2);
    if (edit.batchRowMs <= 0) return growth;
    return Math.max(1, Math.min(growth, Math.floor((budget - elapsed) / edit.batchRowMs)));
  };

  /**
   * Takes the order of an edit back to a feature of the batch just written that the work did not
   * go through, and the rows after it out of the counts (the work wrote none of them, and did not
   * delete the feature it stopped before)
   *
   * @param notGiven - The features given from that one on
   * @returns The rows taken back, the locked ones left out of the batch after it included
   */
  const rewind = (edit: Edit, id: string, notGiven: number): number => {
    const ref = tables.getRowRef(id);
    const k = ref === undefined ? -1 : findSorted(edit.sorted, ref);
    if (k < 0) throw new Error('A bulk work stopped before a feature that is not in its target');
    const from = edit.places[k];
    let rows = 0;
    for (let i = from; i < edit.at; i++) {
      const at = edit.order[i];
      if (at < 0 || edit.early.has(at) || edit.gone.has(at)) continue;
      if (tables.getRowId(at) !== undefined) rows += 1;
    }
    edit.counts.lockedCount -= rows - notGiven;
    edit.at = from;
    return rows;
  };

  /**
   * Gives the next rows of the order, at most `size` of them, to a work that writes several
   * features or rows at a time: the rows deleted or written first are passed over, and a locked
   * one is counted and left out, unless the work decides the locks
   *
   * @returns The rows it went through, the locked ones included, and whether the work ended the
   *   part before the end of them
   */
  const writeBatch = (
    edit: Edit,
    work: BulkEditBatchWork | BulkEditRowWork,
    size: number,
  ): { readonly rows: number; readonly cut: boolean } => {
    const started = now();
    const { order } = edit;
    const byRows = 'writeRows' in work;
    const ids: string[] = [];
    const most = Math.min(size, order.length - edit.at);
    // The references of the rows given, for a work that writes rows
    const refs = byRows ? new Int32Array(most) : null;
    // The locked features among those given, for a work that decides the locks
    const locked = edit.decidesLocks ? new Uint8Array(most) : undefined;
    let given = 0;
    let rows = 0;
    while (edit.at < order.length && rows < size) {
      const ref = order[edit.at];
      edit.at += 1;
      if (ref < 0 || edit.early.has(ref) || edit.gone.has(ref)) continue;
      const id = tables.getRowId(ref);
      if (id === undefined) continue;
      rows += 1;
      if (!edit.ignoreLocks && rowLocked(edit.byRows, id, ref)) {
        if (!locked) {
          edit.counts.lockedCount += 1;
          continue;
        }
        locked[given] = 1;
      }
      if (refs) refs[given] = ref;
      else ids.push(id);
      given += 1;
    }
    let cut = false;
    if (given > 0) {
      const changed = new Uint8Array(given);
      countWork(counts, 'objectsCreated', locked ? 3 : 2);
      callWork(edit, () => {
        if (refs) (work as BulkEditRowWork).writeRows(refs.subarray(0, given), changed);
        else (work as BulkEditBatchWork).writeFeatures(ids, changed, locked);
      });
      // The features it went through: those before the one it stopped before (3), if any
      let end = 0;
      while (end < given && changed[end] !== 3) countWritten(edit, changed[end++]);
      if (end < given) {
        cut = true;
        rows -= rewind(edit, ids[end], given - end);
      }
    }
    if (rows > 0) {
      edit.batchRows = rows;
      edit.batchRowMs = (now() - started) / rows;
    }
    return { rows, cut };
  };

  /** Runs `fn` with the locks ignored when the edit ignores them */
  const withLocksOf = <T>(edit: Edit, fn: () => T): T =>
    edit.ignoreLocks ? withLocksIgnored(layer, fn) : fn();

  /** Whether the row is in the target of the edit and was not reached yet */
  const notReached = (edit: Edit, ref: number): boolean => {
    const k = findSorted(edit.sorted, ref);
    if (k < 0 || edit.places[k] < edit.at) return false;
    return !edit.early.has(ref) && !edit.gone.has(ref);
  };

  // ==========================================================================
  // What the edits follow while some is under way
  // ==========================================================================

  /**
   * Called by the layer before a write of this client reads a feature to write it or to make the
   * values it writes, and before it writes the row of a feature: the edit being written is applied to it first when it has not
   * reached it yet. Outside a transaction, in a transaction of its own with the number of the
   * edit, a part that more follow; inside one, in that transaction (a transaction of the Store
   * has one number)
   */
  const beforeFeatureWrite = (id: string): void => {
    if (writing) return;
    let edit = queue[0];
    if (!edit || stops(edit)) return;
    if (edit.work.appliesFirst === false) return;
    const ref = tables.getRowRef(id);
    if (ref === undefined || !notReached(edit, ref)) return;
    // An edit that refuses when it is about to write ends as if it had not been started, and the
    // write goes on with the next one
    while (!prepareEdit(edit)) {
      next();
      const following = queue[0];
      if (!following || stops(following) || following.inTransaction) return;
      if (following.work.appliesFirst === false || !notReached(following, ref)) return;
      edit = following;
    }
    const current = edit;
    // What the work asks before it writes, outside the transaction it is written in when that is
    // one of its own; the edit may stop, or end, meanwhile
    if (asksBefore(current)) {
      askBefore(current, [id]);
      if (queue[0] !== current || stops(current)) return;
    }
    edit.early.add(ref);
    writing = true;
    try {
      const through = withLocksOf(current, () => {
        if (layer.currentOperationId() !== undefined) return visit(current, id, ref);
        return layer.transact(
          () => {
            // A part that more follow, the last one of the edit being written later; only in a
            // transaction of its own, not one of the Store opened elsewhere that it folded into
            if (layer.currentOperationId() === current.operationId) {
              layer.transact(nothing, current.source, { hasMoreParts: true });
            }
            return visit(current, id, ref);
          },
          current.source,
          { operationId: current.operationId },
        );
      });
      // A feature the work could not write then is written by a later part
      if (!through) current.early.delete(ref);
    } catch (error) {
      // A write that threw is not taken as applied (the Store refused it): a later part writes it
      current.early.delete(ref);
      throw error;
    } finally {
      writing = false;
    }
  };

  /**
   * Prepares the work of an edit about to write for the first time; an edit whose work throws
   * then ends, rejected with what it threw, and nothing of it is written
   *
   * @returns False when the edit ended
   */
  const prepareEdit = (edit: Edit): boolean => {
    if (edit.prepared) return true;
    edit.prepared = true;
    try {
      edit.work.prepare?.();
    } catch (error) {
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

  /** A change of the Store: the rows of the targets it deleted leave them */
  const onStoreChange = (change: RowChange): void => {
    if (change.reset) {
      // Every row the targets named is gone
      for (const edit of queue) edit.at = edit.order.length;
      return;
    }
    if (!change.rows) return;
    for (const rows of change.rows.layers.values()) {
      const { deleted } = rows;
      for (let i = 0; i < deleted.length; i++) {
        const ref = deleted[i];
        for (const edit of queue) {
          if (findSorted(edit.sorted, ref) >= 0) edit.gone.add(ref);
        }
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
    let rows = 0;
    // Whether the part closed the operation of the edit (its last part)
    let closed = false;
    writing = true;
    try {
      withLocksOf(edit, () =>
        asWritesOf(edit, () =>
          layer.transact(
            () => {
              const { order, work } = edit;
              while (edit.at < order.length) {
                let cut = false;
                if ('writeFeatures' in work || 'writeRows' in work) {
                  const size = Math.min(batchSizeOf(edit, now() - started), limit - rows);
                  const batch = writeBatch(edit, work, Math.max(1, size));
                  rows += batch.rows;
                  cut = batch.cut;
                } else {
                  const ref = order[edit.at];
                  edit.at += 1;
                  if (ref >= 0 && !edit.early.has(ref) && !edit.gone.has(ref)) {
                    const id = tables.getRowId(ref);
                    if (id !== undefined) {
                      visit(edit, id, ref);
                      rows += 1;
                    }
                  }
                }
                // The part ends where the work stopped before a feature, or the edit stops
                if (cut || rows >= limit || now() - started >= budget || stops(edit)) break;
              }
              // Rows are left, or the edit stops at its next turn: the change of this part is one
              // that more follow
              if (edit.at < order.length || stops(edit)) {
                layer.transact(nothing, edit.source, { hasMoreParts: true });
              } else {
                endWork(edit, false);
                closed = true;
              }
            },
            edit.source,
            { operationId: edit.operationId },
          ),
        ),
      );
    } finally {
      writing = false;
    }
    if (rows > 0) {
      // The rows of the next part, from the time a row took in this one, listeners included
      const perRow = (now() - started) / rows;
      edit.rowsPerPart =
        perRow > 0 ? Math.max(1, Math.floor(budget / perRow)) : Number.POSITIVE_INFINITY;
    }
    return closed;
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

  /** Takes an edit out of the queue once it has ended */
  const leave = (edit: Edit): void => {
    const at = queue.indexOf(edit);
    if (at >= 0) queue.splice(at, 1);
    if (edit.marking) {
      edit.marking = false;
      layer.setLayersBeingDeleted(null);
    }
    edit.markEnded();
    follow();
  };

  /**
   * Writes the last part of an edit that stops, with nothing in it, and resolves its promise, or
   * rejects it with the error its work met
   *
   * @returns False when the Store cannot be written now (its listeners are told a change): the
   *   edit stops in a later task
   */
  const stopEdit = (edit: Edit): boolean => {
    try {
      withLocksOf(edit, () =>
        asWritesOf(edit, () =>
          layer.transact(() => endWork(edit, true), edit.source, {
            operationId: edit.operationId,
            stopped: true,
          }),
        ),
      );
    } catch (error) {
      if (error instanceof DrawError && error.code === 'invalidState') return false;
      leave(edit);
      edit.reject(error);
      return true;
    }
    leave(edit);
    const failure = edit.stop?.failure;
    if (failure) edit.reject(failure.error);
    else edit.resolve(resultOf(edit, true));
    return true;
  };

  /** Writes the next part of the edit being written, in a task of its own */
  const step = (): void => {
    waiting = false;
    if (destroyed) return;
    const edit = queue[0];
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

  /** Waits for a later task to write the next part, when one is to be written */
  const next = (): void => {
    if (waiting || destroyed) return;
    const edit = queue[0];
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
      : readTarget(target, startOptions.selection);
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
      store.newOperationId();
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
              targetKinds: () => kindsOf(sorted),
            },
          )
        : makeWork;
    // An edit of a target of rows writes rows, and no other edit does
    if (byRows !== 'writeRows' in work) {
      throw new Error(
        byRows
          ? 'An edit of a target of rows needs a work that writes rows'
          : 'A work that writes rows needs a target of rows',
      );
    }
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
    const edit: Edit = {
      operationId,
      source: editOptions.source ?? open?.source ?? 'local',
      ignoreLocks,
      work,
      decidesLocks,
      allLocked,
      passed: false,
      byRows,
      order,
      sorted,
      places,
      at: 0,
      early: new Set(),
      gone: new Set(),
      // The work of the listeners is not known before the first part: it writes a batch at most
      rowsPerPart: BULK_BATCH_MAX,
      batchRows: 0,
      batchRowMs: Number.NaN,
      counts: {
        changedCount: 0,
        lockedCount: startOptions.lockedBefore ?? 0,
        missingCount: missing,
      },
      inTransaction: open !== null,
      stop: null,
      prepared: false,
      marking: false,
      resolve,
      reject,
      ended,
      markEnded,
    };
    countWork(counts, 'objectsCreated', 4);
    if (open) open.edit = edit;
    queue.push(edit);
    follow();
    next();
    return promise;
  };

  const inTransaction = <T>(
    source: UpdateSource,
    ignoreLocks: boolean,
    run: (endOfFn: () => void) => T,
  ): T => {
    if (scope) return run(nothing);
    const own: TransactionScope = { source, ignoreLocks, edit: null };
    scope = own;
    let returned = false;
    try {
      const result = run(() => {
        // The change of the transaction is the first part of the edit started in `fn`, unless
        // `fn` destroyed the instance (the edit then does not start: destroy rejected it)
        if (own.edit && !destroyed) layer.transact(nothing, source, { hasMoreParts: true });
      });
      returned = true;
      return result;
    } finally {
      scope = null;
      const edit = own.edit;
      if (edit) {
        edit.inTransaction = false;
        if (returned) {
          next();
        } else {
          // `fn` threw: the edit does not start
          leave(edit);
          edit.resolve(null);
          next();
        }
      }
      // `fn` destroyed the instance: the edit being written ends its operation now that the
      // transaction has closed, and then rejects
      const closing = closeAfterTransaction;
      if (closing) {
        closeAfterTransaction = null;
        writeLastPartOnDestroy(closing);
        closing.markEnded();
        closing.reject(destroyedError());
      }
    }
  };

  const waitForWrites = (): Promise<void> => {
    if (queue.length === 0) return Promise.resolve();
    return Promise.all(queue.map((edit) => edit.ended)).then(nothing);
  };

  const stopAll = (): void => {
    if (queue.length === 0) return;
    for (const edit of queue) stopAt(edit);
    // The edits not waiting for their transaction stop now, one after another, in their order
    while (queue.length > 0 && !queue[0].inTransaction && !destroyed && stops(queue[0])) {
      if (!stopEdit(queue[0])) break;
    }
    next();
  };

  /** Writes the last part of the edit being written when the instance is destroyed */
  const writeLastPartOnDestroy = (edit: Edit): void => {
    try {
      withLocksOf(edit, () =>
        asWritesOf(edit, () =>
          layer.transact(nothing, edit.source, { operationId: edit.operationId, stopped: true }),
        ),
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
    const edits = queue.splice(0);
    const head = edits[0];
    // The edit being written ends its operation for the subscribers of the Store first; in the fn
    // of draw.transact, once its transaction has closed (it would fold into it, its number and
    // `stopped` unused)
    if (head && !head.inTransaction) {
      if (scope) closeAfterTransaction = head;
      else writeLastPartOnDestroy(head);
    }
    destroyed = true;
    for (const edit of edits) {
      if (edit === closeAfterTransaction) continue;
      edit.markEnded();
      edit.reject(destroyedError());
    }
    follow();
  };

  const takeOperationId = (): number => store.newOperationId();

  return { layer, takeOperationId, start, inTransaction, waitForWrites, stopAll, destroy };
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
