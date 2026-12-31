// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The write of a patch to any number of features (the bulk edit `features.updateAll`): what an
 * edit writes to each batch of its features
 *
 * - The patch is checked before the edit starts; the values it writes are made once per kind of
 *   row (its type and its style, as the rows hold them), not once per row, so that a hundred
 *   thousand rows of a few kinds ask for a few of them. The attributes are merged with those of
 *   each feature when it is written, as `update` merges them.
 * - A patch given as a function of how the features look is asked once per look: the kind of row
 *   with the zoom the feature was created at, read with the type and the style as a column, and the
 *   layer the feature is in. It is
 *   asked before the part that first reaches a feature of that look, outside the transaction of the
 *   part, and what it returns is checked as a patch given whole is, its geometry against the axes
 *   of each feature it is written to. `null` leaves the features of the look as they are. A
 *   function that throws, or returns what is not a patch, stops the work: it writes nothing more,
 *   and the edit stops with that error (`BulkWorkHooks.outcome`).
 * - A feature for which the patch changes nothing is not written, nor counted.
 * - The values are written through the layer, feature by feature (`updateFeature`): the locks,
 *   the values before and the writes of the instance are those of every write.
 */

import type { Geometry } from 'geojson';
import type { FeatureStyleSample } from '../api/model.js';
import { drawPropertyKey } from '../shared/properties.js';
import {
  coordinatesFitAxes,
  geometryWithNaN,
  isSameAxes,
  kindOfAxes,
} from '../shared/utils/position-axes.js';
import { layerCreatedZoom, takesLayerZoom } from '../shared/utils/property.js';
import type { FeatureRowField } from '../store/built-in/types.js';
import type { FeatureValuesRead, InstanceDocument } from '../store/document-access.js';
import type { Feature, FeatureStyle, PositionAxes } from '../store/types.js';
import type { BulkBatchWork } from './bulk-work.js';

/**
 * A patch checked, as the bulk edit writes it to every feature: the keys of `properties` and
 * `style` merged key by key (one given `undefined` taken off)
 *
 * @internal
 */
export interface SamePatch {
  readonly geometry?: Geometry;
  /** The axes given with the geometry (`null` for none); left out, the features keep theirs */
  readonly axes?: PositionAxes | null;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly style?: Readonly<Record<string, unknown>>;
  readonly visible?: boolean;
  readonly locked?: boolean;
}

/**
 * A patch given as a function of how the features look, as the edit asks it: once per look
 *
 * @internal
 */
export interface PatchOfLook {
  /** What the caller gave for the features of a look (called while the layer is not written) */
  ask(sample: FeatureStyleSample): unknown;
  /**
   * The patch it returned (not null), checked as a patch given whole is, the geometry aside
   *
   * @throws `DrawError` with the code `invalidInput` for a patch of the wrong shape
   */
  check(patch: unknown): SamePatch;
  /**
   * Checks the geometry of a patch for features of a type and axes
   *
   * @throws `DrawError` with the code `invalidInput` when it does not fit them
   */
  checkGeometry(type: string, axes: PositionAxes | undefined, patch: SamePatch): void;
}

/** The fields of a row the kinds of rows are read from */
const KIND_FIELDS: readonly FeatureRowField[] = ['type', 'style', 'visible', 'locked'];

/** The field of the zoom a feature was created at, read with the kinds for a patch of a look */
const CREATED_ZOOM_FIELD: FeatureRowField = `properties:${drawPropertyKey('createdZoom')}`;

/** The fields read for a patch of a look: the kinds and the zoom of creation */
const LOOK_FIELDS: readonly FeatureRowField[] = [...KIND_FIELDS, CREATED_ZOOM_FIELD];

/** The style of a row that holds none, as the function of a look reads it */
const NO_STYLE: Readonly<FeatureStyle> = Object.freeze({});

/** What a kind of row is written: the values of the patch made for it, once */
interface KindWrite {
  /** The patch of the kind, null when the features of the kind are left as they are */
  readonly patch: SamePatch | null;
  /** The values written, the attributes left out (merged per feature) */
  readonly updates: Partial<Feature>;
  /** Whether the style of the kind changes */
  readonly styleChanges: boolean;
  /**
   * Whether it is written to a locked feature too: its patch changes nothing but `locked` and
   * `visible` (read for a work that decides the locks)
   */
  readonly writesLocked: boolean;
  /**
   * The kinds of the axes of the features its geometry was checked for (`kindOfAxes`; a patch of
   * a look with a geometry)
   */
  readonly checkedFor?: Set<number>;
}

