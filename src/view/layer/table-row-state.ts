// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The state of the rows of the drawing of the layers (`TableLayerRenderer`), and the next versions
 * of their row groups
 *
 * Every row group drawn (and every part of a delta) keeps the bytes of the state of its rows
 * (`renderers/row-state.ts`) and a texture of them. The bytes are made from the state of the copies
 * of the rows and from the state of this client (`row-highlights.ts`): every row of a group again
 * when its copies changed state or when what this client hides or selects of a group or a layer
 * changed (`clientGeneration`), one row at a time when a feature changed on this client. The
 * textures are written in the pass before the main one.
 *
 * The next versions of the row groups wait until their chunks in view are built and the textures
 * of their state are written (`versionUploaded`), and then take the places of the groups they
 * replace (`versionSwapped`). Those of a layer that draws nothing (not drawn in the last frame, or
 * hidden) wait for nothing: their chunks are built once the layer is drawn.
 *
 * It reads and writes what the drawing keeps of its layers and groups through its host.
 */

import type { DrawnRows, GroupVersion, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { GpuLedger } from '../gpu-ledger.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import {
  createRowStateTexture,
  ROW_STATE_HIDDEN,
  ROW_STATE_HIDDEN_HERE,
  ROW_STATE_HIGHLIGHT_MASK,
  ROW_STATE_HIGHLIGHT_SHIFT,
  ROW_STATE_KEEPS_SHAPE,
  ROW_STATE_LANDED,
  ROW_STATE_MOTION_MASK,
  ROW_STATE_MOTION_SHIFT,
  ROW_STATE_SELECTED,
  uploadRowState,
} from '../renderers/row-state.js';
import type { PlacedRows } from '../sketch/drawn-shapes.js';
import { type ClientState, type RowHighlights, rowByte } from './row-highlights.js';
import { isDraped } from './row-sets.js';
import type { TableWorkStats } from './table-draw-types.js';
import type { GroupCache, LayerCache, TableChunk } from './table-group-cache.js';
import type { TableMotion } from './table-motion.js';
import type { TableTurnFrame } from './table-view-turns.js';

/**
 * What the state of the rows reads and writes of the drawing of the layers
 *
 * @internal
 */
export interface TableRowStateHost {
  readonly gl: WebGL2RenderingContext;
  /** Where the textures of the state of the rows are recorded */
  readonly ledger: GpuLedger;
  /**
   * What the state reads of the rows of the built-in Store: the rows as placed, as the drawing is
   * given them (the state reads no shape, which alone the drawing reads otherwise for the rows it
   * packs as drawn, `TableMotion.reader`), so that a byte of a row is read without that wrapper
   */
  readonly reader: DrawnRows;
  /** The rows of the sets framed in a color */
  readonly lit: RowHighlights;
  /** The work counted for the tests */
  readonly stats: TableWorkStats;
  /** What is kept of the layers drawn */
  readonly layers: ReadonlyMap<string, LayerCache>;
  /** What is kept for the groups of the next versions built, until they are swapped in */
  readonly pendingCaches: Map<GroupVersion, GroupCache[]>;
  /** What this client hides and selects, as last read */
  client(): ClientState;
  /** The number of the frame drawn last */
  frame(): number;
  /** Asks for another frame */
  requestRepaint(): void;
  /** Makes a chunk again (it keeps being drawn until the new one is built when `keepDrawing`) */
  invalidate(chunk: TableChunk, keepDrawing: boolean): void;
  /** Releases what is kept for a group */
  disposeGroup(groupCache: GroupCache): void;
  /**
   * Whether the chunks of a group in the view of a frame (or brought into it by the sets of their
   * rows) are built
   */
  builtInView(
    groupCache: GroupCache,
    chunks: readonly TableChunk[],
    frame: TableTurnFrame,
  ): boolean;
  /**
   * The motion of the sets of the rows: it is told the set of motion of a row of a group written
   * (in the byte given), and gives the rows of a group written whose bytes wait for their chunks,
   * with the set each waits with (`TableWrittenRows`), which every write of their bytes keeps
   */
  motion(): Pick<TableMotion, 'written' | 'waitingIn'>;
}

/**
 * Whether a layer draws none of its rows: it is hidden, in the document or on this client alone
 *
 * @internal
 */
export function drawsNoRows(
  { layerId, layer }: Pick<LayerCache, 'layerId' | 'layer'>,
  client: Pick<ClientState, 'hiddenLayers'>,
): boolean {
  return layer?.visible === false || client.hiddenLayers.has(layerId);
}

