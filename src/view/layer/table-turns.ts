// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing of the chunks of rows on the turns they are in view on, and the writes in place of
 * the positions of their rows (`TableLayerRenderer`)
 *
 * On the flat map a chunk is drawn once for each turn that brings it into the part of the view the
 * pass draws (`TableMotion.turnsOf`), from its origin moved by the turn, and the shader drops what
 * lies on the other side of the antimeridian (`RowsPass`). On a frame drawn once it is drawn once,
 * and the shader takes back the turn of each part.
 */

import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import type { RetainedDrawFactors } from '../renderers/draw-factors.js';
import type { RowStateTexture } from '../renderers/row-state.js';
import { widenPacked } from '../renderers/rows/rows-format.js';
import type { RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RowsPass } from '../renderers/rows/rows-turns.js';
import { copyShares } from '../viewport.js';
import { RowCoordsDraft } from './rows-draft.js';
import { collectRow, type RowsPackContext } from './table-collect.js';
import type { TableMotion } from './table-motion.js';
import type { TableRunKind } from './table-partition.js';
import type { GroupCache, LayerCache, RowsChunkState, TableLayerFrame } from './table-retained.js';
import type { TableTurnFrame } from './table-view-turns.js';

/**
 * What the drawing by turns reads of the drawing of the layers
 *
 * @internal
 */
export interface TableTurnsHost {
  /** The renderer of the chunks of rows (null before the first frame) */
  rows(): RowsRenderer | null;
  readonly motion: TableMotion;
  /** Records a range drawn, for the tests */
  record(
    cache: LayerCache,
    groupCache: GroupCache,
    kind: TableRunKind,
    from: number,
    to: number,
  ): void;
}

/**
 * The drawing of the chunks of rows on their turns
 *
 * @internal
 */
export class TableTurns {
  /** What a draw is given of its turn (made with the first one, written again for each) */
  private pass: RowsPass | null = null;

  constructor(private readonly host: TableTurnsHost) {}

  /**
   * Draws the rows `[from, to)` of a group that a chunk of rows holds, on each turn in view
   *
   * @param turnFrame The frame of the pass, with the shift of its copy of the world
   * @param draped Whether the chunk is one of the frames the analytic drape paints
   */
  drawRows(
    cache: LayerCache,
    groupCache: GroupCache,
    chunk: RowsChunkState,
    from: number,
    to: number,
    frame: TableLayerFrame,
    turnFrame: TableTurnFrame,
    texture: RowStateTexture,
    factors: RetainedDrawFactors,
    draped: boolean,
  ): void {
    const { rows, motion } = this.host;
    const base = chunk.range.from;
    this.eachTurn(groupCache, chunk, frame, turnFrame, (gpu, pass) => {
      rows()?.drawRange(
        gpu,
        from - base,
        to - base,
        frame.zoom,
        frame.projectionData,
        texture,
        factors,
        draped,
        false,
        motion.motionOf(groupCache, chunk),
        pass,
      );
      this.host.record(cache, groupCache, chunk.range.kind, from, to);
    });
  }

  /**
   * Draws the points of the rows `[from, to)` of a group that a chunk of the frames the drape does
   * not paint holds, on a frame it paints, on each turn in view (tested against the terrain)
   */
  drawOtherSide(
    cache: LayerCache,
    groupCache: GroupCache,
    chunk: RowsChunkState,
    from: number,
    to: number,
    frame: TableLayerFrame,
    turnFrame: TableTurnFrame,
    texture: RowStateTexture,
    factors: RetainedDrawFactors,
  ): void {
    const base = chunk.range.from;
    this.eachTurn(groupCache, chunk, frame, turnFrame, (gpu, pass) => {
      this.host
        .rows()
        ?.drawRange(
          gpu,
          from - base,
          to - base,
          frame.zoom,
          frame.projectionData,
          texture,
          factors,
          true,
          true,
          undefined,
          pass,
        );
      this.host.record(cache, groupCache, 'rows', from, to);
    });
  }

  /**
   * Calls `draw` for each turn a chunk is in view on, with where the draw puts it. Without the range
   * of the frame or the camera of the stored copy it is called once, for a draw from the camera of
   * the copy
   */
  private eachTurn(
    groupCache: GroupCache,
    chunk: RowsChunkState,
    frame: TableLayerFrame,
    turnFrame: TableTurnFrame,
    draw: (gpu: RowsChunk, pass?: RowsPass) => void,
  ): void {
    const gpu = chunk.batches;
    if (!gpu) return;
    const turns = this.host.motion.turnsOf(groupCache, chunk, turnFrame);
    if (turns.length === 0) return;
    const { baseCamera } = frame;
    const { range, shift } = turnFrame;
    if (!range || !baseCamera) {
      draw(gpu);
      return;
    }
    this.pass ??= { origin: [0, 0], mode: range.mode, b: 0, kMinusB: 0, side: 0, baseCamera };
    const pass = this.pass;
    const share =
      range.mode === 'copies' ? copyShares(range).find((copy) => copy.shift === shift) : undefined;
    pass.mode = range.mode;
    pass.side = share?.side ?? 0;
    pass.baseCamera = baseCamera;
    // The antimeridian in view: the edge the parts of the two copies share
    const line = share && pass.side !== 0 ? (pass.side < 0 ? share.east : share.west) : null;
    const [lng, lat] = gpu.data.origin;
    for (const turn of turns) {
      pass.origin[0] = lng + 360 * turn;
      pass.origin[1] = lat;
      pass.b = line === null ? 0 : pass.origin[0] - line;
      pass.kMinusB = line === null ? 0 : range.center - line;
      draw(gpu, pass);
    }
  }

  /**
   * Writes the coordinates `[from, to)` of a row that keeps its shape into its place in a chunk, its
   * instances left as they are
   *
   * @param local The row in the chunk
   * @returns false when a part of the row is on another turn than the one its instances carry (or
   *   the row is on more than one): the whole row is to be written
   */
  writePositions(
    gpu: RowsChunk,
    group: RowGroup,
    row: number,
    local: number,
    from: number,
    to: number,
    context: RowsPackContext,
  ): boolean {
    if (to <= from) return true;
    const { data } = gpu;
    const first = data.coordFirst[local];
    const at = new Float32Array(2);
    const emit = (coord: number, x: number, y: number): void => {
      at[0] = x;
      at[1] = y;
      this.host.rows()?.patchCoords(gpu, first + coord, at, 1);
    };
    const draft = new RowCoordsDraft(from, to, emit, data.turns[local]);
    collectRow(group, row, 0, draft, data.origin, context);
    if (draft.refused) return false;
    widenPacked(data, draft.packedBounds, draft.partHalfWidth);
    return true;
  }
}
