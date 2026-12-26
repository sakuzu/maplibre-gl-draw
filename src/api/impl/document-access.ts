// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The layer over the Store of an instance (see `DocumentAccess`), over the Store of rows
 *
 * The features are rows of the Store; the layer makes the features of the rows, in one place,
 * and keeps up to 1,024 of them made. The layers and the groups the layer hands out are those of
 * the Store; the order of what they hold is read by position (`listItemIds`,
 * `listGroupFeatureIds`, `getItemPosition`).
 *
 * The writes of the instance are written as rows: the order of the items of a layer and of the
 * features of a group as the `parent` and the `orderKey` of the rows and the `orderKey` of the
 * groups. The layer keeps what follows from a write that the Store does not do: a group whose last
 * feature leaves it is deleted, and the features of a group deleted take its place in its layer.
 *
 * Each transaction is told to the subscribers of the layer as one change in the words of the
 * features: what a write of the instance did, as the layer wrote it, and what a change written to
 * the Store directly did, as the layer reads it from the change of the Store. The values of a
 * change written to the Store directly are read while the Store tells it, and the change is told
 * to the subscribers of the layer once the Store has told it to all of its listeners, so that
 * they may write. The state of this client and the state only the drawing reads are kept here,
 * and told in the same change.
 *
 * The parts of the layer are made here, each holding its own state, and the members of the
 * layer are bound to their methods; each part uses only those made before it (see the files
 * under `document-access/`), and what an earlier part asks of a later one is a question,
 * answered through a function given here. The writes go to the Store through its entry alone.
 */

import type { WorkCounts } from '../../shared/work-counts.js';
import { workCountsOf } from '../../shared/work-counts.js';
import { onClearing } from '../../store/built-in/changes.js';
import type {
  Store as RowStore,
  RowValues,
  StoreTransactOptions,
} from '../../store/built-in/types.js';
import type {
  CreatedPlace,
  FeatureMatch,
  GroupDeletedWatch,
  InstanceDocument,
  LayerRun,
  MoveDestination,
  RowRefBits,
} from '../../store/document-access.js';
import { type FilteredChange, RowFilters } from '../../store/memory/row-filters.js';
import { ClientState } from '../../store/memory/ui-state.js';
import type {
  DocumentFeature,
  Feature,
  FileData,
  Group,
  Layer,
  Metadata,
  SelectionType,
  UpdateSource,
  VertexSelection,
} from '../../store/types.js';
import type { IdSet, ItemFilter } from '../model.js';
import type { RowFilter } from '../row-filters.js';
import { createChangeReading } from './document-access/change-reading.js';
import { createColumnWrites } from './document-access/column-writes.js';
import { createDocumentWrites } from './document-access/document-writes.js';
import { createDrawingState } from './document-access/drawing-state.js';
import { createEndKeys } from './document-access/end-keys.js';
import { createFeatureBoxes } from './document-access/feature-boxes.js';
import { createFeatureCache } from './document-access/feature-cache.js';
import { createHandedObjects } from './document-access/handed-objects.js';
import { createMatchingRows } from './document-access/matching-rows.js';
import { createMoveWrites } from './document-access/move-writes.js';
import { createMovesBefore } from './document-access/moves-before.js';
import { createNotify } from './document-access/notify.js';
import { createOrderReads } from './document-access/order-reads.js';
import type { PendingWrites } from './document-access/pending.js';
import { createPlaceBuffer } from './document-access/place-buffer.js';
import { createPlaceReads } from './document-access/place-reads.js';
import { createPointMarkers } from './document-access/point-markers.js';
import { createRowSets, uniqueRefs } from './document-access/row-sets.js';
import { createShownRows } from './document-access/shown-rows.js';
import { StoreEntry } from './document-access/store-entry.js';
import type { ChangeWatch } from './document-access/summary.js';

export {
  type ChangeSummary,
  type ChangeWatch,
  summaryOfChange,
} from './document-access/summary.js';

/** The field of the layer that takes the watch of its changes */
const WATCH = Symbol('the watch of the changes');

/**
 * Sets who reads the changes of a layer in the words of the features; nothing happens for a
 * layer that was not made by `createDocumentAccess`
 *
 * @returns The numbers of the work of the Store under the layer (undefined for none)
 * @internal
 */
