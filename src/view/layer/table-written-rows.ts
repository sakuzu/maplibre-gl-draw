// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The bytes of the state of the rows of a set of motion written in place (6.6)
 *
 * A row of a set moves by the motion of its set from the shape its chunk holds. A part of the
 * write after a release writes its shape where the sketch draws it and takes it out of its set: its
 * new shape and its byte without the set must show in the same frame, or it is drawn where it
 * started, or moved twice. A row written into its place in its chunk has its byte written with
 * it, before the same upload; so is a row of a chunk being re-packed, written into the batches drawn
 * and again into the batches built before they are swapped in (6.6). A row whose chunk keeps drawing
 * what it held without it (a cut of the group before drawn while the new one is built, or batches
 * that cannot take it in place: their palette replaced, a line longer than its run on the surface,
 * batches refused) has its byte wait: it is written when that chunk is swapped for the one built
 * (`adopted`), and its texture written at once, in the frame that draws the new chunk. A row that
 * goes to the delta keeps its set where it is read now: the delta draws it with the byte of now,
 * and its copy here is hidden when it does.
 *
 * A row waiting is drawn from the shape its chunk held before the write, moved by the set it waits
 * with. When the row as placed is no longer moved after the write (the write of the sketch that
 * held its set), that is where it was written. When it is still moved by a set (crossed: written by
 * one sketch, moved by the set of another, as under a drag started again while the write of the
 * one before arrives), it is not: it is drawn from where it was before the write, moved by its
 * set. Such a row is marked (`WaitingRows.crossed`), so that what is drawn of it elsewhere (its GPU
 * frame) is drawn from where it was before the write too.
 *
 * While a row waits, its set is its own: every other write of its byte keeps the set it waits with
 * (`waitingSet`: the bytes of its group made again, the bytes told when the sketch goes), the
 * motion of the set is kept for the drawing when its sketch goes, and the set is not taken by
 * another sketch (`TableWrittenRowsHost.keepSets`) until no row waiting names it. A row whose chunk
 * is out of the view (it is not built there) does not wait for it: the batches its chunk kept are
 * dropped, so that the chunk is built again with the row written before it is drawn again. When
 * the drawing of the rows goes (`dispose`: refreshed, its style swapped, its context lost), the rows
 * waiting are forgotten and the sets they kept given back: the drawing made in its place packs the
 * rows as written.
 *
 * The work is that of the rows written, and of the rows waiting of a group when one of its chunks
 * is swapped.
 */

import { ROW_WRITE_STATE } from '../../store/built-in/drawn-rows.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { GroupCache, LayerCache, TableChunk } from './table-group-cache.js';
import type { TableRowState } from './table-row-state.js';
import type { TableTurnFrame } from './table-view-turns.js';

export interface TableWrittenRowsHost {
  /** What is kept of the layers drawn */
  readonly layers: ReadonlyMap<string, LayerCache>;
  /** The state of the rows of the groups drawn */
  rowState(): Pick<TableRowState, 'writeByte' | 'uploadLanded' | 'dropBatches'>;
  /**
   * The turns a chunk of a group is in view on, where it is or moved by the sets of its rows (none:
   * it is out of the view)
   */
  turnsOf(groupCache: GroupCache, chunk: TableChunk, frame: TableTurnFrame): readonly number[];
  /** The sets the rows waiting name changed (bit s for set s): they are kept from other sketches */
  keepSets(mask: number): void;
  /** Whether the row of a group as placed is moved by a set (written by a sketch it is not) */
  moves(groupCache: GroupCache, row: number): boolean;
}

/**
 * The rows of a group whose bytes wait, with the set each waits with, and a count that advances
 * whenever a row starts or stops waiting (what is made from them is made again then)
 */
export interface WaitingRows extends ReadonlyMap<number, number> {
  readonly changes: number;
  /**
   * The rows waiting that the rows as placed still moved by a set when they were written: drawn
   * from where they were before the write, moved by their sets
   */
  readonly crossed: ReadonlySet<number>;
}

/** The rows of a group drawn whose bytes wait (none for no row), as a group drawn gives them */
export interface WaitingOf {
  readonly waiting?: WaitingRows;
}

/** The rows of a group whose bytes wait, counting their changes */
class Waiting extends Map<number, number> implements WaitingRows {
  changes = 0;
  readonly crossed = new Set<number>();

  override set(row: number, set: number): this {
    this.changes++;
    return super.set(row, set);
  }

  override delete(row: number): boolean {
    this.changes++;
    this.crossed.delete(row);
    return super.delete(row);
  }
}

export class TableWrittenRows {
  /** The rows whose bytes wait, by the group drawn they are in, with the set each waits with */
  private readonly waiting = new Map<GroupCache, Waiting>();
  /** The number of the rows waiting with each set (by the number of the set) */
  private readonly counts = new Array<number>(MOTION_SETS + 1).fill(0);
  /** The sets the rows waiting name (bit s for set s) */
  private named = 0;

  constructor(private readonly host: TableWrittenRowsHost) {}

  /** Whether a row waiting names a set */
  names(set: number): boolean {
    return ((this.named >> set) & 1) !== 0;
  }

