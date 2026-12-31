// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * click / dblclick handling for SelectMode
 *
 * Single click: the priority order is plugin intercept -> vertex click -> feature selection
 *   1. While a plugin is interacting, clicks inside its container are consumed; anything else
 *      finishes it and then goes on as an ordinary click (it selects the feature under it, or
 *      clears the selection on the empty map), except that re-clicking the selected feature is
 *      not delegated to plugins.handleFeatureClick (the click that finished an interaction does
 *      not start another)
 *   2. A click on a vertex handle of a singly selected feature that supports vertex editing
 *      (LineString / Polygon / the Multi types) -> vertex selection
 *   3. Unified z traversal (hitTestTopmost) -> if it is a Store feature, the selection is
 *      updated / shift+click toggles / re-clicking an already selected feature is delegated to
 *      plugins.handleFeatureClick.
 *      If a dataset is in the foreground, Store features are not grabbed and it
 *      is treated as clearing the selection.
 *      If a feature companion is in the foreground, the click is consumed and passed to the
 *      provider (the selection is left unchanged)
 *
 * Double click: selects the feature and notifies plugins.handleFeatureDoubleClick
 */

import type { IdSet } from '../../api/model.js';
import type { MouseNormalizedEvent } from '../../dispatcher/types.js';
import type { SelectionUIConfig } from '../../shared/config/selection.js';
import { createCoordinateTransform } from '../../shared/math/index.js';
import { supportsVertexEditing } from '../../shared/utils/coordinates.js';
import { hasVertexRef, isSameVertexRef } from '../../shared/utils/vertex-ref.js';
import type { Selection } from '../../store/types.js';
import { notifyFeatureCompanionClick } from '../../view/feature-companion.js';
import { hitTestHandles } from '../../view/ui/handle-test.js';
import type { EngineModeContext } from '../handler.js';
import {
  selectedFeaturesAsDrawn,
  selectionFrameBoxes,
  vertexHandlesHidden,
} from './hit-helpers.js';

/**
 * The main logic of onClick
 */
export function handleSelectClick(
  event: MouseNormalizedEvent,
  context: EngineModeContext,
  config: SelectionUIConfig,
): void {
  const interaction = handlePluginInteractionClick(event, context);
  if (interaction === 'inside') {
    return;
  }

  const { store } = context;
  const selection = store.getSelection();
  const selectedIds = selection.type === 'feature' ? selection.ids : null;

  if (handleVertexClick(event, selectedIds, context, config)) {
    return;
  }
  store.setSelectedVertices(null);

  handleFeatureClick(event, selection, selectedIds, context, interaction === 'finished');
}

/**
 * The main logic of onDoubleClick
 *
 * A double click on a feature is consumed, so MapLibre does not zoom; a double click on the
 * empty map is left to MapLibre.
 *
 * It is consumed while a plugin is interacting too, and does nothing else then: its second click
 * may have started the interaction (a text field opened on the feature the first click selected).
 *
 * @returns Whether the double click is consumed
 */
export function handleSelectDoubleClick(
  event: MouseNormalizedEvent,
  context: EngineModeContext,
): boolean {
  // Store features are not grabbed when a dataset is in the foreground
  const top = context.hitTestTopmost(event.point);
  if (top?.kind !== 'store') return false;
  if (context.plugins?.isPluginInteracting()) return true;

  const { store } = context;

  const filtered = filteredCandidates(context, store.featureSetOf([top.feature.id]));
  if (filtered.count() > 0) {
    store.setSelection('feature', filtered);
  }
  context.plugins?.handleFeatureDoubleClick(top.feature.id, event);
  return true;
}

/**
 * What a click did to a plugin interaction
 *
 * - `none`: no plugin was interacting
 * - `inside`: the click landed in the container of the interaction and is consumed
 * - `finished`: the click landed outside and finished the interaction
 */
type PluginInteractionClick = 'none' | 'inside' | 'finished';

/**
 * Click handling during a plugin interaction
 *
 * Only `inside` consumes the click; after `finished` the caller handles it as an ordinary click.
 */
function handlePluginInteractionClick(
  event: MouseNormalizedEvent,
  context: EngineModeContext,
): PluginInteractionClick {
  const pm = context.plugins;
  if (!pm?.isPluginInteracting()) return 'none';

  const container = pm.getPluginInteractionContainer();
  if (container) {
    const target = event.originalEvent.target as HTMLElement;
    if (container.contains(target)) {
      return 'inside';
    }
  }
  pm.finishPluginInteraction();
  return 'finished';
}

/**
 * Click handling for vertex handles
 *
 * @returns true when a vertex was selected
 */
