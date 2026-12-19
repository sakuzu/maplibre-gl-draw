// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Import / export of the native format
 */

import { getDrawProperty } from '../../../shared/properties.js';
import { createId } from '../../../shared/utils/id.js';
import { documentFeatureOf } from '../../../shared/utils/no-geometry.js';
import { createOrderKeyBetween } from '../../../store/built-in/order-keys.js';
import type { CreatedPlace, InstanceDocument } from '../../../store/document-access.js';
import type {
  Data,
  DocumentFeature,
  ExportOptions,
  FileData,
  Group,
  Layer,
} from '../../../store/types.js';
import { DrawError } from '../../errors.js';
import type { DocumentGroup, DocumentLayer } from '../../model.js';
import { isTaken } from '../shared.js';
import { atOnce, type CheckSlices } from './check-slices.js';
import { NATIVE_VERSION } from './constants.js';
import { type NativeParts, renameNativeIds } from './native-renames.js';
import { upgradeNativeDataSliced } from './native-upgrade.js';
import { type ValidatedNativeData, validateNativeDataSliced } from './native-validation.js';
import { type KeptLayer, LAYER_DELETED, type LoadTally, type PreparedLoad } from './types.js';

/** The layer a replacement keeps when the data does not have it */
const DEFAULT_LAYER_ID = 'default-layer';

/** How many times a new ID that is taken is made again before the load gives up */
const MAX_ID_ATTEMPTS = 1000;

/**
 * A layer of the document: its fields, with the items it holds after its opacity (a copy of
 * them)
 *
 * @internal
 */
export function documentLayerOf(store: InstanceDocument, layer: Layer): DocumentLayer {
  const items = store.listItemIds(layer.id, 0, store.countItems(layer.id));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(layer)) {
    out[key] = (layer as unknown as Record<string, unknown>)[key];
    if (key === 'opacity') out.items = items;
  }
  if (!('items' in out)) out.items = items;
  return out as unknown as DocumentLayer;
}

/**
 * A group of the document: its fields, with the features it lists after them (a copy of them)
 *
 * @internal
 */
export function documentGroupOf(store: InstanceDocument, group: Group): DocumentGroup {
  return {
    ...group,
    featureIds: store.listGroupFeatureIds(group.id, 0, store.countGroupFeatures(group.id)),
  };
}

/**
 * The ID of the file an Image feature shows; undefined for another feature, and an Image
 * without one. The files a document written out holds are those its features name so
 *
 * @internal
 */
export function imageFileIdOf(feature: DocumentFeature): string | undefined {
  if (feature.type !== 'Image') return undefined;
  return getDrawProperty(feature, 'imageFileId') || undefined;
}

/**
 * The files of the document of the IDs given, by their ID, in the order of the document: the
 * `files` of a document written out
 *
 * @internal
 */
export function documentFilesOf(
  store: InstanceDocument,
  usedFileIds: ReadonlySet<string>,
): Record<string, FileData> {
  const filesRecord: Record<string, FileData> = {};
  for (const file of store.listFiles()) {
    if (usedFileIds.has(file.id)) {
      filesRecord[file.id] = file;
    }
  }
  return filesRecord;
}

/**
 * Exports the current data in the native format
 */
export function exportNative(store: InstanceDocument, options?: ExportOptions): Data {
  let features = store.listFeatures();
  const layers = store.listLayers().map((layer) => documentLayerOf(store, layer));
  // A group of the document lists its features, after its other fields
  const groups = store.listGroups().map((group) => documentGroupOf(store, group));

  if (options?.featureIds && options.featureIds.length > 0) {
    const featureIdSet = new Set(options.featureIds);
    features = features.filter((f) => featureIdSet.has(f.id));
  }
  if (options?.layerIds && options.layerIds.length > 0) {
    const layerIdSet = new Set(options.layerIds);
    features = features.filter((f) => layerIdSet.has(f.layerId));
  }

  // Get only the files that are in use
  const usedFileIds = new Set<string>();
  for (const feature of features) {
    const imageFileId = imageFileIdOf(feature);
    if (imageFileId) usedFileIds.add(imageFileId);
  }
  const filesRecord = documentFilesOf(store, usedFileIds);

  const metadata = store.getMetadata();
  const now = new Date().toISOString();

  return {
    version: NATIVE_VERSION,
    created: now,
    modified: now,
    metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    layers,
    // The whole stacking order, entries of the application that are not layers included
    layerOrder: [...store.getLayerOrder()],
    groups,
    features: features.map(documentFeatureOf),
    files: Object.keys(filesRecord).length > 0 ? filesRecord : undefined,
  };
}

