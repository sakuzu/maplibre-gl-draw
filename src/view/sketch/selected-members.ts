// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The features of groups or of layers (those of a selection), read from the document: the one
 * place this is decided, which the reading of the selection of this client
 * (`getSelectedFeatureIdSet`), the sketches and the shapes as they are drawn read. No array of
 * the IDs of all of them is made, and no feature.
 *
 * - A feature is one of them by its place now (its group, or its layer when that layer is
 *   there), read from its row.
 * - They are counted by the reads that count.
 * - They are listed in stacking order (the members of each group in the order of the group, the
 *   features of each layer in its order, the members of its groups at their place), a group or a
 *   layer at a time, from the references of the rows of the tables as they are when they are
 *   read: the order the reads of the layer by position give. A reference whose row has no ID is
 *   passed over. The places a write of many places takes are written to the Store before that
 *   write ends, and nothing reads the members in the middle of it, so the tables are read as
 *   they are (see the test of this file)
 *
 * @internal
 */

import type { IdSet } from '../../api/model.js';
import type { InstanceDocument, LayerRun } from '../../store/document-access.js';
import type { SketchMembers, TargetSet } from './sketches.js';

/**
 * What the members are read from: the place of a feature, the groups and the layers, their
 * counts and orders, and the rows of the tables
 *
 * @internal
 */
export type MembersDocument = Pick<
  InstanceDocument,
  'getFeaturePlace' | 'getGroup' | 'getLayer' | 'getTables' | 'countGroupFeatures' | 'countFeatures'
>;

/**
 * The features of groups or of layers, read as the document holds them when they are read
 *
 * @internal
 */
export interface SelectedMembers {
  /** The number of them */
  count(): number;
  /** Whether a feature is one of them */
  has(id: string): boolean;
  /** Their IDs in stacking order, without a feature made */
  iterate(): IterableIterator<string>;
}

/** The IDs of the rows of references that are there, in order */
function* idsOfRows(document: MembersDocument, refs: Int32Array): IterableIterator<string> {
  const tables = document.getTables();
  for (let i = 0; i < refs.length; i++) {
    const id = tables.getRowId(refs[i]);
    if (id !== undefined) yield id;
  }
}

/** The members of groups */
function membersOfGroups(
  document: MembersDocument,
  groupIds: Pick<IdSet, 'has' | 'iterate'>,
): SelectedMembers {
  return {
    count: () => {
      let count = 0;
      for (const id of groupIds.iterate()) count += document.countGroupFeatures(id);
      return count;
    },
    has: (id) => {
      const groupId = document.getFeaturePlace(id)?.groupId;
      return groupId !== undefined && groupIds.has(groupId);
    },
    *iterate() {
      const tables = document.getTables();
      for (const groupId of groupIds.iterate()) {
        const group = document.getGroup(groupId);
        const groupRef = tables.findGroup(groupId);
        const table = group ? tables.get(group.layerId) : undefined;
        if (!table || groupRef === undefined) continue;
        yield* idsOfRows(
          document,
          table.listGroupMembers(groupRef, 0, table.countGroupMembers(groupRef)),
        );
      }
    },
  };
}

/** The features of layers (the members of their groups too), of the layers that are there */
function featuresOfLayers(
  document: MembersDocument,
  layerIds: Pick<IdSet, 'has' | 'iterate'>,
): SelectedMembers {
  return {
    count: () => {
      let count = 0;
      for (const layerId of layerIds.iterate()) {
        if (document.getLayer(layerId)) count += document.countFeatures({ layerId });
      }
      return count;
    },
    has: (id) => {
      const layerId = document.getFeaturePlace(id)?.layerId;
      return (
        layerId !== undefined && layerIds.has(layerId) && document.getLayer(layerId) !== undefined
      );
    },
    *iterate() {
      const tables = document.getTables();
      for (const layerId of layerIds.iterate()) {
        if (!document.getLayer(layerId)) continue;
        const table = tables.get(layerId);
        if (!table || table.rowCount === 0) continue;
        yield* idsOfRows(document, table.listRowRefs(0, table.rowCount));
      }
    },
  };
}

/**
 * The features of groups or of layers of a document
 *
 * @param type - Whether `ids` are those of groups or of layers
 * @internal
 */
export function membersOf(
  document: MembersDocument,
  type: 'group' | 'layer',
  ids: Pick<IdSet, 'has' | 'iterate'>,
): SelectedMembers {
  return type === 'group' ? membersOfGroups(document, ids) : featuresOfLayers(document, ids);
}

/**
 * The references of the rows of the features of groups or of layers of a document, in the order
 * `membersOf` lists them, without an ID read: the rows of the tables of one group or layer as
 * the tables give them, those of several in one array
 *
 * @param type - Whether `ids` are those of groups or of layers
 * @internal
 */
export function memberRowsOf(
  document: MembersDocument,
  type: 'group' | 'layer',
  ids: Pick<IdSet, 'iterate'>,
): Int32Array {
  return memberRunsOf(document, type, ids).refs;
}

/**
 * The references of `memberRowsOf`, with the runs of rows of one layer they are made of (each
 * group or layer a run, in the array of the references), without a row read
 *
 * @param type - Whether `ids` are those of groups or of layers
 * @internal
 */
export function memberRunsOf(
  document: MembersDocument,
  type: 'group' | 'layer',
  ids: Pick<IdSet, 'iterate'>,
): { readonly refs: Int32Array; readonly runs: readonly LayerRun[] } {
  const tables = document.getTables();
  const lists: LayerRun[] = [];
  for (const id of ids.iterate()) {
    if (type === 'group') {
      const group = document.getGroup(id);
      const groupRef = tables.findGroup(id);
      const table = group ? tables.get(group.layerId) : undefined;
      if (!group || !table || groupRef === undefined) continue;
      const rows = table.listGroupMembers(groupRef, 0, table.countGroupMembers(groupRef));
      if (rows.length > 0) lists.push({ layerId: group.layerId, rows });
    } else {
      if (!document.getLayer(id)) continue;
      const table = tables.get(id);
      if (!table || table.rowCount === 0) continue;
      lists.push({ layerId: id, rows: table.listRowRefs(0, table.rowCount) });
    }
  }
  if (lists.length === 0) return { refs: new Int32Array(0), runs: [] };
  if (lists.length === 1) return { refs: lists[0].rows, runs: lists };
  const refs = new Int32Array(lists.reduce((sum, list) => sum + list.rows.length, 0));
  const runs: LayerRun[] = [];
  let at = 0;
  for (const { layerId, rows } of lists) {
    refs.set(rows, at);
    runs.push({ layerId, rows: refs.subarray(at, at + rows.length) });
    at += rows.length;
  }
  return { refs, runs };
}

/**
 * Makes what the sketches and the shapes as they are drawn read the features of groups or of
 * layers with
 *
 * @internal
 */
export function selectedMembersOf(document: MembersDocument): SketchMembers {
  return (type, ids): TargetSet => membersOf(document, type, ids);
}
