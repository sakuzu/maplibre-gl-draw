// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The motion of the sets of the rows in the drawing of the layers (`TableLayerRenderer`): what it
 * reads of the rows, the uniforms of the motions of the sets, the rows drawn otherwise than the
 * shader moves them, and whether a chunk moved by a set meets the view
 *
 * The drawing reads the rows as placed (`PlacedRows`): a row of a set of motion as the document
 * holds it, with its set in the byte of its state, the shader moving it by the motion of its set
 * (`renderers/row-motion.ts`). A drawing reads the motion of a set only when it draws its kind
 * of operation within a pixel of the rows as drawn: on the flat map, the drawing in one draw reads
 * every operation (a move, a rotation, a scaling) for every row. A dashed or dotted row is cut
 * into its dashes from the length of its line before each segment as its chunk holds it, times the
 * factor of the lengths of the operation: its line is drawn where the write draws it, and its
 * pattern slides along it under a rotation, a scaling of other factors along the east and the
 * north, and a long move (user decision 9). A Circle has its ring placed about its center moved,
 * as the write draws it again: the drawing reads the motion of a set for its Circles while the
 * rings lie within half a pixel of the rings written by the bound of `row-motion-ring.ts`, taken
 * from the Circles of its target (`SetMotion.circles`), its operation over the moves stacked
 * under it (`SetMotion.under`) and the zoom; past it (a set
 * of large Circles moved far to the north or the south), the Circles of the set are its exceptions.
 * Likewise its dashed rows (but its Circles) while the bound of the slide of their patterns
 * (`row-motion-dash.ts`), taken from the longest of them and their narrowest widths as their
 * chunks hold them (`RowsLineMetrics.dashes`, the chunks that hold a row of the set), passes half
 * the shortest dash or gap of their patterns at the zoom (user decision 11): a long dashed line
 * under a scaling of other factors along the east and the north, or moved far. The other drawings
 * (by kind, draped) read none, nor does the drawing on the terrain and the globe (user decision
 * 16): their chunks cut the fills along the grid of the ground and give the points the elevation
 * of the ground where they are, which a row moved would keep, so that no class of rows is drawn
 * there within a pixel of the rows as drawn; whether a drawing reads is decided by the surface of
 * the map alone. The rows of a set a drawing does not read are its exceptions: they are packed as
 * drawn (the reader of the rows as drawn), listed by their set, and written again when the
 * operation of their set alone changes, so that the work of a move is that
 * of the exceptions only. A row whose set the drawing comes to read, or no longer reads, is
 * written again when its targets are told (`writeOf`; a change of the kind of an operation tells
 * them), and every row of a set when what the drawing reads changes (`frame`); the Circles of a
 * set when the bound of their rings crosses half a pixel, and its dashed rows when the bound of
 * their slide crosses its share, before the frame that draws them so (`applyStates`). The chunks
 * of a next version are packed before it is swapped in, its groups not yet drawn, so no write
 * reaches them: once it is swapped in, the rows of its groups that are packed otherwise than the
 * drawing reads them now are written again, found by one walk of its rows (`swapped`).
 *
 * A chunk holding rows of a set keeps the sets of its rows (added when a set is written, made
 * again when the chunk is): one that does not meet the view meets it when it meets the view
 * written back by the inverse of the motion of one of its sets (`inverseRegion`), widened for the
 * bend of its edges (`widthOf`, for the size of the box of the chunk); never culled when either
 * has no answer. Every place the drawing compares a chunk with the view asks here.
 *
 * @internal
 */

import type { BBox } from '../../geometry/types.js';
import type { TransformOperation } from '../../shared/types/model.js';
import {
  type DrawnRows,
  type GroupVersion,
  type InPlaceRowWrite,
  ROW_WRITE_GEOMETRY,
  type RowGroup,
} from '../../store/built-in/drawn-rows.js';
import type { LayerRun } from '../../store/document-access.js';
import type { BoundingBox } from '../../store/types.js';
import { MOTION_SETS, MotionUniformValues } from '../renderers/row-motion.js';
import {
  DASH_SLIDE_SHARE,
  dashSlidePixels,
  shortestDashPiece,
} from '../renderers/row-motion-dash.js';
import { RING_GAP_PIXELS, ringGapPixels } from '../renderers/row-motion-ring.js';
import {
  ROW_STATE_KEEPS_SHAPE,
  ROW_STATE_MOTION_MASK,
  ROW_STATE_MOTION_SHIFT,
  type RowStateTexture,
} from '../renderers/row-state.js';
import type { RowsChunk } from '../renderers/rows/rows-renderer.js';
import { NO_ROWS_MOTION, type RowsMotion } from '../renderers/rows/rows-uniforms.js';
import { sizeOf, widthOf } from '../sketch/drawn-bend.js';
import { variantsOf } from '../sketch/drawn-hits.js';
import { type InverseRegion, inverseRegion, regionMeets } from '../sketch/drawn-inverse.js';
import type { PlacedRows, SetMotion } from '../sketch/drawn-shapes.js';
import type { GroupCache, LayerCache, TableChunk, TableLayerSurface } from './table-retained.js';
import type { TableRowState } from './table-row-state.js';
import { TableWrittenRows, type WaitingOf, type WaitingRows } from './table-written-rows.js';

/** No operation under that of a set */
const NO_UNDER: readonly TransformOperation[] = Object.freeze([]);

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

export type { WaitingOf };

/**
 * What the motion of the sets reads and writes of the drawing of the layers
 *
 * @internal
 */
