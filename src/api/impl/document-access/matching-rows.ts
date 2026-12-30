// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The reads of many features: those of the whole document in stacking order, their names, and
 * the features that match, counted, boxed and iterated (an iterator skips the rows deleted
 * meanwhile)
 */

import { type FeatureSample, sampleOf } from '../../../shared/feature-sample.js';
import { drawnRowsOf, sampleOfDrawnRow } from '../../../store/built-in/drawn-rows.js';
import { tableReadsOf } from '../../../store/built-in/feature-tables.js';
import type {
  FeatureRowField,
  FeatureTables,
  StoreChange as RowChange,
  Store as RowStore,
} from '../../../store/built-in/types.js';
import type { FeatureMatch } from '../../../store/document-access.js';
import type { Feature } from '../../../store/types.js';
import { PROPERTY_FIELD } from '../feature-rows.js';
import type { FeatureCache } from './feature-cache.js';
import type { OrderReads } from './order-reads.js';
import type { PlaceReads } from './place-reads.js';
import type { WeakReference, WeakReferences } from './row-sets.js';

/** The state of an iterator under way: the rows deleted meanwhile, which it skips */
interface IteratorState {
  readonly gone: Set<number>;
}

/** The most rows whose features `getFeatures` makes at once */
const FEATURE_BATCH = 1024;