/**
 * Reads the native format for a load that replaces the document: everything is checked here,
 * in the slices given, and the keys of the order of the groups and the features are made, so
 * that what is left is to write the items of the load (see `PreparedLoad`)
 *
 * The head writes the layers of the data, its stacking order and its metadata (a key the data
 * does not have is gone with the clear); the files, the groups and the features are items of
 * their own, the features written a batch at a time at their keys. The `default-layer` of the
 * document is kept when the data does not have it, at the back of the stacking order.
 *
 * A feature, group, layer or file of the data whose ID `acceptsId` does not take gets a new ID
 * here, the references to it naming the new one (see `renameRefused`).
 *
 * @param deps - The layer over the Store, the slices the check is cut into (none when left
 *   out), whether an ID of the data can be kept (`acceptsId`, what it throws a DrawError; every
 *   ID when it is left out) and what makes a new ID (a ULID when it is left out)
 */
export async function prepareNative(
  data: Data,
  deps: {
    store: InstanceDocument;
    slices?: CheckSlices;
    acceptsId?: (id: string) => boolean;
    generateId?: () => string;
  },
): Promise<PreparedLoad> {
  const { store } = deps;
  const slices = deps.slices ?? atOnce();

  // Everything the writes rely on (the shape of the layers, groups, features and files, the
  // references between them, and the uniqueness of the ids) is checked before anything is
  // written, so a problem throws while the document is still intact
  const retainedLayerIds = new Set<string>();
  if (store.getLayer(DEFAULT_LAYER_ID)) retainedLayerIds.add(DEFAULT_LAYER_ID);
  // Data of an earlier major version is brought to the current one first
  const upgraded = (await upgradeNativeDataSliced(data, slices)) as Data;
  const validated = await validateNativeDataSliced(upgraded, retainedLayerIds, slices);
  // A file whose image cannot be imported refuses the whole load, as a malformed field does;
  // an image the browser cannot encode is refused as unsupportedFormat, the same as when an
  // image file is loaded
  for (const [key, problem] of validated.fileProblems) {
    throw new DrawError(
      problem.code,
      `Invalid native data: file "${key}" ${problem.detail}`,
      problem.cause === undefined ? undefined : { cause: problem.cause },
    );
  }
  // Whether the data has a default-layer, read before its IDs are renamed: one renamed (a
  // default-layer of the document has three values or more) still stands for the document's,
  // which is then not kept
  const hasDefaultLayer = validated.layers.some((layer) => layer.id === DEFAULT_LAYER_ID);
  const onKeptLayer = hasDefaultLayer ? undefined : await featureOnDefaultLayer(validated, slices);
  const { layers, layerOrder, groups, features, files } = await renameRefused(
    validated,
    store,
    deps,
    slices,
  );
  const { groupPlaces, featureKeys } = await orderKeysOf(layers, groups, features, slices);
  const listed = new Set(layerOrder);
  const layerIds = layers.map((layer) => layer.id);
  const tally: LoadTally = { changedCount: 0, featureIds: [], skipped: [] };

  /** The IDs of the groups and the features, made when they are first asked for */
  let itemIds: Set<string> | undefined;
  const hasItem = (id: string): boolean => {
    itemIds ??= new Set([...groups.map((g) => g.id), ...features.map((f) => f.id)]);
    return itemIds.has(id);
  };

  return {
    format: 'native',
    replace: true,
    tally,
    brings: {
      layerIds,
      onKeptLayer,
      hasItem,
    },
    keeps(document) {
      const kept = hasDefaultLayer ? undefined : document.getLayer(DEFAULT_LAYER_ID);
      return { layers: kept ? [keptLayerOf(document, kept)] : [], files: [] };
    },
    head(document, writes) {
      for (const layer of layers) {
        const { items: _items, ...fields } = layer;
        const applied = writes.note(
          document.getLayer(layer.id)
            ? document.updateLayer(layer.id, fields)
            : document.createLayer(fields),
        );
        // Nothing more is written once the Store refused a write
        if (!applied) return;
      }
      // The whole stacking order of the data, entries that are not layers included; a layer kept
      // that the data does not list goes to the back, where it stays
      const kept = document
        .listLayers()
        .map((layer) => layer.id)
        .filter((id) => !listed.has(id));
      if (!writes.note(document.setLayerOrder([...kept, ...layerOrder]))) return;
      if (upgraded.metadata) writes.note(document.setMetadata(upgraded.metadata));
    },
    targetLayerId: () => undefined,
    fileCount: files.length,
    writeFiles(document, writes, from, count) {
      for (let i = from; i < from + count; i++) writes.note(document.createFile(files[i]));
      return count;
    },
    groupCount: groups.length,
    writeGroups(document, writes, from, count) {
      for (let i = from; i < from + count; i++) {
        const { featureIds: _featureIds, ...fields } = groups[i];
        const place = groupPlaces.get(fields.id) as { layerId: string; key: string };
        // A layer deleted since the head was written takes no group
        if (!document.getLayer(place.layerId)) continue;
        const applied = writes.note(
          document.placeGroup({ ...fields, layerId: place.layerId }, place.layerId, place.key),
        );
        // Nothing more is written once the Store refused a write
        if (!applied) return i - from + 1;
      }
      return count;
    },
    featureCount: features.length,
    writeFeatures(document, writes, from, count) {
      const batch: DocumentFeature[] = [];
      const places: CreatedPlace[] = [];
      const layerThere = new Map<string, boolean>();
      const groupThere = new Map<string, boolean>();
      for (let i = from; i < from + count; i++) {
        const feature = features[i];
        let there = layerThere.get(feature.layerId);
        if (there === undefined) {
          there = document.getLayer(feature.layerId) !== undefined;
          layerThere.set(feature.layerId, there);
        }
        if (!there) {
          tally.skipped.push({ index: i, reason: LAYER_DELETED });
          continue;
        }
        const { groupId } = feature;
        if (groupId !== undefined) {
          let inLayer = groupThere.get(groupId);
          if (inLayer === undefined) {
            inLayer = document.getGroup(groupId)?.layerId === feature.layerId;
            groupThere.set(groupId, inLayer);
          }
          if (!inLayer) {
            // A group deleted or moved to another layer since: the feature goes into its layer,
            // at the front
            batch.push({ ...feature, groupId: undefined });
            places.push({ inFrontOf: groupId });
            continue;
          }
        }
        batch.push(feature);
        places.push({ key: featureKeys[i] });
      }
      if (batch.length > 0 && writes.note(document.createFeaturesAt(batch, places))) {
        for (const feature of batch) tally.featureIds.push(feature.id);
        tally.changedCount += batch.length;
      }
      return count;
    },
    indexOf: (i) => i,
    failure: () => undefined,
    end() {},
  };
}

