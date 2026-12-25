// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The writes of the document in the words of the features: the features, the layers, the groups,
 * the files, the metadata and the stacking order, written as rows of the Store through the entry,
 * with the rules of the instance (a group whose last feature leaves it is deleted, the features
 * of a group deleted take its place in its layer), and what each write did, told to the change
 * being built
 */

import { NO_GEOMETRY } from '../../../shared/utils/no-geometry.js';
import { countWork, type WorkCounts } from '../../../shared/work-counts.js';
import type {
  FeatureRowField,
  FeatureTables,
  Store as RowStore,
  StoreGroup,
} from '../../../store/built-in/types.js';
import type { CreatedPlace, GroupDeletedWatch } from '../../../store/document-access.js';
import type { ClientState } from '../../../store/memory/ui-state.js';
import type {
  DocumentFeature,
  Feature,
  FileData,
  Group,
  Layer,
  Metadata,
  StoreChange,
} from '../../../store/types.js';
import {
  frozenFeature,
  frozenValue,
  type GeometryWithAxes,
  geometryColumnOf,
  newRowFields,
  updatedRowFields,
} from '../feature-rows.js';
import type { EndKeys } from './end-keys.js';
import type { FeatureCache } from './feature-cache.js';
import type { HandedObjects } from './handed-objects.js';
import type { MovesBefore } from './moves-before.js';
import type { Notify } from './notify.js';
import { keysBetween } from './order.js';
import type { OrderReads } from './order-reads.js';
import type { PlaceBuffer } from './place-buffer.js';
import type { PlaceReads } from './place-reads.js';
import { RefusedWrite, type StoreEntry } from './store-entry.js';
import { isPlace, type PublicLayer, storedGroupOf, storedLayerOf } from './writes.js';

