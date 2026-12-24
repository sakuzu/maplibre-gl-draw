// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The patches of features as `features.update` checks and writes them: the check of a patch
 * alone (nothing made), the updates of the Store it gives, the write of one, and the write of
 * patches as the operation of a number given, which the drags of vertices and of handles write
 * with when they are let go of
 */

import type { FeaturePatches } from '../../modes/handler.js';
import { patchUpdates } from '../../shared/utils/feature-patch.js';
import { axesProblem, UNKNOWN_AXIS } from '../../shared/utils/position-axes.js';
import type { DocumentAccess, InstanceDocument } from '../../store/document-access.js';
import type { PositionAxes, Feature as StoredFeature } from '../../store/types.js';
import type { FeaturePatch } from '../model.js';
import { describeGeometryProblem } from './import-export/geometry-validation.js';
import { describeStyleProblem } from './import-export/style-validation.js';
import {
  featureLocked,
  invalidInput,
  isRecord,
  onlyKeys,
  onlyLockOrVisibility,
  optionalBoolean,
  requireRecord,
} from './shared.js';

/** The keys a patch of a feature may give */
const PATCH_KEYS = ['geometry', 'axes', 'properties', 'style', 'visible', 'locked'] as const;

/**
 * Checks the axes an input or a patch gives with a geometry (`null` and none are none); throws
 * DrawError on wrong ones
 *
 * @internal
 */
export function checkAxes(axes: unknown): void {
  if (axes === undefined || axes === null) return;
  const problem = axesProblem(axes);
  if (problem) throw invalidInput(`axes is wrong: ${problem}`);
}

/**
 * Checks the fields of a patch that do not depend on the feature it is written to (the geometry
 * aside); throws DrawError on a wrong patch
 *
 * @internal
 */
export function checkPatchFields(patch: FeaturePatch): void {
  requireRecord(patch, 'The patch');
  const record = patch as unknown as Record<string, unknown>;
  onlyKeys(record, PATCH_KEYS, 'The patch');
  optionalBoolean(record, 'visible');
  optionalBoolean(record, 'locked');
  if (patch.axes !== undefined) {
    // The axes say what the values of the positions are: they are written with them alone
    if (patch.geometry === undefined) throw invalidInput('axes are given with a geometry alone');
    checkAxes(patch.axes);
  }
  if (patch.properties !== undefined && !isRecord(patch.properties)) {
    throw invalidInput('properties must be an object');
  }
  if (patch.style !== undefined) {
    const problem = describeStyleProblem(patch.style);
    if (problem) throw invalidInput(`The patch has ${problem}`);
  }
}

/**
 * Checks the geometry of a patch for features of a type and axes; throws DrawError when it does
 * not fit them. Its positions have the values the axes it gives say, or those of the feature
 *
 * @internal
 */
export function checkPatchGeometry(
  type: string,
  axes: PositionAxes | undefined,
  patch: Pick<FeaturePatch, 'geometry' | 'axes'>,
): void {
  if (patch.geometry === undefined) return;
  const own = patch.axes === undefined ? axes : (patch.axes ?? undefined);
  const problem = describeGeometryProblem(type, patch.geometry, own);
  if (problem) throw invalidInput(`The patch has ${problem}`);
}

/**
 * Checks a patch for a feature, making nothing; throws DrawError on a wrong patch
 *
 * @internal
 */
export function checkPatch(feature: StoredFeature, patch: FeaturePatch): void {
  checkPatchFields(patch);
  checkPatchGeometry(feature.type, feature.axes, patch);
}

/** The axes the positions of a patch without axes may have, of 2, 3 and 4 values */
const ANY_AXES: readonly (PositionAxes | undefined)[] = Object.freeze([
  undefined,
  Object.freeze({ z: UNKNOWN_AXIS }),
  Object.freeze({ z: UNKNOWN_AXIS, m: UNKNOWN_AXIS }),
]);

/**
 * Checks a patch for a feature that is not there, making nothing; throws DrawError on a wrong
 * patch. Its geometry is checked as a geometry of its own kind: its shape and its values, without
 * the type of a feature, and with positions of 2, 3 or 4 values when the patch gives no axes
 *
 * @internal
 */
export function checkPatchOfNoFeature(patch: FeaturePatch): void {
  checkPatchFields(patch);
  if (patch.geometry === undefined) return;
  const geometry = patch.geometry as unknown;
  const kind =
    typeof geometry === 'object' && geometry !== null
      ? (geometry as { type?: unknown }).type
      : undefined;
  const type = typeof kind === 'string' ? kind : '';
  let problem: string | null = null;
  for (const axes of patch.axes === undefined ? ANY_AXES : [patch.axes ?? undefined]) {
    problem = describeGeometryProblem(type, geometry, axes);
    if (!problem) return;
  }
  throw invalidInput(`The patch has ${problem}`);
}

/**
 * Checks a patch (`checkPatch`) and builds the updates of the Store; throws DrawError on a wrong
 * patch
 *
 * @internal
 */
export function preparePatch(feature: StoredFeature, patch: FeaturePatch): Partial<StoredFeature> {
  checkPatch(feature, patch);
  return patchUpdates(feature, patch);
}

/**
 * Writes a patch to a feature as `features.update` writes it: checked (DrawError on a wrong
 * patch), and not written in read-only, nor to a locked feature unless the patch only changes
 * its lock or its visibility. What reads the feature to write it applies the edits under way to it
 * first
 *
 * @returns The feature written, or null when nothing was written
 * @internal
 */
export function writePatch(
  store: DocumentAccess,
  feature: StoredFeature,
  patch: FeaturePatch,
): StoredFeature | null {
  const updates = preparePatch(feature, patch);
  if (store.isReadOnly()) return null;
  if (featureLocked(store, feature) && !onlyLockOrVisibility(patch)) return null;
  if (!store.updateFeature(feature.id, updates)) return null;
  return store.getFeature(feature.id) ?? null;
}

/**
 * What writes patches to features as `features.update` writes them (`writePatch`), as the
 * operation of a number given: what the drags of vertices and of handles write with when they are
 * let go of
 *
 * @internal
 */
export function createFeaturePatches(store: InstanceDocument): FeaturePatches {
  return {
    check: checkPatch,
    write(featureIds, patchOf, { operationId }) {
      // The edits are applied before the transaction opens, and each patch is made from (and checked
      // on) the feature they leave, before anything is written
      const ids = [...featureIds];
      store.applyEditsFirst?.(ids);
      const writes: { feature: StoredFeature; patch: FeaturePatch }[] = [];
      for (const id of ids) {
        const feature = store.getFeature(id);
        const patch = feature ? patchOf(feature) : null;
        if (!feature || !patch) continue;
        checkPatch(feature, patch);
        writes.push({ feature, patch });
      }
      if (writes.length === 0) return 0;
      return store.transact(
        () => {
          let written = 0;
          for (const { feature, patch } of writes) {
            if (writePatch(store, feature, patch)) written += 1;
          }
          return written;
        },
        undefined,
        { operationId },
      );
    },
  };
}