/**
 * The bits of the byte of a row that the drawing reads as it is, drawn by kind too: the number of
 * the set framed in a color, the set of motion, whether the row keeps its shape (6.9) and whether
 * this client alone hides it (a row hidden is left out whatever hides it)
 */
const READ_AS_IT_IS =
  ROW_STATE_HIGHLIGHT_MASK | ROW_STATE_MOTION_MASK | ROW_STATE_KEEPS_SHAPE | ROW_STATE_HIDDEN_HERE;

/**
 * The bits of the byte of a row the edge pass of the extents reads: whether the row is drawn, its
 * set of motion and whether it keeps its shape
 */
const READ_BY_EXTENTS = ROW_STATE_HIDDEN | ROW_STATE_MOTION_MASK | ROW_STATE_KEEPS_SHAPE;

/**
 * The bits of the byte of a row the gathering pass of the extents reads: those the edge pass reads
 * and whether the box of the selection holds the row (the number of the set framed in a color is not
 * read: the rows of each set are listed, `SetBoxes.moving`)
 */
const READ_BY_GATHER = READ_BY_EXTENTS | ROW_STATE_SELECTED | ROW_STATE_HIDDEN_HERE;

/** The place of the rows framed in the counts of a group, after those of its sets of motion */
const FRAMED = MOTION_SETS + 1;

/** The counts of a group with no row the box of the selection holds */
const NONE_SELECTED: ArrayLike<number> = Object.freeze(new Array(FRAMED + 1).fill(0));

/**
 * Whether a byte marks its row as selected and drawn: a frame is drawn around the row
 *
 * @internal
 */
export function framedBySelection(byte: number): boolean {
  return (byte & (ROW_STATE_SELECTED | ROW_STATE_HIDDEN)) === ROW_STATE_SELECTED;
}

/**
 * Whether the box of a selection of many features holds the row of a byte: a row selected and drawn,
 * or selected and hidden by this client alone (a layer or a group selected holds its rows hidden
 * here; at rest, `SelectedRows` reads the same rows)
 *
 * @internal
 */
export function boxedBySelection(byte: number): boolean {
  return framedBySelection(byte) || (byte & ROW_STATE_HIDDEN_HERE) !== 0;
}

/**
 * The set of motion a byte names (0 for none)
 *
 * @internal
 */