export interface TableMotionHost {
  /** What is kept of the layers drawn */
  readonly layers: ReadonlyMap<string, LayerCache>;
  /** Takes rows written in place, written into their chunks before the next frame */
  rowsWritten(layerId: string, writes: readonly InPlaceRowWrite[]): void;
  /** Asks for another frame */
  requestRepaint(): void;
  /** The center of the camera the program of the rows projects from (null without one) */
  cameraCenter(): readonly [number, number] | null;
  /** The state of the rows of the groups drawn */
  rowState(): Pick<
    TableRowState,
    'cacheOfGroup' | 'writeByte' | 'upload' | 'dropBatches' | 'mayFrame' | 'extentChanges'
  >;
  /** The rows packed into chunks so far (`TableWorkStats.rowsPacked`) */
  rowsPacked(): number;
}

/** A write of what a chunk draws of a row (its shape, packed again) */
interface MotionWrite {
  what: number;
  sameShape: boolean;
}

/** Where a row is drawn */
type RowPlace = NonNullable<ReturnType<DrawnRows['placeOf']>>;

/** The rows of a set, by their groups */
type SetRows = Map<RowGroup, Set<number>>;

/** The sets of motion the drawing does not read (bit s for set s), by the kind of the rows */
interface Unread {
  /** For every row */
  readonly all: number;
  /** For a row that keeps its shape */
  readonly shapes: number;
  /** For a dashed or dotted row that does not keep its shape */
  readonly dashed: number;
}

/** Nothing unread */
const ALL_READ: Unread = Object.freeze({ all: 0, shapes: 0, dashed: 0 });

/** Every set of motion (bit s for set s) */
const EVERY_SET = (1 << (MOTION_SETS + 1)) - 2;

/** What the drawing reads changed for every row of every set (whether it reads a move at all) */
const EVERY_ROW: Unread = Object.freeze({ all: EVERY_SET, shapes: 0, dashed: 0 });

/**
 * The sets the drawing does not read, from the operation of each set (null for none, index 0
 * unused): every set with an operation when the drawing reads none (`fast` false), and otherwise
 * for a row that keeps its shape those of the sets whose Circles are off (`circlesOff`, bit s for
 * set s: their rings would lie more than half a pixel from the rings written), and for a dashed or
 * dotted row those of the sets whose dashes are off (`dashesOff`: their patterns may slide more
 * than half their shortest dash or gap)
 *
 * @internal
 */
export function unreadSets(
  fast: boolean,
  operations: readonly (TransformOperation | null)[],
  circlesOff = 0,
  dashesOff = 0,
): Unread {
  let all = 0;
  let shapes = 0;
  let dashed = 0;
  for (let set = 1; set <= MOTION_SETS; set++) {
    if (operations[set] == null) continue;
    if (!fast) all |= 1 << set;
    else {
      shapes |= circlesOff & (1 << set);
      dashed |= dashesOff & (1 << set);
    }
  }
  return all === 0 && shapes === 0 && dashed === 0 ? ALL_READ : { all, shapes, dashed };
}

/** The bound of the slide of the patterns of the dashed rows of a set, and what it was taken for */
interface DashBound {
  readonly operation: TransformOperation;
  readonly under: readonly TransformOperation[];
  readonly zoom: number;
  /**
   * The rows packed so far, and the changes of the sets of the chunks, when it was taken (another
   * chunk may hold other rows since, or a chunk rows of the set)
   */
  readonly packed: number;
  readonly masks: number;
  readonly off: boolean;
}

/** The bound of the rings of the Circles of a set, and what it was taken for */
interface RingBound {
  readonly operation: TransformOperation;
  readonly under: readonly TransformOperation[];
  readonly circles: object;
  readonly zoom: number;
  readonly off: boolean;
}

/**
 * The motion of the sets of the rows in the drawing of the layers
 *
 * @internal
 */
export class TableMotion {
  /** What the drawing reads of the rows: the rows as placed, its exceptions as drawn */
  readonly reader: DrawnRows;
  /** The rows as drawn (the rows drawn at once are culled as drawn) */
  readonly drawn: DrawnRows;
  private readonly placed: PlacedRows | null;
  private readonly values = new MotionUniformValues();
  /** The operation the uniforms of each set were written for */
  private readonly operations: Array<TransformOperation | null> = new Array(MOTION_SETS + 1).fill(
    null,
  );
  /** The point the motion of each set falls back to, as its uniforms were written */
  private readonly fallbacks: Array<readonly [number, number]> = new Array(MOTION_SETS + 1).fill([
    0, 0,
  ]);
  /** The operations each set was written for under its operation (moves stacked under it) */
  private readonly unders: Array<readonly TransformOperation[]> = new Array(MOTION_SETS + 1).fill(
    NO_UNDER,
  );
  private center: readonly [number, number] | null = null;
  /** The zoom of the last frame drawn */
  private zoom = 0;
  /**
   * The sets whose Circles the drawing does not read (bit s for set s): their rings placed about
   * their centers moved would lie more than half a pixel from the rings written
   */
  private circlesOff = 0;
  /** The last bound of the rings of the Circles of each set */
  private readonly rings: Array<RingBound | null> = new Array(MOTION_SETS + 1).fill(null);
  /**
   * The sets whose dashed rows the drawing does not read (bit s for set s): their patterns may
   * slide more than half their shortest dash or gap
   */
  private dashesOff = 0;
  /** The last bound of the slide of the dashed rows of each set */
  private readonly dashBounds: Array<DashBound | null> = new Array(MOTION_SETS + 1).fill(null);
  /**
   * The layer of each group asked whether its rows are dashed: of a group of a next version, the
   * layer it was given to the drawing for (`builtVersions`)
   */
  private readonly layersOf = new WeakMap<RowGroup, LayerCache>();
  /** Whether the drawing of the frame reads a move (in one draw, on the flat map, with a camera) */
  private fast = false;
  private framed = -1;
  /** The motion a draw of a chunk holding rows of a set the drawing reads is given */
  private drawMotion: RowsMotion = NO_ROWS_MOTION;
  /** The sets the drawing does not read, for the revision of the rows as placed they are of */
  private exceptionSets: Unread = ALL_READ;
  private exceptionKey = Number.NaN;
  private exceptionFast = false;
  private exceptionCircles = 0;
  private exceptionDashes = 0;
  /** The rows of each set packed as drawn */
  private readonly exceptions = new Map<number, SetRows>();
  private listed = 0;
  /** The sets of the rows of each chunk, as far as they were written */
  private readonly masks = new WeakMap<TableChunk, number>();
  /** Advances whenever a chunk comes to hold a row of a set it did not hold */
  private maskChanges = 0;
  /** The rows whose state alone changed, written in the next pass before the main one */
  private readonly states: number[] = [];
  /** The views written back, for the frame */
  private readonly regions = new Map<string, InverseRegion | null>();
  /** The bytes of the rows of a set written in place, written with their shapes (6.6) */
  readonly writes: TableWrittenRows;

