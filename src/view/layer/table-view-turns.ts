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
import type { InverseRegion } from '../sketch/drawn-inverse.js';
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
export function storedViews(frame: TableTurnFrame, rows: boolean): readonly BBox[] {
  const { bounds, range, shift } = frame;
  if (!range || (!rows && shift !== undefined)) return [bounds];
  if (range.mode === 'copies')
    return copyShares(range).map((copy) => copyBounds(range, copy.shift));
  const { minX, minY, maxX, maxY } = range.box;
  return [[minX, minY, maxX, maxY]];
}

/** What the turns of a chunk of rows are counted from */
interface PackedChunk {
  /** The extent of the rows as written, at their stored longitudes */
  readonly bounds: BBox;
  readonly batches: {
    readonly data: { readonly packedBounds: ArrayLike<number> };
    readonly refused: number;
  } | null;
  readonly stale: boolean;
  readonly written: ReadonlySet<number> | null;
}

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
 * Adds the turns on which a box meets the part of the view a copy of the world draws (the whole
 * view without a shift)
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
  shift: number | undefined,
  reach: readonly [number, number],
  out: number[],
): void {
  if (!(box[1] <= range.north && box[3] >= range.south)) return;
  if (shift === undefined) {
    addTurns(turnRange(box, range.west, range.east, 'both'), 0, reach, out);
    return;
  }
  const share = copyShares(range).find((copy) => copy.shift === shift);
  if (!share) return;
  const { side, east } = share;
  const west = side > 0 ? share.west - ANTIMERIDIAN_MARGIN : share.west;
  addTurns(turnRange(box, west, east, side < 0 ? 'west' : 'both'), 0, reach, out);
}

/**
 * Adds the turns on which a box meets the view of a copy written back by the inverse of the motion
 * of a set, widened as `regionMeets` widens it
 *
 * @param width How much more the region is widened (`widthOf`)
 * @param bounds The view on the copy, in stored longitudes (`copyBounds`)
 * @param shift The shift of the copy (the turns are those of the view, whichever pass draws them)
 * @param reach The turns the pass may draw on
 * @internal
 */
export function addRegionTurns(
  region: InverseRegion,
  width: number,
  bounds: BBox,
  box: ArrayLike<number>,
  shift: number,
  reach: readonly [number, number],
  out: number[],
): void {
  const grown = region.margin + 2 * width;
  const { minX, minY, maxX, maxY } = region.box;
  if (!(box[1] <= maxY + grown && box[3] >= minY - grown)) return;
  const add = (turns: number): void => {
    const west = minX - grown + 360 * turns;
    addTurns(turnRange(box, west, maxX + grown + 360 * turns, 'both'), shift / 360, reach, out);
  };
  add(0);
  // A motion near half a turn long: the drawing takes each position moved on the turn nearest to
  // where it was, which may be another one than that of the region
  if (maxX - bounds[0] >= 180 || bounds[2] - minX >= 180) {
    add(-1);
    add(1);
  }
}

/**
 * Adds the turns of a box whose rows may be moved anywhere: those on which it meets the view
 * widened by a turn to the west and to the east (the latitudes are not compared)
 *
 * @internal
 */
export function addUnboundedTurns(
  box: ArrayLike<number>,
  range: ViewRange,
  reach: readonly [number, number],
  out: number[],
): void {
  addTurns(turnRange(box, range.west - 360, range.east + 360, 'both'), 0, reach, out);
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
 * Takes the region a view is written back to by the motion of a set, and how much more it is widened
 * (`widthOf`), or null for rows that may be moved anywhere; true ends the walk of the sets
 *
 * @internal
 */
export type RegionVisit = (region: InverseRegion | null, width: number) => boolean;

/**
 * Calls `visit` for the motions of the rows of a chunk, for the size of a box and a view on a copy
 * of the world
 *
 * @returns Whether a call returned true
 * @internal
 */
export type MovedViews = (box: ArrayLike<number>, view: BBox, visit: RegionVisit) => boolean;

/**
 * Lists the turns a chunk of rows is drawn on in a view narrower than the world: where its rows are,
 * and where the sets of motion move them
 *
 * @param shift The shift of the copy of the pass (undefined before the passes: the whole view)
 * @param moved The views written back by the motions of its rows (null when none moves)
 * @param out Takes the turns, in ascending order, each once
 * @internal
 */
export function listChunkTurns(
  chunk: PackedChunk,
  range: ViewRange,
  shift: number | undefined,
  moved: MovedViews | null,
  out: number[],
): void {
  const reach = turnReach(range, shift);
  for (const box of chunkBoxes(chunk)) {
    addBoxTurns(box, range, shift, reach, out);
    if (!moved) continue;
    // The views of every copy, whichever the pass draws: no two passes read the turns differently
    for (const copy of copyShares(range)) {
      const view = copyBounds(range, copy.shift);
      moved(box, view, (region, width) => {
        if (region) addRegionTurns(region, width, view, box, copy.shift, reach, out);
        else addUnboundedTurns(box, range, reach, out);
        return false;
      });
    }
  }
  orderTurns(out);
}
