// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a patch of `features.update` makes of a feature: the keys it gives, with `properties` and
 * `style` merged key by key and a key given as `undefined` removed. `features.update` writes these
 * values (once it has checked the patch), and a sketch that draws a feature with a patch put over
 * it draws them: the one place the merge is made
 *
 * @internal
 */

import type { FeaturePatch } from '../../api/model.js';
import type { Feature, FeatureStyle } from '../types/model.js';
import { geometryWithNaN, heldAxes } from './position-axes.js';

/** Sets a key as an own data property (`__proto__` is an ordinary key, as JSON.parse has it) */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * The keys of `base` with the keys of `patch` set, and removed where they are undefined
 *
 * @internal
 */
export function mergedRecord(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base)) setOwn(result, key, value);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete result[key];
    else setOwn(result, key, value);
  }
  return result;
}

/**
 * The values a patch writes to a feature: the geometry given, the properties and the style merged
 * with those of the feature, the visibility and the lock given (the patch is not checked here).
 * The axes are there when the patch gives them, undefined for `null`: a geometry given alone leaves
 * the feature those it has
 *
 * @internal
 */
export function patchUpdates(feature: Feature, patch: FeaturePatch): Partial<Feature> {
  const updates: { -readonly [K in keyof Feature]?: Feature[K] } = {};
  if (patch.geometry !== undefined) {
    updates.geometry = geometryWithNaN(patch.geometry);
    if (patch.axes !== undefined) updates.axes = heldAxes(patch.axes);
  }
  if (patch.properties !== undefined) {
    updates.properties = mergedRecord(
      feature.properties,
      patch.properties as Record<string, unknown>,
    );
  }
  if (patch.style !== undefined) {
    updates.style = mergedRecord(
      feature.style as Record<string, unknown>,
      patch.style as Record<string, unknown>,
    ) as FeatureStyle;
  }
  if (patch.visible !== undefined) updates.visible = patch.visible;
  if (patch.locked !== undefined) updates.locked = patch.locked;
  return updates;
}
