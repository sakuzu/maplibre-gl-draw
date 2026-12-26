// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a bulk edit does to its features (the work the bulk edits of an instance write in parts),
 * and the member of the bulk edits that starts one
 *
 * The bulk edits themselves belong to the instance (`api/impl/bulk-edits.ts`); the operations and
 * the modes, which sit below it, start them through the shape written here.
 */

import type { EditCounts, EditOptions, FeatureTarget } from '../api/features.js';
import type { InstanceDocument } from '../store/document-access.js';
import type { PositionAxes } from '../store/types.js';

/**
 * What every work may do besides writing its features
 *
 * @internal
 */
export interface BulkWorkHooks {
  /**
   * Called once, when the edit is about to write to its features for the first time. Before its
   * first part, the edits started before it have ended. Before a write of this client that
   * touches one of its features first, they were applied to that feature, and may have the others
   * left to write: a work that reads more than that feature here sets `onlyInTurn`. What it
   * throws ends the edit, whose promise rejects with it, and nothing of the edit is written
   */
  prepare?(): void;
  /**
   * Called in the transaction of the last part of the edit, once the target is written (stopped
   * false), or in the one of the part that stops it (stopped true); not when the instance is
   * destroyed
   *
   * @returns The number of features it changed besides those of the target (added to
   *   `changedCount`)
   */
  end?(stopped: boolean): number | undefined;
  /**
   * How the edit ended, read once its last part is written (not when it stopped): `stopped` when
   * the Store refused a write of that part after the edit had written something (the edit then
   * resolves as one that stopped, the parts written staying), `refused` when it refused a write
   * before anything was written (the edit resolves with null, as read-only gives); undefined
   * when it wrote everything.
   *
   * A failure ({@link BulkWorkFailure}) is read as well each time the work is called (a batch,
   * a feature, `beforePart`): the work met an error it does not throw, and writes nothing more.
   * The part it was met in ends there, as one that more follow, with what was written before
   * it, and the edit stops as read-only stops it (its last part written with nothing in it and
   * `stopped: true`), its promise rejecting with the error
   */
  outcome?(): 'stopped' | 'refused' | BulkWorkFailure | undefined;
  /** The IDs of the features the edit created, read when its promise resolves */
  createdIds?(): readonly string[];
  /**
   * False when the edit is not applied first to a feature a write of this client touches (a
   * deletion of layers: the layers refuse the writes instead)
   */
  readonly appliesFirst?: boolean;
  /**
   * True when what the edit writes to a feature depends on more than that feature (the groups a
   * `restore` writes back, whether a duplication copies a whole group), which the edits started
   * before it may still change: it is applied first to a feature only while it is the one being
   * written. While it waits, a write of this client applies neither it nor the edits after it
   * first to a feature of its target or of a group; nor does it apply the edits after it to a
   * feature of a group while it is the one being written (they are written after the write then)
   */
  readonly onlyInTurn?: boolean;
  /**
   * The layers the edit deletes: from its first part on, they refuse the other writes of this
   * client, until the edit ends
   */
  readonly deletesLayers?: readonly string[];
  /**
   * The number of vertices the edit left as they are because they could not be followed, read
   * when its promise resolves (`EditCounts.skippedVertexCount`, given only by a work that has it)
   */
  skippedVertexCount?(): number;
}

/**
 * The error a work met while it wrote, which stops the edit (see `BulkWorkHooks.outcome`)
 *
 * @internal
 */
export interface BulkWorkFailure {
  /** What the promise of the edit rejects with */
  readonly error: unknown;
}

/**
 * A work that writes the edit to one feature at a time
 *
 * @internal
 */
export interface BulkFeatureWork extends BulkWorkHooks {
  /**
   * Writes the edit to one feature through the layer, in the transaction open (a part of the
   * edit, or the transaction of a write that touches the feature first)
   *
   * @returns True when it changed the feature
   */
  writeFeature(id: string): boolean;
}

/**
 * A work that writes the edit to several features at a time
 *
 * @internal
 */
