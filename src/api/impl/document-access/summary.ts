// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The summary of a change told by the layer over the Store, and who reads it */

import type { LayerRowsChange, RowValues } from '../../../store/built-in/types.js';
import type { ItemPosition } from '../../../store/document-access.js';
import type { StoreChange, UpdateSource } from '../../../store/types.js';
import type { ChangedIds } from '../../model.js';

/**
 * What a change told to the subscribers of the layer did, in the words of the features
 *
 * @internal
 */
export interface ChangeSummary {
  /** The operation the change is a part of, as the Store told it */
  readonly operationId: number;
  /** Whether more changes of the same operation follow */
  readonly hasMoreParts: boolean;
  /** Whether it is the last change of an operation that stopped */
  readonly stopped: boolean;
  /**
   * The sets of the IDs of the features created, updated, deleted and moved, made at the first
   * call (the same sets afterwards): empty sets when the features were not noted
   */
  ids(): ChangedIds;
  /** The groups that moved, with the layer and the key of the place each had before */
  readonly groupsMoved: ReadonlyMap<string, { readonly layerId: string; readonly key: string }>;
  /** The stacking order of the layers after and before the change, when the Store changed it */
  readonly layerOrder: { readonly order: string[]; readonly previous: string[] } | undefined;
  /** The keys of the metadata the change wrote */
  readonly metadataKeys: readonly string[] | undefined;
  /** The values the rows had before the change, when a watcher asked for them */
  readonly valuesBefore: ReadonlyMap<string, RowValues> | undefined;
  /** What the watcher answered when it was asked for the values before the change */
  readonly askedBy: unknown;
  /**
   * Takes the rows the change deleted, which the layer keeps until the change has been told
   * (only for a change whose values before a watcher asked for): the layer then lets go of them
   * only when the function returned is called. Undefined when the change deleted no row, or
   * when it is called once the change has been told
   */
  claimDeletedRows(): (() => void) | undefined;
  /**
   * Whether the change wrote whole geometries (a move, a rotation, a scaling): every geometry it
   * wrote is taken back whole
   */
  readonly wholeGeometry: boolean;
  /**
   * The rows whose geometries the change wrote whole, when it did not write every geometry so
   * (empty otherwise): those are taken back whole, the others vertex by vertex
   */
  readonly wholeRows: readonly Int32Array[];
  /**
   * The rows each transaction of the change wrote, by layer, as the Store told them: the
   * references of the rows created, updated and deleted, and the fields written (by layer, not by
   * row)
   */
  readonly rowsWritten: readonly { readonly layerId: string; readonly rows: LayerRowsChange }[];
  /** The groups the change deleted, with the layer and the key of the place each had */
  readonly groupsDeleted: ReadonlyMap<string, { readonly layerId: string; readonly key: string }>;
  /**
   * Where an item the change moved was just after it, when its positions were counted before a
   * later write changed the order (a change written while another was told): null when it was
   * in no container then, undefined when the position is to be read from the order now
   */
  positionAfter(id: string): ItemPosition | null | undefined;
}

/**
 * Who reads the changes of the layer in the words of the features (the events of the instance)
 *
 * @internal
 */
export interface ChangeWatch {
  /** Whether the features a change wrote are noted (the sets of IDs are made of them) */
  wanted(): boolean;
  /**
   * Whether the features a change that replaces the whole document takes out are made (from
   * the values the rows had before it): only while they are told one by one
   */
  deletedFeatures(): boolean;
  /** Whether the features a change updated are told one by one, with what they were before it */
  updatedFeatures(): boolean;
  /**
   * Asked before a transaction writes, once: anything but null makes the change carry the values
   * the rows had before it, and is carried with it (`ChangeSummary.askedBy`)
   */
  asksValues(change: { readonly source: UpdateSource; readonly operationId: number }): unknown;
}

/** The field of a change told that holds its summary */
export const SUMMARY = Symbol('the summary of a change');

/**
 * What a change told by the layer did, in the words of the features (undefined for a change that
 * was not told by a layer, or that told the state of this client alone)
 *
 * @internal
 */
export function summaryOfChange(change: StoreChange): ChangeSummary | undefined {
  return (change as { [SUMMARY]?: ChangeSummary })[SUMMARY];
}