/**
 * The data with new IDs for what it brings that cannot keep its ID, the references naming the new
 * ones (`renameNativeIds`), in the slices of the check:
 *
 * - A feature, group, layer or file whose ID `acceptsId` does not take. The ID of the
 *   `default-layer` is not asked: the document's is written again by a replacement, and the
 *   data's stands for it (asked, the data's would be another layer at each load)
 * - A layer whose ID is that of a layer of the document with three values or more to a
 *   position, `acceptsId` taking it or not: created again after the clear with the same ID, it
 *   would take the number of values of the layer cleared. A default-layer of the data is renamed
 *   so too, and still stands for the document's, which the replacement does not keep
 *
 * A new ID is one `generateId` makes, not asked; one the data or the document already has is made
 * again, up to `MAX_ID_ATTEMPTS` times.
 *
 * @throws `DrawError` with the code `invalidInput` when no new ID is found, and what `acceptsId`
 *   throws
 */
async function renameRefused(
  validated: ValidatedNativeData,
  store: InstanceDocument,
  deps: { acceptsId?: (id: string) => boolean; generateId?: () => string },
  slices: CheckSlices,
): Promise<NativeParts> {
  const { acceptsId } = deps;
  const tables = store.getTables();
  const wide = new Set(
    validated.layers
      .map((layer) => layer.id)
      .filter(
        (id) => store.getLayer(id) !== undefined && (tables.getValuesPerPosition(id) ?? 2) >= 3,
      ),
  );
  if (acceptsId === undefined && wide.size === 0) return validated;
  const generateId = deps.generateId ?? createId;
  /** The IDs of the data, and the new ones made */
  const taken = new Set<string>();
  /** The entries of the stacking order of the document */
  let order: ReadonlySet<string> = new Set();
  const newIds = {
    // Read in the slices, and only when an ID is renamed
    async prepare() {
      order = new Set(store.getLayerOrder());
      await idsOf(validated, taken, slices);
    },
    make(): string {
      for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt++) {
        const id = generateId();
        if (!taken.has(id) && !takenInDocument(store, order, id)) {
          taken.add(id);
          return id;
        }
      }
      throw new DrawError(
        'invalidInput',
        'Failed to generate a unique id for the document of the library',
      );
    },
  };
  const { parts } = await renameNativeIds(
    validated,
    (kind, id) => {
      if (kind === 'layer' && wide.has(id)) return true;
      if (kind === 'layer' && id === DEFAULT_LAYER_ID) return false;
      return acceptsId !== undefined && !acceptsId(id);
    },
    newIds,
    slices,
  );
  return parts;
}

