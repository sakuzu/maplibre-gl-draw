// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * SelectionHelper
 *
 * Helper functions for obtaining the selected features and computing the bounding box.
 */

import type { IdSet } from '../../api/model.js';
import type { DocumentAccess } from '../../store/document-access.js';
import type { Feature } from '../../store/types.js';
import type { FrameBoxes } from '../sketch/frame-boxes.js';
import { type MembersDocument, membersOf } from '../sketch/selected-members.js';
import type { BoundingBoxCoords, SelectionExtensionRegistry } from './selection-ui/index.js';
import {
  computeBoundingBox,
  computeCombinedBoundingBox,
  hasZeroArea,
} from './selection-ui/index.js';

/**
 * What the selection is read from: the layer over the Store, with its reads of the features of a
 * group and of a layer (`MembersDocument`)
 */
export type SelectionDocument = DocumentAccess & MembersDocument;

/**
 * The features the current selection covers, read without an array of their IDs: the selection
 * itself for a feature selection, the members of the groups or the layers selected otherwise
 */
export type SelectedFeatureIds = Pick<IdSet, 'count' | 'has' | 'iterate'>;

/**
 * Returns the ids of the features the current selection covers, resolving a group or layer
 * selection into its member features.
 *
 * The SSoT of the selection carries a kind (feature / group / layer). Selection display and
 * manipulation on the map happen per feature, so a group / layer selection is resolved into
 * the feature IDs of its members. This makes it "the SSoT holds a group/layer selection ->
 * the map selects those members", so the display follows the SSoT (feature stays as is).
 *
 * @param store The Store to read the selection from
 * @returns The feature ids. An empty array when nothing is selected
 */
export function getSelectedFeatureIds(store: SelectionDocument): readonly string[] {
  return [...getSelectedFeatureIdSet(store).iterate()];
}

/**
 * The features the current selection covers, as `getSelectedFeatureIds` resolves them, read
 * without an array of their IDs: the set of the selection itself for a feature selection, and the
 * members of the groups or the layers selected otherwise, read as `membersOf` reads them (in
 * stacking order, as the document is when they are iterated).
 *
 * @internal
 */
export function getSelectedFeatureIdSet(store: SelectionDocument): SelectedFeatureIds {
  const selection = store.getSelection();
  switch (selection.type) {
    case 'feature':
      return selection.ids;
    case 'group':
    case 'layer':
      return membersOf(store, selection.type, selection.ids);
    default:
      return NO_FEATURES;
  }
}

/** No feature */
const NO_FEATURES: SelectedFeatureIds = Object.freeze({
  count: () => 0,
  has: () => false,
  iterate: () => [][Symbol.iterator](),
});

/**
 * Obtain the selected features (a group / layer selection is resolved to its members)
 *
 * @internal
 */
export function getSelectedFeatures(store: SelectionDocument): Feature[] {
  const features: Feature[] = [];
  for (const id of getSelectedFeatureIdSet(store).iterate()) {
    const feature = store.getFeature(id);
    if (feature !== undefined) features.push(feature);
  }
  return features;
}

/**
 * Compute the bounding box from the selected features
 * When there are features other than Point, the bbox is computed from those alone
 *
 * Given the boxes the frames are drawn from, as the CPU reads them
 * (`CustomLayerInterface.getSelectionFrames`), the boxes of the features are those (while a
 * `transform` sketch moves them, the newest box read back from the GPU), so that a drag started on
 * a handle drawn on them starts from the box it is drawn on
 *
 * @internal
 */
export function computeSelectionBoundingBox(
  selectedFeatures: Feature[],
  extensions?: SelectionExtensionRegistry,
  frames?: Pick<FrameBoxes, 'boxOf' | 'wholeOf'>,
): BoundingBoxCoords | null {
  if (selectedFeatures.length === 0) {
    return null;
  }
  const boxOf = (f: Feature) => (frames ? frames.boxOf(f) : computeBoundingBox(f, extensions));
  const combined = (features: Feature[]) =>
    frames ? frames.wholeOf(features) : computeCombinedBoundingBox(features, extensions);

  // Exclude features with zero area (a single coordinate)
  const nonPointFeatures = selectedFeatures.filter((f) => {
    const bbox = boxOf(f);
    return bbox !== null && !hasZeroArea(bbox);
  });
  if (nonPointFeatures.length > 0) {
    return combined(nonPointFeatures);
  }
  return combined(selectedFeatures);
}
