// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the parts of the bulk edits are written with: one edit as the bulk edits hold it, and the
 * batches a part gives its work, by the rows of its target or by its items (see `bulk-edits.ts`)
 *
 * A batch is cut by the same measure whatever the work writes: the first batch is small
 * (`BULK_FIRST_BATCH`), and each next one is as many rows or items as the time one of the batch
 * before took leaves in the budget of the part, at most twice the batch before and at most
 * `BULK_BATCH_MAX`.
 */

import type {
  BulkBatchWork,
  BulkItemWork,
  BulkRowWork,
  BulkWork,
  BulkWorkFailure,
} from '../../operations/bulk-work.js';
import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import type { FeatureTables } from '../../store/built-in/types.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { UpdateSource } from '../../store/types.js';
import type { EditCounts } from '../features.js';
import { findSorted } from './bulk-target.js';

/** The features of the first batch of an edit that writes several features at a time */
export const BULK_FIRST_BATCH = 16;

/** The most features one batch of an edit that writes several features at a time is given */
export const BULK_BATCH_MAX = 1024;

/**
 * Why an edit stops at its next turn: read-only was turned on, or its work met an error it does
 * not throw (`failure`, which its promise rejects with)
 *
 * @internal
 */
export interface EditStop {
  readonly failure?: BulkWorkFailure;
}

/**
 * The counts of an edit as they grow
 *
 * @internal
 */
export interface EditCountsSoFar {
  changedCount: number;
  lockedCount: number;
  missingCount: number;
}

/**
 * One bulk edit, from its start to its last change
 *
 * @internal
 */
export interface Edit {
  readonly operationId: number;
  readonly source: UpdateSource;
  readonly ignoreLocks: boolean;
  readonly work: BulkWork;
  /** Whether its work makes its own items, with no target ({@link BulkItemWork}) */
  readonly items: boolean;
  /** The rows of its target (the length of `order`), or the items of a work that makes them */
  readonly size: number;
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
  /** The position in `order`, or the item, the next part writes */
  at: number;
  /** Whether a part of it was written */
  started: boolean;
  /**
   * Whether a change that more follow was made its part otherwise than by a part written in its
   * turn (it was applied first to a feature in a transaction of its own, or started in a
   * `draw.transact`): its last part is owed to the subscribers
   */
  opened: boolean;
  /**
   * Whether its last part is written: it ends once the part is told, and nothing a listener of
   * that part does (read-only turned on, the instance destroyed) stops it or tells another one
   */
  closed: boolean;
  /**
   * Whether it was started while a write of this client had the edits applied first to a feature
   * (by a listener, or the function of an edit), until the next turn of the queue: that write may
   * have read its values already, so the edit is not applied first in its transaction, and comes
   * after it
   */
  late: boolean;
  /** The rows a write of this client touched first, to which the edit was applied then */
  readonly early: Set<number>;
  /** The rows of the target deleted since the edit started */
  readonly gone: Set<number>;
  /** How many rows or items the next part writes at most (`BULK_BATCH_MAX` for the first) */
  rowsPerPart: number;
  /** How many rows or items the last batch had */
  batchRows: number;
  /** The time a row or an item of the last batch took (ms); NaN before the first batch */
  batchRowMs: number;
  readonly counts: EditCountsSoFar;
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

/**
 * A batch a part wrote: the rows or items it went through (the locked ones included), and
 * whether the work ended the part before the end of them
 *
 * @internal
 */
export interface WrittenBatch {
  readonly rows: number;
  readonly cut: boolean;
}

/**
 * Makes what the parts of the bulk edits of an instance are written with
 *
 * @param layer - The layer over the Store the edits write through
 * @param tables - The tables of the Store under it, which the targets are read from
 * @param containerLocked - Whether the layer, or the group in it, of a feature is locked, as the
 *   Store holds them
 * @param budget - The time of one part (ms)
 * @param now - The clock of the budget (ms)
 * @internal
 */
export function createEditParts(
  layer: InstanceDocument,
  tables: FeatureTables,
  containerLocked: (layerId: string, groupId: string | undefined) => boolean,
  counts: WorkCounts | undefined,
  budget: number,
  now: () => number,
) {
  /** Whether a feature is locked: itself, its group or its layer */
  const isLocked = (id: string): boolean => {
    const place = layer.getFeaturePlace(id);
    if (!place) return false;
    return place.locked || containerLocked(place.layerId, place.groupId);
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
  const callWork = <T>(edit: Edit, call: (work: BulkWork) => T): T => {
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
  const writeOne = (work: BulkWork, id: string, ref: number, locked: boolean): number => {
    if ('writeItems' in work) throw new Error('A work that makes its items has no target');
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
   * The rows or items of the next batch: as many as the time one of the batch before took leaves
   * in the budget of the part, at most twice the batch before and `BULK_BATCH_MAX`; one at least
   */
  const batchSizeOf = (edit: Edit, elapsed: number): number => {
    if (Number.isNaN(edit.batchRowMs)) return BULK_FIRST_BATCH;
    const growth = Math.min(BULK_BATCH_MAX, edit.batchRows * 2);
    if (edit.batchRowMs <= 0) return growth;
    return Math.max(1, Math.min(growth, Math.floor((budget - elapsed) / edit.batchRowMs)));
  };

  /** Notes the time a row or an item of the batch just written took, from when it started */
  const timeBatch = (edit: Edit, rows: number, started: number): void => {
    if (rows <= 0) return;
    edit.batchRows = rows;
    edit.batchRowMs = (now() - started) / rows;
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
   */
  const writeBatch = (
    edit: Edit,
    work: BulkBatchWork | BulkRowWork,
    size: number,
  ): WrittenBatch => {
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
        if (refs) (work as BulkRowWork).writeRows(refs.subarray(0, given), changed);
        else (work as BulkBatchWork).writeFeatures(ids, changed, locked);
      });
      // The features it went through: those before the one it stopped before (3), if any
      let end = 0;
      while (end < given && changed[end] !== 3) countWritten(edit, changed[end++]);
      if (end < given) {
        cut = true;
        rows -= rewind(edit, ids[end], given - end);
      }
    }
    timeBatch(edit, rows, started);
    return { rows, cut };
  };

  /**
   * Gives the next items, at most `size` of them, to a work that makes its items: the part ends
   * after them when the work wrote fewer
   */
  const writeItemBatch = (edit: Edit, work: BulkItemWork, size: number): WrittenBatch => {
    const started = now();
    const most = Math.min(size, edit.size - edit.at);
    const wrote = callWork(edit, () => work.writeItems(edit.at, most));
    const rows = Math.max(0, Math.min(most, wrote));
    edit.at += rows;
    timeBatch(edit, rows, started);
    return { rows, cut: rows < most };
  };

  /** Whether the row is in the target of the edit and was not reached yet */
  const notReached = (edit: Edit, ref: number): boolean => {
    const k = findSorted(edit.sorted, ref);
    if (k < 0 || edit.places[k] < edit.at) return false;
    return !edit.early.has(ref) && !edit.gone.has(ref);
  };

  return {
    rowLocked,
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
  };
}
