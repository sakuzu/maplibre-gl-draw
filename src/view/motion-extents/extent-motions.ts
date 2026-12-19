// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the edge pass of the extents (`extent-pass.ts`) reads of the motion of the sets in the
 * drawing of the layers (`layer/table-motion.ts`): the two parts of the stack of operations of each
 * set (`stackParts`), the rows the program of the rows moves by it, and the chunks the pass draws
 *
 * The chunks are those that hold a row of a set the pass writes, or a row of a sketch that moves
 * rows without a set (its rows are packed as they are drawn, and their bytes name no set: the
 * chunks are looked up from the rows the sketch names). The rows listed are kept until the rows as
 * placed change (`PlacedRows.revision`), so that the work is that of the rows of those sketches,
 * when one of them changes.
 *
 * @internal
 */

import type { BBox } from '../../geometry/types.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import type { GroupCache, TableChunk } from '../layer/table-retained.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import type { RowStateTexture } from '../renderers/row-state.js';
import type { RowsChunk } from '../renderers/rows/rows-renderer.js';
import { NO_ROWS_MOTION, type RowsMotion } from '../renderers/rows/rows-uniforms.js';
import { type StackParts, stackParts } from '../sketch/drawn-inverse.js';
import type { PlacedRows, SetMotion } from '../sketch/drawn-shapes.js';

/**
 * The motion of a set the edge pass of the extents moves its rows by: its operation over the moves
 * stacked under it, and the point it falls back to (`SetMotion`)
 *
 * @internal
 */
export type ExtentSetMotion = Pick<SetMotion, 'operation' | 'under' | 'fallback'>;

/**
 * A chunk the edge pass of the extents draws: its layer, its group, whether a row of the group may
 * be framed, the chunk on the GPU, the texture of the state of the rows of its group, and the state
 * of the chunk, which names it whatever batches it has, with the generation of what they hold
 * (`content`, not raised by a build for a new origin only)
 *
 * @internal
 */
export type ExtentChunkVisitor = (
  layerId: string,
  group: RowGroup,
  framed: boolean,
  chunk: RowsChunk,
  state: RowStateTexture,
  held: { readonly content: number; readonly bounds: BBox },
) => void;

/**
 * The stack of operations of a set split after its last scaling, and the point its motion falls
 * back to
 *
 * @internal
 */
export interface ExtentSetParts extends StackParts {
  readonly fallback: readonly [number, number];
}

/** The rows of the sketches without a set, by their groups, for a revision of the rows as placed */
interface RowsWithoutSet {
  readonly revision: number;
  readonly rows: ReadonlyMap<RowGroup, Int32Array>;
}

/** Whether one of the rows of a list (in order) is within `[from, to)` */
function holdsRow(rows: Int32Array, from: number, to: number): boolean {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((rows[middle] as number) < from) low = middle + 1;
    else high = middle;
  }
  return low < rows.length && (rows[low] as number) < to;
}

/** The groups of rows of a layer drawn */
interface ExtentLayer {
  readonly groups: ReadonlyMap<unknown, GroupCache>;
  readonly extras: ReadonlyMap<unknown, GroupCache>;
}

/**
 * The motion of the sets in the drawing of the layers, as it is read here
 *
 * @internal
 */
export interface ExtentMotionSource {
  /** The rows as they are placed (null for the rows as drawn, which no sketch moves) */
  readonly placed: PlacedRows | null;
  /** What is kept of the layers drawn */
  layers(): ReadonlyMap<string, ExtentLayer>;
  /** Whether a row of a group may be framed (selected, or of a set framed in a color) */
  mayFrame(groupCache: GroupCache): boolean;
  /** The count of the changes of the bytes of the rows the pass reads */
  states(): number;
  /** The count of the changes of the bytes of the rows the gathering pass reads */
  gatherStates(): number;
  /** The byte of the state of a row of a group, as it is written (0 for a group not drawn) */
  byteOf(group: RowGroup, row: number): number;
  /** Whether the program of the rows moves rows (in one draw, on the flat map, with a camera) */
  moves(): boolean;
  /**
   * The motion the drawing moves the rows of a set by now (a set no sketch holds any more keeps the
   * motion it was drawn with while rows written that wait for their chunks name it); null for a set
   * without one
   */
  motionOf(set: number): ExtentSetMotion | null;
  /** The sets the program of the rows does not read (bit s for set s), by the kind of the rows */
  unread(): { readonly all: number; readonly shapes: number; readonly dashed: number };
  /** The sets of the rows of a chunk (bit s for set s) */
  maskOf(groupCache: GroupCache, chunk: TableChunk): number;
}

/**
 * The set of motion an aggregate leans with (6.3): the only one the rows of the aggregate are in,
 * when its stack turns; 0 for an aggregate with rows of no set or of several, or of a set that does
 * not turn, whose box is level
 *
 * @param counts The rows of the aggregate by their set of motion (the index 0: the rows of no set)
 * @param turns The sets whose stack turns (bit s for set s; `ExtentMotions.held`)
 * @internal
 */
export function tiltingSet(counts: ArrayLike<number>, turns: number): number {
  let only = 0;
  for (let set = 0; set <= MOTION_SETS; set++) {
    if ((counts[set] ?? 0) <= 0) continue;
    if (set === 0 || only !== 0) return 0;
    only = set;
  }
  return ((turns >> only) & 1) !== 0 ? only : 0;
}