/** The reads of many features (see the head of the file) */
export function createMatchingRows(
  store: RowStore,
  tables: FeatureTables,
  features: FeatureCache,
  places: PlaceReads,
  order: OrderReads,
) {
  const { featureOfRow, featuresOfRows, known, placeOf, remember } = features;
  const { layerIdsInOrder, rowsOfLayer, readRowFields } = places;
  const { memberRefsOf } = order;
  /** The reads of many rows at once of the tables of a built-in Store (none for another Store) */
  const reads = tableReadsOf(tables);

  /**
   * The iterators under way, which skip the rows deleted meanwhile: held weakly, so that the
   * state of an iterator left before its end goes with it
   */
  const iterators = new Set<WeakReference<IteratorState>>();

  /** The states of the iterators under way, the ones gone left out */
  const iteratorStates = (): IteratorState[] => {
    const out: IteratorState[] = [];
    for (const held of iterators) {
      const state = held.deref();
      if (state) out.push(state);
      else iterators.delete(held);
    }
    return out;
  };

  /** The rows a change deleted leave the iterators under way */
  const rowsLeaveIterators = (change: RowChange): void => {
    if (iterators.size === 0 || !change.rows) return;
    const states = iteratorStates();
    for (const rows of change.rows.layers.values()) {
      if (rows.deleted.length === 0) continue;
      for (const state of states) {
        for (const ref of rows.deleted) state.gone.add(ref);
      }
    }
  };

  /**
   * The features of IDs, in the order of the IDs, undefined for one not there: those kept made as
   * they are, the others read from their columns, a batch of rows of one layer at a time (the
   * columns of a batch are those of every attribute its rows hold). Kept made as `getFeature`
   * keeps each
   */
  const getFeatures = (ids: readonly string[]): (Feature | undefined)[] => {
    // Every one kept is taken before one is remembered, which lets go of the oldest
    const found = new Map<string, Feature | undefined>();
    const missing: number[] = [];
    for (const id of ids) {
      if (typeof id !== 'string' || found.has(id)) continue;
      const feature = known(id);
      found.set(id, feature);
      const ref = feature ? undefined : tables.getRowRef(id);
      if (ref !== undefined) missing.push(ref);
    }
    if (missing.length > 0) {
      const parents = readRowFields(Int32Array.from(missing), ['parent']).fields.get('parent');
      const byLayer = new Map<string, number[]>();
      const layerOfParent = new Map<unknown, string>();
      missing.forEach((ref, i) => {
        const parent = parents?.[i];
        let layerId = layerOfParent.get(parent);
        if (layerId === undefined) {
          layerId = placeOf(parent).layerId;
          layerOfParent.set(parent, layerId);
        }
        const refs = byLayer.get(layerId);
        if (refs) refs.push(ref);
        else byLayer.set(layerId, [ref]);
      });
      for (const refs of byLayer.values()) {
        for (let from = 0; from < refs.length; from += FEATURE_BATCH) {
          const batch = Int32Array.from(refs.slice(from, from + FEATURE_BATCH));
          for (const feature of featuresOfRows(batch)) found.set(feature.id, feature);
        }
      }
    }
    for (const feature of found.values()) if (feature) remember(feature);
    return ids.map((id) => found.get(id));
  };

  /**
   * The features of the whole document in stacking order, made each time (those kept made as they
   * are). The features of the layers that are not on the stacking order are at the end of the one
   * with them
   */
  const listFeaturesInOrder = (withOffOrder: boolean): Feature[] => {
    const out: Feature[] = [];
    for (const layerId of layerIdsInOrder(withOffOrder)) {
      for (const feature of featuresOfRows(rowsOfLayer(layerId))) out.push(feature);
    }
    return out;
  };

  /** The names of the features of a type, read as a column (see `DocumentReads`) */
  const listFeatureNames = (type: Feature['type']): string[] => {
    const names: string[] = [];
    const nameField: FeatureRowField = `${PROPERTY_FIELD}name`;
    for (const layerId of layerIdsInOrder(true)) {
      const refs = rowsOfLayer(layerId);
      if (refs.length === 0) continue;
      const { fields } = tables.readValues(refs, ['type', nameField]);
      const types = fields.get('type');
      const values = fields.get(nameField);
      for (let i = 0; i < refs.length; i++) {
        const name = values?.[i];
        if (types?.[i] === type && typeof name === 'string') names.push(name);
      }
    }
    return names;
  };

  /**
   * The rows of the features that match, by layer in stacking order, read from their columns;
   * `ofLayer` tells the rows that are all the rows of their layer that are there, not those of a
   * group
   */
  function matchingRows(
    match: FeatureMatch | undefined,
  ): Array<{ layerId: string; refs: Int32Array; ofLayer: boolean }> {
    const out: Array<{ layerId: string; refs: Int32Array; ofLayer: boolean }> = [];
    let layerIds = layerIdsInOrder(true);
    if (match?.groupId !== undefined) {
      const group = store.getGroup(match.groupId);
      if (!group) return out;
      layerIds = layerIds.filter((id) => id === group.layerId);
    }
    if (match?.layerId !== undefined) layerIds = layerIds.filter((id) => id === match.layerId);
    const ofLayer = match?.groupId === undefined;
    for (const layerId of layerIds) {
      let refs = ofLayer ? rowsOfLayer(layerId) : memberRefsOf(match.groupId as string);
      if (refs.length === 0) continue;
      if (match) refs = filterRows(layerId, refs, match);
      if (refs.length > 0) out.push({ layerId, refs, ofLayer });
    }
    return out;
  }

  /** The rows of a layer that match the keys of a match other than the layer and the group */
  function filterRows(layerId: string, refs: Int32Array, match: FeatureMatch): Int32Array {
    const fields: FeatureRowField[] = [];
    if (match.type !== undefined) fields.push('type');
    if (match.visible !== undefined || match.shown !== undefined) fields.push('visible');
    if (match.locked !== undefined) fields.push('locked');
    if (match.shown !== undefined) fields.push('parent');
    // Nothing to compare the rows with: every row matches
    if (fields.length === 0 && match.ids === undefined) return refs;
    let values: ReadonlyMap<FeatureRowField, readonly unknown[]> | undefined;
    if (fields.length > 0) values = tables.readValues(refs, fields).fields;
    const layerShown = store.getLayer(layerId)?.visible !== false;
    const keep: number[] = [];
    for (let i = 0; i < refs.length; i++) {
      if (match.type !== undefined && values?.get('type')?.[i] !== match.type) continue;
      const visible = values?.get('visible')?.[i] !== false;
      if (match.visible !== undefined && visible !== match.visible) continue;
      if (match.locked !== undefined && (values?.get('locked')?.[i] === true) !== match.locked) {
        continue;
      }
      if (match.shown !== undefined) {
        const parent = values?.get('parent')?.[i] as string;
        const group = parent === layerId ? undefined : store.getGroup(parent);
        const shown = visible && layerShown && (group === undefined || group.visible !== false);
        if (shown !== match.shown) continue;
      }
      if (match.ids && !match.ids.has(tables.getRowId(refs[i]) ?? '')) continue;
      keep.push(refs[i]);
    }
    return keep.length === refs.length ? refs : Int32Array.from(keep);
  }

  function countMatching(match: FeatureMatch | undefined): number {
    if (!match || Object.keys(match).length === 0) {
      let total = 0;
      for (const base of store.listLayers()) total += tables.get(base.id)?.rowCount ?? 0;
      return total;
    }
    let total = 0;
    for (const { refs } of matchingRows(match)) total += refs.length;
    return total;
  }

  /**
   * The box of the features that match, read from the boxes of their rows (the box each is drawn
   * over, as the Store holds it), without the features being made; null when none of them has one
   */
  function boxOfMatching(match: FeatureMatch | undefined): [number, number, number, number] | null {
    let west = Number.POSITIVE_INFINITY;
    let south = Number.POSITIVE_INFINITY;
    let east = Number.NEGATIVE_INFINITY;
    let north = Number.NEGATIVE_INFINITY;
    for (const { layerId, refs, ofLayer } of matchingRows(match)) {
      if (reads) {
        // A batch of rows at a time; the rows of a layer are known to be there
        const box = reads.boxOfRows(refs, ofLayer ? layerId : undefined);
        if (!box) continue;
        if (box[0] < west) west = box[0];
        if (box[1] < south) south = box[1];
        if (box[2] > east) east = box[2];
        if (box[3] > north) north = box[3];
        continue;
      }
      const view = tables.get(layerId);
      if (!view) continue;
      for (let i = 0; i < refs.length; i++) {
        const box = view.getRowBBox(refs[i]);
        if (!box) continue;
        if (box[0] < west) west = box[0];
        if (box[1] < south) south = box[1];
        if (box[2] > east) east = box[2];
        if (box[3] > north) north = box[3];
      }
    }
    return west <= east ? [west, south, east, north] : null;
  }

  /**
   * The box of rows (the features of a set), read as {@link boxOfMatching} reads it: from the
   * boxes of the rows, without the features being made; null when none of them has one
   */
  function boxOfRows(refs: Int32Array): [number, number, number, number] | null {
    if (refs.length === 0) return null;
    places.writePendingPlaces();
    if (reads) return reads.boxOfRows(refs);
    const parents = places.readPlaces(refs).get('parent') ?? [];
    /** The rows of the layer of each parent, read once */
    const views = new Map<unknown, ReturnType<FeatureTables['get']>>();
    let west = Number.POSITIVE_INFINITY;
    let south = Number.POSITIVE_INFINITY;
    let east = Number.NEGATIVE_INFINITY;
    let north = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < refs.length; i++) {
      const parent = parents[i];
      if (parent === undefined || tables.getRowId(refs[i]) === undefined) continue;
      let view = views.get(parent);
      if (!views.has(parent)) {
        view = tables.get(features.placeOf(parent).layerId);
        views.set(parent, view);
      }
      const box = view?.getRowBBox(refs[i]);
      if (!box) continue;
      if (box[0] < west) west = box[0];
      if (box[1] < south) south = box[1];
      if (box[2] > east) east = box[2];
      if (box[3] > north) north = box[3];
    }
    return west <= east ? [west, south, east, north] : null;
  }

  function* iterateMatching(match: FeatureMatch | undefined): IterableIterator<Feature> {
    const batches = matchingRows(match);
    const state: IteratorState = { gone: new Set() };
    const held = new (globalThis as unknown as WeakReferences).WeakRef(state);
    // The states of the iterators left before their end go
    iteratorStates();
    iterators.add(held);
    try {
      for (const { refs } of batches) {
        for (let i = 0; i < refs.length; i++) {
          const ref = refs[i];
          if (state.gone.has(ref)) continue;
          const id = tables.getRowId(ref);
          if (id === undefined) continue;
          yield featureOfRow(ref, id);
        }
      }
    } finally {
      iterators.delete(held);
    }
  }

  /**
   * The features whose sample passes, in stacking order (see `DocumentPlaces`): the sample is read
   * from the columns of the row, and from the feature where the row cannot be read so (a Store that
   * is not a built-in one)
   */
  function listMatchingSample(matches: (sample: FeatureSample) => boolean): Feature[] {
    const reader = drawnRowsOf(tables);
    const out: Feature[] = [];
    for (const layerId of layerIdsInOrder(true)) {
      const refs = rowsOfLayer(layerId);
      for (let i = 0; i < refs.length; i++) {
        const ref = refs[i];
        const place = reader?.placeOf(ref);
        if (reader && place) {
          if (!matches(sampleOfDrawnRow(reader, place.group, place.row, layerId))) continue;
        }
        const id = tables.getRowId(ref);
        if (id === undefined) continue;
        const feature = featureOfRow(ref, id);
        if (place || matches(sampleOf(feature))) out.push(feature);
      }
    }
    return out;
  }

  return {
    getFeatures,
    rowsLeaveIterators,
    listFeaturesInOrder,
    listFeatureNames,
    countMatching,
    boxOfMatching,
    boxOfRows,
    iterateMatching,
    listMatchingSample,
  };
}

/** The reads of many features (see `createMatchingRows`) */
export type MatchingRows = ReturnType<typeof createMatchingRows>;
