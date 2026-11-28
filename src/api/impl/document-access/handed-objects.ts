// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The layers and the groups the layer over the Store hands out: those of the Store, made again
 * once the order of what they hold changed (a version per layer and per group)
 */

import type { Store as RowStore, StoreGroup } from '../../../store/built-in/types.js';
import type { FileData, Group, Layer, Metadata } from '../../../store/types.js';
import type { PublicLayer } from './writes.js';

/** The layers and the groups handed out (see the head of the file) */
export function createHandedObjects(store: RowStore) {
  const layerVersions = new Map<string, number>();

  const groupVersions = new Map<string, number>();

  const layerWrappers = new Map<string, { base: PublicLayer; version: number; layer: Layer }>();

  const groupWrappers = new Map<string, { base: StoreGroup; version: number; group: Group }>();

  const bumpLayer = (id: string): void => {
    layerVersions.set(id, (layerVersions.get(id) ?? 0) + 1);
  };

  const bumpGroup = (id: string): void => {
    groupVersions.set(id, (groupVersions.get(id) ?? 0) + 1);
  };

  /**
   * A layer of the Store as the layer hands it out, made again once the order of its items
   * changed (see `bumpLayer`)
   */
  const layerOf = (base: PublicLayer | undefined): Layer | undefined => {
    if (!base) return undefined;
    const version = layerVersions.get(base.id) ?? 0;
    const known = layerWrappers.get(base.id);
    if (known && known.base === base && known.version === version) return known.layer;
    const layer: Record<string, unknown> = {};
    for (const key of Object.keys(base)) {
      layer[key] = (base as unknown as Record<string, unknown>)[key];
    }
    Object.freeze(layer);
    layerWrappers.set(base.id, { base, version, layer: layer as unknown as Layer });
    return layer as unknown as Layer;
  };

  /**
   * A group of the Store as the layer hands it out, without the key of its place, made again
   * once the order of its features changed (see `bumpGroup`)
   */
  const groupOf = (base: StoreGroup | undefined): Group | undefined => {
    if (!base) return undefined;
    const version = groupVersions.get(base.id) ?? 0;
    const known = groupWrappers.get(base.id);
    if (known && known.base === base && known.version === version) return known.group;
    const group: Record<string, unknown> = {};
    for (const key of Object.keys(base)) {
      if (key === 'orderKey') continue;
      group[key] = (base as unknown as Record<string, unknown>)[key];
    }
    Object.freeze(group);
    groupWrappers.set(base.id, { base, version, group: group as unknown as Group });
    return group as unknown as Group;
  };

  const getLayer = (id: string): Layer | undefined => layerOf(store.getLayer(id));

  const getGroup = (id: string): Group | undefined => groupOf(store.getGroup(id));

  return {
    /** The layers of the Store, as they are handed out */
    listLayers: (): Layer[] => store.listLayers().map((base) => layerOf(base) as Layer),
    /** The stacking order of the layers, a copy */
    getLayerOrder: (): string[] => [...store.getLayerOrder()],
    /** The groups of the Store, as they are handed out */
    listGroups: (): Group[] => store.listGroups().map((base) => groupOf(base) as Group),
    getFile: (id: string): FileData | undefined => store.getFile(id),
    listFiles: (): FileData[] => store.listFiles(),
    /** The metadata of the document, a copy */
    getMetadata: (): Metadata => ({ ...store.getMetadata() }) as Metadata,
    bumpLayer,
    bumpGroup,
    layerOf,
    groupOf,
    getLayer,
    getGroup,
    /** The layer last handed out for an ID (undefined for none) */
    knownLayer: (id: string): Layer | undefined => layerWrappers.get(id)?.layer,
    /** The group last handed out for an ID (undefined for none) */
    knownGroup: (id: string): Group | undefined => groupWrappers.get(id)?.group,
    /** Forgets the layer handed out for an ID (one that is gone) */
    forgetLayer: (id: string): void => {
      layerWrappers.delete(id);
    },
    /** Forgets the group handed out for an ID (one that is gone) */
    forgetGroup: (id: string): void => {
      groupWrappers.delete(id);
    },
    /** Forgets every layer and group handed out (the whole document was replaced) */
    forgetAll: (): void => {
      layerWrappers.clear();
      groupWrappers.clear();
    },
  };
}

/** The layers and the groups handed out (see `createHandedObjects`) */
export type HandedObjects = ReturnType<typeof createHandedObjects>;
