// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The turns a chunk of rows is drawn on in what a frame shows (`TableMotion.turnsOf`)
 *
 * A chunk drawn on the turn `t` is drawn `360 t` degrees east of where it is packed. The turns
 * counted here are those of the longitudes of the view (`ViewRange`), which are not wrapped: those
 * on which the box of the parts of the chunk, as they are packed, meets what is drawn, where its
 * rows are or where the sets of motion move them from. Each function adds the turns it finds to a
 * list, within the turns a copy may draw at all (`turnReach`), counted only there: a box many turns
 * wide costs no more than another.
 */

import type { BBox } from '../../geometry/types.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { type InverseRegion, regionMeets } from '../sketch/drawn-inverse.js';
import {
  ANTIMERIDIAN_MARGIN,
  copyShares,
  turnRange,
  turnReach,
  type ViewRange,
} from '../viewport.js';

/**
 * What the turns of a chunk are counted for: a pass over one copy of the world, or, before the
 * passes, the whole frame
 *
 * @internal
 */
export interface TableTurnFrame {
  /** The view on one copy of the world, in stored longitudes (the last drawn, before the passes) */
  readonly bounds: BBox;
  /** What the frame shows */
  readonly range?: ViewRange;
  /** How far the stored longitudes are moved on the copy of the pass (none before the passes) */
  readonly shift?: number;
}