export function motionSetOf(byte: number): number {
  return (byte & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
}

/** A byte with the set of motion a row waits with (as it is for a row that does not wait) */
function withSet(byte: number, set: number | undefined): number {
  if (set === undefined) return byte;
  return (byte & ~ROW_STATE_MOTION_MASK) | (set << ROW_STATE_MOTION_SHIFT);
}

/**
 * The state of the rows of the drawing of the layers, and the next versions of their row groups
 *
 * @internal
 */
export class TableRowState {
  /** Whether bytes of the state of rows were written since their textures were */
  statesWritten = false;
  /** Advances whenever what this client hides or selects of a group or a layer changes */
  clientGeneration = 0;
  /**
   * Advances whenever a byte of a row changes what the edge pass of the extents reads of it
   * (`READ_BY_EXTENTS`): the pass is run again then
   */
  extentChanges = 0;
  /**
   * Advances whenever a byte of a row changes what the gathering pass of the extents reads of it
   * (`READ_BY_GATHER`), in a render too: the pass is run again in the next frame then
   */
  gatherChanges = 0;
  /** The generation of the sets of motion the bytes of each group were made with (6.6) */
  private readonly setsMadeAt = new WeakMap<GroupCache, number>();
  /**
   * The rows of each group the box of the selection holds as the bytes mark them
   * (`boxedBySelection`), by the set of motion they name (0 for none), and those of them a frame is
   * drawn around (`FRAMED`), counted as the bytes are written
   */
  private readonly selectedCounts = new WeakMap<Uint16Array, Int32Array>();

  /** The rows whose mark of the main pass the textures hold (`uploadLanded`) */
  private readonly landed = new Map<GroupCache, readonly number[]>();

  constructor(private readonly host: TableRowStateHost) {}

  /**
   * The generation of the sets of motion of the rows read (`PlacedRows.setsGeneration`; 0 for rows
   * read as drawn, which name no set)
   */
  private setsGeneration(): number {
    return (this.host.reader as Partial<Pick<PlacedRows, 'setsGeneration'>>).setsGeneration ?? 0;
  }

  /** Writes the byte of the row of the feature of an id (in the group it is read from) */
  writeRowOf(id: string): void {
    const ref = this.host.reader.refOfId(id);
    if (ref === undefined) return;
    this.writeRowOfRef(ref);
  }

  /** Writes the byte of the row of a reference (in the group it is read from) */
  writeRowOfRef(ref: number): void {
    const place = this.host.reader.placeOf(ref);
    if (!place) return;
    const groupCache = this.cacheOfGroup(place.group);
    if (!groupCache || groupCache.stateVersion < 0) return;
    this.writeByte(groupCache, place.row);
  }

  /** The cache of a row group of a layer drawn (a group of its order, or a part of its delta) */
  cacheOfGroup(group: RowGroup): GroupCache | undefined {
    for (const cache of this.host.layers.values()) {
      const found = cache.groups.get(group.handle) ?? cache.extras.get(group);
      if (found?.group === group) return found;
    }
    return undefined;
  }

  /**
   * Whether the byte of the state of a row, as it is written, marks it as selected and not hidden
   * (false for a row of a group not drawn)
   */
  rowSelected(group: RowGroup, row: number): boolean {
    return framedBySelection(this.byteWritten(group, row));
  }

  /**
   * Whether a row of a group may be framed: the state of the group marks a row as selected and
   * drawn, or a row with the number of a set framed in a color (both counted as the bytes are
   * written, so that no row is read)
   */
  mayFrame(groupCache: GroupCache): boolean {
    const bytes = groupCache.bytes;
    return (this.selectedCounts.get(bytes)?.[FRAMED] ?? 0) > 0 || this.host.lit.holds(bytes);
  }

  /**
   * The rows of a group the box of the selection holds (`boxedBySelection`), by the set of motion
   * their bytes name (the index 0: none): counted as the bytes are written, so that no row is read
   */
  selectedBySet(groupCache: GroupCache): ArrayLike<number> {
    return this.selectedCounts.get(groupCache.bytes) ?? NONE_SELECTED;
  }

  /** The byte of the state of a row of a group, as it is written (0 for a group not drawn) */
  byteWritten(group: RowGroup, row: number): number {
    const groupCache = this.cacheOfGroup(group);
    return groupCache && groupCache.stateVersion >= 0 ? (groupCache.bytes[row] ?? 0) : 0;
  }

  /** The number of the set framed in a color the byte of a row marks (0 for none, or not drawn) */
  rowHighlight(group: RowGroup, row: number): number {
    return (this.byteWritten(group, row) & ROW_STATE_HIGHLIGHT_MASK) >> ROW_STATE_HIGHLIGHT_SHIFT;
  }

  /** The byte of the state of a row, from the state of its copy and from this client */
  byteOf(layerId: string, groupCache: GroupCache, row: number): number {
    this.host.stats.stateRowsRead++;
    // A row of a part of the delta marked gone is read elsewhere now
    const gone = groupCache.part?.gone[row] === 1;
    return rowByte(
      this.host.reader,
      this.host.client(),
      this.host.lit,
      layerId,
      groupCache.group,
      row,
      gone,
    );
  }

  /**
   * Writes the byte of one row of a group again, and asks for another frame when it changed
   * (unless `repaint` is false: what writes many rows asks once)
   *
   * @returns Whether the byte changed
   */
  writeByte(groupCache: GroupCache, row: number, repaint = true): boolean {
    const layerId = this.layerOf(groupCache);
    if (layerId === undefined || row >= groupCache.bytes.length) return false;
    const set = this.host.motion().waitingIn(groupCache)?.get(row);
    const byte = withSet(this.byteOf(layerId, groupCache, row), set);
    if (!this.setByte(groupCache, row, byte)) return false;
    groupCache.dirty = true;
    this.statesWritten = true;
    if (repaint) this.host.requestRepaint();
    return true;
  }

  /** Drops the batches of a chunk: it is built again before it is drawn */
  dropBatches(chunk: TableChunk): void {
    this.host.invalidate(chunk, false);
  }

  /**
   * Writes the texture of the state of the rows of a group drawn now, in the main pass, `rows` of
   * it written since the passes of the extents ran: marked in the texture alone (`ROW_STATE_LANDED`)
   * where the rows of the group may be framed, until the textures are written again before the passes
   */
  uploadLanded(groupCache: GroupCache, rows: readonly number[]): void {
    const layerId = this.layerOf(groupCache);
    if (layerId === undefined) return;
    if (this.mayFrame(groupCache)) {
      this.landed.set(groupCache, [...(this.landed.get(groupCache) ?? []), ...rows]);
    }
    this.uploadState(this.host.gl, layerId, groupCache);
  }

  /** The layer of a group cache */
  private layerOf(groupCache: GroupCache): string | undefined {
    for (const [layerId, cache] of this.host.layers) {
      if (cache.groups.get(groupCache.group.handle) === groupCache) return layerId;
      if (cache.extras.get(groupCache.group) === groupCache) return layerId;
    }
    return undefined;
  }

  /**
   * Writes the byte of a row of a group, and tells what reads the bytes; a byte that changed but
   * for the number of its set framed in a color and its set of motion builds again a chunk drawn by
   * kind holding it
   *
   * @returns Whether the byte changed
   */
  private setByte(groupCache: GroupCache, row: number, byte: number): boolean {
    const before = groupCache.bytes[row];
    if (before === byte) return false;
    this.host.lit.written(groupCache.bytes, before, byte);
    if (((before ^ byte) & READ_BY_GATHER) !== 0) this.selectedChanged(groupCache, before, byte);
    groupCache.bytes[row] = byte;
    this.host.stats.stateRowsWritten++;
    if (((before ^ byte) & ~READ_AS_IT_IS) !== 0) this.stateChanged(groupCache, row);
    if (((before ^ byte) & READ_BY_EXTENTS) !== 0) this.extentChanges++;
    if (((before ^ byte) & ROW_STATE_MOTION_MASK) !== 0) {
      this.host.motion().written(groupCache, row, byte);
    }
    return true;
  }

  /** Counts a byte of a row whose bits the gathering pass reads changed (`selectedBySet`) */
  private selectedChanged(groupCache: GroupCache, before: number, byte: number): void {
    this.gatherChanges++;
    const was = boxedBySelection(before);
    const is = boxedBySelection(byte);
    if (!was && !is) return;
    let counts = this.selectedCounts.get(groupCache.bytes);
    if (!counts) {
      counts = new Int32Array(FRAMED + 1);
      this.selectedCounts.set(groupCache.bytes, counts);
    }
    if (was) counts[motionSetOf(before)]--;
    if (is) counts[motionSetOf(byte)]++;
    counts[FRAMED] += Number(framedBySelection(byte)) - Number(framedBySelection(before));
  }

  /**
   * A byte of a row changed: a chunk drawn by kind holding it is built again (its batch leaves
   * its hidden rows out); a chunk drawn in one draw reads the byte as it is
   */
  private stateChanged(groupCache: GroupCache, row: number): void {
    for (const side of [groupCache, groupCache.other]) {
      if (side?.drawing !== 'by-kind' || !side.chunks) continue;
      for (const chunk of side.chunks) {
        if (chunk.type !== 'retained' || row < chunk.range.from || row >= chunk.range.to) continue;
        this.host.invalidate(chunk, true);
      }
    }
  }

  /**
   * Makes the bytes of the state of every row of a group again (its copies changed state, or what
   * this client hides or selects of a group or a layer changed), those of the rows written that
   * wait for their chunks with the sets they wait with
   */
  private remakeBytes(layerId: string, groupCache: GroupCache): void {
    const group = groupCache.group;
    const n = groupCache.bytes.length;
    const waiting = this.host.motion().waitingIn(groupCache);
    let changed = false;
    for (let row = 0; row < n; row++) {
      const byte = withSet(this.byteOf(layerId, groupCache, row), waiting?.get(row));
      if (this.setByte(groupCache, row, byte)) changed = true;
    }
    groupCache.stateVersion = group.stateVersion;
    groupCache.clientGeneration = this.clientGeneration;
    groupCache.marks = groupCache.part?.goneCount ?? 0;
    this.setsMadeAt.set(groupCache, this.setsGeneration());
    if (changed) groupCache.dirty = true;
  }

  /**
   * Writes the textures of the state of the rows of every group whose state changed since they
   * were written (made for a group seen for the first time). Called in the pass before the main
   * one, so a state takes effect in the frame its texture is written
   */
  uploadStates(): void {
    const gl = this.host.gl;
    for (const groupCache of this.landed.keys()) groupCache.dirty = true;
    this.landed.clear();
    for (const [layerId, cache] of this.host.layers) {
      for (const groupCache of [...cache.groups.values(), ...cache.extras.values()]) {
        this.uploadState(gl, layerId, groupCache);
      }
    }
    for (const [version, caches] of this.host.pendingCaches) {
      for (const groupCache of caches)
        this.uploadState(gl, version.table.tableId, groupCache, true);
    }
  }

  /**
   * Writes the texture of the state of the rows of a group when its state changed. A group of a
   * next version that waits (`waiting`) is not written a byte at a time (`writeByte` reaches the
   * groups drawn only): its bytes are made again when the sets of motion of the rows changed since
   * they were made, so that it is swapped in with the sets of now (`versionUploaded` waits for its
   * texture written)
   */
  uploadState(
    gl: WebGL2RenderingContext,
    layerId: string,
    groupCache: GroupCache,
    waiting = false,
  ): void {
    const group = groupCache.group;
    if (
      groupCache.stateVersion !== group.stateVersion ||
      groupCache.clientGeneration !== this.clientGeneration ||
      (groupCache.part !== null && groupCache.marks !== groupCache.part.goneCount) ||
      (waiting && this.setsMadeAt.get(groupCache) !== this.setsGeneration())
    ) {
      const first = groupCache.stateVersion < 0;
      this.remakeBytes(layerId, groupCache);
      if (first) groupCache.dirty = true;
    }
    if (!groupCache.texture) {
      groupCache.texture = createRowStateTexture(gl, this.host.ledger, group.data.length);
      groupCache.dirty = true;
    }
    const texture = groupCache.texture;
    if (!texture || !groupCache.dirty) return;
    const { bytes } = groupCache;
    const landed = this.landed.get(groupCache) ?? [];
    for (const row of landed) bytes[row] |= ROW_STATE_LANDED;
    uploadRowState(gl, texture, bytes);
    for (const row of landed) bytes[row] &= ~ROW_STATE_LANDED;
    groupCache.dirty = false;
    this.host.stats.statesUploaded++;
  }

  // === The next versions of the row groups ===

  /**
   * Whether the chunks of a next version are built in view (a layer not drawn in the last frame, or
   * hidden, waits for nothing: no chunk of it is built until it is drawn)
   */
  versionUploaded(version: GroupVersion): boolean {
    const cache = this.host.layers.get(version.table.tableId);
    if (!cache || cache.drawnFrame < this.host.frame() - 1) return true;
    if (drawsNoRows(cache, this.host.client())) return true;
    const caches = this.host.pendingCaches.get(version);
    const groups = version.groups ?? [];
    if (!caches || caches.length !== groups.length) return false;
    for (const groupCache of caches) {
      if (!groupCache.chunks || groupCache.drawing !== cache.drawing) return false;
      if (groupCache.generation !== cache.generation) return false;
      if (!this.host.builtInView(groupCache, groupCache.chunks, cache.view)) return false;
      if (!groupCache.texture || groupCache.dirty) return false;
    }
    return true;
  }

  /** A next version replaced its groups: its chunks are the ones of its groups from now */
  versionSwapped(version: GroupVersion): void {
    const caches = this.host.pendingCaches.get(version) ?? [];
    this.host.pendingCaches.delete(version);
    const cache = this.host.layers.get(version.table.tableId);
    if (!cache) {
      for (const groupCache of caches) this.host.disposeGroup(groupCache);
      return;
    }
    for (const old of version.replaces) {
      const groupCache = cache.groups.get(old.handle);
      if (groupCache?.group !== old) continue;
      this.host.disposeGroup(groupCache);
      cache.groups.delete(old.handle);
    }
    const groups = version.groups ?? [];
    groups.forEach((group, i) => {
      const groupCache = caches[i];
      if (groupCache?.group === group) {
        groupCache.layer = cache;
        cache.groups.set(group.handle, groupCache);
        // What the frame before drew of its rows, it drew from the groups replaced
        const { drawing, drawnFrame } = cache;
        const { drawnIn, chunks } = groupCache;
        if (drawnFrame >= 0) drawnIn.tookPlace(drawnFrame, isDraped(drawing), chunks ?? []);
      } else if (groupCache) this.host.disposeGroup(groupCache);
    });
  }

  /** A next version was dropped: its chunks are released */
  versionDropped(version: GroupVersion): void {
    for (const groupCache of this.host.pendingCaches.get(version) ?? [])
      this.host.disposeGroup(groupCache);
    this.host.pendingCaches.delete(version);
  }
}