export function watchChanges(
  layer: InstanceDocument,
  watch: ChangeWatch | null,
): WorkCounts | undefined {
  return (layer as { [WATCH]?: (watch: ChangeWatch | null) => WorkCounts | undefined })[WATCH]?.(
    watch,
  );
}

/**
 * Makes the layer over a Store of rows. The instance makes one and hands it to its parts.
 *
 * @param client - The state of this client the instance holds (a new one when left out)
 * @internal
 */
export function createDocumentAccess(
  store: RowStore,
  client: ClientState = new ClientState(),
): InstanceDocument {
  const { tables } = store;
  const counts: WorkCounts | undefined = workCountsOf(store);

  // What the reads ask of the writes under way: the writes are made last, and are asked only
  // once the layer is made
  const pending: PendingWrites = {
    flush: () => buffer.writePendingPlaces(),
    hasPlaces: () => buffer.hasPlaces(),
    fieldOf: (ref, field) => buffer.fieldOf(ref, field),
    rowBeingCreated: (id) => writes.rowBeingCreated(id),
  };

  // The parts, each after those it uses
  const sets = createRowSets(tables, counts);
  const features = createFeatureCache(store, tables, counts, pending, () => notify.inTransaction());
  const handed = createHandedObjects(store);
  const places = createPlaceReads(store, tables, counts, features, pending);
  const order = createOrderReads(store, tables, places, pending);
  const endKeys = createEndKeys(store, order);
  const filters = new RowFilters(tables, (refs) => places.readRowFields(refs, []).deleted);
  const shown = createShownRows(store, tables, counts, client, sets, places, pending, filters);
  const markers = createPointMarkers(store, tables, counts, places);
  const matching = createMatchingRows(store, tables, features, places, order);
  const boxes = createFeatureBoxes(tables, features);
  /** The one place the layer writes to the Store from */
  const storeEntry = new StoreEntry(store);
  const movesBefore = createMovesBefore(store, tables, counts, places, order, () =>
    notify.wanted(),
  );
  const reading = createChangeReading(
    store,
    tables,
    counts,
    features,
    handed,
    endKeys,
    storeEntry,
    () => notify.wanted(),
    () => notify.deletedFeatures(),
  );
  const notify = createNotify(
    store,
    tables,
    counts,
    client,
    storeEntry,
    sets,
    features,
    markers,
    matching,
    movesBefore,
    reading,
    filters,
  );
  const buffer = createPlaceBuffer(tables, storeEntry, features, places, movesBefore, notify);
  const writes = createDocumentWrites(
    store,
    tables,
    counts,
    client,
    storeEntry,
    features,
    handed,
    places,
    order,
    endKeys,
    movesBefore,
    notify,
    buffer,
  );
  const moves = createMoveWrites(
    store,
    tables,
    counts,
    storeEntry,
    features,
    handed,
    places,
    order,
    endKeys,
    notify,
    writes,
  );
  const columns = createColumnWrites(
    store,
    tables,
    storeEntry,
    features,
    handed,
    places,
    endKeys,
    movesBefore,
    notify,
    buffer,
    writes,
  );
  const drawing = createDrawingState((change) => notify.merge(change));

  store.subscribe((change) => notify.onRowChange(change), {
    previousValues: (change) => notify.asksValuesBefore(change),
    keepDeletedRows: true,
  });

  // As long as the Store is there, as its subscription above
  onClearing(tables, writes.clearingElsewhere);

  const { write } = writes;

  /** Sets or takes away the filter of the rows of a layer, as one change of this client */
  const setRowFilter = (layerId: string, filter: RowFilter | null): void =>
    client.hold(() =>
      notify.ownTransact(() => {
        places.writePendingPlaces();
        const change: FilteredChange = filter
          ? notify.withoutWrites(() => filters.set(layerId, filter))
          : filters.remove(layerId);
        if (change) client.filteredRowsChanged(change.hides);
      }, 'local'),
    );

  const layer: InstanceDocument = {
    // The reads of the document
    getFeature: (id: string) => features.getFeature(id),
    getFeatures: (ids: readonly string[]) => matching.getFeatures(ids),
    listFeatures: () => matching.listFeaturesInOrder(true),
    listFeaturesInOrder: () => matching.listFeaturesInOrder(false),
    listFeatureNames: (type: Feature['type']) => matching.listFeatureNames(type),
    getLayer: (id: string) => handed.getLayer(id),
    listLayers: () => handed.listLayers(),
    getLayerOrder: () => handed.getLayerOrder(),
    getGroup: (id: string) => handed.getGroup(id),
    listGroups: () => handed.listGroups(),
    getFile: (id: string) => handed.getFile(id),
    listFiles: () => handed.listFiles(),
    getMetadata: () => handed.getMetadata(),

    // The writes of the document, the transactions and the subscription
    createFeature: (feature: DocumentFeature) => write(() => void writes.createFeatureRow(feature)),
    createFeatures: (features: readonly DocumentFeature[]) =>
      write(() => void writes.createFeatureRows(features)),
    createFeaturesAt: (features: readonly DocumentFeature[], places: readonly CreatedPlace[]) =>
      write(() => void writes.createFeatureRows(features, places)),
    createGroupInFrontOf: (group: Group, itemId: string) =>
      write(() => writes.createGroupRow(group, itemId)),
    createGroupWith: (group: Group, featureIds: readonly string[]) =>
      write(() => moves.createGroupWithRows(group, featureIds)),
    writeRowValues: (layerId: string, values: RowValues, options?: { ignoreLocks?: boolean }) =>
      columns.writeRowValues(layerId, values, options),
    placeGroup: (group: Group, layerId: string, key: string) =>
      write(() => moves.placeGroupNow(group, layerId, key)),
    updateFeature: (id: string, updates: Partial<Feature>) =>
      write(() => writes.updateFeatureRow(id, updates)),
    // The function the edits written in parts set, called before a write reads the feature
    applyEditsFirst: (ids: readonly string[]) => writes.beforeWrite(ids),
    deleteFeature: (id: string) => write(() => writes.deleteFeatureNow(id)),
    createLayer: (value: Layer) => write(() => writes.createLayerRow(value)),
    updateLayer: (id: string, updates: Partial<Layer>) =>
      write(() => writes.updateLayerRow(id, updates)),
    deleteLayer: (id: string) => write(() => writes.deleteLayerRow(id)),
    setLayerOrder: (order: string[]) => write(() => writes.setLayerOrderNow(order)),
    createGroup: (group: Group) => write(() => writes.createGroupRow(group)),
    updateGroup: (id: string, updates: Partial<Group>) =>
      write(() => writes.updateGroupRow(id, updates)),
    deleteGroup: (id: string) => write(() => writes.deleteGroupRow(id)),
    deleteGroupWhenEmpty: (id: string) => write(() => writes.deleteWhenEmpty(id)),
    createFile: (file: FileData) => write(() => writes.createFileNow(file)),
    deleteFile: (id: string) => write(() => writes.deleteFileNow(id)),
    setMetadata: (metadata: Partial<Metadata>) => write(() => writes.setMetadataNow(metadata)),
    clear: () => write(() => writes.clearNow()),
    subscribe: (listener) => notify.subscribe(listener),
    transact: <T>(fn: () => T, source?: UpdateSource, options?: StoreTransactOptions): T =>
      notify.transact(fn, source ?? notify.writeSource(), options),
    transactUntilRefused: <T>(fn: () => T, source?: UpdateSource): T | null =>
      notify.transactUntilRefused(fn, source ?? notify.writeSource()),

    // What the operations written in parts read, and the call before a write
    currentOperationId: () => notify.currentOperationId(),
    currentSource: () => notify.currentSource(),
    writesApplied: () => storeEntry.applied,
    writesUntold: () => notify.writesUntold(),
    setBeforeFeatureWrite: (before: ((ids: readonly string[]) => void) | null) =>
      writes.setBeforeFeatureWrite(before),
    releaseOpenOperations: () => notify.releaseOpenOperations(),
    setLayersBeingDeleted: (ids: ReadonlySet<string> | null) =>
      storeEntry.setLayersBeingDeleted(ids),
    watchGroupsDeleted: (watch: GroupDeletedWatch) => writes.watchGroupsDeleted(watch),
    asLayerDeletion: <T>(fn: () => T): T => storeEntry.asLayerDeletion(fn),
    isLayerBeingDeleted: (id: string) => storeEntry.isLayerBeingDeleted(id),
    markWholeGeometry: (rows?: Int32Array) => storeEntry.markWholeGeometry(rows),
    withoutWrites: <T>(fn: () => T): T => notify.withoutWrites(fn),

    // The reads by position
    countItems: (layerId: string, filter?: ItemFilter) => order.countItems(layerId, filter),
    listItemIds: (layerId: string, start: number, end: number, filter?: ItemFilter) =>
      order.itemIdsOf(layerId, start, end, filter),
    countGroupFeatures: (groupId: string, filter?: ItemFilter) =>
      order.countMembers(groupId, filter),
    listGroupFeatureIds: (groupId: string, start: number, end: number, filter?: ItemFilter) =>
      order.memberIdsOf(groupId, start, end, filter),
    hasFeature: (id: string) => features.hasFeature(id),
    getFeatureProperty: (id: string, key: string) => places.getFeatureProperty(id, key),
    getFeaturePlace: (id: string) => places.getFeaturePlace(id),
    isRowLocked: (ref: number, layerId?: string) => places.isRowLocked(ref, layerId),
    layerRunsOf: (refs: Int32Array) => places.layerRunsOf(refs),
    lockedRowsOf: (runs: readonly LayerRun[]) => places.lockedRowsOf(runs),
    readFeatureValues: (ids, fields, start) => places.readFeatureValues(ids, fields, start),
    readRowFields: (refs, fields) => places.readRowFields(refs, fields),
    writePendingPlaces: () => places.writePendingPlaces(),
    holdFeatures: <T>(fn: () => T): T => features.holdFeatures(fn),
    sortInStackingOrder: (ids: readonly string[]) => order.sortInStackingOrder(ids),
    sortGroupsInStackingOrder: (ids: readonly string[]) => order.sortGroupsInStackingOrder(ids),
    getItemPosition: (id: string, filter?: ItemFilter) => order.getItemPosition(id, filter),
    countFeatures: (match?: FeatureMatch) => matching.countMatching(match),
    boxOfFeatures: (match?: FeatureMatch) => matching.boxOfMatching(match),
    boxOfFeatureSet: (ids: IdSet) => matching.boxOfRows(sets.rowsOfFeatureSet(ids)),
    iterateFeatures: (match?: FeatureMatch) => matching.iterateMatching(match),
    featuresMatchingSample: (matches) => matching.listMatchingSample(matches),
    getItemPositionBefore: (id: string) => notify.getItemPositionBefore(id),

    // The reads by box
    findFeatureIdsInBox: (bounds) => boxes.findFeatureIdsInBox(bounds),
    setFeatureBoxes: (given) => boxes.setFeatureBoxes(given),
    listSelectableRows: (candidateIds, boxesGiven, decided) =>
      shown.listSelectableRows(candidateIds, boxesGiven, decided),
    listShownInOrder: (ids: Iterable<string>) => shown.listShownInOrder(ids),
    listShownPoints: () => shown.listShownPoints(),
    largestPointMarker: () => markers.largestPointMarker(),

    // The rows as the Store holds them
    getTables: () => tables,

    // The moves and the replacements
    moveFeatures: (ids: readonly string[], to: MoveDestination) => moves.moveFeatures(ids, to),
    moveGroups: (ids: readonly string[], layerId: string, index: number | undefined) =>
      moves.moveGroups(ids, layerId, index),
    // Called once the Store has told the change, after the subscribers of the layer
    onReset: (listener: () => void) => notify.onReset(listener),

    // The state of this client
    get client(): ClientState {
      return client;
    },
    getSelection: () => client.getSelection(),
    setSelection: (type: SelectionType | null, ids: readonly string[] | IdSet) =>
      client.setSelection(type, ids),
    featureSetOf: (ids: Iterable<string> | IdSet) => sets.featureSetOf(ids),
    featureSetFoundByIds: (ids: Iterable<string> | IdSet) => sets.featureSetFoundByIds(ids),
    // References that repeat are the same references once: the bits given are still theirs
    featureSetOfRows: (refs: Int32Array, bits?: RowRefBits) =>
      sets.featureSetOfRows(uniqueRefs(refs), bits),
    shownFeatureSetOf: (ids: IdSet) => shown.shownFeatureSetOf(ids),
    shownFeatureSetOfLayers: (layerIds: readonly string[]) =>
      shown.shownFeatureSetOfLayers(layerIds),
    rowsOfFeatureSet: (ids: IdSet) => sets.rowsOfFeatureSet(ids),
    rowsOfOwnFeatureSet: (ids: IdSet) => sets.rowsOfOwnFeatureSet(ids),
    rowMembershipOf: (ids: IdSet) => sets.rowMembershipOf(ids),
    featureSetWithoutRows: (ids: IdSet, leftOut: IdSet) => sets.featureSetWithoutRows(ids, leftOut),
    featureSetWithRows: (ids: IdSet | null, added: Int32Array) =>
      sets.featureSetWithRows(ids, added),
    featureSetWithout: (ids: IdSet, leaves: (id: string) => boolean) =>
      sets.featureSetWithout(ids, leaves),
    getEditingIds: () => client.getEditingIds(),
    startEditing: (ids: string[]) => client.startEditing(ids),
    endEditing: (ids: string[]) => client.endEditing(ids),
    getVertexSelection: () => client.getVertexSelection(),
    setSelectedVertices: (selection: VertexSelection | null) =>
      client.setSelectedVertices(selection),
    beginBoxSelection: () => client.beginBoxSelection(),
    endBoxSelection: () => client.endBoxSelection(),
    cancelBoxSelection: () => client.cancelBoxSelection(),
    getMode: () => client.getMode(),
    setMode: (mode: string) => client.setMode(mode),
    isReadOnly: () => client.isReadOnly(),
    setReadOnly: (value: boolean) => client.setReadOnly(value),
    isInteractionLocked: () => client.isInteractionLocked(),
    setInteractionLock: (value: boolean) => client.setInteractionLock(value),
    isHidden: (id: string) => client.isHidden(id) || filters.hidesFeature(id),
    listHidden: () => client.listHidden(),
    setLocallyHidden: (id: string, hidden: boolean) => client.setLocallyHidden(id, hidden),
    getRowFilter: (layerId: string) => filters.get(layerId),
    setRowFilter,
    isFilteredOut: (featureId: string) => filters.hidesFeature(featureId),
    listUnfilteredRows: (refs: Int32Array) => filters.listShown(refs),
    listFilteredRows: () => filters.hidden,

    // The drawing state
    getTentative: () => drawing.getTentative(),
    setTentative: (state) => drawing.setTentative(state),
    getBoxSelection: () => drawing.getBoxSelection(),
    setBoxSelection: (box) => drawing.setBoxSelection(box),
    getDragState: () => drawing.getDragState(),
    setDragState: (state) => drawing.setDragState(state),
    getFollowedVertices: () => drawing.getFollowedVertices(),
    setFollowedVertices: (selections) => drawing.setFollowedVertices(selections),
    setDrag: (state, followed) => drawing.setDrag(state, followed),
  };

  Object.defineProperty(layer, WATCH, {
    value: (given: ChangeWatch | null): WorkCounts | undefined => {
      notify.setWatch(given);
      return counts;
    },
  });

  client.attach({
    // The rules of the state of this client read where the features are and whether they are
    // visible: from the rows, without the features being made
    document: {
      getFeature: (id: string) => places.getFeaturePlace(id) as Feature | undefined,
      getGroup: (id: string) => handed.getGroup(id),
      getLayer: (id: string) => handed.getLayer(id),
      listLayers: layer.listLayers,
      idSetOf: (type: SelectionType, ids: Iterable<string> | IdSet) => sets.idSetOf(type, ids),
      idSetWithout: (type: SelectionType, ids: IdSet, leaves: (id: string) => boolean) =>
        sets.idSetWithoutOf(type, ids, leaves),
      shownFeatureSetOf: (ids: IdSet) => shown.shownFeatureSetOf(ids),
      isFilteredOut: (featureId: string) => filters.hidesFeature(featureId),
    },
    merge: (change) => notify.merge(change),
    transact: (fn) => notify.ownTransact(fn, 'local'),
  });

  // The largest marker of the points the Store holds (none for a Store with no row), raised from
  // here on by the rows written
  markers.largestPointMarker();

  return layer;
}
