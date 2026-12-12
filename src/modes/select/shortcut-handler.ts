// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Shortcut key handler
 *
 * Responsible for handling keyboard shortcuts in select mode
 */

import { groupSelection, ungroupSelection } from '../../operations/layer-operations.js';
import { deleteSelection } from '../../operations/selection-operations.js';
import type { EngineModeContext } from '../handler.js';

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
      store.setSelection('feature', boxSelection.previousSelection);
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