  constructor(
    reader: DrawnRows,
    private readonly host: TableMotionHost,
  ) {
    const placed = 'motionOf' in reader ? (reader as PlacedRows) : null;
    this.placed = placed;
    this.drawn = placed?.drawn ?? reader;
    this.reader = placed ? this.exceptionsAsDrawn(placed) : reader;
    this.writes = new TableWrittenRows({
      layers: host.layers,
      rowState: () => host.rowState(),
      meets: (groupCache, chunk, bounds) => this.meets(groupCache, chunk, bounds),
      keepSets: (mask) => this.placed?.keepSets(mask),
      moves: (groupCache, row) => (this.placed?.motionOf(groupCache.group, row) ?? 0) !== 0,
    });
    placed?.onMoves((set) => this.moved(set));
    placed?.onStatesWritten((refs) => this.statesWritten(refs));
  }

  /**
   * The rows as placed, those of the sets the drawing does not read as drawn (listed by their
   * sets), the others as placed (taken off the lists)
   */
  private exceptionsAsDrawn(placed: PlacedRows): DrawnRows {
    const drawn = placed.drawn;
    const asDrawn = (group: RowGroup, row: number): boolean => {
      const set = this.exceptionOf(group, row);
      if (set !== 0) {
        this.list(set, group, row);
        return true;
      }
      if (this.listed > 0) this.unlist(group, row);
      return false;
    };
    const overrides: Partial<DrawnRows> = {
      geometryOf: (group, row) =>
        asDrawn(group, row) ? drawn.geometryOf(group, row) : placed.geometryOf(group, row),
      numberOf: (group, row, key) =>
        asDrawn(group, row) ? drawn.numberOf(group, row, key) : placed.numberOf(group, row, key),
      boxOf: (group, row, out) =>
        asDrawn(group, row) ? drawn.boxOf(group, row, out) : placed.boxOf(group, row, out),
      indexedBox: (group, row, out) =>
        asDrawn(group, row)
          ? drawn.indexedBox(group, row, out)
          : placed.indexedBox(group, row, out),
      // The next versions whose chunks the drawing packs: the layer of their groups
      builtVersions: (layerId) => this.packing(layerId, placed.builtVersions(layerId)),
      // The rows of a next version are not told again as placed (`PlacedRows`), but those it
      // packed otherwise than the drawing reads them once it is swapped in are written again
      attachReceiver: (receiver) =>
        placed.attachReceiver({
          uploaded: (version) => receiver.uploaded(version),
          swapped: (version) => {
            receiver.swapped(version);
            this.swapped(version.replaces, version.groups ?? []);
          },
          dropped: (version) => {
            receiver.dropped(version);
            this.swapped(version.groups ?? [], []);
          },
        }),
    };
    return readerWith(placed, overrides);
  }

  /** The next versions of the groups of a layer the drawing is given: the layer of their groups */
  private packing(layerId: string, versions: GroupVersion[]): GroupVersion[] {
    const cache = this.host.layers.get(layerId);
    if (!cache) return versions;
    for (const version of versions) {
      for (const group of version.groups ?? []) {
        if (!this.layersOf.has(group)) this.layersOf.set(group, cache);
      }
    }
    return versions;
  }

  /**
   * Row groups took the places of others (a next version swapped in; none for one dropped): the
   * lists forget the groups taken out, and the rows of the groups put in are written again where
   * their chunks may hold them otherwise than the drawing reads them now. Their chunks were packed
   * before, while the groups were not drawn, so that no write reached them: a row listed was
   * packed as drawn (and the operation of its set may have changed since), a row not listed as
   * placed. So every row listed, and every row the drawing packs as drawn now (`exceptionOf`), is
   * written again: what the drawing reads may have changed for its set (the motion read at all,
   * the dashes, the Circles), or it may have taken its set (a sketch put, rows added to a set
   * moving) while the version waited. No row of another group is told again; the work is a walk of
   * the rows of the groups put in, only when some row is listed or some set is not read
   */
  private swapped(out: readonly RowGroup[], put: readonly RowGroup[]): void {
    if (this.listed === 0 && (put.length === 0 || this.exceptionsNow() === ALL_READ)) return;
    const redrawn: SetRows = new Map();
    const into = (group: RowGroup): Set<number> => {
      let held = redrawn.get(group);
      if (!held) {
        held = new Set();
        redrawn.set(group, held);
      }
      return held;
    };
    for (const rows of this.exceptions.values()) {
      for (const group of out) {
        const held = rows.get(group);
        if (!held) continue;
        this.listed -= held.size;
        rows.delete(group);
      }
      for (const group of put) {
        const held = rows.get(group);
        if (!held) continue;
        const rewrite = into(group);
        for (const row of held) rewrite.add(row);
      }
    }
    if (this.exceptionsNow() !== ALL_READ) {
      for (const group of put) {
        let rewrite: Set<number> | undefined;
        for (let row = 0; row < group.data.length; row++) {
          if (this.exceptionOf(group, row) === 0) continue;
          rewrite ??= into(group);
          rewrite.add(row);
        }
      }
    }
    if (redrawn.size > 0) this.writeRows(redrawn);
  }

