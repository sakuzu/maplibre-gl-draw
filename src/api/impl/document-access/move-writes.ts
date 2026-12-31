// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The moves of the document: features put in a layer or a group at a place, or taken out of
 * their groups, groups moved and placed, and a group made with features put in it
 */

import { drawProperties } from '../../../shared/properties.js';
import {
  getCreatedZoom,
  layerCreatedZoom,
  takesLayerZoom,
} from '../../../shared/utils/property.js';
import { countWork, type WorkCounts } from '../../../shared/work-counts.js';
import type {
  FeatureRowField,
  FeatureTables,
  Store as RowStore,
} from '../../../store/built-in/types.js';
import type { MoveDestination } from '../../../store/document-access.js';
import type { Feature, Group } from '../../../store/types.js';
import { frozenFeature } from '../feature-rows.js';
import type { DocumentWrites } from './document-writes.js';
import type { EndKeys } from './end-keys.js';
import type { FeatureCache } from './feature-cache.js';
import type { HandedObjects } from './handed-objects.js';
import type { Notify } from './notify.js';
import { keysBetween } from './order.js';
import type { OrderReads } from './order-reads.js';
import type { PlaceReads } from './place-reads.js';
import { RefusedWrite, type StoreEntry } from './store-entry.js';
import { storedGroupOf } from './writes.js';

