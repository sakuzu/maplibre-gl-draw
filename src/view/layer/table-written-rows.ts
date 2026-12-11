// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The bytes of the state of the rows of a set of motion written in place (6.6)
 *
 * A row of a set moves by the motion of its set from the shape its chunk holds. A part of the
 * write after a release writes its shape where the sketch draws it and takes it out of its set: its
 * new shape and its byte without the set must show in the same frame, or it is drawn where it
 * started, or moved twice. A row written into its place in its chunk has its byte written with
 * it, before the same upload. A row whose chunk keeps drawing what it held (the chunk built again,
 * or a cut of the group before drawn while the new one is built) has its byte wait: it is written
 * when that chunk is swapped for the one built (`adopted`), and its texture written at once, in
 * the frame that draws the new chunk. A row that goes to the delta keeps its set where it is read
 * now: the delta draws it with the byte of now, and its copy here is hidden when it does.
 *
 * The work is that of the rows written, and of the rows waiting of a group when one of its chunks
 * is swapped.
 */

import type { BBox } from '../../geometry/types.js';
import { ROW_WRITE_STATE } from '../../store/built-in/drawn-rows.js';
import { ROW_STATE_MOTION_MASK } from '../renderers/row-state.js';
import type { GroupCache, LayerCache, TableChunk } from './table-retained.js';
import type { TableRowState } from './table-row-state.js';

export interface TableWrittenRowsHost {
  /** What is kept of the layers drawn */
  readonly layers: ReadonlyMap<string, LayerCache>;
  /** The state of the rows of the groups drawn */
  rowState(): Pick<TableRowState, 'writeByte' | 'upload'>;
  /** The rows packed into chunks so far */
  rowsPacked(): number;
  /** Whether a chunk of a group meets a box, where it is or moved by the sets of its rows */
  meets(groupCache: GroupCache, chunk: TableChunk, bounds: BBox): boolean;
}

export class TableWrittenRows {
  /** The rows whose bytes wait, by the group drawn they are in */
  private readonly waiting = new Map<GroupCache, Set<number>>();

  constructor(private readonly host: TableWrittenRowsHost) {}

  /**
   * A row was written in place (in the pass before the main one): its byte is written now, waits
   * for the chunk built again, or (gone to the delta, `fits` false) is left as it is. `packed` is
   * the count of the rows packed before it was written: when it grew, the row was packed into the
   * batches its chunk draws (a chunk to be built again draws them until then)
   */
  written(groupCache: GroupCache, row: number, what: number, fits: boolean, packed: number): void {
    if (groupCache.stateVersion < 0) return;
    if ((groupCache.bytes[row] & ROW_STATE_MOTION_MASK) === 0) {
      if ((what & ROW_WRITE_STATE) !== 0) this.host.rowState().writeByte(groupCache, row);
      return;
    }
    if (!fits) return;
    const into = this.host.rowsPacked() > packed;
    if (groupCache.retiring === null && (into || !drawsAsBefore(groupCache, row))) {
      this.waiting.get(groupCache)?.delete(row);
      this.host.rowState().writeByte(groupCache, row);
      return;
    }
    let rows = this.waiting.get(groupCache);
    if (!rows) {
      rows = new Set();
      this.waiting.set(groupCache, rows);
    }
    rows.add(row);
  }

  /**
   * A chunk of a group was swapped for the one built, or the group draws its new cut (in the main
   * pass, before the chunk is drawn): the bytes of its rows that waited for it are written, and
   * its texture at once
   */
  adopted(groupCache: GroupCache | null): void {
    const rows = groupCache ? this.waiting.get(groupCache) : undefined;
    if (!groupCache || !rows) return;
    if (this.release(groupCache, rows, null)) this.host.rowState().upload(groupCache);
  }

  /**
   * In the pass before the main one: the groups no longer drawn are forgotten (a next version took
   * their places: its bytes are made with the sets of now), and the bytes of the rows whose chunk
   * is out of the view (it is not built there) or no longer drawn as before are written
   */
  settle(): void {
    if (this.waiting.size === 0) return;
    for (const [groupCache, rows] of this.waiting) {
      const cache = this.layerOf(groupCache);
      if (!cache) this.waiting.delete(groupCache);
      else this.release(groupCache, rows, cache.bounds);
    }
  }

  /**
   * Writes the bytes of the rows of a group no longer drawn as before (or out of `bounds`)
   *
   * @returns Whether a byte was written
   */
  private release(groupCache: GroupCache, rows: Set<number>, bounds: BBox | null): boolean {
    const rowState = this.host.rowState();
    let written = false;
    for (const row of rows) {
      if (drawsAsBefore(groupCache, row) && !this.outOfView(groupCache, row, bounds)) continue;
      rows.delete(row);
      if (rowState.writeByte(groupCache, row)) written = true;
    }
    if (rows.size === 0) this.waiting.delete(groupCache);
    return written;
  }

  /** Whether the chunk of a row is out of a box, moved by the sets of its rows too */
  private outOfView(groupCache: GroupCache, row: number, bounds: BBox | null): boolean {
    if (!bounds) return false;
    const chunk = chunkOf(groupCache.chunks, row);
    return chunk !== undefined && !this.host.meets(groupCache, chunk, bounds);
  }

  /** The layer a group is drawn in (none once it is not) */
  private layerOf(groupCache: GroupCache): LayerCache | undefined {
    for (const cache of this.host.layers.values()) {
      if (cache.groups.get(groupCache.group.handle) === groupCache) return cache;
      if (cache.extras.get(groupCache.group) === groupCache) return cache;
    }
    return undefined;
  }
}

/** The chunk of a row among chunks */
function chunkOf(chunks: readonly TableChunk[] | null, row: number): TableChunk | undefined {
  return chunks?.find((chunk) => row >= chunk.range.from && row < chunk.range.to);
}

/**
 * Whether a row is drawn from what its chunk held before it was written: the group draws the cut
 * before while its new one is built, or the chunk of rows of the row keeps drawing its batches
 * until those built again are swapped in
 */
function drawsAsBefore(groupCache: GroupCache, row: number): boolean {
  if (groupCache.retiring !== null) return true;
  const chunk = chunkOf(groupCache.chunks, row);
  return (
    chunk !== undefined &&
    chunk.type === 'rows' &&
    chunk.batches !== null &&
    (chunk.stale || chunk.job !== null)
  );
}
