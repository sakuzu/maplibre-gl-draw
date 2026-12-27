// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the resources of the draw instance share: their dependencies, the checks of the
 * arguments and the lookups of the document
 */

import type { AutoNameGenerator } from '../../shared/utils/name-generator.js';
import type { DocumentAccess, InstanceDocument } from '../../store/document-access.js';
import { isFeatureLocked, isGroupLocked } from '../../store/lock.js';
import type { BoundingBox, Feature, Group, Layer, SelectionType } from '../../store/types.js';
import { DrawError } from '../errors.js';
import type { RuntimeOptions } from '../options.js';
import type { AcceptedIds } from './accepted-ids.js';
import { BASE_STYLE_KEYS, describeStyleProblem } from './import-export/style-validation.js';

/**
 * The dependencies of the resources. A bare Store and plain functions are enough, so that a
 * test builds a resource without a map.
 *
 * @internal
 */
export interface ResourceDeps {
  /** The layer over the Store of the instance */
  store: InstanceDocument;
  /** Generates the ID of a new feature, layer or group */
  generateId: () => string;
  /** The names of new layers and groups */
  autoNameGenerator: AutoNameGenerator;
  /** The ID of the active layer, or an empty string when there is no layer */
  getActiveLayerId: () => string;
  /** Changes the active layer */
  setActiveLayerId: (id: string) => void;
  /** The `style` option as it was given: the defaults of the look of the features */
  getStyleOptions: () => RuntimeOptions['style'];
  /** The zoom of the map now, which an Image created without its size on the map is given */
  getZoom?: () => number;
  /**
   * The spatial index of the features, for a filter by extent; the extent of each feature is
   * measured when it is left out
   */
  spatialIndex?: { findInBounds(bounds: BoundingBox): string[] };
  /** The IDs given to a creation that can be used; every ID when it is left out */
  acceptedIds?: AcceptedIds;
}

// ============================================================================
// Errors
// ============================================================================

/** The error for an ID that names nothing of its kind */
export function notFound(kind: string, id: unknown): DrawError {
  return new DrawError('notFound', `There is no ${kind} with the ID ${JSON.stringify(id)}`, {
    id,
  });
}

/** The error for an input of the wrong shape or value */
export function invalidInput(message: string, details?: unknown): DrawError {
  return new DrawError('invalidInput', message, details);
}

// ============================================================================
// Checks of the arguments
// ============================================================================

/** Whether the value is a plain object (not null, not an array) */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Throws unless the value is a plain object */
export function requireRecord(value: unknown, what: string): void {
  if (!isRecord(value)) throw invalidInput(`${what} must be an object`);
}

/** Throws unless the value is an array of strings, and returns it without repeated IDs */
export function requireIds(value: unknown, what = 'The IDs'): string[] {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) {
    throw invalidInput(`${what} must be an array of strings`);
  }
  return [...new Set(value as string[])];
}

/** Throws unless the value is a non-empty string */
export function requireId(value: unknown, what = 'The ID'): string {
  if (typeof value !== 'string' || value === '') {
    throw invalidInput(`${what} must be a non-empty string`);
  }
  return value;
}

/** Throws unless the key of the object is absent or a boolean */
export function optionalBoolean(value: Record<string, unknown>, key: string): void {
  if (key in value && value[key] !== undefined && typeof value[key] !== 'boolean') {
    throw invalidInput(`${key} must be a boolean`);
  }
}

/** Throws unless the key of the object is absent or a string */
export function optionalString(value: Record<string, unknown>, key: string): void {
  if (key in value && value[key] !== undefined && typeof value[key] !== 'string') {
    throw invalidInput(`${key} must be a string`);
  }
}

/** Throws unless the keys of the object are all among the allowed ones */
export function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], what: string) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw invalidInput(`${what} cannot have the key ${key}`);
  }
}

/** Throws unless the base style of a layer or a dataset is absent or valid */
export function checkBaseStyle(value: unknown): void {
  if (value === undefined) return;
  if (!isRecord(value)) throw invalidInput('baseStyle must be an object');
  onlyKeys(value, BASE_STYLE_KEYS, 'baseStyle');
  for (const [key, style] of Object.entries(value)) {
    if (style === undefined) continue;
    const problem = describeStyleProblem(style);
    if (problem) throw invalidInput(`baseStyle.${key} is ${problem}`);
  }
}

/** Throws unless the index is absent or an integer from 0 */
export function optionalIndex(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalidInput('index must be an integer from 0');
  }
  return value;
}

