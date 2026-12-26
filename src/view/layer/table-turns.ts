// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing of the chunks of rows on the turns they are in view on, and the writes in place of
 * the positions of their rows (`RowChunks`)
 *
 * On the flat map a chunk is drawn once for each turn that brings it into the part of the view the
 * pass draws (`RowChunksHost.turnsOf`), from its origin moved by the turn, and the shader drops what
 * lies on the other side of the antimeridian (`RowsPass`). On a frame drawn once it is drawn once,
 * and the shader takes back the turn of each part.
 */

import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import type { RowStateTexture } from '../renderers/row-state.js';
import { widenPacked } from '../renderers/rows/rows-format.js';
import type { DrawnPictures } from '../renderers/rows/rows-pictures.js';
import type { RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RowsPass } from '../renderers/rows/rows-turns.js';
import type { RowsMotion } from '../renderers/rows/rows-uniforms.js';
import { copyShares } from '../viewport.js';
import type { RowChunksPass } from './row-chunks.js';
import type { RowsChunkState } from './row-sets.js';
import { RowCoordsDraft } from './rows-draft.js';
import { collectRow, type RowsPackContext } from './table-collect.js';
import type { GroupCache } from './table-group-cache.js';
import type { TableRunKind } from './table-partition.js';
import type { TableTurnFrame } from './table-view-turns.js';

/**
 * What the drawing by turns reads of the drawing of the chunks
 *
 * @typeParam S The set of chunks a chunk is of
 * @internal
 */
export interface TableTurnsHost<S> {
  /** The renderer of the chunks of rows (null before the first frame) */
  rows(): RowsRenderer | null;
  /** The turns a chunk is in view on in a frame */
  turnsOf(set: S, chunk: RowsChunkState, frame: TableTurnFrame): readonly number[];
  /** The motions a chunk is drawn with (none when undefined) */
  motionOf(set: S, chunk: RowsChunkState): RowsMotion | undefined;
  /** What the pictures of the points of a set are drawn from (null for none) */
  picturesOf(set: S): DrawnPictures | null;
  /** Records a range drawn, for the tests */
  record(set: S, kind: TableRunKind, from: number, to: number): void;
}

/**
 * The drawing of the chunks of rows on their turns
 *
 * @internal
 */
export class TableTurns<S = GroupCache> {
  /** What a draw is given of its turn (made with the first one, written again for each) */
  private turn: RowsPass | null = null;

  constructor(private readonly host: TableTurnsHost<S>) {}

  /** Draws the rows `[from, to)` of a set that a chunk of rows holds, on each turn in view */
  drawRows(
    set: S,
    chunk: RowsChunkState,
    from: number,
    to: number,
    pass: RowChunksPass,
    texture: RowStateTexture,
  ): void {
    const { host } = this;
    const base = chunk.range.from;
    this.eachTurn(set, chunk, pass, (gpu, turn) => {
      host
        .rows()
        ?.drawRange(
          gpu,
          from - base,
          to - base,
          pass.zoom,
          pass.projectionData,
          texture,
          pass.factors,
          chunk.draped,
          false,
          host.motionOf(set, chunk),
          turn,
          host.picturesOf(set),
        );
      host.record(set, chunk.range.kind, from, to);
    });
  }

  /**
   * Draws the points of the rows `[from, to)` of a set that a chunk of the frames the drape does
   * not paint holds, on a frame it paints, on each turn in view (tested against the terrain)
   */
  drawOtherSide(
    set: S,
    chunk: RowsChunkState,
    from: number,
    to: number,
    pass: RowChunksPass,
    texture: RowStateTexture,
  ): void {
    const { host } = this;
    const base = chunk.range.from;
    this.eachTurn(set, chunk, pass, (gpu, turn) => {
      host
        .rows()
        ?.drawRange(
          gpu,
          from - base,
          to - base,
          pass.zoom,
          pass.projectionData,
          texture,
          pass.factors,
          true,
          true,
          undefined,
          turn,
          host.picturesOf(set),
        );
      host.record(set, 'rows', from, to);
    });
  }

  /**
   * Calls `draw` for each turn a chunk is in view on, with where the draw puts it. Without the range
   * of the frame or the camera of the stored copy it is called once, for a draw from the camera of
   * the copy
   */
  private eachTurn(
    set: S,
    chunk: RowsChunkState,
    pass: RowChunksPass,
    draw: (gpu: RowsChunk, turn?: RowsPass) => void,
  ): void {
    const gpu = chunk.batches;
    if (!gpu) return;
    const turns = this.host.turnsOf(set, chunk, pass);
    if (turns.length === 0) return;
    const { baseCamera, range, shift } = pass;
    if (!range || !baseCamera) {
      draw(gpu);
      return;
    }
    this.turn ??= { origin: [0, 0], mode: range.mode, b: 0, kMinusB: 0, side: 0, baseCamera };
    const drawn = this.turn;
    const share =
      range.mode === 'copies' ? copyShares(range).find((copy) => copy.shift === shift) : undefined;
    drawn.mode = range.mode;
    drawn.side = share?.side ?? 0;
    drawn.baseCamera = baseCamera;
    // The antimeridian in view: the edge the parts of the two copies share
    const line = share && drawn.side !== 0 ? (drawn.side < 0 ? share.east : share.west) : null;
    const [lng, lat] = gpu.data.origin;
    for (const turn of turns) {
      drawn.origin[0] = lng + 360 * turn;
      drawn.origin[1] = lat;
      drawn.b = line === null ? 0 : drawn.origin[0] - line;
      drawn.kMinusB = line === null ? 0 : range.center - line;
      draw(gpu, drawn);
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