/**
 * The first feature with positions of data without a default-layer that names the default-layer
 * of the document, in the slices given. Whether that layer, kept by the replacement, takes them
 * is decided when the head of the load is about to be written (`checkBeforeHead`): the number of
 * values of its positions may change while the load waits
 */
async function featureOnDefaultLayer(
  validated: ValidatedNativeData,
  slices: CheckSlices,
): Promise<string | undefined> {
  let found: string | undefined;
  await slices.each(validated.features, (feature) => {
    if (found === undefined && feature.layerId === DEFAULT_LAYER_ID && feature.geometry !== null) {
      found = feature.id;
    }
  });
  return found;
}

/**
 * Adds every ID of a document of the library to `ids`, in the slices given: its layers, the
 * entries of its order, its groups, its features and its files
 */
async function idsOf(data: NativeParts, ids: Set<string>, slices: CheckSlices): Promise<void> {
  for (const id of data.layerOrder) ids.add(id);
  const add = (item: { id: string }): void => {
    ids.add(item.id);
  };
  for (const items of [data.layers, data.groups, data.features, data.files]) {
    await slices.each(items, add);
  }
}

/** Whether the document has the ID: a feature, a group, a layer, an entry of its order or a file */
function takenInDocument(store: InstanceDocument, order: ReadonlySet<string>, id: string): boolean {
  return isTaken(store, id) || store.getFile(id) !== undefined || order.has(id);
}

/** A layer of the document with the values of its positions, as a replacement keeps it */
export function keptLayerOf(document: InstanceDocument, layer: Layer): KeptLayer {
  const tables = document.getTables();
  const valuesPerPosition = tables.getValuesPerPosition(layer.id);
  const thirdValue = tables.getThirdValue(layer.id);
  return {
    layer,
    options: {
      ...(valuesPerPosition !== undefined && { valuesPerPosition }),
      ...(thirdValue !== undefined && valuesPerPosition === 3 && { thirdValue }),
    },
  };
}

/**
 * The keys of the order of the groups and the features of a document read, made from the orders
 * of the document, from the back of each container, in the slices given. The items of a layer are
 * those its order lists, then the groups no layer lists and the features in no group no order
 * lists, in front of them in the order of the data; the features of a group are those it lists,
 * then the others that name it, in the order of the data
 *
 * @returns The layer and the key of each group, and the key of each feature, by its index
 */
async function orderKeysOf(
  layers: readonly DocumentLayer[],
  groups: readonly DocumentGroup[],
  features: readonly DocumentFeature[],
  slices: CheckSlices,
): Promise<{
  groupPlaces: Map<string, { layerId: string; key: string }>;
  featureKeys: string[];
}> {
  const featureAt = new Map<string, number>();
  await slices.each(features, (feature, i) => {
    featureAt.set(feature.id, i);
  });
  const groupById = new Map(groups.map((group) => [group.id, group]));
  /** The key given last in each container */
  const lastKeys = new Map<string, string>();
  const nextKey = (container: string): string => {
    const key = createOrderKeyBetween(lastKeys.get(container), undefined);
    lastKeys.set(container, key);
    return key;
  };
  const groupPlaces = new Map<string, { layerId: string; key: string }>();
  const featureKeys: string[] = new Array(features.length);
  const placeGroupIn = (group: DocumentGroup, layerId: string): void => {
    if (!groupPlaces.has(group.id)) groupPlaces.set(group.id, { layerId, key: nextKey(layerId) });
  };
  const placeFeatureIn = (i: number, container: string): void => {
    if (featureKeys[i] === undefined) featureKeys[i] = nextKey(container);
  };
  // The items the orders of the layers list, from the back
  for (const layer of layers) {
    await slices.each(layer.items, (itemId) => {
      const group = groupById.get(itemId);
      if (group) {
        placeGroupIn(group, layer.id);
        return;
      }
      const i = featureAt.get(itemId);
      const feature = i === undefined ? undefined : features[i];
      if (feature?.groupId === undefined && feature?.layerId === layer.id) {
        placeFeatureIn(i as number, layer.id);
      }
    });
  }
  // In front of them, the groups no layer lists, then the features in no group no order lists
  for (const group of groups) placeGroupIn(group, group.layerId);
  await slices.each(features, (feature, i) => {
    if (feature.groupId === undefined) placeFeatureIn(i, feature.layerId);
  });
  // The features of each group in its order, then the others that name it
  for (const group of groups) {
    await slices.each(group.featureIds, (id) => {
      const i = featureAt.get(id);
      if (i !== undefined && features[i].groupId === group.id) placeFeatureIn(i, group.id);
    });
  }
  await slices.each(features, (feature, i) => {
    placeFeatureIn(i, feature.groupId ?? feature.layerId);
  });
  return { groupPlaces, featureKeys };
}