/**
 * The keys of `base` with the keys of `patch` set, and removed where they are undefined (a key
 * such as `__proto__` is an own key of the result)
 *
 * @internal
 */
export function mergedKeys(
  base: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const set = (key: string, value: unknown): void => {
    Object.defineProperty(result, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  };
  for (const [key, value] of Object.entries(base)) set(key, value);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete result[key];
    else set(key, value);
  }
  return result;
}

/** Whether two values read from rows or given in a patch are the same (as JSON values) */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((value, i) => sameValue(value, other[i]));
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  const bRecord = b as Record<string, unknown>;
  const own = new Set(bKeys);
  return aKeys.every(
    (key) => own.has(key) && sameValue((a as Record<string, unknown>)[key], bRecord[key]),
  );
}

/** The coordinates of the geometry of a patch (undefined for none) */
function coordinatesOfPatch({ geometry }: SamePatch): unknown {
  return (geometry as { coordinates?: unknown } | undefined)?.coordinates;
}

/** Whether a patch changes nothing but `locked` and `visible`, which a lock still allows */
function onlyLockOrVisibility(patch: SamePatch): boolean {
  return (
    patch.geometry === undefined && patch.properties === undefined && patch.style === undefined
  );
}

/**
 * Makes the work of a write of a patch: the same patch, or the patch of each look
 *
 * - The function of the looks is asked before each part, outside its transaction (`beforePart`),
 *   for the looks of the features the part may write that it was not asked for yet. A feature of
 *   a look it was not asked for when the part writes it (its type, its style, its zoom of creation
 *   or its layer changed since) ends the part before it, and is asked for before the next part. An
 *   error the function meets stops the work where the part reaches the first feature of that
 *   look: the features before it are written.
 * - For a patch of a look, it decides the locks (`BulkStartOptions.decidesLocks`): a locked
 *   feature is written when the patch of its look changes nothing but `locked` and `visible`, as
 *   `update` writes such a patch to it, and is left as it is for its lock otherwise (`null`
 *   included).
 *
 * @param layer - The layer over the Store, through which the rows are read and the features
 *   written
 * @param given - The patch, checked (its geometry against the target before the edit starts), or
 *   the function of the looks
 * @param patchMade - Called each time the values of a kind of row are made (what the tests
 *   count)
 * @internal
 */