/**
 * The keys of a filter that must match; a key given as `undefined` does not filter
 *
 * @returns The entries to compare
 */
export function filterEntries(
  filter: unknown,
  allowed: readonly string[],
): Array<[string, unknown]> {
  if (filter === undefined) return [];
  requireRecord(filter, 'The filter');
  onlyKeys(filter as Record<string, unknown>, allowed, 'The filter');
  return Object.entries(filter as Record<string, unknown>).filter(
    ([, value]) => value !== undefined,
  );
}

/** Whether an item matches every entry of a filter */
export function matches(item: object, entries: Array<[string, unknown]>): boolean {
  const record = item as Record<string, unknown>;
  return entries.every(([key, value]) => record[key] === value);
}

/** Whether a patch changes nothing but `locked` and `visible`, which a lock still allows */
export function onlyLockOrVisibility(patch: object): boolean {
  return Object.keys(patch).every((key) => key === 'locked' || key === 'visible');
}

// ============================================================================
// Lookups of the document
// ============================================================================

/** Whether the ID names a feature, a group or a layer */
export function isTaken(store: InstanceDocument, id: string): boolean {
  return (
    store.hasFeature(id) || store.getGroup(id) !== undefined || store.getLayer(id) !== undefined
  );
}

/** The layer that lists a group, or else the layer the group records */
export function layerOfGroup(store: DocumentAccess, group: Group): Layer | undefined {
  return store.getLayer(group.layerId);
}

/** How deep each Store is in `transact` calls with `ignoreLocks` */
const lockBypassDepth = new WeakMap<DocumentAccess, number>();

/**
 * Runs `fn` with the locks of the features, groups and layers of the Store ignored by the
 * writes of the resources; read-only is still enforced. Nested calls keep ignoring them until
 * the outermost one ends.
 */
export function withLocksIgnored<T>(store: DocumentAccess, fn: () => T): T {
  lockBypassDepth.set(store, (lockBypassDepth.get(store) ?? 0) + 1);
  try {
    return fn();
  } finally {
    const depth = (lockBypassDepth.get(store) ?? 1) - 1;
    if (depth === 0) lockBypassDepth.delete(store);
    else lockBypassDepth.set(store, depth);
  }
}

/** Whether the writes to the Store ignore the locks now (see {@link withLocksIgnored}) */
export function locksIgnored(store: DocumentAccess): boolean {
  return lockBypassDepth.has(store);
}

/**
 * Whether a lock refuses a write to the feature: it, its group or its layer is locked, and
 * the write does not ignore the locks
 */
export function featureLocked(store: DocumentAccess, feature: Feature): boolean {
  return !locksIgnored(store) && isFeatureLocked(feature, store);
}

/**
 * Whether a lock refuses a write to the group: it or its layer is locked, and the write does
 * not ignore the locks
 */
export function groupLocked(store: DocumentAccess, group: Group): boolean {
  return !locksIgnored(store) && isGroupLocked(group, () => layerOfGroup(store, group));
}

/** Whether a lock refuses a write to the layer: it is locked, and the write does not ignore it */
export function layerLocked(store: DocumentAccess, layer: Layer): boolean {
  return !locksIgnored(store) && layer.locked;
}

/**
 * Whether an item can be seen: it exists, its own visible flag and the ones of its group and
 * layer are on, and this client hides none of them
 */
export function isShown(store: InstanceDocument, type: SelectionType, id: string): boolean {
  const layerShown = (layerId: string): boolean =>
    store.getLayer(layerId)?.visible === true && !store.isHidden(layerId);
  const groupShown = (group: Group): boolean =>
    group.visible && !store.isHidden(group.id) && layerShown(group.layerId);
  if (type === 'layer') return layerShown(id);
  if (type === 'group') {
    const group = store.getGroup(id);
    return group !== undefined && groupShown(group);
  }
  // Read from the row of the feature, which is not made
  const feature = store.getFeaturePlace(id);
  if (!feature?.visible || store.isHidden(id)) return false;
  if (feature.groupId) {
    const group = store.getGroup(feature.groupId);
    if (group && !groupShown(group)) return false;
  }
  return layerShown(feature.layerId);
}

/** Looks an item of a type up, or undefined */
export function getItem(
  store: DocumentAccess,
  type: SelectionType,
  id: string,
): Feature | Group | Layer | undefined {
  if (type === 'feature') return store.getFeature(id);
  if (type === 'group') return store.getGroup(id);
  return store.getLayer(id);
}
