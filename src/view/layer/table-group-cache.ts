// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the drawing of the layers from their rows keeps (`TableLayerRenderer`): for a layer, for a
 * row group or a part of the delta of it, and what the frames of a selection read of a group
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import type { DeltaPart, RowGroup, RowGroupHandle } from '../../store/built-in/drawn-rows.js';
import type { Layer } from '../../store/types.js';
import type { RowStateTexture } from '../renderers/row-state.js';
import type { ViewRange } from '../viewport.js';
import type { TableLayerSurface } from './row-chunk-cuts.js';
import {
  newRowSetSide,
  type RowChunk,
  type RowSet,
  RowSetDrawn,
  type RowsDrawing,
} from './row-sets.js';
import type { RowStyleSlots, RowsStyles } from './table-collect.js';
import type { TableDrawDeps } from './table-draw-types.js';
import type { WaitingOf } from './table-motion.js';

/** @internal */
export type TableChunk = RowChunk;

/**
 * What is kept for a row group (or a part of the delta)
 *
 * @internal
 */
export interface GroupCache extends RowSet<RowGroup> {
  /** The layer it is of */
  layer: LayerCache;
  /** The state of each row (two bytes), as the texture holds it once written */
  readonly bytes: Uint16Array;
  /** The version of the state of the copies the bytes were made from (-1 before) */
  stateVersion: number;
  /** The generation of the state of this client the bytes were made with */
  clientGeneration: number;
  /** Whether bytes changed since the texture was written */
  dirty: boolean;
  texture: RowStateTexture | null;
  /** The part of the delta it holds the rows of (null for a row group) */
  readonly part: DeltaPart | null;
  /** The rows of its part marked gone when its bytes were made */
  marks: number;
}

/**
 * What is kept for a layer
 *
 * @internal
 */
export interface LayerCache {
  readonly layerId: string;
  readonly groups: Map<RowGroupHandle, GroupCache>;
  /** The parts of the delta of the layer, by their groups */
  readonly extras: Map<RowGroup, GroupCache>;
  /** The styles of the rows, made again with a new resolution of the styles or a new rule */
  slots: RowStyleSlots | null;
  /** The base style of the layer the slots were made with */
  base: Layer['baseStyle'];
  companionsGeneration: number;
  /** Advances whenever the rows are to be classified, or their styles resolved, again */
  generation: number;
  /**
   * The styles of the drawing in one draw (made again with a new resolution of the styles or a new
   * base style)
   */
  rowsStyles: RowsStyles | null;
  layer: Layer | null;
  deps: TableDrawDeps | null;
  /** The view the layer was drawn in last, on the last copy of the world drawn, and its frame */
  readonly view: { bounds: BBox; range: ViewRange | undefined };
  drawing: RowsDrawing;
  /** The surface the rows are classified for */
  surfaceKind: TableLayerSurface['kind'];
  drawnFrame: number;
}

/**
 * A row group drawn in a frame, as the frames of a selection of many features read it
 *
 * @internal
 */
export interface DrawnRowGroup extends WaitingOf {
  readonly layerId: string;
  readonly group: RowGroup;
  /** The texture of the state of its rows (null before it is made) */
  readonly texture: RowStateTexture | null;
  /** Advances whenever the rows of its layer are classified again */
  readonly generation: number;
  /** Whether the bytes of the state of its rows mark a row in a set framed in a color */
  readonly highlighted?: boolean;
  /**
   * The rows of it the bytes of the state mark as selected and drawn, by the set of motion they
   * name (the index 0: none)
   */
  readonly selected?: ArrayLike<number>;
  /** Whether a row of it is drawn at once from its feature */
  drawnAtOnce(row: number): boolean;
}

/**
 * What is kept for a row group, or for a part of the delta, before anything of it is cut
 *
 * @internal
 */
export function newGroupCache(
  group: RowGroup,
  layer: LayerCache,
  part: DeltaPart | null = null,
): GroupCache {
  return {
    ...newRowSetSide(),
    group,
    layer,
    other: null,
    drawnIn: new RowSetDrawn(),
    bytes: new Uint16Array(group.data.length),
    stateVersion: -1,
    clientGeneration: -1,
    dirty: true,
    texture: null,
    part,
    marks: 0,
  };
}
