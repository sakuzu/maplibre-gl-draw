// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * New IDs for what a document of the library brings, the references to them rewritten: the step
 * that a parse (every ID) and a load (the IDs `acceptsId` does not take) share
 */

import { readDrawProperty, setDrawProperty } from '../../../shared/properties.js';
import type { DocumentFeature, FileData } from '../../../store/types.js';
import type { DocumentGroup, DocumentLayer } from '../../model.js';
import { atOnce, type CheckSlices } from './check-slices.js';

/** The kinds of the IDs of a document of the library */
export type NativeIdKind = 'feature' | 'group' | 'layer' | 'file';

/** The parts of a document of the library that name one another by their IDs */
export interface NativeParts {
  readonly layers: readonly DocumentLayer[];
  /** The stacking order, from the back, the entries that are not layers included */
  readonly layerOrder: readonly string[];
  readonly groups: readonly DocumentGroup[];
  readonly features: readonly DocumentFeature[];
  readonly files: readonly FileData[];
}

/** The new ID of each ID given one, by its kind */
export interface NativeRenames {
  readonly features: ReadonlyMap<string, string>;
  readonly groups: ReadonlyMap<string, string>;
  readonly layers: ReadonlyMap<string, string>;
  readonly files: ReadonlyMap<string, string>;
}

/** What makes the new IDs of a renaming */
export interface NewIds {
  /** Readies the making, once, before the first new ID is made (only when one is) */
  prepare?(): Promise<void>;
  /** Makes a new ID */
  make(): string;
}

/**
 * Gives new IDs to the features, groups, layers and files of a document of the library that
 * `renames` names, and rewrites every reference to them that the library knows: the layer and
 * the group of a feature, the layer of a group, the items of a layer, the features of a group,
 * the stacking order and the file of an Image (`maplibre-gl-draw:imageFileId`). An entry of the
 * stacking order that is not a layer, a reference to an ID that is not renamed and the values of
 * the properties are left as they are. Nothing given is changed: what is renamed is copied.
 *
 * @param renames - Whether an ID gets a new one, asked once for each layer, group, feature and
 *   file, in that order, before any new ID is made
 * @param newIds - Makes the new IDs, in the same order
 * @param slices - The slices the work on the features and the items is cut into (none when left
 *   out)
 * @internal
 */
export async function renameNativeIds(
  parts: NativeParts,
  renames: (kind: NativeIdKind, id: string) => boolean,
  newIds: NewIds,
  slices: CheckSlices = atOnce(),
): Promise<{ parts: NativeParts; renamed: NativeRenames }> {
  const layerIds = new Map<string, string>();
  const groupIds = new Map<string, string>();
  const featureIds = new Map<string, string>();
  const fileIds = new Map<string, string>();
  const ask = (kind: NativeIdKind, ids: Map<string, string>) => (item: { id: string }) => {
    if (!ids.has(item.id) && renames(kind, item.id)) ids.set(item.id, '');
  };
  await slices.each(parts.layers, ask('layer', layerIds));
  await slices.each(parts.groups, ask('group', groupIds));
  await slices.each(parts.features, ask('feature', featureIds));
  await slices.each(parts.files, ask('file', fileIds));
  const renamed = { features: featureIds, groups: groupIds, layers: layerIds, files: fileIds };
  if (layerIds.size + groupIds.size + featureIds.size + fileIds.size === 0) {
    return { parts, renamed };
  }
  await newIds.prepare?.();
  for (const ids of [layerIds, groupIds, featureIds, fileIds]) {
    await slices.each([...ids.keys()], (id) => {
      ids.set(id, newIds.make());
    });
  }

  const layerOf = (id: string): string => layerIds.get(id) ?? id;
  const groupOf = (id: string): string => groupIds.get(id) ?? id;
  const featureOf = (id: string): string => featureIds.get(id) ?? id;
  const itemOf = (id: string): string => featureIds.get(id) ?? groupIds.get(id) ?? id;

  const layers: DocumentLayer[] = [];
  for (const layer of parts.layers) {
    const items: string[] = [];
    await slices.each(layer.items, (id) => {
      items.push(itemOf(id));
    });
    layers.push({ ...layer, id: layerOf(layer.id), items });
  }
  const groups = parts.groups.map((group) => ({
    ...group,
    id: groupOf(group.id),
    layerId: layerOf(group.layerId),
    featureIds: group.featureIds.map(featureOf),
  }));
  const features: DocumentFeature[] = [];
  await slices.each(parts.features, (feature) => {
    const fileId = readDrawProperty(feature.properties, 'imageFileId');
    const newFileId = fileId === undefined ? undefined : fileIds.get(fileId);
    const id = featureOf(feature.id);
    const layerId = layerOf(feature.layerId);
    const groupId = feature.groupId === undefined ? undefined : groupOf(feature.groupId);
    if (
      id === feature.id &&
      layerId === feature.layerId &&
      groupId === feature.groupId &&
      newFileId === undefined
    ) {
      features.push(feature);
      return;
    }
    let { properties } = feature;
    if (newFileId !== undefined) {
      properties = { ...properties };
      setDrawProperty(properties, 'imageFileId', newFileId);
    }
    features.push({ ...feature, id, layerId, groupId, properties });
  });
  const files = parts.files.map((file) =>
    fileIds.has(file.id) ? { ...file, id: fileIds.get(file.id) as string } : file,
  );
  return {
    parts: { layers, layerOrder: parts.layerOrder.map(layerOf), groups, features, files },
    renamed,
  };
}
