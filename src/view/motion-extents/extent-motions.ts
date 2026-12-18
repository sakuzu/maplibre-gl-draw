// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the edge pass of the extents (`extent-pass.ts`) reads of the motion of the sets in the
 * drawing of the layers (`layer/table-motion.ts`): the motion of each set, the rows the program of
 * the rows moves by it, and the chunks the pass draws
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
import type { SetMotion } from '../sketch/drawn-shapes.js';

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
  /** What is kept of the layers drawn */
  layers(): ReadonlyMap<string, ExtentLayer>;
  /** Whether a row of a group may be framed (selected, or of a set framed in a color) */
  mayFrame(groupCache: GroupCache): boolean;
  /** The count of the changes of the bytes of the rows the pass reads */
  states(): number;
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
 * The motion of the sets in the drawing of the layers, as the edge pass of the extents reads it
 *
 * @internal
 */
export class ExtentMotions {
  constructor(private readonly source: ExtentMotionSource) {}

  /**
   * The motion of a set the edge pass of the extents moves its rows by (6.6): as the drawing moves
   * them now; null for a set without one
   */
  motionOf(set: number): ExtentSetMotion | null {
    return this.source.motionOf(set);
  }

  /**
   * The sets whose rows the drawing moves (bit s for set s) as the edge pass of the extents reads
   * them, those of them it moves for a row that keeps its shape and for a dashed or dotted row: the
   * sets with a motion now, with what the drawing reads as the last frame decided it
   */
  reads(): Pick<RowsMotion, 'sets' | 'shapes' | 'dashed'> {
    if (!this.source.moves()) return NO_ROWS_MOTION;
    const unread = this.source.unread();
    let sets = 0;
    for (let set = 1; set <= MOTION_SETS; set++) if (this.motionOf(set)) sets |= 1 << set;
    sets &= ~unread.all;
    return { sets, shapes: sets & ~unread.shapes, dashed: sets & ~unread.dashed };
  }

  /** The count of the changes of the bytes of the rows the edge pass of the extents reads */
  get states(): number {
    return this.source.states();
  }

  /**
   * Calls `fn` with the chunks the edge pass of the extents draws (6.6): the chunks of rows drawn in
   * one draw, written to the GPU, that hold a row of one of `sets`, in view or not. The chunks of
   * the cut before, drawn while those of the new cut are built, are left out (they may hold an older
   * shape of their rows)
   */
  forEachChunk(sets: number, fn: ExtentChunkVisitor): void {
    if (sets === 0) return;
    const source = this.source;
    for (const [layerId, cache] of source.layers()) {
      for (const groups of [cache.groups.values(), cache.extras.values()]) {
        for (const groupCache of groups) {
          const texture = groupCache.texture;
          if (!texture || groupCache.drawing !== 'one-draw') continue;
          let framed: boolean | undefined;
          for (const chunk of groupCache.chunks ?? []) {
            if (chunk.type !== 'rows') continue;
            const gpu = chunk.batches;
            if (!gpu?.uploaded || gpu.disposed || (source.maskOf(groupCache, chunk) & sets) === 0) {
              continue;
            }
            framed ??= source.mayFrame(groupCache);
            fn(layerId, groupCache.group, framed, gpu, texture, chunk);
          }
        }
      }
    }
  }
}