/** The moves of the document (see the head of the file) */
export function createMoveWrites(
  store: RowStore,
  tables: FeatureTables,
  counts: WorkCounts | undefined,
  storeEntry: StoreEntry,
  features: FeatureCache,
  handed: HandedObjects,
  places: PlaceReads,
  order: OrderReads,
  endKeys: EndKeys,
  notify: Notify,
  writes: DocumentWrites,
) {
  const { remember, getFeature } = features;
  const { bumpLayer, bumpGroup, groupOf, getLayer, getGroup } = handed;
  const { layerOfGroup, layerOfRow, getFeaturePlace } = places;
  const { memberIdsOf, keysAt, keyInFrontOf, sortInStackingOrder } = order;
  const { keyTaken, placesWritten } = endKeys;
  const {
    beforeWrite,
    writeRow,
    layerOrderChanged,
    groupOrderChanged,
    placesTogether,
    updateFeatureRow,
    createGroupRow,
    mergeDocument,
  } = writes;

  /**
   * Creates a group in its layer and puts features in it (see `DocumentMoves.createGroupWith`):
   * the group is made just in front of the frontmost of the features that stand in the layer
   * outside a group, so that it takes its place once they have joined it, and they join it in the
   * order given
   */
  const createGroupWithRows = (group: Group, featureIds: readonly string[]): void => {
    // The features are read to be written: the edits under way are applied first
    beforeWrite(featureIds);
    const given = new Set(featureIds);
    // The features in stacking order, to find the frontmost; they join in the order given
    const inOrder = sortInStackingOrder([...given]);
    const kept = new Set(inOrder);
    const members = [...given].filter((id) => kept.has(id));
    let frontmost: string | undefined;
    for (let i = inOrder.length - 1; i >= 0 && frontmost === undefined; i--) {
      const place = getFeaturePlace(inOrder[i]);
      if (place?.groupId === undefined && place?.layerId === group.layerId) frontmost = inOrder[i];
    }
    createGroupRow(group, frontmost);
    if (members.length === 0) return;
    placesTogether(() => moveFeaturesTo(members, { kind: 'group', groupId: group.id }));
  };

  /**
   * The attributes a feature takes to another layer: the zoom its width is measured at, when it has
   * it from the layer it leaves and the other layer would give it another, so that its width stays
   * (undefined when it takes nothing). The moves a user makes write it; `features.restore` puts
   * back what the rows held.
   */
  const zoomTaken = (
    feature: Feature,
    layerId: string,
  ): Pick<Feature, 'properties'> | undefined => {
    if (feature.layerId === layerId || !takesLayerZoom(feature.type)) return undefined;
    const createdZoom = layerCreatedZoom(getLayer(feature.layerId));
    if (createdZoom === undefined || getCreatedZoom(feature) !== undefined) return undefined;
    if (createdZoom === layerCreatedZoom(getLayer(layerId))) return undefined;
    return { properties: { ...feature.properties, ...drawProperties({ createdZoom }) } };
  };

  /** Moves features: false when the Store refused one of the writes (see `attempt`) */
  const moveFeatures = (ids: readonly string[], to: MoveDestination): boolean =>
    notify.attempt(() => placesTogether(() => moveFeaturesTo(ids, to)), notify.writeSource());

  /** Moves features (see `moveFeatures`), in the transaction of the caller */
  const moveFeaturesTo = (ids: readonly string[], to: MoveDestination): void => {
    storeEntry.refuseInDeletion(to.kind === 'layer' ? to.layerId : undefined);
    if (to.kind === 'group') storeEntry.refuseInDeletion(layerOfGroup(to.groupId));
    for (const id of ids) {
      const ref = tables.getRowRef(id);
      if (ref !== undefined) storeEntry.refuseInDeletion(layerOfRow(ref));
    }
    if (to.kind === 'layer') {
      const { layerId } = to;
      const before = getLayer(layerId);
      const keys = keysAt(layerId, ids, to.index);
      ids.forEach((id, i) => {
        beforeWrite([id]);
        const feature = getFeature(id);
        if (!feature) return;
        if (feature.layerId !== layerId || feature.groupId !== undefined) {
          updateFeatureRow(
            id,
            { layerId, groupId: undefined, ...zoomTaken(feature, layerId) },
            {
              parent: layerId,
              key: keys[i],
            },
          );
        } else {
          const ref = tables.getRowRef(id);
          if (ref !== undefined) {
            writeRow(ref, new Map<FeatureRowField, unknown[]>([['orderKey', [keys[i]]]]));
          }
        }
      });
      layerOrderChanged(layerId, before);
      return;
    }
    if (to.kind === 'group') {
      const { groupId } = to;
      const group = store.getGroup(groupId);
      if (!group) return;
      const before = getGroup(groupId);
      const keys = keysAt(groupId, ids, to.index);
      ids.forEach((id, i) => {
        beforeWrite([id]);
        const feature = getFeature(id);
        if (!feature) return;
        if (feature.groupId !== groupId) {
          updateFeatureRow(
            id,
            { layerId: group.layerId, groupId, ...zoomTaken(feature, group.layerId) },
            {
              parent: groupId,
              key: keys[i],
            },
          );
        } else {
          const ref = tables.getRowRef(id);
          if (ref !== undefined) {
            writeRow(ref, new Map<FeatureRowField, unknown[]>([['orderKey', [keys[i]]]]));
          }
        }
      });
      if (store.getGroup(groupId)) groupOrderChanged(groupId, before);
      return;
    }
    // Out of their groups: each feature stays in its layer
    const byLayer = new Map<string, Feature[]>();
    for (const id of ids) {
      beforeWrite([id]);
      const feature = getFeature(id);
      if (!feature) continue;
      const list = byLayer.get(feature.layerId) ?? [];
      list.push(feature);
      byLayer.set(feature.layerId, list);
    }
    for (const [layerId, inLayer] of byLayer) {
      const before = getLayer(layerId);
      const places = new Map<string, { parent: string; key: string }>();
      if (to.index === undefined) {
        // Just in front of their group, or in its place when it is left empty and deleted
        const blocks = new Map<string, string[]>();
        for (const feature of inLayer) {
          if (feature.groupId === undefined) continue;
          const block = blocks.get(feature.groupId) ?? [];
          block.push(feature.id);
          blocks.set(feature.groupId, block);
        }
        for (const [groupId, block] of blocks) {
          const group = store.getGroup(groupId);
          if (!group) continue;
          const keys = keysBetween(group.orderKey, keyInFrontOf(group), block.length);
          block.forEach((id, i) => {
            places.set(id, { parent: layerId, key: keys[i] });
          });
        }
      } else {
        const layerIds = inLayer.map((feature) => feature.id);
        const keys = keysAt(layerId, layerIds, to.index);
        layerIds.forEach((id, i) => {
          places.set(id, { parent: layerId, key: keys[i] });
        });
      }
      for (const feature of inLayer) {
        const place = places.get(feature.id);
        if (feature.groupId !== undefined) {
          updateFeatureRow(feature.id, { groupId: undefined }, place);
        } else if (place) {
          const ref = tables.getRowRef(feature.id);
          if (ref !== undefined) {
            writeRow(ref, new Map<FeatureRowField, unknown[]>([['orderKey', [place.key]]]));
          }
        }
      }
      layerOrderChanged(layerId, before);
    }
  };

  /** Moves groups: false when the Store refused one of the writes (see `attempt`) */
  const moveGroups = (ids: readonly string[], layerId: string, index: number | undefined) =>
    notify.attempt(() => {
      storeEntry.refuseInDeletion(layerId, ...ids.map(layerOfGroup));
      const before = getLayer(layerId);
      const keys = keysAt(layerId, ids, index);
      const mark = storeEntry.applied;
      /** The order of the layer, then the groups that moved */
      const told = (): void => {
        layerOrderChanged(layerId, before);
        for (const { id, previous } of groupMoved.splice(0)) {
          const group = getGroup(id);
          if (group) mergeDocument({ groups: { updated: [{ id, group, previous }] } });
        }
      };
      try {
        ids.forEach((id, i) => {
          takeZooms(id, layerId);
          moveGroupTo(id, layerId, keys[i]);
        });
      } catch (error) {
        // The moves the Store applied before it refused one are told
        if (error instanceof RefusedWrite && storeEntry.applied !== mark) told();
        throw error;
      }
      told();
    }, notify.writeSource());

  /** Writes to the features of a group what they take to another layer (see `zoomTaken`) */
  const takeZooms = (id: string, layerId: string): void => {
    const source = store.getGroup(id)?.layerId;
    if (source === undefined || source === layerId) return;
    const createdZoom = layerCreatedZoom(getLayer(source));
    if (createdZoom === undefined || createdZoom === layerCreatedZoom(getLayer(layerId))) return;
    const memberIds = memberIdsOf(id);
    beforeWrite(memberIds);
    for (const memberId of memberIds) {
      const member = getFeature(memberId);
      const taken = member && zoomTaken(member, layerId);
      if (taken) updateFeatureRow(memberId, taken);
    }
  };

  /** Moves a group to a key of a layer (see `moveGroups`), in the transaction of the caller */
  const moveGroupTo = (id: string, layerId: string, key: string): void => {
    const group = store.getGroup(id);
    if (!group) return;
    const previous = getGroup(id) as Group;
    if (group.layerId === layerId) {
      storeEntry.updateGroup(id, { orderKey: key });
      storeEntry.markGroup(id);
      storeEntry.markWrote();
      placesWritten();
      return;
    }
    const source = group.layerId;
    const sourceBefore = getLayer(source);
    // Its features move with it, each told
    const memberIds = memberIdsOf(id);
    const members = memberIds.map((memberId) => getFeature(memberId) as Feature);
    storeEntry.updateGroup(id, { layerId, orderKey: key });
    storeEntry.markGroup(id);
    storeEntry.markWrote();
    placesWritten();
    for (const memberId of memberIds) {
      const ref = tables.getRowRef(memberId);
      if (ref !== undefined) storeEntry.markRow(ref);
    }
    layerOrderChanged(source, sourceBefore);
    for (const member of members) {
      const updated = frozenFeature(member, { layerId });
      countWork(counts, 'objectsCreated');
      remember(updated);
      mergeDocument({
        features: { updated: [{ id: member.id, feature: updated, previous: member }] },
      });
    }
    bumpGroup(id);
    groupMoved.push({ id, previous });
  };

  const groupMoved: Array<{ id: string; previous: Group }> = [];

  /** Puts a group in a layer under a key (see `DocumentMoves.placeGroup`) */
  const placeGroupNow = (group: Group, layerId: string, key: string): void => {
    storeEntry.refuseInDeletion(layerId, layerOfGroup(group.id));
    if (!store.getLayer(layerId)) throw new Error(`Layer with id "${layerId}" not found`);
    const layerBefore = getLayer(layerId);
    if (store.getGroup(group.id)) {
      moveGroupTo(group.id, layerId, key);
      layerOrderChanged(layerId, layerBefore);
      for (const { id, previous } of groupMoved.splice(0)) {
        const moved = getGroup(id);
        if (moved) mergeDocument({ groups: { updated: [{ id, group: moved, previous }] } });
      }
      return;
    }
    storeEntry.createGroup(storedGroupOf({ ...group, layerId }, key));
    storeEntry.markGroup(group.id);
    storeEntry.markWrote();
    keyTaken(layerId, key);
    bumpLayer(layerId);
    mergeDocument({ groups: { created: [groupOf(store.getGroup(group.id)) as Group] } });
    layerOrderChanged(layerId, layerBefore);
  };

  return { createGroupWithRows, moveFeatures, moveGroups, placeGroupNow };
}
