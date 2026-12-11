// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Shortcut key handler
 *
 * Responsible for handling keyboard shortcuts in select mode
 */

import { groupSelection, ungroupSelection } from '../../operations/layer-operations.js';
import { deleteSelection } from '../../operations/selection-operations.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { coordinatesOf } from '../../shared/utils/coordinates.js';
import { deepFreeze } from '../../shared/utils/deep-freeze.js';
import type { Coordinate, FeatureCoordinates } from '../../store/types.js';
import { getSelectedFeatures } from '../../view/ui/helper.js';
import { selectionDragOf } from '../../view/ui/selection-drag.js';
import type { EngineModeContext } from '../handler.js';

/** The distance an arrow key moves the selection (pixels; with Shift, NUDGE_LARGE) */
const NUDGE_SMALL = 1;
const NUDGE_LARGE = 10;

/** Screen direction of each arrow key */
const ARROW_DIRECTIONS: Readonly<Record<string, readonly [number, number]>> = deepFreeze({
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
});

/**
 * Handling of the group shortcut (Cmd+G / Ctrl+G).
 *
 * The behavior is identical to the API's groupSelection (the key, the menu and the API place the
 * new group at the same position).
 */
export function handleGroupShortcut(context: EngineModeContext): void {
  const { store, autoNameGenerator, generateFeatureId } = context;
  if (store.isReadOnly() || store.isInteractionLocked()) return;
  groupSelection(store, generateFeatureId, autoNameGenerator);
}

/**
 * Handling of the ungroup shortcut (Shift+Cmd+G / Shift+Ctrl+G).
 *
 * The behavior is identical to the API's ungroupSelection (keeping the key, the menu and the API
 * consistent): a group selection is dissolved, and for a member feature selection only that
 * member leaves.
 */
export function handleUngroupShortcut(context: EngineModeContext): void {
  const { store } = context;
  if (store.isReadOnly() || store.isInteractionLocked()) return;
  ungroupSelection(store);
}

/**
 * Handling of the Delete / Backspace key: deletes what is selected (vertices, features, groups
 * or layers; locked items are kept) with `deleteSelection` of `operations/`, through the bulk
 * edits of the instance (the deletion of features, groups and layers is written in parts). While
 * the vertices selected are of a feature another sketch gives a geometry to, nothing is deleted:
 * neither those vertices nor the feature
 */
export function handleDeleteShortcut(context: EngineModeContext): void {
  // A context without the shapes as they are drawn has no sketch that gives a geometry
  deleteSelection(context.bulkEdits, (id) => context.drawn?.givesGeometry(id) === true);
}

/**
 * Handling of the arrow keys: moves the selected features by a few pixels on the screen
 *
 * One key press is one move of the selection as `features.translate` writes it, to
 * `{ selection: true }`: from a position of a feature that moves to the position a few pixels from
 * it on the screen, so the features keep their relative placement (the same translation as a move
 * drag). Like a drag, nothing moves in read-only, under the interaction lock, or when every
 * feature selected is locked; a locked feature of the selection otherwise stays where it is.
 *
 * @returns whether the key was used (a selection was moved); otherwise the key is left to
 *   the map (MapLibre pans with it)
 */
export function handleNudgeShortcut(
  context: EngineModeContext,
  key: string,
  modifiers: { shift: boolean; ctrl: boolean; alt: boolean; meta: boolean },
): boolean {
  const direction = ARROW_DIRECTIONS[key];
  if (!direction || modifiers.ctrl || modifiers.alt || modifiers.meta) return false;

  const { store, map } = context;
  // Whether the selection moves, and which features it moves (`selectionDragOf`, as a drag)
  const drag = selectionDragOf(store, { features: getSelectedFeatures(store) });
  const first = drag.moving?.[0];
  if (!drag.starts || !first) return false;
  // The first feature selected that moves gives the position the move is read from
  const reference = firstCoordinate(coordinatesOf(first));
  if (!reference) return false;
  const step = modifiers.shift ? NUDGE_LARGE : NUDGE_SMALL;
  const from = map.project(reference);
  const to = map.unproject([from.x + direction[0] * step, from.y + direction[1] * step]);
  const operation: TransformOperation = {
    kind: 'translate',
    from: [reference[0], reference[1]],
    to: [to.lng, to.lat],
  };
  // Written after the bulk edits started before it; a computation that refuses it writes nothing
  context.transforms
    .start({ selection: true }, () => operation, { rotationCenter: 'atWrite' })
    .catch(() => {});
  return true;
}

function firstCoordinate(coordinates: FeatureCoordinates): Coordinate | null {
  let value: unknown = coordinates;
  while (Array.isArray(value) && Array.isArray(value[0])) value = value[0];
  return Array.isArray(value) && typeof value[0] === 'number' ? (value as Coordinate) : null;
}

/**
 * Handling of the Escape key
 */
export function handleEscapeShortcut(context: EngineModeContext): void {
  const { store, map } = context;
  const boxSelection = store.getBoxSelection();

  if (boxSelection) {
    // Cancel when a box selection is in progress (restore the selection as it was when the drag
    // started)
    if (boxSelection.previousSelection.length === 0) {
      store.setSelection(null, []);
    } else {
      store.setSelection('feature', boxSelection.previousIds ?? boxSelection.previousSelection);
    }
    store.setBoxSelection(null);
    map.dragPan.enable();
    map.triggerRepaint();
    return;
  }

  // Clear the vertex selection when vertices are selected
  const selectedVertices = store.getVertexSelection();
  if (selectedVertices) {
    store.setSelectedVertices(null);
    return;
  }

  // Clear the feature selection
  store.setSelection(null, []);
}
