// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The features made from the rows of the Store, and those kept made */

import { countWork, type WorkCounts } from '../../../shared/work-counts.js';
import type {
  FeatureRowField,
  FeatureTables,
  Store as RowStore,
} from '../../../store/built-in/types.js';
import { FEATURES_KEPT } from '../../../store/document-access.js';
import type { Feature } from '../../../store/types.js';
import { FEATURE_FIELDS, featuresOfValues, PROPERTY_FIELD } from '../feature-rows.js';
import type { PendingWrites } from './pending.js';

/** The number of features the layer keeps made */
const FEATURE_CACHE_LIMIT = FEATURES_KEPT;

/**
 * The features made from the rows, and up to `FEATURE_CACHE_LIMIT` of them kept made
 *
 * @param inTransaction - Whether a transaction of the layer is under way (its change not told
 *   yet): the features made beyond the limit are kept until then
 */
export function createFeatureCache(
  store: RowStore,
  tables: FeatureTables,
  counts: WorkCounts | undefined,
  pending: Pick<PendingWrites, 'hasPlaces' | 'fieldOf'>,
  inTransaction: () => boolean,
) {
  const featureCache = new Map<string, Feature>();

  /**
   * How many callers keep the features made beyond the limit (`holdFeatures`). A transaction of
   * the layer keeps them too, until its change has been told: the features a write made are then
   * read without their rows by the subscribers of its change
   */
  let cacheHolds = 0;

  /** Lets go of the features kept made beyond the limit, the oldest first */
  const trimCache = (): void => {
    if (cacheHolds > 0 || inTransaction()) return;
    while (featureCache.size > FEATURE_CACHE_LIMIT) {
      const oldest = featureCache.keys().next().value;
      if (oldest === undefined) break;
      featureCache.delete(oldest);
    }
  };

  const remember = (feature: Feature): void => {
    featureCache.delete(feature.id);
    featureCache.set(feature.id, feature);
    if (cacheHolds === 0 && !inTransaction() && featureCache.size > FEATURE_CACHE_LIMIT) {
      const oldest = featureCache.keys().next().value;
      if (oldest !== undefined) featureCache.delete(oldest);
    }
  };

  /** The layer and the group of the parent of a row */
  const placeOf = (parent: unknown): { layerId: string; groupId: string | undefined } => {
    const id = String(parent);
    if (store.getLayer(id)) return { layerId: id, groupId: undefined };
    const group = store.getGroup(id);
    if (group) return { layerId: group.layerId, groupId: id };
    return { layerId: id, groupId: undefined };
  };

  /** Makes the features of rows of one layer, the deleted rows kept included */
  const makeFeatures = (refs: Int32Array, ids: readonly string[]): Feature[] => {
    if (refs.length === 0) return [];
    const keys = store.listPropertyKeys(refs);
    const fields: FeatureRowField[] = [
      ...FEATURE_FIELDS,
      ...keys.map((key) => `${PROPERTY_FIELD}${key}` as FeatureRowField),
    ];
    let values = tables.readValues(refs, fields);
    // The parents of a write of many places under way, as written
    if (pending.hasPlaces()) {
      const parents = [...(values.fields.get('parent') ?? [])];
      for (let i = 0; i < refs.length; i++) {
        const parent = pending.fieldOf(refs[i], 'parent');
        if (parent !== undefined) parents[i] = parent;
      }
      values = { ...values, fields: new Map(values.fields).set('parent', parents) };
    }
    countWork(counts, 'objectsCreated', refs.length);
    return featuresOfValues(values, ids, placeOf);
  };

  /** The feature of a row, made from it unless it is kept made */
  const featureOfRow = (ref: number, id: string): Feature => {
    const known = featureCache.get(id);
    if (known) return known;
    const [feature] = makeFeatures(Int32Array.of(ref), [id]);
    remember(feature);
    return feature;
  };

  const getFeature = (id: string): Feature | undefined => {
    if (typeof id !== 'string') return undefined;
    const known = featureCache.get(id);
    if (known) {
      remember(known);
      return known;
    }
    const ref = tables.getRowRef(id);
    if (ref === undefined) return undefined;
    return featureOfRow(ref, id);
  };

  /** The features of rows of one layer, the ones kept made as they are */
  const featuresOfRows = (refs: Int32Array): Feature[] => {
    const out = new Array<Feature>(refs.length);
    const missing: number[] = [];
    const missingIds: string[] = [];
    for (let i = 0; i < refs.length; i++) {
      const id = tables.getRowId(refs[i]) as string;
      const known = featureCache.get(id);
      if (known) out[i] = known;
      else {
        missing.push(i);
        missingIds.push(id);
      }
    }
    if (missing.length > 0) {
      const made = makeFeatures(
        Int32Array.from(missing, (i) => refs[i]),
        missingIds,
      );
      missing.forEach((at, k) => {
        out[at] = made[k];
      });
    }
    return out;
  };

  /**
   * The features a clear of the layer took out, made just before it, while the change of its
   * transaction is read: a row written again in the same transaction holds its new values
   */
  let takenOut: Map<string, Feature> | null = null;

  /**
   * Makes and keeps the features of every row, just before a clear takes them out. A feature an
   * earlier clear of the same transaction kept keeps the values it had then.
   *
   * @returns What lets go of the features this call kept, for a clear that did not happen
   */
  const keepTakenOut = (): (() => void) => {
    const kept = takenOut ?? new Map<string, Feature>();
    const added: string[] = [];
    for (const layer of store.listLayers()) {
      const cursor = tables.scan({ layerIds: [layer.id] });
      for (let refs = cursor.next(); refs !== null; refs = cursor.next()) {
        for (const feature of featuresOfRows(refs)) {
          if (kept.has(feature.id)) continue;
          kept.set(feature.id, feature);
          added.push(feature.id);
        }
      }
    }
    takenOut = kept;
    return () => {
      for (const id of added) kept.delete(id);
      if (takenOut === kept && kept.size === 0) takenOut = null;
    };
  };

  /** Runs `fn` keeping the features made beyond the limit (see `DocumentPlaces.holdFeatures`) */
  function holdFeatures<T>(fn: () => T): T {
    cacheHolds += 1;
    try {
      return fn();
    } finally {
      cacheHolds -= 1;
      trimCache();
    }
  }

  return {
    trimCache,
    remember,
    placeOf,
    makeFeatures,
    featureOfRow,
    getFeature,
    featuresOfRows,
    holdFeatures,
    /** The feature of an ID kept made, without making it or keeping it longer */
    known: (id: string): Feature | undefined => featureCache.get(id),
    /** Whether a feature of an ID is there: kept made, or a row of the Store */
    hasFeature: (id: string): boolean =>
      typeof id === 'string' && (featureCache.has(id) || tables.getRowRef(id) !== undefined),
    /** Lets go of the feature of an ID kept made */
    forget: (id: string): void => {
      featureCache.delete(id);
    },
    /** Lets go of every feature kept made */
    forgetAll: (): void => featureCache.clear(),
    keepTakenOut,
    /** A feature a clear of the layer took out, as it was just before the clear */
    takenOutBefore: (id: string): Feature | undefined => takenOut?.get(id),
    /** Lets go of the features a clear of the layer took out, once its change is read */
    forgetTakenOut: (): void => {
      takenOut = null;
    },
  };
}

/** The features made from the rows (see `createFeatureCache`) */
export type FeatureCache = ReturnType<typeof createFeatureCache>;
