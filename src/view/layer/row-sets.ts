// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What is kept for a group of rows drawn from GPU chunks (`RowSet`): its chunks, on one side or on
 * two (`row-chunks.ts`), what they were cut for, and the frames that drew them
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import type { RowsChunk } from '../renderers/rows/rows-renderer.js';
import type { RetainedChunkState } from '../retained/chunk-scheduler.js';
import type { TableLayerSurface } from './row-chunk-cuts.js';
import type { RowsToDraw } from './rows-to-draw.js';
import type { KindBatch } from './table-kinds.js';
import type { OrderedChunkRange } from './table-partition.js';

/**
 * The whole world: the view before the first pass
 *
 * @internal
 */
export function world(): BBox {
  return [-540, -90, 540, 90];
}

/**
 * The last frame that drew something, and the one that did before it
 *
 * @internal
 */
export class DrawnFrames {
  private last = -1;
  private before = -1;

  mark(frame: number): void {
    if (this.last === frame) return;
    this.before = this.last;
    this.last = frame;
  }

  /** Whether the frame before `frame` drew it, once `frame` has drawn it too or not */
  inFrameBefore(frame: number): boolean {
    return (this.last === frame ? this.before : this.last) === frame - 1;
  }
}

/**
 * A chunk of rows of every kind drawn in one draw
 *
 * @internal
 */
export interface RowsChunkState extends RetainedChunkState<RowsChunk> {
  readonly type: 'rows';
  readonly range: OrderedChunkRange;
  /** Whether it is one of the frames the analytic drape paints */
  readonly draped: boolean;
  /** Whether the kind of its rows was looked at (a range given is not built before) */
  readonly seen: boolean;
  /**
   * The rows written in place since its build started (null for none): written into the batches
   * drawn, and again into the batches built before they are swapped in (6.6)
   */
  written: Set<number> | null;
  /**
   * The frames that drew it, for a chunk of the frames the drape paints (none until one does): those
   * of its set, for one that takes the place of chunks drawn
   */
  drawnIn?: DrawnFrames;
}

/**
 * A chunk of rows of one kind (the drawing by kind)
 *
 * @internal
 */
export interface KindChunkState extends RetainedChunkState<KindBatch> {
  readonly type: 'retained';
  readonly range: OrderedChunkRange;
}

/** A chunk of rows drawn one at a time */
interface AtOnceChunk {
  readonly type: 'immediate';
  readonly range: OrderedChunkRange;
  /** Whether it is one of the frames the analytic drape paints */
  readonly draped: boolean;
}

/** @internal */
export type RowChunk = RowsChunkState | KindChunkState | AtOnceChunk;

/**
 * Whether the batches of a chunk were refused for the share of the parts that give way
 *
 * @internal
 */
export function isRefused(chunk: RowChunk): boolean {
  return chunk.type === 'rows' && chunk.batches !== null && chunk.batches.refused > 0;
}

/**
 * The ways the rows are drawn: in one draw, by kind, or draped (on the terrain, in the band of the
 * analytic drape: the polygons, the lines and the images are on the drape, the points drawn in one
 * draw, the other rows at once; `draped-at-once` where the program of the drawing in one draw
 * cannot be made, the points at once too)
 *
 * @internal
 */
export type RowsDrawing = 'one-draw' | 'by-kind' | 'draped' | 'draped-at-once';

/** Whether a drawing is one of the frames the analytic drape paints */
export function isDraped(drawing: RowsDrawing | null): boolean {
  return drawing === 'draped' || drawing === 'draped-at-once';
}

/**
 * The types of the rows the analytic drape draws, and the pictures it pastes on the ground
 *
 * @internal
 */
export const DRAPED_TYPES: ReadonlySet<string> = new Set([
  'Polygon',
  'MultiPolygon',
  'LineString',
  'MultiLineString',
  'Freehand',
  'Image',
]);

/**
 * What the chunks of a set are cut for: its drawing, the kind of its surface, and the generation of
 * the classification of its rows (it advances whenever they are to be cut again)
 *
 * @internal
 */
export interface RowsCut {
  readonly drawing: RowsDrawing;
  readonly surfaceKind: TableLayerSurface['kind'];
  readonly generation: number;
}

/**
 * The chunks of a set for the frames the drape paints or for the others, and what they were cut for
 *
 * @internal
 */
export interface RowSetSide {
  /** The chunks of the drawing (null until it is used) */
  chunks: RowChunk[] | null;
  /** The drawing the chunks are of */
  drawing: RowsDrawing | null;
  /** The surface the chunks were cut for */
  surfaceKind: TableLayerSurface['kind'];
  /** The generation of the classification the chunks were cut with */
  generation: number;
  /** The chunks of the cut before, drawn until the chunks of the new cut are built in view */
  retiring: RowChunk[] | null;
  /** Whether its chunks in view have been built once */
  shown: boolean;
}