export function createUpdateAllWork(
  layer: Pick<
    InstanceDocument,
    'readFeatureValues' | 'getFeature' | 'getFeatureProperty' | 'getLayer' | 'updateFeature'
  >,
  given: SamePatch | PatchOfLook,
  patchMade: () => void = () => {},
): BulkBatchWork {
  const ofLook = 'ask' in given ? (given as PatchOfLook) : null;
  /** Whether the geometry of the same patch fits the axes of each kind (looked at once a kind) */
  const fitting: Array<boolean | undefined> = [];
  const patchFits = (axes: PositionAxes | undefined): boolean => {
    const kind = kindOfAxes(axes);
    fitting[kind] ??= coordinatesFitAxes(coordinatesOfPatch(given as SamePatch), axes);
    return fitting[kind] as boolean;
  };
  /** The error the function of the looks met, after which nothing more is written */
  let failure: { readonly error: unknown } | undefined;
  /**
   * The error the function met for a look before a part, the function asked no more: it becomes
   * the failure when the part reaches the first feature of a look not asked for, so that the
   * features before it are written
   */
  let pending: { readonly error: unknown } | undefined;

  /** The values of a kind of row with its patch */
  const kindWriteOf = (patch: SamePatch | null, style: unknown): KindWrite => {
    const updates: { -readonly [K in keyof Feature]?: Feature[K] } = {};
    let styleChanges = false;
    if (patch !== null) {
      if (patch.geometry !== undefined) {
        updates.geometry = geometryWithNaN(patch.geometry);
        if (patch.axes !== undefined) updates.axes = patch.axes ?? undefined;
      }
      if (patch.style !== undefined) {
        const base = (style ?? {}) as Record<string, unknown>;
        const next = mergedKeys(base, patch.style);
        styleChanges = !sameValue(base, next);
        updates.style = next as FeatureStyle;
      }
      if (patch.visible !== undefined) updates.visible = patch.visible;
      if (patch.locked !== undefined) updates.locked = patch.locked;
    }
    patchMade();
    return {
      patch,
      updates,
      styleChanges,
      writesLocked: patch !== null && onlyLockOrVisibility(patch),
      ...(ofLook && patch?.geometry !== undefined && { checkedFor: new Set<number>() }),
    };
  };

  /**
   * The values of each kind of row: by its style as the rows hold it, its type, and for a patch
   * of a look the zoom it was created at and its layer (undefined for none, as for the same patch)
   */
  const kinds = new Map<
    unknown,
    Map<string, Map<number | undefined, Map<string | undefined, KindWrite>>>
  >();

  /**
   * The zoom a kind of row is told by: the one its width is measured at, its own or that of its
   * layer (none for the same patch; see `resolveCreatedZoom`)
   */
  const zoomOf = (
    createdZoom: unknown,
    type: string,
    layerId: string | undefined,
  ): number | undefined => {
    if (!ofLook) return undefined;
    if (typeof createdZoom === 'number') return createdZoom;
    if (layerId === undefined || !takesLayerZoom(type)) return undefined;
    return layerCreatedZoom(layer.getLayer(layerId));
  };

  /** The layer a kind of row is told by (none for the same patch) */
  const layerOf = (read: FeatureValuesRead): string | undefined =>
    ofLook ? read.layerId : undefined;

  /** The kind of a type, a style, a zoom of creation and a layer, when it was made */
  const madeKind = (
    type: string,
    style: unknown,
    zoom: number | undefined,
    layerId: string | undefined,
  ) => kinds.get(style)?.get(type)?.get(zoom)?.get(layerId);

  /** Makes the kind of a type, a style, a zoom and a layer: the function asked for a look */
  const makeKind = (
    type: string,
    style: unknown,
    zoom: number | undefined,
    layerId: string | undefined,
  ): KindWrite => {
    let patch: SamePatch | null = given as SamePatch;
    if (ofLook) {
      const sample: FeatureStyleSample = {
        type,
        style: (style ?? NO_STYLE) as Readonly<FeatureStyle>,
        ...(zoom !== undefined && { createdZoom: zoom }),
        ...(layerId !== undefined && { layerId }),
      };
      const asked = ofLook.ask(sample);
      patch = asked === null ? null : ofLook.check(asked);
    }
    const kind = kindWriteOf(patch, style);
    let byType = kinds.get(style);
    if (!byType) {
      byType = new Map();
      kinds.set(style, byType);
    }
    let byZoom = byType.get(type);
    if (!byZoom) {
      byZoom = new Map();
      byType.set(type, byZoom);
    }
    let byLayer = byZoom.get(zoom);
    if (!byLayer) {
      byLayer = new Map();
      byZoom.set(zoom, byLayer);
    }
    byLayer.set(layerId, kind);
    return kind;
  };

  /**
   * Whether the geometry of a patch of a look was checked for the axes of a feature: nothing is
   * left to check without a geometry, and a geometry given with its axes is checked once
   */
  const isChecked = (kind: KindWrite, id: string): boolean => {
    const { patch, checkedFor } = kind;
    if (!checkedFor || patch?.geometry === undefined) return true;
    if (patch.axes !== undefined) return checkedFor.size > 0;
    return checkedFor.has(kindOfAxes(layer.getFeature(id)?.axes));
  };

  /**
   * Asks the function for the look of a row when it was not asked for it yet, and checks the
   * geometry of its patch for the axes of the row; false once the function met an error (held
   * until a part reaches the row)
   */
  const askLook = (
    look: PatchOfLook,
    type: string,
    style: unknown,
    createdZoom: unknown,
    layerId: string | undefined,
    id: string,
  ): boolean => {
    try {
      const zoom = zoomOf(createdZoom, type, layerId);
      const kind = madeKind(type, style, zoom, layerId) ?? makeKind(type, style, zoom, layerId);
      if (kind.patch !== null && !isChecked(kind, id)) {
        const axes = layer.getFeature(id)?.axes;
        look.checkGeometry(type, axes, kind.patch);
        kind.checkedFor?.add(kindOfAxes(axes));
      }
      return true;
    } catch (error) {
      pending = { error };
      return false;
    }
  };

  /**
   * The kind of a row as it is written: made when first met for the same patch; for a patch of a
   * look, only once its look was asked for and its geometry checked for the axes of the row
   * (undefined before)
   */
  const kindToWrite = (
    type: string,
    style: unknown,
    createdZoom: unknown,
    layerId: string | undefined,
    id: string,
  ): KindWrite | undefined => {
    const zoom = zoomOf(createdZoom, type, layerId);
    const kind = madeKind(type, style, zoom, layerId);
    if (!ofLook) return kind ?? makeKind(type, style, zoom, layerId);
    return kind && isChecked(kind, id) ? kind : undefined;
  };

  /** Whether the patch changes the attributes of a feature */
  const propertiesChange = (properties: SamePatch['properties'], id: string): boolean => {
    if (!properties) return false;
    for (const [key, value] of Object.entries(properties)) {
      if (!sameValue(layer.getFeatureProperty(id, key), value)) return true;
    }
    return false;
  };

  /**
   * Asks the function for the looks of the features a part may write, in their order, until it
   * meets an error
   */
  const beforePart = (look: PatchOfLook, ids: readonly string[]): void => {
    let start = 0;
    while (start < ids.length && !pending) {
      const read = layer.readFeatureValues(ids, LOOK_FIELDS, start);
      const { fields } = read.values;
      const types = fields.get('type') ?? [];
      const styles = fields.get('style') ?? [];
      const zooms = fields.get(CREATED_ZOOM_FIELD);
      const layerId = layerOf(read);
      for (let k = 0; k < read.indices.length; k++) {
        const id = ids[read.indices[k]];
        if (!askLook(look, String(types[k]), styles[k], zooms?.[k], layerId, id)) return;
      }
      // An ID that is no feature any more ends a run without being read: it is passed over
      start = read.end > start ? read.end : start + 1;
    }
  };

  return {
    writeFeatures(ids, changed, locked) {
      let start = 0;
      while (start < ids.length) {
        const read = layer.readFeatureValues(ids, ofLook ? LOOK_FIELDS : KIND_FIELDS, start);
        const { fields } = read.values;
        const types = fields.get('type') ?? [];
        const styles = fields.get('style') ?? [];
        const visibles = fields.get('visible') ?? [];
        const lockeds = fields.get('locked') ?? [];
        const zooms = fields.get(CREATED_ZOOM_FIELD);
        const layerId = layerOf(read);
        for (let k = 0; k < read.indices.length; k++) {
          const at = read.indices[k];
          const id = ids[at];
          const kind = kindToWrite(String(types[k]), styles[k], zooms?.[k], layerId, id);
          // A feature of a look the function was not asked for ends the part before it: the work
          // stops there when the function met an error
          if (!kind) {
            failure = pending;
            changed[at] = 3;
            return;
          }
          if (locked?.[at] === 1 && !kind.writesLocked) {
            changed[at] = 2;
            continue;
          }
          const { patch } = kind;
          if (patch === null) continue;
          let changes = kind.styleChanges;
          if (!changes && patch.visible !== undefined) {
            changes = (visibles[k] !== false) !== patch.visible;
          }
          if (!changes && patch.locked !== undefined) {
            changes = (lockeds[k] === true) !== patch.locked;
          }
          if (!changes && propertiesChange(patch.properties, id)) changes = true;
          let feature: Feature | undefined;
          if (!changes && patch.geometry !== undefined) {
            feature = layer.getFeature(id);
            changes =
              feature !== undefined &&
              (!sameValue(feature.geometry, kind.updates.geometry) ||
                (patch.axes !== undefined && !isSameAxes(feature.axes, patch.axes ?? undefined)));
          }
          if (!changes) continue;
          if (patch.geometry !== undefined && patch.axes === undefined && !ofLook) {
            // Its axes changed since the edit started, and the geometry does not fit them: the
            // feature is left as it is
            feature ??= layer.getFeature(id);
            if (!patchFits(feature?.axes)) continue;
          }
          let updates = kind.updates;
          if (patch.properties) {
            feature ??= layer.getFeature(id);
            if (!feature) continue;
            updates = { ...updates, properties: mergedKeys(feature.properties, patch.properties) };
          }
          if (layer.updateFeature(id, updates)) changed[at] = 1;
        }
        // An ID that is no feature any more ends a run without being read: it is passed over
        start = read.end > start ? read.end : start + 1;
      }
    },
    ...(ofLook && { beforePart: (ids: readonly string[]) => beforePart(ofLook, ids) }),
    outcome: () => failure,
  };
}