/** The writes of the document in the words of the features (see the head of the file) */
export function createDocumentWrites(
  store: RowStore,
  tables: FeatureTables,
  counts: WorkCounts | undefined,
  client: ClientState,
  storeEntry: StoreEntry,
  cache: FeatureCache,
  handed: HandedObjects,
  places: PlaceReads,
  order: OrderReads,
  endKeys: EndKeys,
  movesBefore: MovesBefore,
  notify: Notify,
  buffer: PlaceBuffer,
) {
  const { remember, getFeature, featuresOfRows } = cache;
  const { bumpLayer, bumpGroup, layerOf, groupOf, getLayer, getGroup } = handed;
  const { layerOfGroup, rowsOfLayer } = places;
  const { itemIdsOf, memberIdsOf, countMembers, rowKeyOf, keyInFrontOf } = order;
  const { frontTaken, keyTaken, placesWritten, isEndKey, tailKeyOf, keyOfPlace, keysInFrontOf } =
    endKeys;
  const { notePlacesWritten } = movesBefore;
  const { writePendingPlaces, mergeDocument, deletedNow, placesBeforeWrite } = buffer;
  /** Calls the function set before a write of this client writes the row of a feature */
  const beforeWrite = (ids: readonly string[]): void => beforeFeatureWrite?.(ids);

  /** The rows of the features of IDs the change being built deleted, kept while it is written */
  const rowsDeletedNow = (ids: readonly string[]): number[] => {
    const out: number[] = [];
    if (!notify.wanted()) return out;
    for (const id of ids) {
      if (!deletedNow(id)) continue;
      const row = tables.findRow(id);
      if (row?.deleted) out.push(row.ref);
    }
    return out;
  };

  /** Writes fields of one row */
  const writeRow = (
    ref: number,
    fields: Map<FeatureRowField, unknown[]>,
    geometry?: GeometryWithAxes,
  ): void => {
    if (fields.size === 0 && geometry === undefined) return;
    /** What a write of the place of the row changes besides the row */
    const placeWritten = (): void => {
      if (!fields.has('parent') && !fields.has('orderKey')) return;
      placesWritten();
      if (notify.wanted()) {
        const id = tables.getRowId(ref);
        if (id !== undefined) buffer.noteMoved(id, ref);
      }
    };
    if (buffer.isOpen() && geometry === undefined && isPlace(fields)) {
      placeWritten();
      storeEntry.markRow(ref);
      storeEntry.markWrote();
      buffer.take(ref, fields);
      return;
    }
    // A write of other values comes after the places taken
    writePendingPlaces();
    const before = fields.has('parent') || fields.has('orderKey') ? placesBeforeWrite([ref]) : null;
    storeEntry.writeRows({
      rows: Int32Array.of(ref),
      fields,
      ...(geometry !== undefined && { geometry: geometryColumnOf([geometry]) }),
    });
    notePlacesWritten(before);
    placeWritten();
    storeEntry.markRow(ref);
    storeEntry.markWrote();
  };

  /** Writes the place of rows (their parent and their key) */
  const writePlaces = (places: ReadonlyArray<{ id: string; parent: string; key: string }>) => {
    for (const { id, parent, key } of places) {
      const ref = tables.getRowRef(id);
      if (ref === undefined) continue;
      writeRow(
        ref,
        new Map<FeatureRowField, unknown[]>([
          ['parent', [parent]],
          ['orderKey', [key]],
        ]),
      );
    }
  };

  /**
   * Writes the place of rows of one layer the transaction wrote as columns before: where they were
   * is noted as such a write notes it, and nothing is told
   */
  const writePlacesAsColumns = (
    places: ReadonlyArray<{ id: string; parent: string; key: string }>,
  ): void => {
    writePendingPlaces();
    const rows = Int32Array.from(places, ({ id }) => tables.getRowRef(id) as number);
    const now = tables.readValues(rows, ['parent', 'orderKey']).fields;
    storeEntry.writeRows({
      rows,
      fields: new Map<FeatureRowField, unknown[]>([
        ['parent', places.map(({ parent }) => parent)],
        ['orderKey', places.map(({ key }) => key)],
      ]),
    });
    storeEntry.markWrote();
    places.forEach(({ id }, i) => {
      const container = String(now.get('parent')?.[i]);
      storeEntry.markColumnPlace(rows[i], id, container, String(now.get('orderKey')?.[i] ?? ''));
    });
  };

  /** Tells a change of the order of a layer, from what it was */
  const layerOrderChanged = (layerId: string, previous: Layer | undefined): void => {
    bumpLayer(layerId);
    const layer = getLayer(layerId);
    if (!layer) return;
    mergeDocument({ layers: { updated: [{ id: layerId, layer, previous: previous ?? layer }] } });
  };

  /** Tells a change of the order of a group, from what it was */
  const groupOrderChanged = (groupId: string, previous: Group | undefined): void => {
    bumpGroup(groupId);
    const group = getGroup(groupId);
    if (!group) return;
    mergeDocument({ groups: { updated: [{ id: groupId, group, previous: previous ?? group }] } });
  };

  /**
   * What is called before a write of this client writes the row of a feature, with its ID (see
   * `DocumentOperations.setBeforeFeatureWrite`)
   */
  let beforeFeatureWrite: ((ids: readonly string[]) => void) | null = null;

  /** What is called with each group deleted (see `DocumentOperations.watchGroupsDeleted`) */
  const groupWatches = new Set<GroupDeletedWatch>();

  /**
   * Runs one write of the document unless read-only; true once it applied, false when the Store
   * refused one of its writes (see `attempt`)
   */
  const write = (fn: () => void): boolean => {
    if (client.isReadOnly()) return false;
    return notify.attempt(fn, notify.writeSource());
  };

  const requireLayer = (layerId: string | undefined): void => {
    if (layerId === undefined || !store.getLayer(layerId)) {
      throw new Error(`Layer with id "${layerId}" not found`);
    }
  };

  /**
   * The rows of features being created, not written to the Store yet (see `createFeatureRows`):
   * their containers and keys, which the reads of the order take as written
   */
  let pendingRows: Map<string, { container: string; key: string }> | null = null;

  /**
   * Creates the rows of features, each at the front of its group or its layer (or at the place
   * given), as if they were created one after another: the rows of each layer
   * are written in one write of the Store, and told in the order given. A feature of the geometry
   * `null` is created as a row without one, and is told and kept with the geometry `NO_GEOMETRY`.
   * A feature that cannot be created throws once the ones before it are written.
   */
  const createFeatureRows = (
    features: readonly DocumentFeature[],
    places?: readonly CreatedPlace[],
  ): Feature[] => {
    const made: Feature[] = [];
    type Pending = {
      stored: Feature;
      container: string;
      key: string;
      before: Layer | Group | undefined;
    };
    let batch: Pending[] = [];
    /** Writes the rows of the features taken, one write per layer, and tells them in order */
    const flush = (): void => {
      const rows = batch;
      batch = [];
      pendingRows = null;
      if (rows.length === 0) return;
      const byLayer = new Map<string, Pending[]>();
      for (const row of rows) {
        const list = byLayer.get(row.stored.layerId);
        if (list) list.push(row);
        else byLayer.set(row.stored.layerId, [row]);
      }
      /** The layers whose rows the Store created; it refused those of the next, if any */
      const written = new Set<string>();
      let refused: RefusedWrite | null = null;
      for (const [layerId, inLayer] of byLayer) {
        // A feature deleted before in the change and created again with its ID takes the row it
        // had: where that row was is read before it is written again
        const again = placesBeforeWrite(rowsDeletedNow(inLayer.map((row) => row.stored.id)));
        // The IDs were found free: a Store that does not create the rows refuses them
        try {
          storeEntry.createRows({
            ids: inLayer.map((row) => row.stored.id),
            fields: newRowFields(
              inLayer.map((row) => row.stored),
              inLayer.map((row) => ({ parent: row.container, orderKey: row.key })),
            ),
            // The geometry `NO_GEOMETRY` of a feature created without one is a row without one
            geometry: geometryColumnOf(inLayer.map((row) => row.stored)),
          });
        } catch (error) {
          if (!(error instanceof RefusedWrite)) throw error;
          refused = error;
          break;
        }
        notePlacesWritten(again);
        written.add(layerId);
        storeEntry.markWrote();
      }
      for (const { stored, container, before } of rows) {
        if (!written.has(stored.layerId)) {
          // Not created: the ends of its container are read again
          endKeys.forget(container);
          continue;
        }
        const ref = tables.getRowRef(stored.id);
        if (ref !== undefined) storeEntry.markRow(ref);
        remember(stored);
        mergeDocument({ features: { created: [stored] } });
        if (stored.groupId !== undefined) {
          bumpGroup(container);
          // The group is an item of the layer once it holds a feature
          bumpLayer(stored.layerId);
          groupOrderChanged(container, before as Group | undefined);
        } else {
          bumpLayer(container);
          layerOrderChanged(container, before as Layer | undefined);
        }
        made.push(stored);
      }
      if (refused) throw refused;
    };
    for (const feature of features)
      storeEntry.refuseInDeletion(feature.layerId, layerOfGroup(feature.groupId));
    /** The items several features go in front of, with how many do, then the keys left for them */
    const shared = new Map<string, { count: number; keys: string[] | null }>();
    for (const place of places ?? []) {
      if (!('inFrontOf' in place)) continue;
      const entry = shared.get(place.inFrontOf);
      if (entry) entry.count += 1;
      else shared.set(place.inFrontOf, { count: 1, keys: null });
    }
    const keyAt = (container: string, place: CreatedPlace): string => {
      const entry = 'inFrontOf' in place ? shared.get(place.inFrontOf) : undefined;
      if (!entry || entry.count === 1 || !('inFrontOf' in place)) {
        return keyOfPlace(container, place);
      }
      entry.keys ??= keysInFrontOf(container, place.inFrontOf, entry.count);
      return entry.keys.shift() as string;
    };
    try {
      for (const [at, feature] of features.entries()) {
        if (pendingRows?.has(feature.id) || getFeature(feature.id)) {
          throw new Error(`Feature with id "${feature.id}" already exists`);
        }
        requireLayer(feature.layerId);
        if (feature.groupId && !store.getGroup(feature.groupId)) {
          throw new Error(`Group with id "${feature.groupId}" not found`);
        }
        const stored = frozenFeature(undefined, {
          ...feature,
          geometry: feature.geometry ?? NO_GEOMETRY,
        });
        const container = stored.groupId ?? stored.layerId;
        const place = places?.[at];
        const before = stored.groupId !== undefined ? getGroup(container) : getLayer(container);
        const key = place ? keyAt(container, place) : tailKeyOf(container);
        pendingRows ??= new Map();
        pendingRows.set(stored.id, { container, key });
        batch.push({ stored, container, key, before });
        if (place) keyTaken(container, key);
        else frontTaken(container, key);
      }
    } catch (error) {
      flush();
      throw error;
    }
    flush();
    return made;
  };

  /** Creates the row of a feature (see `createFeatureRows`) */
  const createFeatureRow = (feature: DocumentFeature): Feature => createFeatureRows([feature])[0];

  /**
   * Updates the row of a feature: its values, and its place when its layer or its group changes
   * (at the front of its new group or layer)
   *
   * @param place - The place to write instead, for a write that places the feature itself
   */
  const updateFeatureRow = (
    id: string,
    updates: Partial<Feature>,
    place?: { parent: string; key: string },
  ): void => {
    beforeWrite([id]);
    const previous = getFeature(id);
    if (!previous) throw new Error(`Feature with id "${id}" not found`);
    storeEntry.refuseInDeletion(previous.layerId, updates.layerId, layerOfGroup(updates.groupId));
    if ('layerId' in updates && updates.layerId !== previous.layerId) {
      requireLayer(updates.layerId);
    }
    const updated = frozenFeature(previous, { ...updates, id });
    countWork(counts, 'objectsCreated');
    const ref = tables.getRowRef(id) as number;
    const { fields, geometry } = updatedRowFields(previous, updated, updates);
    const fromContainer = previous.groupId ?? previous.layerId;
    let toContainer = updated.groupId ?? updated.layerId;
    // A group that is not there yet: the feature stays in its layer until the group is made
    if (updated.groupId !== undefined && !store.getGroup(updated.groupId)) {
      toContainer = updated.layerId;
    }
    const containerChanged =
      (previous.groupId ?? `layer:${previous.layerId}`) !==
      (updated.groupId ?? `layer:${updated.layerId}`);
    let leftGroup: string | undefined;
    if (containerChanged || place) {
      if (place) {
        fields.set('parent', [place.parent]);
        fields.set('orderKey', [place.key]);
      } else if (fromContainer !== toContainer) {
        fields.set('parent', [toContainer]);
        fields.set('orderKey', [tailKeyOf(toContainer)]);
      }
    }
    // What the order of the containers was, for the change of their order
    const groupBefore = previous.groupId !== undefined ? getGroup(previous.groupId) : undefined;
    const layerBefore = getLayer(previous.layerId);
    const targetBefore =
      updated.groupId !== undefined && updated.groupId !== previous.groupId
        ? getGroup(updated.groupId)
        : undefined;
    writeRow(ref, fields, geometry);
    remember(updated);
    if (containerChanged) {
      // Out of the order of the container it left
      if (previous.groupId !== undefined) {
        // A group left empty is no item of the layer any more
        bumpLayer(previous.layerId);
        if (store.getGroup(previous.groupId)) {
          bumpGroup(previous.groupId);
          groupOrderChanged(previous.groupId, groupBefore);
          leftGroup = previous.groupId;
        }
      } else {
        layerOrderChanged(previous.layerId, layerBefore);
      }
      if (updated.groupId !== undefined) {
        // The group is an item of the layer once it holds a feature
        bumpLayer(updated.layerId);
        if (store.getGroup(updated.groupId)) {
          bumpGroup(updated.groupId);
          groupOrderChanged(updated.groupId, targetBefore);
        }
      } else {
        bumpLayer(updated.layerId);
      }
    } else if (place) {
      bumpLayer(updated.layerId);
      if (updated.groupId !== undefined) bumpGroup(updated.groupId);
    }
    mergeDocument({
      features: {
        updated: [
          {
            id,
            feature: updated,
            previous,
          },
        ],
      },
    });
    if (leftGroup === undefined) return;
    // While the places of many rows are written, the groups left empty go once they are written
    if (!buffer.noteLeftGroup(leftGroup)) deleteWhenEmpty(leftGroup);
  };

  /** Deletes the row of a feature, and the group its going leaves empty */
  const deleteFeatureRow = (id: string): void => {
    beforeWrite([id]);
    const feature = getFeature(id);
    if (!feature) throw new Error(`Feature with id "${id}" not found`);
    storeEntry.refuseInDeletion(feature.layerId);
    const ref = tables.getRowRef(id) as number;
    const container = feature.groupId ?? feature.layerId;
    const layerBefore = getLayer(feature.layerId);
    const groupBefore = feature.groupId !== undefined ? getGroup(feature.groupId) : undefined;
    // The ends of its container move only when it is one of them
    const atEnd = isEndKey(container, endKeys.has(container) ? rowKeyOf(ref) : undefined);
    storeEntry.writeRows({
      rows: Int32Array.of(ref),
      fields: new Map(),
      deleted: Uint8Array.of(1),
    });
    storeEntry.markRow(ref);
    storeEntry.markWrote();
    if (atEnd) endKeys.forget(container);
    cache.forget(id);
    if (feature.groupId === undefined) layerOrderChanged(feature.layerId, layerBefore);
    else bumpLayer(feature.layerId);
    mergeDocument({ features: { deleted: [feature] } });
    if (feature.groupId !== undefined && store.getGroup(feature.groupId)) {
      bumpGroup(feature.groupId);
      groupOrderChanged(feature.groupId, groupBefore);
      // A group whose last feature goes is deleted with it
      deleteWhenEmpty(feature.groupId);
    }
  };

  /** Deletes a group a feature left when it was its last one */
  const deleteWhenEmpty = (groupId: string): void => {
    if (store.getGroup(groupId) && countMembers(groupId) === 0) deleteGroupRow(groupId, true);
  };

  /**
   * Deletes a group: its features take its place in its layer, and lose their group
   *
   * @param emptied - Whether it goes because its last feature left it
   */
  const deleteGroupRow = (id: string, emptied = false): void => {
    const base = store.getGroup(id);
    if (!base) throw new Error(`Group with id "${id}" not found`);
    storeEntry.refuseInDeletion(base.layerId);
    const group = getGroup(id) as Group;
    const { layerId, orderKey: key } = base;
    const layerBefore = getLayer(layerId);
    const memberIds = memberIdsOf(id);
    // The features go where the group was
    if (memberIds.length > 0) {
      const keys = keysBetween(base.orderKey, keyInFrontOf(base), memberIds.length);
      const places = memberIds.map((memberId, i) => ({
        id: memberId,
        parent: layerId,
        key: keys[i],
      }));
      // The rows the same transaction wrote as columns are read from the change of the Store: what
      // this does to them is told there, from where they were before the transaction
      const asColumns: typeof places = [];
      const others: typeof places = [];
      for (const place of places) {
        const ref = tables.getRowRef(place.id);
        (ref !== undefined && storeEntry.isColumnRow(ref) ? asColumns : others).push(place);
      }
      if (asColumns.length > 0) writePlacesAsColumns(asColumns);
      const members = others.map((at) => getFeature(at.id) as Feature);
      placesTogether(() => {
        writePlaces(others);
        // Each feature leaves its group, told with the places written (see `PlaceScope`)
        for (const member of members) {
          if (!member) continue;
          const updated = frozenFeature(member, { groupId: undefined });
          countWork(counts, 'objectsCreated');
          remember(updated);
          mergeDocument({
            features: { updated: [{ id: member.id, feature: updated, previous: member }] },
          });
        }
      });
      layerOrderChanged(layerId, layerBefore);
    }
    // The places taken by a write of many places under way, before the group goes
    writePendingPlaces();
    storeEntry.deleteGroup(id);
    storeEntry.markGroup(id);
    storeEntry.markWrote();
    placesWritten();
    bumpLayer(layerId);
    handed.forgetGroup(id);
    for (const watch of groupWatches) watch(id, emptied ? { group, layerId, key } : null);
    layerOrderChanged(layerId, layerBefore);
    mergeDocument({ groups: { deleted: [group] } });
  };

  const createLayerRow = (layer: Layer): void => {
    if (store.getLayer(layer.id)) {
      throw new Error(`Layer with id "${layer.id}" already exists`);
    }
    // The ID was found free: a Store that does not create the layer refuses it
    storeEntry.createLayer(storedLayerOf(layer));
    storeEntry.markLayer(layer.id);
    storeEntry.markWrote();
    placesWritten();
    // The stacking order of the Store gets the layer at the front; it says so in its change
    storeEntry.markOrder();
    mergeDocument({ layers: { created: [layerOf(store.getLayer(layer.id)) as Layer] } });
  };

  const updateLayerRow = (id: string, updates: Partial<Layer>): void => {
    const base = store.getLayer(id);
    if (!base) throw new Error(`Layer with id "${id}" not found`);
    storeEntry.refuseInDeletion(id);
    const previous = getLayer(id) as Layer;
    const fields = storedLayerOf({ ...updates, id } as Layer) as unknown as Record<string, unknown>;
    delete fields.id;
    const mark = storeEntry.applied;
    const told = (): void => {
      storeEntry.markLayer(id);
      storeEntry.markWrote();
      const layer = getLayer(id) as Layer;
      mergeDocument({ layers: { updated: [{ id, layer, previous }] } });
    };
    try {
      storeEntry.updateLayer(id, fields as Partial<PublicLayer>);
      storeEntry.markLayer(id);
      storeEntry.markWrote();
    } catch (error) {
      // What the Store applied before it refused a write is told
      if (error instanceof RefusedWrite && storeEntry.applied !== mark) told();
      throw error;
    }
    told();
  };

  const deleteLayerRow = (id: string): void => {
    const base = store.getLayer(id);
    if (!base) throw new Error(`Layer with id "${id}" not found`);
    storeEntry.refuseInDeletion(id);
    const layerBefore = getLayer(id) as Layer;
    // What goes, in the order of the items: the features, and the groups their going empties
    const features = featuresOfRows(rowsOfLayer(id));
    const byGroup = new Map<string, Feature[]>();
    for (const feature of features) {
      if (feature.groupId === undefined) continue;
      const list = byGroup.get(feature.groupId) ?? [];
      list.push(feature);
      byGroup.set(feature.groupId, list);
    }
    const standalone = new Map(
      features.filter((f) => f.groupId === undefined).map((f) => [f.id, f] as const),
    );
    const groupsBefore = new Map<string, Group>();
    for (const groupId of byGroup.keys()) groupsBefore.set(groupId, getGroup(groupId) as Group);
    const goneGroups: Group[] = [];
    /** What the deletion tells, once the Store has applied it */
    const told: StoreChange[] = [];
    const gone: string[] = [];
    for (const itemId of itemIdsOf(id)) {
      const members = byGroup.get(itemId);
      const group = store.getGroup(itemId);
      if (group) {
        const before = groupsBefore.get(itemId) ?? (getGroup(itemId) as Group);
        for (const member of members ?? []) {
          gone.push(member.id);
          told.push({ features: { deleted: [member] } });
          told.push({ groups: { updated: [{ id: itemId, group: before, previous: before }] } });
        }
        goneGroups.push(before);
        told.push({ groups: { deleted: [before] } });
        told.push({ layers: { updated: [{ id, layer: layerBefore, previous: layerBefore }] } });
      } else {
        const feature = standalone.get(itemId);
        if (!feature) continue;
        gone.push(itemId);
        told.push({ features: { deleted: [feature] } });
        told.push({ layers: { updated: [{ id, layer: layerBefore, previous: layerBefore }] } });
      }
    }
    const refs: number[] = [];
    for (const feature of features) {
      const ref = tables.getRowRef(feature.id);
      if (ref !== undefined) refs.push(ref);
    }
    storeEntry.deleteLayer(id);
    for (const goneId of gone) cache.forget(goneId);
    for (const change of told) mergeDocument(change);
    for (const ref of refs) storeEntry.markRow(ref);
    for (const group of goneGroups) {
      storeEntry.markGroup(group.id);
      handed.forgetGroup(group.id);
    }
    storeEntry.markLayer(id);
    storeEntry.markOrder();
    storeEntry.markWrote();
    placesWritten();
    bumpLayer(id);
    handed.forgetLayer(id);
    mergeDocument({ layers: { deleted: [layerBefore] } });
  };

  /**
   * Creates a group with no feature in its layer: just in front of an item of the layer, or at
   * its front
   */
  const createGroupRow = (group: Group, inFrontOf?: string): void => {
    if (store.getGroup(group.id)) {
      throw new Error(`Group with id "${group.id}" already exists`);
    }
    const { layerId } = group;
    requireLayer(layerId);
    storeEntry.refuseInDeletion(layerId);
    const layerBefore = inFrontOf === undefined ? undefined : getLayer(layerId);
    const key = inFrontOf !== undefined ? keyOfPlace(layerId, { inFrontOf }) : tailKeyOf(layerId);
    // The ID was found free: a Store that does not create the group refuses it
    storeEntry.createGroup(storedGroupOf(group, key));
    storeEntry.markGroup(group.id);
    storeEntry.markWrote();
    // A new item of its layer once it holds a feature: the ends of the layer follow it
    if (inFrontOf !== undefined) keyTaken(layerId, key);
    else frontTaken(layerId, key);
    bumpLayer(layerId);
    if (inFrontOf !== undefined) layerOrderChanged(layerId, layerBefore);
    mergeDocument({ groups: { created: [groupOf(store.getGroup(group.id)) as Group] } });
    bumpGroup(group.id);
  };

  const updateGroupRow = (id: string, updates: Partial<Group>): void => {
    const base = store.getGroup(id);
    if (!base) throw new Error(`Group with id "${id}" not found`);
    storeEntry.refuseInDeletion(base.layerId, updates.layerId);
    const previous = getGroup(id) as Group;
    const fields: Record<string, unknown> = {};
    for (const key of Object.keys(updates)) {
      if (key === 'id' || key === 'layerId') continue;
      fields[key] = frozenValue((updates as Record<string, unknown>)[key]);
    }
    const mark = storeEntry.applied;
    const told = (): void => {
      storeEntry.markGroup(id);
      storeEntry.markWrote();
      const group = getGroup(id) as Group;
      mergeDocument({ groups: { updated: [{ id, group, previous }] } });
    };
    try {
      if (Object.keys(fields).length > 0) {
        storeEntry.updateGroup(id, fields as Partial<StoreGroup>);
      }
    } catch (error) {
      // What the Store applied before it refused a write is told
      if (error instanceof RefusedWrite && storeEntry.applied !== mark) told();
      throw error;
    }
    told();
  };

  /**
   * Runs a write of the places of many rows (see `PlaceBuffer.together`): the groups the features
   * left empty are deleted once the places are written
   */
  const placesTogether = (fn: () => void): void => {
    const left = buffer.together(fn);
    for (const groupId of new Set(left)) deleteWhenEmpty(groupId);
  };

  /** Deletes the row of a feature, and lets this client forget it outside a part of an operation */
  const deleteFeatureNow = (id: string): void => {
    deleteFeatureRow(id);
    // At once, so that the rest of a transaction already sees the selection without it; in a
    // part of an operation, once the operation ends (see `followDocument`)
    if (!notify.inPart()) client.forget(id);
  };

  const setLayerOrderNow = (order: string[]): void => {
    const previous = [...store.getLayerOrder()];
    storeEntry.setLayerOrder(order);
    storeEntry.markOrder();
    storeEntry.markWrote();
    mergeDocument({
      layers: { orderChanged: { order: [...store.getLayerOrder()], previous } },
    });
  };

  const createFileNow = (file: FileData): void => {
    if (store.getFile(file.id)) throw new Error(`File with id "${file.id}" already exists`);
    storeEntry.createFile(frozenValue({ ...file }));
    storeEntry.markFile(file.id);
    storeEntry.markWrote();
    mergeDocument({ files: { created: [store.getFile(file.id) as FileData] } });
  };

  const deleteFileNow = (id: string): void => {
    const file = store.getFile(id);
    if (!file) throw new Error(`File with id "${id}" not found`);
    storeEntry.deleteFile(id);
    storeEntry.markFile(id);
    storeEntry.markWrote();
    mergeDocument({ files: { deleted: [file] } });
  };

  const setMetadataNow = (metadata: Partial<Metadata>): void => {
    const previous = { ...store.getMetadata() } as Metadata;
    storeEntry.setMetadata(frozenValue({ ...metadata }));
    storeEntry.markMetadata();
    storeEntry.markWrote();
    mergeDocument({
      metadata: { metadata: { ...store.getMetadata() } as Metadata, previous },
    });
  };

  /** Whether the clear the Store starts is the one of the layer (`clearNow`) */
  let clearsHere = false;

  /**
   * Drops what the writes of the layer made in the change being built, which a clear takes out:
   * what the clear takes out is read from the change of the Store
   */
  const dropWritten = (): void => {
    notify.dropDocument();
    storeEntry.clearMarks();
    storeEntry.markWrote();
  };

  /**
   * Clears the whole document (the `clear` of the Store). What the layer keeps of the document
   * before it goes with it: the features kept made, the keys of the ends, what the writes of the
   * layer marked, and what they made in the change being built (the rows, the layers and the
   * groups they wrote are gone, and what the clear took out is read from the change of the Store,
   * as one written there directly)
   */
  const clearNow = (): void => {
    writePendingPlaces();
    // The features it takes out are told one by one only while they are listened to: made now,
    // as a row written again in the same transaction holds its new values afterwards
    const letGo = notify.deletedFeatures() ? cache.keepTakenOut() : undefined;
    clearsHere = true;
    try {
      storeEntry.clear();
    } catch (error) {
      // A clear the Store refused by throwing took nothing out
      letGo?.();
      throw error;
    } finally {
      clearsHere = false;
    }
    cache.forgetAll();
    placesWritten();
    dropWritten();
  };

  /**
   * Follows a clear written to the Store directly, or by another instance, as it starts: what the
   * layer keeps of the document goes as with its own (`clearNow`), and what it wrote in the change
   * being built, if it wrote in it. The features the clear takes out are made while they are there
   * when the change may not carry their values before
   */
  const clearingElsewhere = (): void => {
    if (clearsHere) return;
    if (notify.deletedFeatures() && notify.mayLackValuesBefore()) cache.keepTakenOut();
    cache.forgetAll();
    placesWritten();
    if (storeEntry.wroteRows) dropWritten();
  };

  return {
    write,
    beforeWrite,
    mergeDocument,
    /** Sets what is called before a write of this client writes the row of a feature */
    setBeforeFeatureWrite: (before: ((ids: readonly string[]) => void) | null): void => {
      beforeFeatureWrite = before;
    },
    /** The container and the key of a feature being created, not written to the Store yet */
    rowBeingCreated: (id: string): { container: string; key: string } | undefined =>
      pendingRows?.get(id),
    requireLayer,
    writeRow,
    layerOrderChanged,
    groupOrderChanged,
    placesTogether,
    createFeatureRows,
    createFeatureRow,
    updateFeatureRow,
    deleteFeatureNow,
    deleteGroupRow,
    deleteWhenEmpty,
    watchGroupsDeleted(watch: GroupDeletedWatch): () => void {
      groupWatches.add(watch);
      return () => groupWatches.delete(watch);
    },
    createLayerRow,
    updateLayerRow,
    deleteLayerRow,
    createGroupRow,
    updateGroupRow,
    setLayerOrderNow,
    createFileNow,
    deleteFileNow,
    setMetadataNow,
    clearNow,
    clearingElsewhere,
  };
}

/** The writes of the document in the words of the features (see `createDocumentWrites`) */
export type DocumentWrites = ReturnType<typeof createDocumentWrites>;