/** Whether two boxes meet (touching edges meet) */
export function boxesMeet(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/** The view on a copy of the world, in stored longitudes */
function copyBounds({ west, south, east, north }: ViewRange, shift: number): BBox {
  return [west - shift, south, east - shift, north];
}

/**
 * The views a chunk not drawn by turns is compared with, in stored longitudes: a chunk of rows on
 * a frame drawn once, and a chunk drawn by kind, which each copy draws where it is stored
 *
 * @param rows Whether the chunk is one of rows
 */
function storedViews(frame: TableTurnFrame, rows: boolean): readonly BBox[] {
  const { bounds, range, shift } = frame;
  if (!range || (!rows && shift !== undefined)) return [bounds];
  if (range.mode === 'copies') {
    return copyShares(range).map((copy) => copyBounds(range, copy.shift));
  }
  const { minX, minY, maxX, maxY } = range.box;
  return [[minX, minY, maxX, maxY]];
}

/** What the turns of a chunk of rows are counted from */
interface PackedChunk {
  readonly type: 'rows';
  /** The extent of the rows as written, at their stored longitudes */
  readonly bounds: BBox;
  readonly batches: {
    readonly data: { readonly packedBounds: ArrayLike<number> };
    readonly refused: number;
  } | null;
  readonly stale: boolean;
  readonly written: ReadonlySet<number> | null;
}

/** What the turns of a chunk are counted from: one of rows, one drawn by kind, or one drawn at once */
type TurnedChunk =
  | PackedChunk
  | { readonly type: 'retained'; readonly bounds: BBox }
  | { readonly type: 'immediate' };

/**
 * The boxes the turns of a chunk of rows are counted from: the one of its parts as they are packed,
 * or its extent before it is built. With batches that may not hold a row as it was written (they
 * are to be built again, or could not be put on the GPU), both: a row written into the view brings
 * its chunk there, to be built
 */
function chunkBoxes(chunk: PackedChunk): readonly ArrayLike<number>[] {
  const { batches, bounds } = chunk;
  if (!batches) return [bounds];
  const packed = batches.data.packedBounds;
  return chunk.stale || chunk.written !== null || batches.refused > 0 ? [packed, bounds] : [packed];
}

/** Adds the turns of a range moved by some turns, those within a reach */
function addTurns(
  met: readonly [number, number] | null,
  moved: number,
  reach: readonly [number, number],
  out: number[],
): void {
  if (!met) return;
  const last = Math.min(met[1] + moved, reach[1]);
  for (let turn = Math.max(met[0] + moved, reach[0]); turn <= last; turn++) out.push(turn);
}

/**
 * Adds the turns on which a box meets the part of the view a copy of the world draws
 *
 * A box that ends on the antimeridian, or just west of it, is drawn by the copy east of it too: its
 * rows on the line are kept there (`ANTIMERIDIAN_MARGIN`).
 *
 * @param reach The turns the copy may draw on (`turnReach`)
 * @internal
 */
export function addBoxTurns(
  box: ArrayLike<number>,
  range: ViewRange,
  shift: number,
  reach: readonly [number, number],
  out: number[],
): void {
  if (!(box[1] <= range.north && box[3] >= range.south)) return;
  const share = copyShares(range).find((copy) => copy.shift === shift);
  if (!share) return;
  const { side, east } = share;
  const west = side > 0 ? share.west - ANTIMERIDIAN_MARGIN : share.west;
  addTurns(turnRange(box, west, east, side < 0 ? 'west' : 'both'), 0, reach, out);
}

/** The most a position moved may be from where it was plus the shift of its operation, in degrees */
const HALF_TURN = 180;

/**
 * How far moves stacked under the operation of a set may take its rows from where they are packed,
 * in degrees of longitude
 */
const STACKED_DEGREES = 360;

/**
 * The longitude an operation adds to the one of a position, before the position moved is taken on
 * the turn nearest to it (`MotionFrame.turnsFrom`)
 *
 * @internal
 */
export function lngShiftOf(operation: TransformOperation): number {
  return operation.kind === 'translate' ? operation.to[0] - operation.from[0] : 0;
}

/**
 * Adds the turns on which a box meets the view of a copy written back by the inverse of the motion
 * of a set, widened as `regionMeets` widens it
 *
 * The inverse gives the region on a turn of its own, one or more from the one its rows are on. A
 * position moved is on the turn nearest to where it was plus the shift of the operation, so what
 * is moved into the view was within the view moved back by that shift and widened by half a turn
 * each way: the region is taken on every turn that meets those longitudes, and cut to them.
 *
 * @param width How much more the region is widened (`widthOf`)
 * @param moved The shift of the operation (`lngShiftOf`)
 * @param bounds The view on the copy, in stored longitudes (`copyBounds`)
 * @param shift The shift of the copy (the turns are those of the view, whichever pass draws them)
 * @param reach The turns the pass may draw on
 * @internal
 */
export function addRegionTurns(
  region: InverseRegion,
  width: number,
  moved: number,
  bounds: BBox,
  box: ArrayLike<number>,
  shift: number,
  reach: readonly [number, number],
  out: number[],
): void {
  const grown = region.margin + 2 * width;
  const south = region.box.minY - grown;
  const north = region.box.maxY + grown;
  if (!(box[1] <= north && box[3] >= south)) return;
  const from = bounds[0] - moved - HALF_TURN;
  const to = bounds[2] - moved + HALF_TURN;
  const minX = region.box.minX - grown;
  const maxX = region.box.maxX + grown;
  const met = turnRange([minX, south, maxX, north], from, to, 'both');
  if (!met) return;
  for (let turn = met[0]; turn <= met[1]; turn++) {
    const west = Math.max(minX + 360 * turn, from);
    const east = Math.min(maxX + 360 * turn, to);
    addTurns(turnRange(box, west, east, 'both'), shift / 360, reach, out);
  }
}

/**
 * Adds the turns of a box whose rows have no region: those on which it meets the longitudes its rows
 * may be moved into the view from (the latitudes are not compared)
 *
 * @param moved The shift of the operation (`lngShiftOf`), or null with moves stacked under it
 * @internal
 */
export function addUnboundedTurns(
  box: ArrayLike<number>,
  range: ViewRange,
  moved: number | null,
  reach: readonly [number, number],
  out: number[],
): void {
  const width = moved === null ? STACKED_DEGREES : HALF_TURN;
  const west = range.west - (moved ?? 0) - width;
  addTurns(turnRange(box, west, range.east - (moved ?? 0) + width, 'both'), 0, reach, out);
}

/**
 * Puts turns in ascending order, each once
 *
 * @internal
 */
export function orderTurns(out: number[]): void {
  if (out.length < 2) return;
  out.sort((a, b) => a - b);
  let kept = 1;
  for (let i = 1; i < out.length; i++) if (out[i] !== out[i - 1]) out[kept++] = out[i];
  out.length = kept;
}

/**
 * Takes the region a view is written back to by the motion of a set (null for rows without one), how
 * much more it is widened (`widthOf`), and the shift of the operation (`lngShiftOf`; null with moves
 * stacked under it); true ends the walk of the sets
 *
 * @internal
 */
export type RegionVisit = (
  region: InverseRegion | null,
  width: number,
  moved: number | null,
) => boolean;

/**
 * Calls `visit` for the motions of the rows of a chunk, for the size of a box and a view on a copy
 * of the world
 *
 * @returns Whether a call returned true
 * @internal
 */
export type MovedViews = (box: ArrayLike<number>, view: BBox, visit: RegionVisit) => boolean;

/**
 * Whether the extent of a chunk not drawn by turns, or its rows where the sets of motion move them,
 * meets a view of a frame
 */
function meetsStored(
  chunk: Exclude<TurnedChunk, { type: 'immediate' }>,
  frame: TableTurnFrame,
  moved: MovedViews | null,
): boolean {
  const views = storedViews(frame, chunk.type === 'rows');
  if (views.some((view) => boxesMeet(chunk.bounds, view))) return true;
  if (!moved) return false;
  const held = Float64Array.from(chunk.bounds);
  const met: RegionVisit = (region, width) => !region || regionMeets(region, held, width);
  return views.some((view) => moved(held, view, met));
}

/**
 * Lists the turns a chunk of rows is drawn on in a view narrower than the world: where its rows are,
 * and where the sets of motion move them
 *
 * Without a shift they are those of every copy, each within the turns that copy may draw on: a turn
 * none of the passes draws is not one of them, so a chunk is in view before the passes only when one
 * of them is to build it.
 */
function listChunkTurns(
  chunk: PackedChunk,
  range: ViewRange,
  shift: number | undefined,
  moved: MovedViews | null,
  out: number[],
): void {
  const copies = copyShares(range);
  const reach = turnReach(range, shift);
  for (const box of chunkBoxes(chunk)) {
    for (const copy of copies) {
      if (shift !== undefined && copy.shift !== shift) continue;
      addBoxTurns(box, range, copy.shift, turnReach(range, copy.shift), out);
    }
    if (!moved) continue;
    // The views of every copy, whichever the pass draws: no two passes read the turns differently
    for (const copy of copies) {
      const view = copyBounds(range, copy.shift);
      moved(box, view, (region, width, by) => {
        if (region) addRegionTurns(region, width, by ?? 0, view, box, copy.shift, reach, out);
        else addUnboundedTurns(box, range, by, reach, out);
        return false;
      });
    }
  }
  orderTurns(out);
}

/**
 * Lists the turns a chunk is drawn on in a frame (`TableMotion.turnsOf`): a chunk of rows in a view
 * narrower than the world on each turn that brings it there, any other on the turn 0 or on none
 *
 * @param moved The views written back by the motions of its rows (null when none moves)
 * @param out Takes the turns, in ascending order, each once
 * @internal
 */
export function listTurns(
  chunk: TurnedChunk,
  frame: TableTurnFrame,
  moved: MovedViews | null,
  out: number[],
): void {
  const { range, shift } = frame;
  if (chunk.type === 'rows' && range?.mode === 'copies') {
    listChunkTurns(chunk, range, shift, moved, out);
  } else if (chunk.type === 'immediate' || meetsStored(chunk, frame, moved)) {
    out.push(0);
  }
}
