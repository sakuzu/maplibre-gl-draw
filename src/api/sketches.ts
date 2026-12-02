// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The public types of the sketches and of the shapes as they are drawn
 */

import type { Position } from 'geojson';
import type { VertexRef } from './state.js';

/**
 * A vertex put at another position, or a vertex added: the feature, the vertex and the position.
 */
export interface VertexPlacement {
  /** The ID of the feature */
  readonly featureId: string;
  /**
   * The vertex put at the position, by its part, ring and index (not a position); for an entry
   * `added`, the vertex the new vertex goes just
   * before (the vertex after the segment it is added in)
   */
  readonly vertex: VertexRef;
  /**
   * The position the vertex is drawn at, as `[longitude, latitude]` in degrees. The other values
   * of the positions of the feature (the height, the measure) are not given: a vertex put keeps
   * its own, and a vertex added takes the mean of those of the two vertices of the segment it is
   * added in, or those of the one vertex next to it when it is added at an end of a line
   */
  readonly position: Position;
  /**
   * True for a vertex added (a drag of a midpoint handle): a new vertex is drawn at the position,
   * just before `vertex`, and the vertex named stays where it is. False when it is left out
   */
  readonly added?: boolean;
}
