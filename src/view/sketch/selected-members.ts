// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The features of groups or of layers (those of a selection), read from the document: the one
 * place this is decided, which the reading of the selection of this client
 * (`getSelectedFeatureIdSet`), the sketches and the shapes as they are drawn read. No array of
 * the IDs of all of them is made.
 *
 * - A feature is one of them by its place now (its group, or its layer when that layer is
 *   there), read from its row.
 * - They are counted by the reads that count.
 * - They are listed in two orders: in stacking order (`iterate`: the members of each group in
 *   the order of the group, the features of each layer in stacking order, the members of its
 *   groups at their place), and in the order of the rows of the tables (`iterateRows`: no feature
 *   is made, for a reader the order does not matter to), a group or a layer at a time, as the
 *   document holds them when they are read.
 *
 * @internal
 */

import type { IdSet } from '../../api/model.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { SketchMembers, TargetSet } from './sketches.js';

/**
 * What the members are read from: the place of a feature, the groups and the layers, their
 * counts and orders, and the rows of the tables
 *
 * @internal
 */
export type MembersDocument = Pick<
  InstanceDocument,
  | 'getFeaturePlace'
  | 'getGroup'
  | 'getLayer'
  | 'getTables'
  | 'countGroupFeatures'
  | 'listGroupFeatureIds'
  | 'countFeatures'
  | 'iterateFeatures'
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
  /** Their IDs in stacking order */
  iterate(): IterableIterator<string>;
  /** Their IDs in the order of the rows of the tables, without a feature made */
  iterateRows(): IterableIterator<string>;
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
      for (const id of groupIds.iterate()) {
        yield* document.listGroupFeatureIds(id, 0, document.countGroupFeatures(id));
      }
    },
    *iterateRows() {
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
      for (const layerId of layerIds.iterate()) {
        if (!document.getLayer(layerId)) continue;
        for (const feature of document.iterateFeatures({ layerId })) yield feature.id;
      }
    },
    *iterateRows() {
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
 * Makes what the sketches and the shapes as they are drawn read the features of groups or of
 * layers with: listed in the order of the rows, without a feature made
 *
 * @internal
 */
export function selectedMembersOf(document: MembersDocument): SketchMembers {
  return (type, ids): TargetSet => {
    const members = membersOf(document, type, ids);
    return { has: members.has, iterate: members.iterateRows };
  };
}
