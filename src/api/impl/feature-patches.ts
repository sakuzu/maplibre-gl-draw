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
import type { DocumentAccess, InstanceDocument } from '../../store/document-access.js';
import type { Feature as StoredFeature } from '../../store/types.js';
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
const PATCH_KEYS = ['geometry', 'properties', 'style', 'visible', 'locked'] as const;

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
  if (patch.properties !== undefined && !isRecord(patch.properties)) {
    throw invalidInput('properties must be an object');
  }
  if (patch.style !== undefined) {
    const problem = describeStyleProblem(patch.style);
    if (problem) throw invalidInput(`The patch has ${problem}`);
  }
}

/**
 * Checks a patch for a feature, making nothing; throws DrawError on a wrong patch
 *
 * @internal
 */
export function checkPatch(feature: StoredFeature, patch: FeaturePatch): void {
  checkPatchFields(patch);
  if (patch.geometry !== undefined) {
    const problem = describeGeometryProblem(feature.type, patch.geometry);
    if (problem) throw invalidInput(`The patch has ${problem}`);
  }
}

/**
 * Checks a patch and builds the updates of the Store; throws DrawError on a wrong patch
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
 * its lock or its visibility. What reads the feature to write it applies the edit being written
 * in parts to it first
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
      // The edit is applied before the transaction opens, and each patch is made from (and checked
      // on) the feature the edit leaves, before anything is written
      const ids = [...featureIds];
      for (const id of ids) store.applyEditFirst?.(id);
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
