// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The features of groups and of layers (those of a selection), read from the document as a set
 * for the sketches and the shapes as they are drawn: no array of their IDs and no feature is
 * made.
 *
 * - A feature is one of them by its place now (its group, or its layer), read from its row.
 * - They are listed, when they are iterated, from the rows of the groups or of the layers as the
 *   tables hold them then, a group or a layer at a time.
 *
 * @internal
 */

import type { IdSet } from '../../api/model.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { SketchMembers, TargetSet } from './sketches.js';

/**
 * What the members are read from: the place of a feature, the groups, and the rows of the tables
 *
 * @internal
 */
export type MembersDocument = Pick<
  InstanceDocument,
  'getFeaturePlace' | 'getGroup' | 'getLayer' | 'getTables'
>;

/** The IDs of the rows of references that are there, in order */
function* idsOfRows(document: MembersDocument, refs: Int32Array): IterableIterator<string> {
  const tables = document.getTables();
  for (let i = 0; i < refs.length; i++) {
    const id = tables.getRowId(refs[i]);
    if (id !== undefined) yield id;
  }
}

/** The members of the groups of IDs, a group at a time */
function* membersOfGroups(
  document: MembersDocument,
  groupIds: Pick<IdSet, 'iterate'>,
): IterableIterator<string> {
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
}

/** The features of the layers of IDs, a layer at a time */
function* featuresOfLayers(
  document: MembersDocument,
  layerIds: Pick<IdSet, 'iterate'>,
): IterableIterator<string> {
  const tables = document.getTables();
  for (const layerId of layerIds.iterate()) {
    const table = tables.get(layerId);
    if (!table || table.rowCount === 0) continue;
    yield* idsOfRows(document, table.listRowRefs(0, table.rowCount));
  }
}

/**
 * Makes what reads the features of groups or of layers from a document
 *
 * @internal
 */
export function selectedMembersOf(document: MembersDocument): SketchMembers {
  return (type, ids): TargetSet => {
    if (type === 'group') {
      return {
        has: (id) => {
          const groupId = document.getFeaturePlace(id)?.groupId;
          return groupId !== undefined && ids.has(groupId);
        },
        iterate: () => membersOfGroups(document, ids),
      };
    }
    return {
      has: (id) => {
        const layerId = document.getFeaturePlace(id)?.layerId;
        return (
          layerId !== undefined && ids.has(layerId) && document.getLayer(layerId) !== undefined
        );
      },
      iterate: () => featuresOfLayers(document, ids),
    };
  };
}
