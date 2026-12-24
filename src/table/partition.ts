// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The cutting of the rows of a dataset into chunks, in the order of the rows
 *
 * A pure function over typed arrays: it depends on neither the features, nor maplibre, nor
 * WebGL, so it runs in a Worker as well (`prepareTable` calls it there). Both kinds of contents
 * use it: the features (`dataset/source.ts` computes the per-row arrays from them) and the tables
 * (`prepare.ts`).
 *
 * A chunk is a run of rows: the chunks drawn one after the other, and the rows of each in their
 * order, draw every row over those before it, wherever they overlap. The rows are taken from the
 * first, and a chunk ends where one more row would take it over the target number of rows or of
 * vertices, and where a segment of the rows does (`DATASET_SEGMENT_ROWS`).
 */

/**
 * Target number of features per chunk
 *
 * A chunk is also "the unit of work built in one frame". With terrain, building a chunk includes
 * the subdivision and takes 0.2 to 0.5 seconds for 500 features (measured). Lowering the count
 * makes the hitch per frame smaller at the cost of more draw calls. 96 was taken from "about
 * 50 ms per chunk with terrain" (it was lowered from 192 because building got heavier once the
 * step was matched to the real mesh of the tiles).
 *
 * @internal
 */
export const CHUNK_TARGET_SIZE = 96;

/**
 * Target number of vertices per chunk
 *
 * Cutting by the count alone lets a single feature such as a municipal boundary with 130,000
 * vertices bring in the work of dozens of features. Measured, building the chunk that contained
 * that one feature (63 features, 226,000 vertices in total) took 1.4 seconds even with the
 * terrain off. A chunk is "the unit of work built in one frame", so it is cut by the number of
 * vertices as well.
 *
 * 40,000 was taken from "about 0.2 seconds per chunk with the terrain off". A feature that
 * exceeds it on its own cannot be split any further, so it becomes a chunk of that one feature.
 *
 * @internal
 */
export const CHUNK_TARGET_VERTICES = 40_000;

/**
 * Target number of features per chunk for a large dataset
 *
 * @internal
 */
export const LARGE_CHUNK_TARGET_SIZE = 4096;

/**
 * The count at which the target number is raised
 *
 * @internal
 */
export const LARGE_DATASET_THRESHOLD = 50_000;

/**
 * The number of rows of a segment of a dataset
 *
 * The rows are drawn a segment at a time: an instance on the GPU carries the number of its row, and
 * has room for 2^21 of them (`ROWS_KIND_SHIFT` of `view/renderers/rows/rows-format.ts`). No chunk
 * holds rows of two segments.
 *
 * @internal
 */
export const DATASET_SEGMENT_ROWS = 1 << 20;

/**
 * Returns the target number of features per chunk for the total count of a dataset
 *
 * A chunk is also the unit of drawing, so as their number grows, "switching the program and
 * setting the uniforms" happens that many times per frame. Cutting 260,000 features in steps of
 * 512 gives several hundred visible chunks, and that procedure costs more than the drawing
 * itself.
 *
 * The culling gets coarser, but the bbox intersection of a chunk is cheap per frame and, coarse
 * or not, the total number of vertices the GPU processes does not change (the vertices outside
 * the screen are dropped at the clipping stage). The target number is therefore raised for a
 * large dataset.
 *
 * @internal
 */
export function chunkTargetSizeFor(count: number): number {
  return count > LARGE_DATASET_THRESHOLD ? LARGE_CHUNK_TARGET_SIZE : CHUNK_TARGET_SIZE;
}

/**
 * The chunks of the rows, in flat typed arrays (so that they can be sent between threads without a
 * copy)
 *
 * @internal
 */
export interface PartitionedRows {
  /** Chunk `i` holds the rows from `offsets[i]` to before `offsets[i + 1]` (chunk count + 1) */
  offsets: Int32Array;
  /**
   * The union of the bboxes of the rows of each chunk, `[minX, minY, maxX, maxY]` per chunk (NaN
   * for a chunk whose rows have no geometry)
   */
  bounds: Float64Array;
}

/**
 * Cuts the rows into chunks, in their order
 *
 * A row whose bbox is NaN (a row without a geometry) is held by the chunk of its place: it counts
 * as a row, without a vertex. A row of more vertices than the target is a chunk of its own.
 *
 * @param bounds The bboxes, `[minX, minY, maxX, maxY]` per row
 * @param vertexCounts The number of vertices per row (the estimate of the work)
 * @param targetSize The largest number of rows of a chunk (decided from the number of rows with a
 *   geometry when omitted)
 *
 * @internal
 */
export function partitionRows(
  bounds: Float64Array,
  vertexCounts: ArrayLike<number>,
  targetSize?: number,
): PartitionedRows {
  const rowCount = bounds.length >> 2;
  const target = targetSize ?? chunkTargetSizeFor(countDrawn(bounds));
  const offsets: number[] = [0];
  const boxes: number[] = [];
  let from = 0;
  let vertices = 0;
  let box = emptyBox();
  const close = (to: number): void => {
    offsets.push(to);
    for (const value of box) boxes.push(Number.isFinite(value) ? value : Number.NaN);
    from = to;
    vertices = 0;
    box = emptyBox();
  };
  for (let row = 0; row < rowCount; row++) {
    const at = row * 4;
    const drawn = !Number.isNaN(bounds[at]);
    const more = drawn ? vertexCounts[row] : 0;
    const full = row - from >= target || vertices + more > CHUNK_TARGET_VERTICES;
    if (row > from && (full || row % DATASET_SEGMENT_ROWS === 0)) close(row);
    vertices += more;
    if (!drawn) continue;
    box[0] = Math.min(box[0], bounds[at]);
    box[1] = Math.min(box[1], bounds[at + 1]);
    box[2] = Math.max(box[2], bounds[at + 2]);
    box[3] = Math.max(box[3], bounds[at + 3]);
  }
  if (rowCount > from) close(rowCount);
  return { offsets: Int32Array.from(offsets), bounds: Float64Array.from(boxes) };
}

/** The number of rows with a geometry */
function countDrawn(bounds: Float64Array): number {
  let count = 0;
  for (let at = 0; at < bounds.length; at += 4) if (!Number.isNaN(bounds[at])) count++;
  return count;
}

/** The box of no row */
function emptyBox(): [number, number, number, number] {
  return [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
}