/**
 * The motion of the sets in the drawing of the layers, as the edge pass of the extents reads it
 *
 * @internal
 */
export class ExtentMotions {
  /** The rows of the sketches without a set as they were last listed */
  private listed: RowsWithoutSet | null = null;

  constructor(private readonly source: ExtentMotionSource) {}

  /**
   * The stack of operations of a set as the drawing moves its rows by it now, split after its last
   * scaling (6.3); null for a set without one
   */
  partsOf(set: number): ExtentSetParts | null {
    const motion = this.source.motionOf(set);
    if (!motion) return null;
    return { ...stackParts([...motion.under, motion.operation]), fallback: motion.fallback };
  }

  /**
   * The sets whose rows the drawing moves with the program of the rows (bit s for set s), those of
   * them it moves for a row that keeps its shape and for a dashed or dotted row: the sets with a
   * motion now, with what the drawing reads as the last frame decided it
   */
  reads(): Pick<RowsMotion, 'sets' | 'shapes' | 'dashed'> {
    if (!this.source.moves()) return NO_ROWS_MOTION;
    const unread = this.source.unread();
    let sets = 0;
    for (let set = 1; set <= MOTION_SETS; set++) if (this.source.motionOf(set)) sets |= 1 << set;
    sets &= ~unread.all;
    return { sets, shapes: sets & ~unread.shapes, dashed: sets & ~unread.dashed };
  }

  /** The count of the changes of the bytes of the rows the edge pass of the extents reads */
  get states(): number {
    return this.source.states();
  }

  /** The count of the changes of the bytes of the rows the gathering pass of the extents reads */
  get gatherStates(): number {
    return this.source.gatherStates();
  }

  /** The byte of the state of a row of a group, as it is written (0 for a group not drawn) */
  byteOf(group: RowGroup, row: number): number {
    return this.source.byteOf(group, row);
  }

  /** The rows as they are placed (null for the rows as drawn, which no sketch moves) */
  get placed(): PlacedRows | null {
    return this.source.placed;
  }

  /** Whether a sketch moves rows without a set */
  get withoutSet(): boolean {
    return this.rowsWithoutSet().size > 0;
  }

  /** The sets a sketch holds now (bit s for set s), and those of them whose stack turns */
  held(): { readonly sets: number; readonly turns: number } {
    let sets = 0;
    let turns = 0;
    for (let set = 1; set <= MOTION_SETS; set++) {
      if (!this.source.placed?.setMotionOf(set)) continue;
      sets |= 1 << set;
      if (this.partsOf(set)?.turns) turns |= 1 << set;
    }
    return { sets, turns };
  }

  /** The rows of the sketches that move rows without a set, by their groups, each list in order */
  rowsWithoutSet(): ReadonlyMap<RowGroup, Int32Array> {
    const { placed } = this.source;
    const revision = placed?.revision ?? 0;
    if (this.listed?.revision === revision) return this.listed.rows;
    const lists = new Map<RowGroup, number[]>();
    for (const refs of placed?.rowsWithoutSet() ?? []) {
      for (const ref of refs) {
        const place = placed?.placeOf(ref);
        if (!place) continue;
        const held = lists.get(place.group);
        if (held) held.push(place.row);
        else lists.set(place.group, [place.row]);
      }
    }
    const rows = new Map<RowGroup, Int32Array>();
    for (const [group, list] of lists) rows.set(group, Int32Array.from(list).sort());
    this.listed = { revision, rows };
    return rows;
  }

  /**
   * Calls `fn` with the chunks the edge pass of the extents draws (6.6): the chunks of rows drawn in
   * one draw, written to the GPU, that hold a row of one of `sets` or of a sketch without a set, in
   * view or not: those of the side of the frames drawn now, and those of the other side (of the
   * frames the drape paints, or of the others) that hold their rows as they are written. The chunks
   * of the cut before, drawn while those of the new cut are built, are left out (they may hold an
   * older shape of their rows)
   */
  forEachChunk(sets: number, fn: ExtentChunkVisitor): void {
    const without = this.rowsWithoutSet();
    if (sets === 0 && without.size === 0) return;
    const source = this.source;
    for (const [layerId, cache] of source.layers()) {
      for (const groups of [cache.groups.values(), cache.extras.values()]) {
        for (const groupCache of groups) {
          const { group, texture, other } = groupCache;
          if (!texture) continue;
          const rows = without.get(group);
          let framed: boolean | undefined;
          for (const chunks of [groupCache.chunks, other?.chunks]) {
            for (const chunk of chunks ?? []) {
              if (chunk.type !== 'rows' || (chunks === other?.chunks && chunk.stale)) continue;
              const gpu = chunk.batches;
              if (!gpu?.uploaded || gpu.disposed) continue;
              if (
                (source.maskOf(groupCache, chunk) & sets) === 0 &&
                !(rows && holdsRow(rows, chunk.range.from, chunk.range.to))
              ) {
                continue;
              }
              framed ??= source.mayFrame(groupCache);
              fn(layerId, group, framed, gpu, texture, chunk);
            }
          }
        }
      }
    }
  }
}
