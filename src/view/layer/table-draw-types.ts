// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a layer is drawn from its rows with (`TableLayerRenderer.drawLayer`): the frame and what
 * draws; and what the tests read of it: the ranges drawn, the work counted
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import type { ProjectionData } from 'maplibre-gl';
import type { FeatureTypeHandler, FrameDrawContext } from '../../extension/index.js';
import type { RowGroupHandle } from '../../store/built-in/drawn-rows.js';
import type { BoundingBox, Feature, Layer } from '../../store/types.js';
import type { FeatureCompanionRegistry } from '../feature-companion.js';
import type { RetainedRendererSet } from '../renderers/retained.js';
import type { RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { ViewPassFields } from '../viewport.js';
import type { TableRunKind } from './table-partition.js';

/**
 * One range of rows drawn, as the record of the draws gives it
 *
 * @internal
 */
export interface TableDrawRecord {
  readonly layerId: string;
  /** The row group (a part of the delta when `delta` is true) */
  readonly group: RowGroupHandle;
  /** The place of the group in the order of its layer (-1 for a part of the delta) */
  readonly groupIndex: number;
  /** The kind of the chunk (`rows` for a chunk drawn in one draw) */
  readonly kind: TableRunKind;
  /** The first row drawn in its group */
  readonly from: number;
  /** The end of the rows drawn (exclusive) */
  readonly to: number;
  /** Whether the rows are rows of a part of the delta of the layer */
  readonly delta?: boolean;
}

/**
 * The work of the drawing, counted for the tests (the work of a frame follows what changed)
 *
 * @internal
 */
export interface TableWorkStats {
  /** The rows packed into chunks, or written into them in place */
  rowsPacked: number;
  /** The rows the drawing read to write the bytes of their state */
  stateRowsRead: number;
  /** The bytes of the state of rows that changed */
  stateRowsWritten: number;
  /** The textures of the state written */
  statesUploaded: number;
  /** The chunks built (or built again) */
  chunksBuilt: number;
  /** The features made from rows (for the rows drawn at once and the chunks drawn by kind) */
  featuresMade: number;
  /** The rows written in place since the drawing was made */
  rowsWrittenInPlace: number;
}

/**
 * The frame a layer is drawn in
 *
 * @internal
 */
export interface TableLayerFrame extends ViewPassFields {
  readonly projectionData: ProjectionData;
  readonly zoom: number;
  /** The range to draw, on one copy of the world (everything when undefined) */
  readonly bounds: BBox | undefined;
  /**
   * The ranges of stored longitudes the rows drawn one at a time are compared with: the range of
   * the copy of the world, or the one or two ranges of the view (every row is drawn when omitted)
   */
  readonly ranges?: readonly BoundingBox[];
}

/**
 * Draw target of the rows drawn at once (the same shape as the batch manager)
 *
 * @internal
 */
export interface TableImmediateTarget {
  beginFrame(projectionData: ProjectionData, zoom: number, layer?: Layer): void;
  processFeature(feature: Feature, isSelected: boolean): boolean;
  endFrame(): void;
}

/**
 * What a layer is drawn with
 *
 * @internal
 */
export interface TableDrawDeps {
  /** The renderers of the drawing by kind, and the resolution of the styles */
  readonly renderers: RetainedRendererSet;
  /** The renderer of the drawing in one draw */
  readonly rows: RowsRenderer;
  /** What draws the rows drawn at once */
  readonly batchManager: TableImmediateTarget;
  /** The renderers of the custom feature types */
  readonly customRenderers: Map<string, FeatureTypeHandler['renderer']>;
  /** The context given to a custom renderer */
  readonly customRendererContext: FrameDrawContext;
  /** The providers of companion drawing and companion hits */
  readonly companions: FeatureCompanionRegistry;
  /** Re-establishes the blend state of our own drawing after an external renderer */
  readonly restoreBlendState?: () => void;
}