  /** The sets the drawing does not read, by the kind of the rows */
  private exceptionsNow(): Unread {
    const placed = this.placed as PlacedRows;
    const key = placed.revision;
    if (
      key === this.exceptionKey &&
      this.fast === this.exceptionFast &&
      this.circlesOff === this.exceptionCircles &&
      this.dashesOff === this.exceptionDashes
    ) {
      return this.exceptionSets;
    }
    const operations: Array<TransformOperation | null> = [null];
    for (let set = 1; set <= MOTION_SETS; set++) {
      operations.push(placed.setMotionOf(set)?.operation ?? null);
    }
    this.exceptionKey = key;
    this.exceptionFast = this.fast;
    this.exceptionCircles = this.circlesOff;
    this.exceptionDashes = this.dashesOff;
    this.exceptionSets = unreadSets(this.fast, operations, this.circlesOff, this.dashesOff);
    return this.exceptionSets;
  }

  /**
   * The set of a row the drawing packs as drawn (0 for a row it packs as placed): a row of a set
   * the drawing does not read, or does not read for a row that keeps its shape, or for a dashed or
   * dotted row, as the program of the rows tells them apart (`rowMotionReads`)
   */
  private exceptionOf(group: RowGroup, row: number): number {
    const unread = this.exceptionsNow();
    if (unread === ALL_READ) return 0;
    const placed = this.placed as PlacedRows;
    const set = placed.motionOf(group, row);
    if (set === 0) return 0;
    const bit = 1 << set;
    if ((unread.all & bit) !== 0) return set;
    if (((unread.shapes | unread.dashed) & bit) === 0) return 0;
    if (placed.keepsShapeOf(group, row)) return (unread.shapes & bit) !== 0 ? set : 0;
    return (unread.dashed & bit) !== 0 && this.dashedRow(group, row) ? set : 0;
  }

  /**
   * Whether a row is drawn dashed or dotted in the drawing in one draw: the pattern of the line, or
   * of the outline of the polygon, its style gives (the pattern in the widths of the style it is
   * packed with, which the program of the rows reads). A row of a group of a next version is asked
   * while its chunks are built, before the version is swapped in: its layer is the one the version
   * was given to the drawing for (`packing`)
   */
  private dashedRow(group: RowGroup, row: number): boolean {
    const reader = this.placed as PlacedRows;
    const type = reader.typeOf(group, row);
    const line = type === 'LineString' || type === 'Freehand' || type === 'MultiLineString';
    if (!line && type !== 'Polygon' && type !== 'MultiPolygon' && type !== 'Circle') return false;
    let cache = this.layersOf.get(group);
    if (!cache) {
      const layerId = this.layerOf(group);
      cache = layerId === undefined ? undefined : this.host.layers.get(layerId);
      if (!cache) return false;
      this.layersOf.set(group, cache);
    }
    const slots = cache.slots;
    if (!slots) return false;
    const style = reader.styleNumberOf(group, row);
    const ruleColor = slots.ruleColorOf(group, row);
    return line
      ? slots.line(style, type, ruleColor).stroke.lineStyle !== 'solid'
      : slots.polygon(style, type, ruleColor).dashedStroke;
  }

  /**
   * Whether the rings of the Circles of a set, placed about their centers moved by its operation
   * over the moves stacked under it, may lie more than half a pixel from the rings written, at the
   * zoom of the last frame (kept while the operations, the Circles of its target and the zoom are
   * the same)
   */
  private ringsOff(set: number, motion: SetMotion): boolean {
    const circles = motion.circles;
    if (!circles) return false;
    const held = this.rings[set];
    const { operation, under } = motion;
    if (
      held?.operation === operation &&
      held.under === under &&
      held.circles === circles &&
      held.zoom === this.zoom
    ) {
      return held.off;
    }
    const off = ringGapPixels(operation, circles, this.zoom, under) > RING_GAP_PIXELS;
    this.rings[set] = { operation, under, circles, zoom: this.zoom, off };
    return off;
  }

  /**
   * The sets whose Circles the drawing does not read now (bit s for set s); a set no sketch holds
   * any more that rows written waiting for their chunks name keeps what it had
   */
  private circlesOffNow(): number {
    const placed = this.placed;
    if (!placed) return 0;
    let off = 0;
    for (let set = 1; set <= MOTION_SETS; set++) {
      const motion = placed.setMotionOf(set);
      const kept = motion === null && this.writes.names(set);
      if (kept ? (this.circlesOff & (1 << set)) !== 0 : motion && this.ringsOff(set, motion)) {
        off |= 1 << set;
      }
    }
    return off;
  }

