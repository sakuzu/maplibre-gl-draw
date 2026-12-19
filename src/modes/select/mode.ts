// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * SelectMode
 *
 * Select mode. Performs selection, moving, resizing, rotating, vertex editing and deletion of
 * features. Additional operations (text editing, etc.) are delegated through the interaction
 * hooks of plugins.
 *
 * The handling of each event is spread across a set of handlers:
 *   - click / dblclick      -> click-handler.ts
 *   - cursor control        -> cursor-handler.ts
 *   - drag operations       -> drag-handler.ts (SelectModeDragHandler)
 *   - box selection         -> box-selection.ts (selectFeaturesInBox)
 *   - keyboard              -> shortcut-handler.ts, nudge.ts (the arrow keys)
 *   - hit testing helpers   -> hit-helpers.ts
 */

import type { IdSet } from '../../api/model.js';
import type {
  DragNormalizedEvent,
  KeyNormalizedEvent,
  MouseNormalizedEvent,
} from '../../dispatcher/types.js';
import { DEFAULT_SELECTION_CONFIG, type SelectionUIConfig } from '../../shared/config/selection.js';
import { createCoordinateTransform } from '../../shared/math/index.js';
import type { BoxSelection, Coordinate, Mode, Selection } from '../../store/types.js';
import { computeCombinedGeoBoundingBox, isPointInGeoBoundingBox } from '../../view/ui/bounds.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';
import {
  hitTestGlobalAuxiliaryHandles,
  hitTestHandles,
  hitTestManyHandles,
} from '../../view/ui/handle-test.js';
import {
  computeSelectionBoundingBox,
  getSelectedFeatureIdSet,
  getSelectedFeatures,
} from '../../view/ui/helper.js';
import type { EngineModeContext, EngineModeHandler, SnapInputKind } from '../handler.js';
import { selectFeaturesInBox } from './box-selection.js';
import { filteredCandidates, handleSelectClick, handleSelectDoubleClick } from './click-handler.js';
import { updateCursorForSelection } from './cursor-handler.js';
import type { DragLeave } from './drag/operation.js';
import { SelectModeDragHandler } from './drag-handler.js';
import {
  getAdditionalResizeHandlesCallback,
  getAuxiliaryHandlesCallback,
  getGlobalAuxiliaryHandlesCallback,
  selectedFeaturesAsDrawn,
  selectionFrameBoxes,
  vertexHandlesHidden,
} from './hit-helpers.js';
import { isArrowKey, Nudges } from './nudge.js';
import {
  handleDeleteShortcut,
  handleEscapeShortcut,
  handleGroupShortcut,
  handleUngroupShortcut,
} from './shortcut-handler.js';

/**
 * Whether the selection is a feature selection of exactly these IDs, in this order
 */
function selectsExactly(selection: Selection, ids: IdSet): boolean {
  if (ids.count() === 0) return selection.type === null && selection.ids.count() === 0;
  if (selection.type !== 'feature' || selection.ids.count() !== ids.count()) return false;
  if (selection.ids === ids) return true;
  const selected = selection.ids.iterate();
  for (const id of ids.iterate()) if (selected.next().value !== id) return false;
  return true;
}

/** @internal */
export class SelectMode implements EngineModeHandler {
  readonly modeName: Mode = 'select';

  #context!: EngineModeContext;
  #dragHandler = new SelectModeDragHandler();
  /** The moves of the arrow keys held, written when let go of */
  #nudges = new Nudges();
  #config: SelectionUIConfig = DEFAULT_SELECTION_CONFIG;

  // ============================================================================
  // Lifecycle
  // ============================================================================

  onStart(context: EngineModeContext): void {
    this.#context = context;
    this.#dragHandler.attach();
    context.map.getCanvas().style.cursor = 'default';

    // If there are features awaiting editing, notify plugins and clear the editing state
    const editingIds = context.store.getEditingIds();
    if (editingIds.length > 0) {
      for (const id of editingIds) {
        const feature = context.store.getFeature(id);
        if (feature) {
          context.plugins?.notifyFeatureCreated(feature.id);
        }
      }
      context.store.endEditing([...editingIds]);
    }
  }