export interface BulkBatchWork extends BulkWorkHooks {
  /**
   * Writes the edit to features through the layer, in the transaction open (a part of the edit,
   * or the transaction of a write that touches one of them first)
   *
   * @param ids - The features, each once, none of them deleted when the batch was made, nor
   *   locked, unless the edit ignores the locks or the work decides them
   *   (`BulkStartOptions.decidesLocks`)
   * @param changed - One entry per ID, 0 when given: set to 1 for each feature it changed, to 2
   *   for each locked feature it left as it is (counted as locked), and to 3 for the feature it
   *   stopped before, when it stops before the end of them (a feature it cannot write in this
   *   transaction, or a failure): the part ends there, and that feature and the ones after are
   *   given again in a later part
   * @param locked - Given when the work decides the locks: 1 for each feature that is locked (not
   *   given when the edit ignores the locks)
   */
  writeFeatures(ids: readonly string[], changed: Uint8Array, locked?: Uint8Array): void;
  /**
   * Called before each part, outside any transaction of the edit (and before a write of this
   * client applies the edit first to a feature, with that feature: outside the transaction it
   * opens for that, in the one open when there is one), with the next features of the target the
   * part may write, in their order, the locked ones among them: what the work needs to know of
   * the caller before it writes them is asked then, so that nothing the caller does then is
   * written in a part. A feature of the part it was not given here, or that changed since, may
   * end the part before it (`writeFeatures` stops before it)
   */
  beforePart?(ids: readonly string[]): void;
}

/**
 * A work that writes the edit to several rows at a time, given by their references: the work of
 * an edit started with a target of rows (`BulkStartOptions.targetRows`), and of no other
 *
 * @internal
 */
export interface BulkRowWork extends BulkWorkHooks {
  /**
   * Writes the edit to rows through the layer, in the transaction open (a part of the edit, or
   * the transaction of a write that touches one of them first)
   *
   * @param rows - The rows, each once, none of them locked (unless the edit ignores the locks)
   *   nor gone when the batch was made; a deleted row that is kept may be among them
   * @param changed - One entry per row, 0 when given: set to 1 for each row it changed
   */
  writeRows(rows: Int32Array, changed: Uint8Array): void;
}

/**
 * A work that writes items it makes itself, in their order, with no target: the work of a load,
 * which creates what is not there yet (`BulkEdits.startItems`). What an item is (the head of the
 * operation, a file, a group, features) is the work's to decide. It is not applied first to a
 * feature a write of this client touches (`appliesFirst` is read as false): no item is in the
 * document before it is written.
 *
 * `end` is called in the last part also when the edit ended before it wrote every item (a change
 * with `reset` of another operation ended it once it had started): the work tells that by the
 * items it wrote, fewer than `itemCount`.
 *
 * @internal
 */
export interface BulkItemWork extends BulkWorkHooks {
  /** The number of the items, from 0 */
  readonly itemCount: number;
  /**
   * Writes items through the layer, in the transaction open (a part of the edit), from the item
   * `from` on, `count` of them at most
   *
   * @returns The items it wrote, one at least: fewer than `count` ends the part there (after a
   *   heavy item), and the next part starts at the item after them
   */
  writeItems(from: number, count: number): number;
}

/**
 * What one bulk edit does to the features of its target, or the items it makes
 *
 * @internal
 */
export type BulkWork = BulkFeatureWork | BulkBatchWork | BulkRowWork | BulkItemWork;

/**
 * What the work of an edit is made from, once the target is read and the number of the
 * operation is taken
 *
 * @internal
 */
export interface BulkWorkStart {
  /** The number of the operation of the edit, the same in every part of it */
  readonly operationId: number;
  /**
   * The features of the target when the edit starts: an ID given again and an ID that names
   * nothing left out, a locked feature counted
   */
  readonly featureCount: number;
  /** The ID of the feature, when the target has one feature only */
  readonly onlyId: string | undefined;
}

/**
 * What the work of an edit may read of the edit and of its target, once it starts
 *
 * @internal
 */