  /** The rows of a group that wait, with the set each waits with (none for no row) */
  waitingIn(groupCache: GroupCache): WaitingRows | undefined {
    return this.waiting.get(groupCache);
  }

  /**
   * Forgets every row waiting, and gives back the sets they kept (the drawing of the rows goes:
   * the one made in its place packs the rows as they are written)
   */
  dispose(): void {
    this.waiting.clear();
    this.counts.fill(0);
    if (this.named === 0) return;
    this.named = 0;
    this.host.keepSets(0);
  }

  /**
   * A row was written in place (in the pass before the main one): its byte is written now, waits
   * for the chunk built again, or (gone to the delta, `fits` false) is left as it is. `into` is
   * whether the row was packed into the batches its chunk draws, on the side of its group drawn now
   * (a chunk being re-packed draws them until the build lands, and the build has the row written
   * again into it)
   */
  written(groupCache: GroupCache, row: number, what: number, fits: boolean, into: boolean): void {
    if (groupCache.stateVersion < 0) return;
    // A row drawn as written that a set moves now (the write of an earlier sketch it was stacked
    // under arrived) takes its set as a row of a set does: with its shape, or once its chunk is built
    // again (waiting with no set, drawn where it was until then)
    if (
      (groupCache.bytes[row] & ROW_STATE_MOTION_MASK) === 0 &&
      !this.host.moves(groupCache, row)
    ) {
      if ((what & ROW_WRITE_STATE) !== 0) this.host.rowState().writeByte(groupCache, row);
      return;
    }
    if (!fits) return;
    if (groupCache.retiring === null && (into || !drawsAsBefore(groupCache, row))) {
      this.forget(groupCache, row);
      this.host.rowState().writeByte(groupCache, row);
      return;
    }
    let rows = this.waiting.get(groupCache);
    if (!rows) {
      rows = new Waiting();
      this.waiting.set(groupCache, rows);
    }
    if (rows.has(row)) return;
    const set = (groupCache.bytes[row] & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
    if (this.host.moves(groupCache, row)) rows.crossed.add(row);
    rows.set(row, set);
    this.counted(set, 1);
  }

  /**
   * A chunk of a group was swapped for the one built, or the group draws its new cut (in the main
   * pass, before the chunk is drawn): the bytes of its rows that waited for it are written, and
   * its texture at once
   */
  adopted(groupCache: GroupCache | null): void {
    const rows = groupCache ? this.waiting.get(groupCache) : undefined;
    if (!groupCache || !rows) return;
    const landed = this.release(groupCache, rows, null);
    if (landed.length > 0) this.host.rowState().uploadLanded(groupCache, landed);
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
      if (cache) {
        this.release(groupCache, rows, cache.view);
        continue;
      }
      for (const set of rows.values()) this.counted(set, -1);
      this.waiting.delete(groupCache);
    }
  }

  /**
   * Writes the bytes of the rows of a group no longer drawn as before, and of those whose chunk is
   * out of the view of `frame` (the batches their chunk kept dropped)
   *
   * @returns The rows whose byte was written
   */
  private release(
    groupCache: GroupCache,
    rows: Waiting,
    frame: TableTurnFrame | null,
  ): readonly number[] {
    const rowState = this.host.rowState();
    const written: number[] = [];
    for (const [row, set] of rows) {
      if (drawsAsBefore(groupCache, row) && !this.dropOutOfView(groupCache, row, frame)) continue;
      rows.delete(row);
      this.counted(set, -1);
      if (rowState.writeByte(groupCache, row)) written.push(row);
    }
    if (rows.size === 0) this.waiting.delete(groupCache);
    return written;
  }

  /**
   * Whether the chunk of a row is out of the view of a frame, moved by the sets of its rows too: the
   * batches it kept are dropped then (it is built again when it comes into view, with the row as
   * written). A group that draws its cut before keeps it (the cut is dropped once the new one is
   * built in view)
   */
  private dropOutOfView(
    groupCache: GroupCache,
    row: number,
    frame: TableTurnFrame | null,
  ): boolean {
    if (!frame || groupCache.retiring !== null) return false;
    const chunk = chunkOf(groupCache.chunks, row);
    if (chunk === undefined || this.host.turnsOf(groupCache, chunk, frame).length > 0) return false;
    this.host.rowState().dropBatches(chunk);
    return true;
  }

  /** A row no longer waits (it is written now) */
  private forget(groupCache: GroupCache, row: number): void {
    const rows = this.waiting.get(groupCache);
    const set = rows?.get(row);
    if (!rows || set === undefined) return;
    rows.delete(row);
    if (rows.size === 0) this.waiting.delete(groupCache);
    this.counted(set, -1);
  }

  /** Counts rows waiting with a set, and tells the sets named when they changed */
  private counted(set: number, by: number): void {
    this.counts[set] += by;
    let named = 0;
    for (let k = 1; k <= MOTION_SETS; k++) if (this.counts[k] > 0) named |= 1 << k;
    if (named === this.named) return;
    this.named = named;
    this.host.keepSets(named);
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
 * Whether a row is drawn from what its chunk held before it was written, when it was not written
 * into it: the group draws the cut before while its new one is built, or the chunk of rows of the
 * row keeps drawing its batches until those built again are swapped in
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