  /** Takes features, or vertices of a feature, out of the drag going on (`draw.drag.remove`) */
  takeOutOfDrag(target: DragLeave, write = false): boolean {
    return this.#dragHandler.takeOut(target, write);
  }

  onStop(): void {
    const { store, plugins } = this.#context;
    this.#nudges.flush();

    plugins?.finishPluginInteraction();
    this.#dragHandler.detach(this.#context);

    if (store.getBoxSelection()) {
      store.endBoxSelection();
      store.setBoxSelection(null);
    }
    if (store.getVertexSelection()) store.setSelectedVertices(null);

    // Clear the selection when switching modes (not notified as a change)
    store.transact(() => {
      store.setSelection(null, []);
    }, 'silent');
  }

  /**
   * Snapping applies only while a vertex or a feature is dragged: a click or a hover in
   * select is not snapped (and draws no indicator). A mode of the contract that wants the
   * snapped position of a point asks `snap` of its ModeContext.
   */
  isSnapEnabledFor(inputType: SnapInputKind): boolean {
    return inputType === 'dragstart' || inputType === 'dragmove' || inputType === 'dragend';
  }

  /**
   * Called after a state change from the outside (a change applied from outside the mode).
   * Resets the mode's internal state to keep it consistent.
   */
  onExternalStateChange(): void {
    const { store } = this.#context;
    // A move of the arrow keys held is dropped, not written over the document that replaced it
    this.#nudges.drop();
    this.#dragHandler.cancel(this.#context);

    // The selection and the vertex selection follow the change by themselves (the Store
    // drops what was deleted or hidden and the vertices whose coordinates changed). A box
    // selection is cancelled as by Escape: the selection it started from is given back
    if (store.getBoxSelection()) {
      store.cancelBoxSelection();
      store.setBoxSelection(null);
    }
  }

  // ============================================================================
  // Mouse: down / up
  // ============================================================================