export interface BulkWorkTarget {
  /** Whether the writes of the edit ignore the locks */
  readonly ignoreLocks: boolean;
  /** Whether a feature was in the target when the edit started (and is there still) */
  targets(id: string): boolean;
  /**
   * The types of the features of the target and, when asked for, the different axes they have,
   * undefined among them for a feature that has none, read from their rows (no feature is made).
   * Not asked for, the axes are the one entry undefined
   */
  targetKinds(withAxes: boolean): {
    readonly types: ReadonlySet<string>;
    readonly axes: readonly (PositionAxes | undefined)[];
  };
}

/**
 * Makes the work of an edit once it starts
 *
 * @throws What it throws is thrown by the start of the edit, and the edit does not start
 * @internal
 */
export type BulkWorkFactory = (start: BulkWorkStart, target: BulkWorkTarget) => BulkWork;

/**
 * How an edit is started besides its target, its options and its work
 *
 * @internal
 */
export interface BulkStartOptions {
  /**
   * Asked once the document is known not to be read-only: true refuses the edit, which then
   * resolves with null at once and writes nothing
   *
   * @param ignoreLocks - Whether the edit ignores the locks
   */
  refuses?(ignoreLocks: boolean): boolean;
  /**
   * True when the edit writes to every feature of its target, the locked ones too, whatever its
   * options say: nothing is counted as locked, and a target of locked features is not refused
   */
  readonly writesLocked?: boolean;
  /**
   * True when the work decides the locks feature by feature (a work that writes several features
   * at a time, see {@link BulkBatchWork.writeFeatures}): it is given the locked features of its
   * target too, marked, and tells which of them it left as they are for their lock (counted as
   * locked). A target of locked features only is not refused when the edit starts: the edit
   * resolves with null once written when the work left every feature it was given as it is for
   * its lock. Nothing changes when the edit ignores the locks
   */
  readonly decidesLocks?: boolean;
  /** The features counted as locked before the edit starts (those it leaves out of its target) */
  readonly lockedBefore?: number;
  /**
   * The target as the references of its rows, read in place of the target given (an empty array
   * then): a deleted row that is kept may be among them. They are copied once when the edit
   * starts, a reference given again visited once, and none is counted as missing; the work is
   * then one that writes rows ({@link BulkRowWork}), and the locks are read by the references
   * (`DocumentPlaces.isRowLocked`)
   */
  readonly targetRows?: Int32Array;
  /**
   * The number of the operation of the edit, taken before it starts
   * ({@link BulkEditStarter.takeOperationId}); a new number when left out. An edit started in a
   * `draw.transact` has the number of its transaction whatever is given
   */
  readonly operationId?: number;
  /**
   * True when the first part of the edit is written before `start` returns, instead of in a later
   * task (the whole of it, unless its rows take more than the time of a part): for an edit a
   * key or the window ends, which a page closed or a long frame right after it would lose. It is
   * written in later tasks all the same when its target has more rows than a first part may write
   * (a page closed would keep a part of it), while another edit is under way, or in a
   * transaction. Not to be given from a listener of the Store, which cannot write it
   */
  readonly atOnce?: boolean;
}

/**
 * The bulk edits of an instance, as the operations and the modes start them
 *
 * @internal
 */
export interface BulkEditStarter {
  /** The layer over the Store the edits write through */
  readonly layer: InstanceDocument;
  /**
   * Takes a new number of an operation, for an edit started later with it
   * ({@link BulkStartOptions.operationId}): a drag takes the number of the edit that writes it
   * when it starts
   */
  takeOperationId(): number;
  /**
   * Starts a bulk edit
   *
   * @returns A promise of what the edit did, once its last change has arrived; null at once when
   *   the document is read-only, every feature of the target is locked, or the edit refuses
   *   (see `BulkStartOptions.decidesLocks` for a work that decides the locks)
   * @throws `DrawError` with the code `invalidInput` for a target or options of the wrong shape,
   *   or `invalidState` for a second edit started in the same `draw.transact`, or a source other
   *   than that of the `draw.transact` it is started in; what the function that makes the work
   *   throws
   */
  start(
    target: FeatureTarget,
    options: EditOptions | undefined,
    work: BulkWork | BulkWorkFactory,
    startOptions?: BulkStartOptions,
  ): Promise<EditCounts | null>;
}
