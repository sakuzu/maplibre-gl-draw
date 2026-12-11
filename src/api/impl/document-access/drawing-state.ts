// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The state only the drawing reads: the tentative feature, the box being drawn to select, the
 * drag under way and the vertices that follow it, told as a change of the state of this client
 */

import type {
  BoxSelection,
  DragState,
  StoreChange,
  TentativeState,
  VertexSelection,
} from '../../../store/types.js';

/**
 * The state only the drawing reads (see the head of the file)
 *
 * @param merge - Tells a change of the state of this client (see `Notify.merge`)
 */
export function createDrawingState(merge: (change: StoreChange) => void) {
  const drawing: {
    tentative: TentativeState | null;
    boxSelection: BoxSelection | null;
    dragState: DragState | null;
    followedVertices: VertexSelection[] | null;
  } = { tentative: null, boxSelection: null, dragState: null, followedVertices: null };

  return {
    getTentative: (): TentativeState | null => drawing.tentative,
    setTentative(state: TentativeState | null): void {
      const previous = drawing.tentative;
      drawing.tentative = state ? { ...state, coordinates: [...state.coordinates] } : null;
      merge({ tentative: { state: drawing.tentative, previous } });
    },
    getBoxSelection: (): BoxSelection | null => drawing.boxSelection,
    setBoxSelection(box: BoxSelection | null): void {
      drawing.boxSelection = box
        ? {
            startPoint: [...box.startPoint],
            endPoint: [...box.endPoint],
            previousSelection: [...box.previousSelection],
            ...(box.previousIds && { previousIds: box.previousIds }),
          }
        : null;
      merge({ uiStateChanged: true });
    },
    getDragState: (): DragState | null => drawing.dragState,
    setDragState(state: DragState | null): void {
      drawing.dragState = copyOfDragState(state);
      merge({ uiStateChanged: true });
    },
    getFollowedVertices: (): VertexSelection[] | null => drawing.followedVertices,
    setFollowedVertices(selections: VertexSelection[] | null): void {
      // null is written at the end of every drag: null to null is not told
      if (drawing.followedVertices === null && (selections === null || selections.length === 0)) {
        return;
      }
      drawing.followedVertices = copyOfFollowed(selections);
      merge({ uiStateChanged: true });
    },
    setDrag(state: DragState | null, followed: VertexSelection[] | null): void {
      drawing.dragState = copyOfDragState(state);
      drawing.followedVertices = copyOfFollowed(followed);
      merge({ uiStateChanged: true });
    },
  };
}

/** A copy of a drag state (null for none) */
function copyOfDragState(state: DragState | null): DragState | null {
  return state
    ? {
        operation: state.operation,
        activeVertex: state.activeVertex ? { ...state.activeVertex } : undefined,
        activeFeatureId: state.activeFeatureId,
        rotateInfo: state.rotateInfo,
      }
    : null;
}

/** A copy of the vertices that follow along (null for none) */
function copyOfFollowed(selections: VertexSelection[] | null): VertexSelection[] | null {
  return selections && selections.length > 0
    ? selections.map((selection) => ({
        featureId: selection.featureId,
        vertices: selection.vertices.map((ref) => ({ ...ref })),
      }))
    : null;
}