/**
 * The frames that drew rows of a set of two sides: a side that takes over from rows the frame
 * before drew is built in the frame when it cannot draw them yet
 *
 * @internal
 */
export class RowSetDrawn {
  /** The frames the drape does not paint, and those it paints, that drew rows of the chunks */
  private readonly others = new DrawnFrames();
  private readonly draped = new DrawnFrames();
  /** The frames the drape painted: it paints the rows it draws without a chunk of them */
  private readonly painted = new DrawnFrames();

  /** Records that a frame drew rows of the set, from its chunks or one at a time */
  drew(frame: number, draped: boolean): void {
    (draped ? this.draped : this.others).mark(frame);
  }

  /** Records that the drape paints a frame */
  paints(frame: number): void {
    this.painted.mark(frame);
  }

  /** Records that a frame drew the rows of the set, and of its chunks, in the sets it replaces */
  tookPlace(frame: number, draped: boolean, chunks: readonly RowChunk[]): void {
    this.drew(frame, draped);
    if (draped) this.paints(frame);
    this.inherit(chunks);
  }

  /** Has chunks that take the place of drawn ones go by the frames that drew the set */
  inherit(chunks: readonly RowChunk[]): void {
    for (const chunk of chunks) {
      if (chunk.type === 'rows' && chunk.draped) chunk.drawnIn = this.draped;
    }
  }

  /**
   * Whether the frame before drew rows of the set on the other side than the one of this frame
   *
   * @param holdsDraped Whether the drape paints a row of the set (asked when it stopped painting)
   */
  onOtherSide(frame: number, draped: boolean, holdsDraped: () => boolean): boolean {
    if (draped) return this.others.inFrameBefore(frame);
    if (this.draped.inFrameBefore(frame)) return true;
    return this.painted.inFrameBefore(frame) && holdsDraped();
  }
}

/**
 * The chunks kept for a group of rows: a set draws with the fields of one side, and keeps the other
 * side apart (`other`)
 *
 * @internal
 */
export interface RowSet<G extends object> extends RowSetSide {
  readonly group: G;
  /**
   * The chunks of the side not drawn now: those of the frames the drape paints while the others
   * are drawn, or the other way round (null for none)
   */
  other: RowSetSide | null;
  readonly drawnIn: RowSetDrawn;
  /** Whether its chunks are built whatever the budget (`RowChunks.buildWhole`) */
  whole?: boolean;
}

/** A side of a set before its first cut */
export function newRowSetSide(): RowSetSide {
  return {
    chunks: null,
    drawing: null,
    surfaceKind: 'flat',
    generation: -1,
    retiring: null,
    shown: false,
  };
}

/**
 * The fields of the side a set draws, apart from the set
 *
 * @internal
 */
export function sideOf({ chunks, drawing, surfaceKind, generation, retiring, shown }: RowSetSide) {
  return { chunks, drawing, surfaceKind, generation, retiring, shown };
}

/**
 * The origin of a chunk built at once: the center of its extent
 *
 * @internal
 */
export function centerOf(bounds: BBox): [number, number] {
  return [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
}

/**
 * The rows as a chunk of the points of the frames the drape paints is packed from them: the rows
 * the drape paints have no geometry there (they join the chunk and draw nothing in it)
 *
 * @internal
 */
export function withoutDrapedRows<G extends object>(rows: RowsToDraw<G>): RowsToDraw<G> {
  return {
    hasGeometry: (group, row) =>
      rows.hasGeometry(group, row) && !DRAPED_TYPES.has(rows.typeOf(group, row)),
    lengthOf: (group) => rows.lengthOf(group),
    typeOf: (group, row) => rows.typeOf(group, row),
    geometryOf: (group, row) => rows.geometryOf(group, row),
    boxOf: (group, row, out) => rows.boxOf(group, row, out),
    numberOf: (group, row, key) => rows.numberOf(group, row, key),
    attributeOf: (group, row, key) => rows.attributeOf(group, row, key),
    styleNumberOf: (group, row) => rows.styleNumberOf(group, row),
    styleOf: (number) => rows.styleOf(number),
    styleEpochOf: (number) => rows.styleEpochOf(number),
    pictureNumberOf: (group, row) => rows.pictureNumberOf(group, row),
    featureIdOf: (group, row) => rows.featureIdOf(group, row),
    get layerZoom() {
      return rows.layerZoom;
    },
  };
}