function handleVertexClick(
  event: MouseNormalizedEvent,
  selectedIds: SelectedIds | null,
  context: EngineModeContext,
  config: SelectionUIConfig,
): boolean {
  if (selectedIds?.count() !== 1) return false;

  const { store, map } = context;
  const selectedFeatures = selectedFeaturesAsDrawn(context);
  const feature = selectedFeatures[0];
  // Only types that support vertex editing (LineString / Polygon / the Multi types) are subject
  // to vertex selection
  if (!feature || !supportsVertexEditing(feature.type)) return false;

  const transform = createCoordinateTransform(map, context.anchorProjector);
  const zoom = map.getZoom();
  const handleHit = hitTestHandles(
    event.point,
    selectedFeatures,
    transform,
    config,
    zoom,
    context.selectionScope,
    undefined,
    undefined,
    vertexHandlesHidden(context, selectedFeatures),
    selectionFrameBoxes(context, selectedFeatures),
  );

  if (handleHit?.type !== 'vertex' || handleHit.vertexRef === undefined) {
    return false;
  }

  const featureId = handleHit.featureId;
  if (!featureId) return false;
  const vertexRef = handleHit.vertexRef;
  const currentVertexSelection = store.getVertexSelection();

  if (event.modifiers.shift && currentVertexSelection?.featureId === featureId) {
    // Shift+click: add / remove a vertex of the same feature
    const refs = currentVertexSelection.vertices;
    if (hasVertexRef(refs, vertexRef)) {
      const newRefs = refs.filter((r) => !isSameVertexRef(r, vertexRef));
      store.setSelectedVertices(newRefs.length === 0 ? null : { featureId, vertices: newRefs });
    } else {
      store.setSelectedVertices({ featureId, vertices: [...refs, vertexRef] });
    }
  } else {
    store.setSelectedVertices({ featureId, vertices: [vertexRef] });
  }
  return true;
}

/**
 * Feature selection handling
 *
 * @param finishedInteraction The click finished a plugin interaction: re-clicking the selected
 *   feature is not delegated to the plugins
 */
function handleFeatureClick(
  event: MouseNormalizedEvent,
  selection: Selection,
  selectedIds: SelectedIds | null,
  context: EngineModeContext,
  finishedInteraction: boolean,
): void {
  const { store } = context;
  let top = context.hitTestTopmost(event.point);

  // A feature companion is in the foreground: the provider receives the click. When it consumes
  // it, core changes the selection in no way at all (not even clearing it as an empty click
  // would); when it leaves it, the click is one on the feature that owns the companion
  if (top?.kind === 'companion') {
    if (notifyFeatureCompanionClick(context.featureCompanions, top.companion, event)) return;
    const owner = store.getFeature(top.companion.featureId);
    if (!owner) return;
    top = { kind: 'store', feature: owner };
  }

  // When there is nothing, and when a dataset is in the foreground, Store
  // features are not grabbed. A dataset's click fires only when the intercepting side
  // (dataset/interaction) is interactive.
  if (top?.kind !== 'store') {
    if (!event.modifiers.shift) {
      store.setSelection(null, []);
    }
    return;
  }
  const feature = top.feature;

  // Re-clicking an already selected feature -> delegate to the plugins (not when the click
  // finished an interaction)
  if (
    !finishedInteraction &&
    !event.modifiers.shift &&
    selectedIds?.count() === 1 &&
    selectedIds.has(feature.id)
  ) {
    if (context.plugins?.handleFeatureClick(feature.id, event)) {
      return;
    }
  }

  // Update the selection
  const candidateIds = event.modifiers.shift
    ? toggleSelection(store, selection, feature.id)
    : store.featureSetOf([feature.id]);

  const filtered = filteredCandidates(context, candidateIds);
  if (filtered.count() === 0) {
    store.setSelection(null, []);
  } else {
    store.setSelection('feature', filtered);
  }
}

/**
 * The candidates of a selection made on the map, as the plugins narrow them: a set other than the
 * one given names the IDs kept of the candidates, which are taken out of them as they are, so that
 * a set of rows the layer made keeps the rows a replacement written in parts takes out and writes
 * back
 */
export function filteredCandidates(context: EngineModeContext, candidates: IdSet): IdSet {
  const filtered = context.plugins?.filterSelectionCandidates(candidates) ?? candidates;
  if (filtered === candidates) return candidates;
  return context.store.featureSetWithout(candidates, (id) => !filtered.has(id));
}

/**
 * Toggling the selection with Shift+click: the features selected with the feature added at the
 * end, or without it when it is selected, read from the set without an array of its IDs. A set of
 * rows the layer made is changed as it is, so that it keeps its rows a replacement written in
 * parts takes out and writes back
 */
function toggleSelection(
  store: EngineModeContext['store'],
  selection: Selection,
  featureId: string,
): IdSet {
  const current = selection.type === 'feature' ? selection.ids : null;
  const selected = current?.has(featureId) === true;
  if (current && store.rowMembershipOf(current) !== null) {
    if (selected) return store.featureSetWithout(current, (id) => id === featureId);
    return store.featureSetWithRows(
      current,
      store.rowsOfFeatureSet(store.featureSetOf([featureId])),
    );
  }
  return store.featureSetOf(
    (function* () {
      if (current) {
        for (const id of current.iterate()) if (id !== featureId) yield id;
      }
      if (!selected) yield featureId;
    })(),
  );
}

/** The features selected, read without an array of their IDs */
type SelectedIds = Pick<IdSet, 'count' | 'has'>;
