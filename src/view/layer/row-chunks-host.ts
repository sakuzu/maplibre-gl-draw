// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the GPU chunks of sets of rows (`row-chunks.ts`) are made with: the pass they are drawn in,
 * and what they read of what draws the rows and tell it (`RowChunksHost`)
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import type { ProjectionData } from 'maplibre-gl';
import type { Feature, Layer } from '../../store/types.js';
import type { GpuLedger } from '../gpu-ledger.js';
import type { RetainedDrawFactors } from '../renderers/draw-factors.js';
import type { PolygonTriangulator } from '../renderers/polygon/triangulator.js';
import type { RetainedRendererSet } from '../renderers/retained.js';
import type { RowStateTexture } from '../renderers/row-state.js';
import type { DrawnPictures } from '../renderers/rows/rows-pictures.js';
import type { RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RowsMotion } from '../renderers/rows/rows-uniforms.js';
import type { ChunkBuildBudget, ChunkSchedulerFrame } from '../retained/chunk-scheduler.js';
import type { TerrainContext } from '../terrain/context.js';
import type { ViewPassFields } from '../viewport.js';
import type { RowChunk, RowSet, RowsChunkState, RowsCut } from './row-sets.js';
import type { RowsToDraw } from './rows-to-draw.js';
import type { RowsStyles } from './table-collect.js';
import type { TableRunKind } from './table-partition.js';
import type { TableTurnFrame } from './table-view-turns.js';
/**
 * The ranges a group is cut into, decided before its rows are drawn: the range c is the rows from
 * `offsets[c]` to `offsets[c + 1]`, and its box is the four values from `c * 4` (NaN for a range
 * without a geometry, which is not drawn)
 *
 * @internal
 */
export interface PreparedRanges {
  readonly offsets: ArrayLike<number>;
  readonly bounds: ArrayLike<number>;
}

/**
 * The pass the chunks are built and drawn in: the frame, the factors, the budget of the builds and
 * whether the camera is still
 *
 * @internal
 */
export interface RowChunksPass extends ViewPassFields {
  readonly projectionData: ProjectionData;
  readonly zoom: number;
  /** The range to draw, on one copy of the world */
  readonly bounds: BBox;
  readonly factors: RetainedDrawFactors;
  readonly budget: ChunkBuildBudget;
  /**
   * Whether the camera is still (while it moves nothing is built, and no row of a range given is
   * looked at)
   */
  readonly settled: boolean;
  /** The renderer of the drawing in one draw */
  readonly rows: RowsRenderer;
  /** The renderers of the drawing by kind */
  readonly renderers: RetainedRendererSet;
}

/**
 * What the chunks are made with
 *
 * @internal
 */
export interface RowChunksEnv {
  /** The terrain state of the instance */
  readonly terrain?: TerrainContext;
  readonly ledger: GpuLedger;
  /** Counts the rows packed and the chunks built */
  readonly stats: { rowsPacked: number; chunksBuilt: number };
  /** Whether a set keeps the chunks of the frames the drape paints and of the others apart */
  readonly bothSides: boolean;
}

/**
 * What the chunks read of what draws the rows, and tell it
 *
 * @internal
 */
export interface RowChunksHost<G extends object, S extends RowSet<G>> {
  readonly rows: RowsToDraw<G>;
  /** The rows as those of a set are packed, when a set reads them its own way (`rows` when omitted) */
  rowsOf?(set: S): RowsToDraw<G>;
  /** What the chunks of a set are to be cut for now */
  cutOf(set: S): RowsCut;
  /** The ranges decided for a set (null: every row of it is looked at to cut it) */
  rangesOf(set: S): PreparedRanges | null;
  /**
   * How a row is drawn on a frame the drape does not paint (null for a row without a geometry)
   *
   * @param oneDraw Whether it is for the drawing in one draw (else by kind)
   * @param onSurface Whether the rows are drawn on the terrain or the globe
   */
  kindOf(set: S, row: number, oneDraw: boolean, onSurface: boolean): TableRunKind | null;
  stylesOf(set: S): RowsStyles<G>;
  /** The layer the styles of the features of a set are resolved with, drawn by kind (if any) */
  layerOf?(set: S): Layer | undefined;
  /** The feature of a row, `drawn` when it is to be drawn one at a time in this frame */
  featureOf(set: S, row: number, drawn: boolean): Feature | undefined;
  /** Whether a row is left out of what is drawn now */
  hidden(set: S, row: number): boolean;
  /** Whether a row drawn one at a time meets the frame */
  inView(set: S, row: number): boolean;
  /** The texture of the state of the rows of a set, as they are to be drawn (null without one) */
  textureOf(set: S): RowStateTexture | null;
  /** What the pictures of the points of a set are drawn from (every point without one when none) */
  picturesOf?(set: S): DrawnPictures | null;
  turnsOf(set: S, chunk: RowChunk, frame: TableTurnFrame): readonly number[];
  /** The motions a chunk is drawn with (none when undefined) */
  motionOf(set: S, chunk: RowsChunkState): RowsMotion | undefined;
  /** The frame a chunk is built in, when it is not that of the pass */
  buildFrameOf?(set: S, chunk: RowChunk, frame: ChunkSchedulerFrame): ChunkSchedulerFrame;
  /** Takes a chunk built, before it is drawn; false makes it be built again */
  built(set: S, chunk: RowsChunkState, gpu: RowsChunk): boolean;
  /** Draws a row one at a time from its feature */
  drawOne(set: S, row: number, feature: Feature): void;
  /** Ends a run of rows drawn one at a time (`drawOne`) */
  endOnes(): void;
  /** The chunks a set draws were replaced by built ones */
  adopted?(set: S): void;
  /** Which rows of a set are drawn one at a time may have changed: a new cut, or its other side */
  recut?(set: S, side: boolean): void;
  /** A range of rows was drawn */
  record?(set: S, kind: TableRunKind, from: number, to: number): void;
  /** Lets go of the chunks of the frames the drape paints that are not drawn now */
  makeRoom?(): void;
  /** Triangulates the fills of a chunk (on the spot when omitted) */
  triangulatorOf?(set: S, chunk: RowChunk): PolygonTriangulator;
}