  /**
   * Whether the patterns of the dashed rows of a set, moved by its operation, may slide more than
   * half their shortest dash or gap, at the zoom of the last frame (kept while the operation, the
   * zoom, the rows packed and the sets of the chunks are the same): read from the chunks that hold
   * a row of the set, as their states were written so far
   */
  private dashesOffFor(set: number, { operation, under }: SetMotion): boolean {
    const held = this.dashBounds[set];
    const packed = this.host.rowsPacked();
    const masks = this.maskChanges;
    if (
      held?.operation === operation &&
      held.under === under &&
      held.zoom === this.zoom &&
      held.packed === packed &&
      held.masks === masks
    ) {
      return held.off;
    }
    let length = 0;
    const widths = new Float64Array(4).fill(Number.POSITIVE_INFINITY);
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const cache of this.host.layers.values()) {
      for (const groupCache of [...cache.groups.values(), ...cache.extras.values()]) {
        for (const chunk of groupCache.chunks ?? []) {
          if (chunk.type !== 'rows') continue;
          const dashes = chunk.batches?.data.lines.dashes;
          if (!dashes || ((this.maskOf(groupCache, chunk) >> set) & 1) === 0) continue;
          length = Math.max(length, dashes.length);
          for (let at = 0; at < 4; at++) {
            widths[at] = Math.min(widths[at] as number, dashes.widths[at] as number);
          }
          const bounds = chunk.bounds;
          for (let at = 0; at < 4; at++) {
            box[at] = (at < 2 ? Math.min : Math.max)(box[at] as number, bounds[at] as number);
          }
        }
      }
    }
    const piece = shortestDashPiece({ length, widths }, this.zoom);
    const off =
      length > 0 &&
      dashSlidePixels([...under, operation], box, length, this.zoom) > DASH_SLIDE_SHARE * piece;
    this.dashBounds[set] = { operation, under, zoom: this.zoom, packed, masks, off };
    return off;
  }

  /**
   * The sets whose dashed rows the drawing does not read now (bit s for set s); a set no sketch
   * holds any more that rows written waiting for their chunks name keeps what it had
   */
  private dashesOffNow(): number {
    const placed = this.placed;
    if (!placed) return 0;
    let off = 0;
    for (let set = 1; set <= MOTION_SETS; set++) {
      const motion = placed.setMotionOf(set);
      const kept = motion === null && this.writes.names(set);
      if (kept ? (this.dashesOff & (1 << set)) !== 0 : motion && this.dashesOffFor(set, motion)) {
        off |= 1 << set;
      }
    }
    return off;
  }

  /**
   * Takes the sets whose Circles, and whose dashed rows, the drawing reads now, and writes again
   * those rows of the sets that changed, packed as placed or as drawn (in the pass before the main
   * one, so that the frame draws them as they are packed; `readChanged`)
   */
  private takeCircles(): void {
    const off = this.circlesOffNow();
    const dashesOff = this.dashesOffNow();
    const changed = off ^ this.circlesOff;
    const dashed = dashesOff ^ this.dashesOff;
    if (changed === 0 && dashed === 0) return;
    this.circlesOff = off;
    this.dashesOff = dashesOff;
    if (this.fast) this.readChanged({ all: 0, shapes: changed, dashed });
  }

  /**
   * What the drawing reads of the rows of some sets changed (`change`, by the kind of the rows):
   * those rows of the groups drawn are written again (those of a next version waiting are, if need
   * be, once it is swapped in: `swapped`)
   */
  private readChanged(change: Unread): void {
    const rows: SetRows = new Map();
    for (const cache of this.host.layers.values()) {
      for (const groupCache of [...cache.groups.values(), ...cache.extras.values()]) {
        this.rowsReached(groupCache, change, rows);
      }
    }
    if (rows.size > 0) this.writeRows(rows);
  }

  /**
   * Adds the rows of a group a change of what the drawing reads reaches: every row of a set of
   * `all`, a row that keeps its shape of a set of `shapes`, a dashed or dotted row of a set of
   * `dashed`
   */
  private rowsReached(groupCache: GroupCache, change: Unread, into: SetRows): void {
    const { bytes, group } = groupCache;
    let held = into.get(group);
    for (let row = 0; row < bytes.length; row++) {
      const byte = bytes[row] as number;
      const set = (byte & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
      if (set === 0) continue;
      const bit = 1 << set;
      if (
        (change.all & bit) === 0 &&
        ((byte & ROW_STATE_KEEPS_SHAPE) !== 0
          ? (change.shapes & bit) === 0
          : (change.dashed & bit) === 0 || !this.dashedRow(group, row))
      ) {
        continue;
      }
      if (!held) {
        held = new Set();
        into.set(group, held);
      }
      held.add(row);
    }
  }

  private list(set: number, group: RowGroup, row: number): void {
    let rows = this.exceptions.get(set);
    if (!rows) {
      rows = new Map();
      this.exceptions.set(set, rows);
    }
    let held = rows.get(group);
    if (!held) {
      held = new Set();
      rows.set(group, held);
    }
    if (held.has(row)) return;
    held.add(row);
    this.listed++;
  }

  private unlist(group: RowGroup, row: number): void {
    for (const rows of this.exceptions.values()) {
      if (rows.get(group)?.delete(row)) this.listed--;
    }
  }

  /** Whether a row is listed as packed as drawn */
  private isListed(group: RowGroup, row: number): boolean {
    if (this.listed === 0) return false;
    for (const rows of this.exceptions.values()) if (rows.get(group)?.has(row)) return true;
    return false;
  }

  /**
   * Starts the drawing of a layer in a frame: what the drawing reads (the motion of the sets in one
   * draw on the flat map with a camera, nothing on the terrain and the globe; every row of a set
   * written again when it changes), once per frame the uniforms of the sets whose operation
   * changed, and the uniforms of every set with a motion whenever the center of the camera changed,
   * within a frame too (each copy of the world in view is drawn about its own center). A set no
   * sketch holds any more keeps the motion it was drawn with while rows written that wait for their
   * chunks name it (`TableWrittenRows`): they are drawn from the shapes their chunks held, moved
   * where they were written
   */
  frame(
    oneDraw: boolean,
    surface: TableLayerSurface['kind'],
    frame: number,
    zoom = this.zoom,
  ): void {
    const placed = this.placed;
    if (!placed) return;
    const center = this.host.cameraCenter();
    const fast = oneDraw && surface === 'flat' && center !== null;
    if (fast !== this.fast) {
      this.fast = fast;
      // What the drawing reads changed: every row of a set is written again
      this.readChanged(EVERY_ROW);
    }
    const moved = center?.[0] !== this.center?.[0] || center?.[1] !== this.center?.[1];
    this.center = center;
    if (frame === this.framed) {
      // Another copy of the world in the same frame: the sets are written again about its center
      const at = center ?? [0, 0];
      for (let set = 1; set <= MOTION_SETS && moved; set++) {
        const operation = this.operations[set];
        if (!operation) continue;
        this.values.writeSet(set, operation, at, this.fallbacks[set], this.unders[set]);
      }
      return;
    }
    this.framed = frame;
    // A new zoom may change the sets whose Circles are read: taken in the next pass before the main
    // one, with the rows written again
    if (zoom !== this.zoom) {
      this.zoom = zoom;
      if (this.circlesOffNow() !== this.circlesOff || this.dashesOffNow() !== this.dashesOff) {
        this.host.requestRepaint();
      }
    }
    this.regions.clear();
    let read = 0;
    for (let set = 1; set <= MOTION_SETS; set++) {
      const motion = placed.setMotionOf(set);
      const kept = motion === null && this.writes.names(set);
      const operation = kept ? this.operations[set] : (motion?.operation ?? null);
      const fallback = kept ? this.fallbacks[set] : (motion?.fallback ?? [0, 0]);
      const under = kept ? this.unders[set] : (motion?.under ?? NO_UNDER);
      if (
        operation !== this.operations[set] ||
        under !== this.unders[set] ||
        (operation && moved)
      ) {
        this.values.writeSet(set, operation, center ?? [0, 0], fallback, under);
        this.operations[set] = operation;
        this.fallbacks[set] = fallback;
        this.unders[set] = under;
      }
      if (operation) read |= 1 << set;
    }
    const unread = unreadSets(fast, this.operations, this.circlesOff, this.dashesOff);
    read &= ~unread.all;
    this.drawMotion =
      read === 0
        ? NO_ROWS_MOTION
        : {
            sets: read,
            shapes: read & ~unread.shapes,
            dashed: read & ~unread.dashed,
            values: this.values,
          };
  }

  /**
   * The motion of a set the edge pass of the extents moves its rows by (6.6): as the drawing moves
   * them now (a set no sketch holds any more keeps the motion it was drawn with while rows written
   * that wait for their chunks name it); null for a set without one
   */
  extentMotionOf(set: number): ExtentSetMotion | null {
    const motion = this.placed?.setMotionOf(set);
    if (motion || !this.writes.names(set)) return motion ?? null;
    const operation = this.operations[set];
    return operation ? { operation, under: this.unders[set], fallback: this.fallbacks[set] } : null;
  }

  /**
   * The sets whose rows the drawing moves (bit s for set s) as the edge pass of the extents reads
   * them, those of them it moves for a row that keeps its shape and for a dashed or dotted row: the
   * sets with a motion now, with what the drawing reads as the last frame decided it
   */
  extentReads(): Pick<RowsMotion, 'sets' | 'shapes' | 'dashed'> {
    if (!this.fast || !this.placed) return NO_ROWS_MOTION;
    const unread = this.exceptionsNow();
    let sets = 0;
    for (let set = 1; set <= MOTION_SETS; set++) {
      if (this.extentMotionOf(set)) sets |= 1 << set;
    }
    sets &= ~unread.all;
    return { sets, shapes: sets & ~unread.shapes, dashed: sets & ~unread.dashed };
  }

  /** The count of the changes of the bytes of the rows the edge pass of the extents reads */
  get extentStates(): number {
    return this.host.rowState().extentChanges;
  }

  /**
   * Calls `fn` with the chunks the edge pass of the extents draws (6.6): the chunks of rows drawn in
   * one draw, written to the GPU, that hold a row of one of `sets`, in view or not. The chunks of
   * the cut before, drawn while those of the new cut are built, are left out (they may hold an older
   * shape of their rows)
   */
  forEachExtentChunk(sets: number, fn: ExtentChunkVisitor): void {
    if (sets === 0) return;
    const rowState = this.host.rowState();
    for (const [layerId, cache] of this.host.layers) {
      for (const groups of [cache.groups.values(), cache.extras.values()]) {
        for (const groupCache of groups) {
          const texture = groupCache.texture;
          if (!texture || groupCache.drawing !== 'one-draw') continue;
          let framed: boolean | undefined;
          for (const chunk of groupCache.chunks ?? []) {
            if (chunk.type !== 'rows') continue;
            const gpu = chunk.batches;
            if (!gpu?.uploaded || gpu.disposed || (this.maskOf(groupCache, chunk) & sets) === 0) {
              continue;
            }
            framed ??= rowState.mayFrame(groupCache);
            fn(layerId, groupCache.group, framed, gpu, texture, chunk);
          }
        }
      }
    }
  }

  /** The motion a draw of a chunk of rows of a group is given (none for one with no set read) */
  motionOf(groupCache: GroupCache, chunk: TableChunk): RowsMotion {
    const motion = this.drawMotion;
    if (motion.sets === 0 || (this.maskOf(groupCache, chunk) & motion.sets) === 0) {
      return NO_ROWS_MOTION;
    }
    return motion;
  }

  /** The rows of a group written that wait for their chunks, with their sets */
  waitingIn(groupCache: GroupCache): WaitingRows | undefined {
    return this.writes.waitingIn(groupCache);
  }

  /** The set of motion of a row of a group was written: the chunks holding it hold the set */
  written(groupCache: GroupCache, row: number, byte: number): void {
    const set = (byte & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
    if (set === 0) return;
    const sides = [groupCache.chunks, groupCache.retiring, groupCache.other?.chunks];
    for (const chunks of sides) {
      for (const chunk of chunks ?? []) {
        const mask = this.masks.get(chunk);
        if (mask === undefined || row < chunk.range.from || row >= chunk.range.to) continue;
        if ((mask & (1 << set)) !== 0) continue;
        this.masks.set(chunk, mask | (1 << set));
        this.maskChanges++;
      }
    }
  }

  /** The sets of the rows of a chunk (read from the bytes of their states the first time) */
  private maskOf(groupCache: GroupCache, chunk: TableChunk): number {
    let mask = this.masks.get(chunk);
    if (mask !== undefined) return mask;
    mask = 0;
    const { bytes } = groupCache;
    const to = Math.min(chunk.range.to, bytes.length);
    for (let row = chunk.range.from; row < to; row++) {
      const set = (bytes[row] & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
      if (set !== 0) mask |= 1 << set;
    }
    this.masks.set(chunk, mask);
    return mask;
  }

  /**
   * A row written in place: written as drawn again (its shape packed again) when it is packed as
   * drawn now, or was
   */
  writeOf(groupCache: GroupCache, row: number, write: MotionWrite): void {
    if ((write.what & ROW_WRITE_GEOMETRY) !== 0 || !this.asDrawn(groupCache.group, row)) return;
    write.what |= ROW_WRITE_GEOMETRY;
    write.sameShape = false;
  }

  /** Whether a row is packed as drawn now, or was */
  private asDrawn(group: RowGroup, row: number): boolean {
    if (!this.placed) return false;
    return this.exceptionOf(group, row) !== 0 || this.isListed(group, row);
  }

  /**
   * Rows took a set or left one, their shapes as placed the same (6.9): their bytes are written
   * one at a time in the next pass before the main one (`applyStates`), and those packed as drawn
   * now, or before, are written again
   */
  private statesWritten(refs: readonly number[]): void {
    for (const ref of refs) this.states.push(ref);
    this.host.requestRepaint();
  }

  /**
   * Writes the bytes of the rows whose state alone changed since the last pass before the main
   * one, there (with the rows written in place)
   */
  applyStates(): void {
    this.writes.settle();
    if (this.placed) this.takeCircles();
    if (this.states.length === 0) return;
    const redrawn: SetRows = new Map();
    const places = this.placesOf(this.states.splice(0));
    const rowState = this.host.rowState();
    let groupCache: GroupCache | undefined;
    let written = false;
    for (const place of places) {
      if (groupCache?.group !== place.group) groupCache = rowState.cacheOfGroup(place.group);
      if (!groupCache) continue;
      if (groupCache.stateVersion >= 0 && rowState.writeByte(groupCache, place.row, false)) {
        written = true;
      }
      if (!this.asDrawn(place.group, place.row)) continue;
      let held = redrawn.get(place.group);
      if (!held) {
        held = new Set();
        redrawn.set(place.group, held);
      }
      held.add(place.row);
    }
    if (written) this.host.requestRepaint();
    if (redrawn.size > 0) this.writeRows(redrawn);
  }

  /**
   * The places of the rows of references (those with none left out), their locks read at once,
   * one read of the values of each run of rows of one layer (`readLocks`), so that writing their
   * bytes one at a time reads the lock of none of them alone
   */
  private placesOf(refs: readonly number[]): RowPlace[] {
    const reader = this.placed as PlacedRows;
    const places: RowPlace[] = [];
    const runs: LayerRun[] = [];
    let from = 0;
    const rows = new Int32Array(refs.length);
    for (const ref of refs) {
      const place = reader.placeOf(ref);
      if (!place) continue;
      const at = places.length;
      if (at > from && place.layerId !== places[from].layerId) {
        runs.push({ layerId: places[from].layerId, rows: rows.subarray(from, at) });
        from = at;
      }
      rows[at] = ref;
      places.push(place);
    }
    if (places.length > from) {
      runs.push({ layerId: places[from].layerId, rows: rows.subarray(from, places.length) });
    }
    reader.readLocks(runs);
    return places;
  }

  /** Whether a chunk of a group meets a box, where it is or moved by the sets of its rows */
  meets(groupCache: GroupCache, chunk: TableChunk, bounds: BBox): boolean {
    if (chunk.type === 'immediate') return true;
    const box = chunk.bounds;
    if (box[0] <= bounds[2] && box[2] >= bounds[0] && box[1] <= bounds[3] && box[3] >= bounds[1]) {
      return true;
    }
    const mask = this.placed ? this.maskOf(groupCache, chunk) & this.values.moving : 0;
    return mask !== 0 && this.meetsMoved(mask, box, bounds);
  }

  /** Whether the chunks of a group that meet a box are built */
  builtInView(groupCache: GroupCache, chunks: readonly TableChunk[], bounds: BBox): boolean {
    for (const chunk of chunks) {
      if (chunk.type === 'immediate') continue;
      if (this.meets(groupCache, chunk, bounds) && (!chunk.batches || chunk.stale)) return false;
    }
    return true;
  }

  /**
   * The frame a chunk of a group is built in: the one given, or, for a chunk that meets its view
   * moved by its sets only, the frame over the box of the chunk (the build skips a chunk out of the
   * view of its frame)
   */
  buildFrame<F extends { readonly bounds: BBox }>(
    groupCache: GroupCache,
    chunk: TableChunk,
    frame: F,
  ): F {
    if (chunk.type === 'immediate' || !this.placed || this.values.moving === 0) return frame;
    const box = chunk.bounds;
    const { bounds } = frame;
    if (box[0] <= bounds[2] && box[2] >= bounds[0] && box[1] <= bounds[3] && box[3] >= bounds[1]) {
      return frame;
    }
    return this.meets(groupCache, chunk, bounds) ? { ...frame, bounds: box } : frame;
  }

  /** Whether a box moved by the motion of one of some sets meets a view */
  private meetsMoved(mask: number, box: BBox, bounds: BBox): boolean {
    const query: BoundingBox = {
      minX: bounds[0],
      minY: bounds[1],
      maxX: bounds[2],
      maxY: bounds[3],
    };
    const held = Float64Array.from(box);
    const size = sizeOf(held);
    for (let set = 1; set <= MOTION_SETS; set++) {
      const operation = this.operations[set];
      if (((mask >> set) & 1) === 0 || !operation) continue;
      // Moves stacked under its operation: its rows are drawn wherever they are
      if (this.unders[set].length > 0) return true;
      for (const variant of variantsOf(operation)) {
        const uniform = variant === true;
        const key = `${set}|${uniform}|${bounds.join()}`;
        let region = this.regions.get(key);
        if (region === undefined) {
          region = inverseRegion(operation, query, uniform);
          this.regions.set(key, region);
        }
        if (!region) return true;
        const width = widthOf(operation, query, region.box, uniform, size);
        if (width === null || regionMeets(region, held, width)) return true;
      }
    }
    return false;
  }

  /**
   * The operation of a set alone changed: the uniforms are written again in the next frame, and its
   * rows packed as drawn are written again
   */
  private moved(set: number): void {
    const rows = this.exceptions.get(set);
    if (rows) this.writeRows(rows);
    this.host.requestRepaint();
  }

  /** Tells the drawing the shapes of rows written */
  private writeRows(rows: SetRows): void {
    for (const [group, held] of rows) {
      const layerId = this.layerOf(group);
      if (layerId === undefined || held.size === 0) continue;
      const writes: InPlaceRowWrite[] = [];
      for (const row of held) {
        writes.push({
          group: group.handle,
          row,
          handle: this.drawn.refOf(group, row),
          what: ROW_WRITE_GEOMETRY,
          sameShape: false,
          from: 0,
          to: 0,
          keys: [],
        });
      }
      this.host.rowsWritten(layerId, writes);
    }
    this.host.requestRepaint();
  }

  /** The layer of a group drawn */
  private layerOf(group: RowGroup): string | undefined {
    for (const [layerId, cache] of this.host.layers) {
      if (cache.groups.get(group.handle)?.group === group || cache.extras.has(group)) {
        return layerId;
      }
    }
    return undefined;
  }

  /**
   * The references of the rows of a set whose shapes the drawing keeps elsewhere than in its
   * chunks of rows: those packed as drawn, and those drawn at once
   */
  cachedRowsOf(set: number): number[] {
    const out: number[] = [];
    for (const [group, held] of this.exceptions.get(set) ?? []) {
      for (const row of held) out.push(this.drawn.refOf(group, row));
    }
    for (const cache of this.host.layers.values()) {
      for (const groupCache of [...cache.groups.values(), ...cache.extras.values()]) {
        for (const chunk of groupCache.chunks ?? []) {
          if (chunk.type !== 'immediate') continue;
          for (let row = chunk.range.from; row < chunk.range.to; row++) {
            const byte = groupCache.bytes[row] ?? 0;
            if ((byte & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT !== set) continue;
            out.push(this.drawn.refOf(groupCache.group, row));
          }
        }
      }
    }
    return out;
  }
}

/**
 * A reader of the rows answering some of its members otherwise, the others from the reader (its
 * methods bound to it, once each)
 *
 * @internal
 */
export function readerWith(reader: DrawnRows, overrides: Partial<DrawnRows>): DrawnRows {
  // Bound once per method, again when the method of the reader is another one
  const bound = new Map<PropertyKey, { of: unknown; method: unknown }>();
  return new Proxy(reader, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) {
        return overrides[property as keyof DrawnRows];
      }
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== 'function') return value;
      let held = bound.get(property);
      if (held?.of !== value) {
        held = { of: value, method: (value as (...args: unknown[]) => unknown).bind(target) };
        bound.set(property, held);
      }
      return held.method;
    },
    // A member it answers otherwise is written, and described, there (a spy of a test wraps it)
    getOwnPropertyDescriptor(target, property) {
      return Object.hasOwn(overrides, property)
        ? Object.getOwnPropertyDescriptor(overrides, property)
        : Reflect.getOwnPropertyDescriptor(target, property);
    },
    defineProperty(target, property, descriptor) {
      return Object.hasOwn(overrides, property)
        ? Reflect.defineProperty(overrides, property, descriptor)
        : Reflect.defineProperty(target, property, descriptor);
    },
    set(target, property, value) {
      return Object.hasOwn(overrides, property)
        ? Reflect.set(overrides, property, value)
        : Reflect.set(target, property, value, target);
    },
  });
}
