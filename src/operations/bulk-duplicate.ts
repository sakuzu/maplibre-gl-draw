// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The copies of any number of features (the bulk edit `features.duplicate`): what an edit writes
 * to each batch of its features
 *
 * - A copy has a new ID and the values of its original as they are (its name, its lock and its
 *   look included), and goes just in front of its original, in its layer and its group. The copy
 *   of a row without a geometry is a row without one, as a feature becomes a row
 *   (`geometryColumnOf` of `feature-rows.ts`).
 * - When the target holds every feature of a group (told when the edit first comes to one of
 *   them), the copies of those features make a new group instead: it goes just in front of that
 *   group, with its values (its name, its lock and whether it is shown), and the copies take in
 *   it the order their originals have in theirs. A group moved to another layer between two parts
 *   leaves the group of its copies, and the copies made after, where it was made. The copies made
 *   after the group of the copies was deleted go in no group, just in front of the group of their
 *   originals, in the order their originals are given.
 * - When the target holds only some features of a group, their copies go into the group itself,
 *   each just in front of its original.
 * - The copies of a batch are created in one write of the layer; with a move, they are then
 *   moved as `translate` moves features. The IDs of the copies are kept for the counts of the
 *   edit. Nothing is selected.
 */

import { axesField } from '../shared/utils/position-axes.js';
import { zoomTaken } from '../shared/utils/property.js';
import type { CreatedPlace, InstanceDocument } from '../store/document-access.js';
import type { DocumentFeature, MadeFeature } from '../store/types.js';
import type { BulkBatchWork } from './bulk-work.js';

/**
 * What the copies are made with
 *
 * @internal
 */
export interface DuplicateDeps {
  /** The layer over the Store, through which the features are read and the copies written */
  readonly layer: Pick<
    InstanceDocument,
    | 'getFeature'
    | 'getGroup'
    | 'getLayer'
    | 'countGroupFeatures'
    | 'listGroupFeatureIds'
    | 'createFeaturesAt'
    | 'createGroupInFrontOf'
    | 'deleteFeature'
  >;
  /** Generates the ID of a copy, or of a group of copies */
  readonly generateId: () => string;
  /** Whether a feature was in the target when the edit started */
  readonly targets: (id: string) => boolean;
  /** Moves the copies of a batch once they are written (the offset); none when left out */
  readonly move?: Pick<BulkBatchWork, 'writeFeatures' | 'outcome'>;
}

/**
 * Makes the work of the copies of features
 *
 * @internal
 */
export function createDuplicateWork(deps: DuplicateDeps): BulkBatchWork {
  const { layer, generateId, targets, move } = deps;
  /** The IDs of the copies, in the order they were made */
  const created: string[] = [];
  /** The group of the copies of each group the target holds whole, or null for one held in part */
  const groupCopies = new Map<string, string | null>();
  /** The last copy made in no group, of each group the copies of which lost theirs */
  const lastFree = new Map<string, string>();

  /** The item the copies of a group go in front of once their group is gone */
  const behindFree = (groupId: string, layerId: string): string => {
    const last = layer.getFeature(lastFree.get(groupId) ?? '');
    return last && last.layerId === layerId && last.groupId === undefined ? last.id : groupId;
  };

  /** The group the copies of the features of a group go in: a new one, or null for the group */
  const groupOfCopies = (groupId: string): string | null => {
    const known = groupCopies.get(groupId);
    if (known !== undefined) return known;
    const group = layer.getGroup(groupId);
    let copy: string | null = null;
    if (group) {
      const count = layer.countGroupFeatures(groupId);
      const members = layer.listGroupFeatureIds(groupId, 0, count);
      if (members.length > 0 && members.every(targets)) {
        const id = generateId();
        const made = layer.createGroupInFrontOf(
          {
            id,
            layerId: group.layerId,
            name: group.name,
            locked: group.locked,
            visible: group.visible,
          },
          groupId,
        );
        if (made) copy = id;
      }
    }
    groupCopies.set(groupId, copy);
    return copy;
  };

  return {
    // Whether the target holds a group whole depends on what the edits before it leave in the group
    onlyInTurn: true,
    writeFeatures(ids, changed) {
      const copies: DocumentFeature[] = [];
      const places: CreatedPlace[] = [];
      const at: number[] = [];
      /** The copies of this batch in no group, by the group of their originals */
      const free = new Map<string, string>();
      for (let i = 0; i < ids.length; i++) {
        const original = layer.getFeature(ids[i]);
        if (!original) continue;
        const copyId = generateId();
        let groupId = original.groupId;
        let place: CreatedPlace = { inFrontOf: original.id };
        if (groupId !== undefined) {
          const copyGroup = groupOfCopies(groupId);
          if (copyGroup !== null && layer.getGroup(copyGroup)) {
            groupId = copyGroup;
            place = { keyOf: original.id };
          } else if (copyGroup !== null) {
            // The group of the copies was deleted between two parts: in no group, where it was made
            place = { inFrontOf: behindFree(groupId, original.layerId) };
            free.set(groupId, copyId);
            groupId = undefined;
          }
        }
        // A group of copies may be in another layer than its original, moved since it was made
        const layerId =
          (groupId !== undefined && layer.getGroup(groupId)?.layerId) || original.layerId;
        const copy: MadeFeature<DocumentFeature> = {
          id: copyId,
          type: original.type,
          geometry: original.geometry,
          ...axesField(original.axes),
          layerId,
          groupId,
          properties: original.properties,
          style: original.style,
          visible: original.visible,
          locked: original.locked,
          // As the copies already in it took when it was moved
          ...(layerId !== original.layerId &&
            zoomTaken(original, layer.getLayer(original.layerId), layer.getLayer(layerId))),
        };
        copies.push(copy as DocumentFeature);
        places.push(place);
        at.push(i);
      }
      if (copies.length === 0) return;
      if (!layer.createFeaturesAt(copies, places)) return;
      const copyIds = copies.map((copy) => copy.id);
      move?.writeFeatures(copyIds, new Uint8Array(copyIds.length));
      if (typeof move?.outcome?.() === 'object') {
        // The offset could not be computed: no copy is left on top of its original
        for (const id of copyIds) layer.deleteFeature(id);
        return;
      }
      for (const id of copyIds) created.push(id);
      for (const [groupId, id] of free) lastFree.set(groupId, id);
      for (const i of at) changed[i] = 1;
    },
    outcome: () => move?.outcome?.(),
    createdIds: () => created,
  };
}
