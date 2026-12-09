// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The context of a snap, made in one place for the pointer (the input router) and for `ctx.snap`
 * of the extensions, so that both leave out and read the same features
 *
 * - While a vertex or a midpoint is dragged, the vertex grabbed is left out (the other vertices of
 *   its feature stay candidates, so that a ring can be closed). It is read from the drag state of
 *   this client
 * - The features the move of a drag of the selection of this client draws moved are left out whole
 *   (`DrawnShapes.draggedHere`): they travel with the pointer, so if they stayed candidates they
 *   would sit inside the tolerance, pull the pointer back to their own place, and jump by the
 *   offset of the grab on the next move. A locked feature of the selection does not move and stays
 *   a candidate. No set of their IDs is made: the set given is read as it is asked. The features
 *   the sketch of another program moves are candidates where they are drawn
 * - The candidates are read as they are drawn (`drawnIndex`), with the vertices a sketch places
 *   where it places them, so that a vertex snaps to the edges of its own feature as they are moved
 *
 * @internal
 */

import type { DragState } from '../store/types.js';
import type { SnapContext, SnapDrawnShapes } from './types.js';

/**
 * What the context of a snap is made from
 *
 * @internal
 */
export interface SnapContextDeps {
  /** The state of the drag of this client */
  readonly store: { getDragState(): DragState | null };
  /** The features that move with the pointer of a drag of this client (none when omitted) */
  readonly drawn?: { readonly draggedHere: SnapContext['excludeFeatureIds'] };
  /** The features as they are drawn (as the document holds them when omitted) */
  readonly drawnIndex?: SnapDrawnShapes;
}

/**
 * Makes the context of a snap (see the module)
 *
 * @param input - The zoom, the modifier keys and the feature to prefer on a tie
 * @internal
 */
export function snapContextOf(
  deps: SnapContextDeps,
  input: Pick<SnapContext, 'zoom' | 'modifiers' | 'preferFeature'>,
): SnapContext {
  const dragState = deps.store.getDragState();
  const isVertexDrag = dragState?.operation === 'vertex' || dragState?.operation === 'midpoint';
  const excludeVertex =
    isVertexDrag && dragState?.activeFeatureId && dragState.activeVertex
      ? { featureId: dragState.activeFeatureId, vertex: dragState.activeVertex }
      : undefined;
  return {
    zoom: input.zoom,
    excludeVertex,
    excludeFeatureIds: deps.drawn?.draggedHere,
    drawn: deps.drawnIndex,
    preferFeature: input.preferFeature,
    modifiers: input.modifiers,
  };
}
