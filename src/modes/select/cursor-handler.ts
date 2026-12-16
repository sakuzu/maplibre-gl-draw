// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * cursor control for SelectMode (onMouseMove)
 *
 * 1. There is a selected feature and a handle was hit -> the cursor that matches the handle kind
 *    (move / resize / vertex, etc.), where a drag of the selection starts (`selectionDragOf`, as
 *    for startDrag): not over a locked feature selected, nor for a selection whose features are
 *    all locked
 * 1.5. A selection-independent auxiliary handle (provided by an extension implementation) was
 *    hit -> that handle's cursor
 * 2. Otherwise, a Store feature or an interactive dataset is in the very
 *    foreground -> 'pointer'
 * 3. Otherwise (a dataset that merely occludes / nothing) -> 'default'
 */

import type { MouseNormalizedEvent } from '../../dispatcher/types.js';
import type { SelectionUIConfig } from '../../shared/config/selection.js';
import { createCoordinateTransform } from '../../shared/math/index.js';
import {
  getCursorForHandle,
  type HandleHitResult,
  hitTestGlobalAuxiliaryHandles,
  hitTestHandles,
  hitTestManyHandles,
} from '../../view/ui/handle-test.js';
import { computeSelectionBoundingBox, getSelectedFeatureIdSet } from '../../view/ui/helper.js';
import { type SelectedForDrag, selectionDragOf } from '../../view/ui/selection-drag.js';
import type { EngineModeContext } from '../handler.js';
import {
  getAdditionalResizeHandlesCallback,
  getAuxiliaryHandlesCallback,
  getGlobalAuxiliaryHandlesCallback,
  pressedFeatureOf,
  selectedFeaturesAsDrawn,
  selectionFrameBoxes,
  vertexHandlesHidden,
} from './hit-helpers.js';

export function updateCursorForSelection(
  event: MouseNormalizedEvent,
  context: EngineModeContext,
  config: SelectionUIConfig,
): void {
  const { store, map } = context;
  // Group / layer selections are also resolved to their members (so the operation cursor is
  // shown over a group). A feature selection is read as its set, without an array of its IDs
  const selectedIds = getSelectedFeatureIdSet(store);
  const canvas = map.getCanvas();
  const transform = createCoordinateTransform(map, context.anchorProjector);

  // Handle hit test on the selected features
  // No operation cursor (move / resize, etc.) is shown where a drag of the selection does not
  // start: `selectionDragOf` decides it, as it does for startDrag (read-only, the interaction
  // lock, every feature selected locked, the inside of the frame over a locked feature selected),
  // so the cursor never suggests a drag that does not happen. It falls through to the feature hit
  // test below (pointer), matching the operation that is actually possible: "it can be selected
  // by clicking".
  // When many features are selected, both are decided from the reading their frame is drawn with.
  const many = context.getManySelection?.() ?? null;
  /** Whether the drag of a handle starts (pressed on the features inside the frame for a move) */
  const starts = (hit: HandleHitResult, selected: SelectedForDrag): boolean =>
    selectionDragOf(
      store,
      selected,
      hit.type === 'move'
        ? { featureId: () => pressedFeatureOf(context, event.point), document: store }
        : undefined,
    ).starts;
  if (many) {
    const selected = { many };
    const handleHit = selectionDragOf(store, selected).starts
      ? hitTestManyHandles(event.point, many, transform, config, map.getZoom())
      : null;
    if (handleHit && starts(handleHit, selected)) {
      canvas.style.cursor = getCursorForHandle(handleHit);
      return;
    }
  } else if (selectedIds.count() > 0) {
    const selectedFeatures = selectedFeaturesAsDrawn(context);
    const selected = { features: selectedFeatures };
    // The handles are hit where they are drawn: on the boxes the frames are drawn from
    const frames = selectionFrameBoxes(context, selectedFeatures);
    const bbox = selectionDragOf(store, selected).starts
      ? computeSelectionBoundingBox(selectedFeatures, context.selectionScope.extensions, frames)
      : null;

    if (bbox) {
      const zoom = map.getZoom();
      const getAdditionalHandles = getAdditionalResizeHandlesCallback(
        selectedFeatures,
        context.selectionScope,
      );
      const getAuxiliaryHandles = getAuxiliaryHandlesCallback(
        selectedFeatures,
        context.selectionScope,
      );
      const handleHit = hitTestHandles(
        event.point,
        selectedFeatures,
        transform,
        config,
        zoom,
        context.selectionScope,
        getAdditionalHandles,
        getAuxiliaryHandles,
        vertexHandlesHidden(context, selectedFeatures),
        frames,
      );

      if (handleHit && starts(handleHit, selected)) {
        canvas.style.cursor = getCursorForHandle(handleHit);
        return;
      }
    }
  }

  // Selection-independent auxiliary handles (an extension implementation's focus, etc.). They
  // appear regardless of whether there is a selection, so they are looked at after the selection
  // handles and before the feature hit. They are not shown in a state where they cannot be
  // grabbed (readOnly / interaction lock) (the cursor alone would be a lie suggesting it is
  // possible).
  if (!store.isReadOnly() && !store.isInteractionLocked()) {
    const globalHit = hitTestGlobalAuxiliaryHandles(
      event.point,
      transform,
      config,
      map.getZoom(),
      getGlobalAuxiliaryHandlesCallback(context.selectionScope),
    );
    if (globalHit) {
      canvas.style.cursor = getCursorForHandle(globalHit);
      return;
    }
  }

  // Feature hit test (unified z traversal)
  // When a dataset is in the foreground, the cursor becomes pointer only when it
  // can fire click / hover (interactive). Showing pointer for a dataset that merely occludes
  // would be a lie suggesting "it can be pressed".
  const top = context.hitTestTopmost(event.point);

  canvas.style.cursor =
    top === null || (top.kind === 'dataset' && !top.dataset.interactive) ? 'default' : 'pointer';
}