  /**
   * Disable dragPan when a handle or a feature is hit on mouse down.
   * @returns true when there was a hit (the event is consumed)
   */
  onMouseDown(event: MouseNormalizedEvent): boolean {
    const { plugins, map, store } = this.#context;
    // A move of the arrow keys held is written before a press starts anything (a drag then moves
    // the features from where that move draws them)
    this.#nudges.flush();

    // During a plugin interaction: consume clicks inside the container
    if (plugins?.isPluginInteracting()) {
      const container = plugins.getPluginInteractionContainer();
      if (container) {
        const target = event.originalEvent.target as HTMLElement;
        if (container.contains(target)) return true;
      }
    }

    // Shift+drag = start of a box selection: return false to avoid stopPropagation
    if (event.modifiers.shift) {
      map.dragPan.disable();
      return false;
    }

    // While the interaction lock is on, dragPan is not disabled even on a
    // handle / feature hit, and the drag is passed straight through to the map pan. While
    // locked, moving / resizing / rotating / vertex editing are forbidden (drag-handler does not
    // start them because of isInteractionBlocked), so this prevents the defect where dragging
    // from on top of a feature kills the pan alone. Returning true here would make InputRouter
    // call preventDefault and stop MapLibre's pan along with it, so false is always returned to
    // let the event pass through. Selection by click is handled separately by
    // onClick, so it is unaffected. Shift box selection is already handled above.
    if (store.isInteractionLocked()) return false;

    const transform = createCoordinateTransform(map, this.#context.anchorProjector);

    // Test against the handles of the selected features / inside their bbox: from the reading
    // their frame is drawn with when many are selected, from the features otherwise
    const many = this.#context.getManySelection?.() ?? null;
    if (many && hitTestManyHandles(event.point, many, transform, this.#config, map.getZoom())) {
      map.dragPan.disable();
      return true;
    }
    const selectedFeatures = many ? [] : selectedFeaturesAsDrawn(this.#context);
    if (selectedFeatures.length > 0) {
      // The handles are hit where they are drawn: on the boxes the frames are drawn from
      const frames = selectionFrameBoxes(this.#context, selectedFeatures);
      const bbox = computeSelectionBoundingBox(
        selectedFeatures,
        this.#context.selectionScope.extensions,
        frames,
      );

      if (bbox) {
        const zoom = map.getZoom();
        const getAdditionalHandles = getAdditionalResizeHandlesCallback(
          selectedFeatures,
          this.#context.selectionScope,
        );
        const getAuxiliaryHandles = getAuxiliaryHandlesCallback(
          selectedFeatures,
          this.#context.selectionScope,
        );
        const handleHit = hitTestHandles(
          event.point,
          selectedFeatures,
          transform,
          this.#config,
          zoom,
          this.#context.selectionScope,
          getAdditionalHandles,
          getAuxiliaryHandles,
          vertexHandlesHidden(this.#context, selectedFeatures),
          frames,
        );
        if (handleHit) {
          map.dragPan.disable();
          return true;
        }
      }

      const geoBbox = computeCombinedGeoBoundingBox(
        selectedFeatures,
        transform,
        this.#config,
        this.#context.selectionScope.extensions,
      );
      if (geoBbox) {
        const geoLngLat = transform.unproject(event.point);
        const geoPoint: Coordinate = [geoLngLat.lng, geoLngLat.lat];
        if (isPointInGeoBoundingBox(geoPoint, geoBbox)) {
          map.dragPan.disable();
          return true;
        }
      }
    }

    // Selection-independent auxiliary handles (an extension implementation's focus, etc.). They
    // appear even when the selection is empty, so they are taken after the selection handle test
    // and before the feature hit test. They cannot be grabbed while readOnly (this prevents
    // dragPan alone from dying even though no drag starts).
    if (!store.isReadOnly()) {
      const globalHit = hitTestGlobalAuxiliaryHandles(
        event.point,
        transform,
        this.#config,
        map.getZoom(),
        getGlobalAuxiliaryHandlesCallback(this.#context.selectionScope),
      );
      if (globalHit) {
        map.dragPan.disable();
        return true;
      }
    }

    // Feature hit test (unified z traversal)
    // Nothing is grabbed when a dataset is in the foreground. dragPan is also
    // left alive so that the map can be panned even from on top of the data.
    const top = this.#context.hitTestTopmost(event.point);
    if (top?.kind === 'store') {
      map.dragPan.disable();
      return true;
    }
    return false;
  }

  onMouseUp(): void {
    if (!this.#dragHandler.isActive()) {
      this.#context.map.dragPan.enable();
    }
  }

  // ============================================================================
  // Click / DoubleClick
  // ============================================================================

  onClick(event: MouseNormalizedEvent): void {
    if (this.#dragHandler.isActive()) return;
    handleSelectClick(event, this.#context, this.#config);
  }

  onDoubleClick(event: MouseNormalizedEvent): void {
    handleSelectDoubleClick(event, this.#context);
  }

  // ============================================================================
  // Drag
  // ============================================================================

  onDragStart(event: DragNormalizedEvent): void {
    this.#nudges.flush();
    if (this.#context.plugins?.isPluginInteracting()) return;

    const { store, map } = this.#context;
    // Group / layer selections are also resolved to their members (so dragging the selection box
    // moves a group as one). A feature selection is read as its set, without an array of its IDs
    const selectedIds = getSelectedFeatureIdSet(store);
    const transform = createCoordinateTransform(map, this.#context.anchorProjector);
    const dragStartPoint = event.dragStartPoint ?? event.point;

    // Shift+drag = box selection
    if (event.modifiers.shift) {
      const geoLngLat = map.unproject([dragStartPoint.x, dragStartPoint.y]);
      const startPoint: Coordinate = [geoLngLat.lng, geoLngLat.lat];
      // The selection now is the one a cancel gives back (the state of this client holds it)
      store.beginBoxSelection();
      store.setBoxSelection({ startPoint, endPoint: startPoint });
      map.dragPan.disable();
      map.triggerRepaint();
      return;
    }

    // While the interaction lock is on, the drag is passed straight through to
    // the map pan. Neither the selection is changed nor a drag operation started (paired with
    // onMouseDown not disabling dragPan; starting a move selection here would select a feature
    // during a pan). Shift box selection is already handled above, so it is preserved.
    if (store.isInteractionLocked()) return;

    // A handle hit on the selected features -> start the corresponding drag operation (decided
    // from the reading their frame is drawn with when many are selected)
    const many = this.#context.getManySelection?.() ?? null;
    if (many) {
      const handleHit = hitTestManyHandles(
        dragStartPoint,
        many,
        transform,
        this.#config,
        map.getZoom(),
      );
      if (handleHit) {
        this.#dragHandler.startDrag(handleHit, event, this.#context, many.areaBbox ?? many.bbox);
        return;
      }
    } else if (selectedIds.count() > 0) {
      const selectedFeatures = selectedFeaturesAsDrawn(this.#context);
      if (selectedFeatures.length > 0) {
        // The handles are hit where they are drawn, and the drag starts from the box they are on
        const frames = selectionFrameBoxes(this.#context, selectedFeatures);
        const bbox = computeSelectionBoundingBox(
          selectedFeatures,
          this.#context.selectionScope.extensions,
          frames,
        );
        if (bbox) {
          const zoom = map.getZoom();
          const getAdditionalHandles = getAdditionalResizeHandlesCallback(
            selectedFeatures,
            this.#context.selectionScope,
          );
          const getAuxiliaryHandles = getAuxiliaryHandlesCallback(
            selectedFeatures,
            this.#context.selectionScope,
          );
          const handleHit = hitTestHandles(
            dragStartPoint,
            selectedFeatures,
            transform,
            this.#config,
            zoom,
            this.#context.selectionScope,
            getAdditionalHandles,
            getAuxiliaryHandles,
            vertexHandlesHidden(this.#context, selectedFeatures),
            frames,
          );
          if (handleHit) {
            this.#dragHandler.startDrag(handleHit, event, this.#context, bbox);
            return;
          }
        }
      }
    }

    // Selection-independent auxiliary handles (an extension implementation's focus, etc.). When
    // no selection handle was hit, they are taken before grabbing a feature. Whether delegation
    // is accepted and the readOnly test are decided by drag-handler.
    const globalHit = hitTestGlobalAuxiliaryHandles(
      dragStartPoint,
      transform,
      this.#config,
      map.getZoom(),
      getGlobalAuxiliaryHandlesCallback(this.#context.selectionScope),
    );
    if (globalHit) {
      this.#dragHandler.startDrag(globalHit, event, this.#context, null);
      return;
    }

    // When no handle was hit: select the feature -> move operation
    // When a dataset is in the foreground, nothing is grabbed and no drag is
    // started (dragPan is alive, so it becomes a map pan).
    const top = this.#context.hitTestTopmost(dragStartPoint);
    if (top?.kind !== 'store') return;
    const hitFeatureId = top.feature.id;

    if (!selectedIds.has(hitFeatureId)) {
      const filtered = filteredCandidates(this.#context, store.featureSetOf([hitFeatureId]));
      if (filtered.count() === 0) return;
      store.setSelection('feature', filtered);
    }

    // The box of the features selected now (read from their rows when many are)
    const manyNow = this.#context.getManySelection?.() ?? null;
    const bbox = manyNow
      ? (manyNow.areaBbox ?? manyNow.bbox)
      : computeSelectionBoundingBox(
          getSelectedFeatures(store),
          this.#context.selectionScope.extensions,
        );
    const moveHit: HandleHitResult = { type: 'move' };
    this.#dragHandler.startDrag(moveHit, event, this.#context, bbox);
  }

  onDragMove(event: DragNormalizedEvent): void {
    const { store, map, plugins } = this.#context;
    const boxSelection = store.getBoxSelection();

    // Update the box selection
    if (boxSelection) {
      const geoLngLat = map.unproject([event.point.x, event.point.y]);
      const endPoint: Coordinate = [geoLngLat.lng, geoLngLat.lat];
      const updatedBoxSelection: BoxSelection = { ...boxSelection, endPoint };
      store.setBoxSelection(updatedBoxSelection);

      // Live selection preview (a frame that selects the same features changes nothing)
      const hitIds = selectFeaturesInBox(updatedBoxSelection, this.#context);
      const filtered =
        hitIds.count() > 0 ? (plugins?.filterSelectionCandidates(hitIds) ?? hitIds) : hitIds;
      if (!selectsExactly(store.getSelection(), filtered)) {
        if (filtered.count() === 0) {
          store.setSelection(null, []);
        } else {
          store.setSelection('feature', filtered);
        }
      }
      return;
    }

    if (this.#dragHandler.isActive()) {
      this.#dragHandler.updateDrag(event);
    }
  }

  onDragEnd(event: DragNormalizedEvent): void {
    const { store, map, plugins } = this.#context;
    const boxSelection = store.getBoxSelection();

    // Commit the box selection
    if (boxSelection) {
      const hitIds = selectFeaturesInBox(boxSelection, this.#context);
      const filtered =
        hitIds.count() > 0 ? (plugins?.filterSelectionCandidates(hitIds) ?? hitIds) : hitIds;
      if (filtered.count() === 0) {
        store.setSelection(null, []);
      } else {
        store.setSelection('feature', filtered);
      }
      store.endBoxSelection();
      store.setBoxSelection(null);
      map.dragPan.enable();
      return;
    }

    if (this.#dragHandler.isActive()) {
      this.#dragHandler.endDrag(this.#context, event);
    }
  }

  /**
   * The press ended without a release (a second finger, or the browser cancelled the touch)
   *
   * Nothing is committed: a box selection returns to the selection it started from, a drag
   * operation is abandoned, and the pan goes back to MapLibre (which also covers a press that
   * disabled it in onMouseDown and never became a drag).
   */
  onDragCancel(): void {
    const { store } = this.#context;

    if (store.getBoxSelection()) {
      store.cancelBoxSelection();
      store.setBoxSelection(null);
    }

    this.#dragHandler.cancel(this.#context);
  }

  // ============================================================================
  // Keyboard / MouseMove
  // ============================================================================

  onKeyDown(event: KeyNormalizedEvent): void {
    const { plugins, store } = this.#context;

    // Skip destructive key operations during a plugin interaction
    if (plugins?.isPluginInteracting()) {
      if (event.key === 'Escape') {
        plugins.cancelPluginInteraction();
      }
      return;
    }

    // Escape during a drag cancels the drag (the InputNormalizer already turns a real
    // Escape into dragcancel; this covers synthetic input)
    if (event.key === 'Escape' && (this.#dragHandler.isActive() || store.getBoxSelection())) {
      this.onDragCancel();
      return;
    }

    // Arrow keys: move the selection by a few pixels, written when let go of (`nudge.ts`). A used
    // key is not also a map pan. While a drag or a box selection goes on, they move nothing (and
    // do not pan the map under it)
    if (isArrowKey(event.key) && (this.#dragHandler.isActive() || store.getBoxSelection())) {
      event.originalEvent.preventDefault();
      return;
    }
    const repeat = event.originalEvent.repeat === true;
    if (this.#nudges.press(this.#context, event.key, event.modifiers, repeat)) {
      event.originalEvent.preventDefault();
      return;
    }
    // A key that changes the selection or deletes it writes the move of the arrow keys held first
    if (event.key === 'Escape' || event.key === 'Delete' || event.key === 'Backspace') {
      this.#nudges.flush();
    }

    const isMetaOrCtrl = event.modifiers.meta || event.modifiers.ctrl;

    // Cmd+G / Ctrl+G: group
    if (event.key.toLowerCase() === 'g' && isMetaOrCtrl && !event.modifiers.shift) {
      event.originalEvent.preventDefault();
      handleGroupShortcut(this.#context);
      return;
    }
    // Shift+Cmd+G / Shift+Ctrl+G: ungroup
    if (event.key.toLowerCase() === 'g' && isMetaOrCtrl && event.modifiers.shift) {
      event.originalEvent.preventDefault();
      handleUngroupShortcut(this.#context);
      return;
    }
    // Delete / Backspace: delete the selection
    if (event.key === 'Delete' || event.key === 'Backspace') {
      handleDeleteShortcut(this.#context);
      return;
    }
    // Escape: cancel the box selection / clear the selection
    if (event.key === 'Escape') {
      handleEscapeShortcut(this.#context);
    }
  }

  /** An arrow key let go of writes the move of the arrow keys held */
  onKeyUp(event: KeyNormalizedEvent): void {
    this.#nudges.release(event.key);
  }

  onMouseMove(event: MouseNormalizedEvent): void {
    if (this.#dragHandler.isActive() || this.#context.plugins?.isPluginInteracting()) {
      return;
    }
    updateCursorForSelection(event, this.#context, this.#config);
  }
}
