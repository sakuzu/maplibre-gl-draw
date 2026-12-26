// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The GPU chunks of rows: how they are cut, built, kept true to the surface and drawn (`RowChunks`)
 *
 * What draws rows (the layers from the rows of their Store, `table-retained.ts`) keeps a set of
 * chunks for each group of rows (`RowSet`), and gives what is its own through a host: the rows, the
 * kind of each, the styles, the state of the rows, the motions.
 *
 * A chunk is a run of rows in their order, so drawing the chunks in order and skipping the ones out
 * of view keeps the order. It is drawn one of two ways:
 *
 * - in one draw (`renderers/rows/`): a chunk holds rows of every kind (points, lines, polygons) and
 *   ends only where a row is drawn one at a time
 * - by kind, where the program of the drawing in one draw cannot be made: a chunk is a run of rows
 *   of one kind, a retained batch of the renderer of its kind (`table-kinds.ts`)
 *
 * In both, the rows that cannot be in a chunk are drawn one at a time from their features, in their
 * place, the ones in view only.
 *
 * The chunks of a group are cut by looking at every row of it, or at the ranges given for it
 * (`RowChunksHost.rangesOf`). A range given is a chunk whose rows are not looked at yet (`seen`):
 * the first frame it is in view looks at the kind of its rows, and puts the chunks of them in its
 * place. The builds and the looks go on within the budget of the frames
 * (`view/retained/chunk-scheduler.ts`), only while the camera is still; a chunk to be built again
 * is drawn as it was until then, and so are the chunks of the cut before until the ones of the new
 * cut are built in view.
 *
 * On the terrain and on the globe the chunks drawn in one draw are packed for the surface, and
 * check their rows when it changes (`row-chunk-cuts.ts`).
 *
 * In the band of the analytic drape the polygons, the lines and the images are on the drape, and
 * the rows are cut for it on their own (`draped`): the points drawn in one draw are in chunks of
 * their own (the rows the drape paints join them and draw nothing there), the runs of rows the
 * drape paints are not drawn, and the other rows are drawn one at a time. With `bothSides` a set
 * keeps the chunks of the frames the drape paints and those of the other frames apart, so going
 * from one to the other cuts nothing again; the former are held under a part that gives way
 * (`DRAPED_ROWS_PART`), and one that does not fit draws its points from the chunks of the other
 * frames, its points only. Without it a set keeps the chunks of one kind of frame only, those
 * before drawn until the new ones are built in view.
 */

import type { ProjectionData } from 'maplibre-gl';
import type { BBox } from '../../geometry/types.js';
import type { Feature, Layer } from '../../store/types.js';
import type { GpuLedger } from '../gpu-ledger.js';
import type { RetainedDrawFactors } from '../renderers/draw-factors.js';
import type { PolygonTriangulator } from '../renderers/polygon/triangulator.js';
import type { RetainedRendererSet } from '../renderers/retained.js';
import type { RowStateTexture } from '../renderers/row-state.js';
import type { DrawnPictures } from '../renderers/rows/rows-pictures.js';
import {
  DRAPED_ROWS_PART,
  type RowsChunk,
  type RowsRenderer,
} from '../renderers/rows/rows-renderer.js';
import type { RowsMotion } from '../renderers/rows/rows-uniforms.js';
import {
  advanceChunkBuild,
  type ChunkBuildBudget,
  type ChunkSchedulerFrame,
  type ChunkSchedulerHost,
  chunkClock,
  createChunkBuildBudget,
  invalidateChunk,
  newRetainedChunkState,
  type RetainedChunkJob,
  type RetainedChunkState,
} from '../retained/chunk-scheduler.js';
import type { TerrainContext } from '../terrain/context.js';
import type { TessellationStep } from '../terrain/tessellation.js';
import type { ViewPassFields } from '../viewport.js';
import { RowChunkCuts, type TableLayerSurface } from './row-chunk-cuts.js';
import { RowsDraft } from './rows-draft.js';
import type { RowsToDraw } from './rows-to-draw.js';
import {
  collectRow,
  hasFillType,
  type RowsPackContext,
  type RowsStyles,
  type RowsSurface,
  rowFillCells,
  surfaceFillStep,
} from './table-collect.js';
import { buildKindBatch, disposeKindBatch, drawKindBatch, type KindBatch } from './table-kinds.js';
import { type OrderedChunkRange, partitionRowGroup, type TableRunKind } from './table-partition.js';
import { TableTurns } from './table-turns.js';
import type { TableTurnFrame } from './table-view-turns.js';

/** The rows packed between two looks at the clock */
const SLICE_ROWS = 512;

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
}

/** A chunk of rows of one kind (the drawing by kind) */
interface KindChunkState extends RetainedChunkState<KindBatch> {
  readonly type: 'retained';
  readonly range: OrderedChunkRange;
}

/** A chunk of rows drawn one at a time */
interface AtOnceChunk {
  readonly type: 'immediate';
  readonly range: OrderedChunkRange;
}

/** @internal */
export type RowChunk = RowsChunkState | KindChunkState | AtOnceChunk;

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

/** The types of the rows the analytic drape draws, and the pictures it pastes on the ground */
const DRAPED_TYPES: ReadonlySet<string> = new Set([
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
  /**
   * Whether its chunks in view have been built once. With `bothSides`, a side that takes over from
   * one shown before it has been itself is cut and built in the frame, whatever the budget, so that
   * the rows the frame before drew are drawn in it too
   */
  shown: boolean;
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
 * The ranges a group is cut into, decided before its rows are drawn: the range c is the rows from
 * `offsets[c]` to `offsets[c + 1]`, and its box is the four values from `c * 4` (NaN for a range
 * without a geometry, which is not drawn)
 *
 * @internal
 */
export interface PreparedRanges {
  readonly offsets: ArrayLike<number>;
  readonly bounds: ArrayLike<number>;
}

/**
 * The pass the chunks are built and drawn in: the frame, the factors, the budget of the builds and
 * whether the camera is still
 *
 * @internal
 */
export interface RowChunksPass extends ViewPassFields {
  readonly projectionData: ProjectionData;
  readonly zoom: number;
  /** The range to draw, on one copy of the world */
  readonly bounds: BBox;
  readonly factors: RetainedDrawFactors;
  readonly budget: ChunkBuildBudget;
  /**
   * Whether the camera is still (while it moves nothing is built, and no row of a range given is
   * looked at)
   */
  readonly settled: boolean;
  /** The renderer of the drawing in one draw */
  readonly rows: RowsRenderer;
  /** The renderers of the drawing by kind */
  readonly renderers: RetainedRendererSet;
}

/**
 * What the chunks are made with
 *
 * @internal
 */
export interface RowChunksEnv {
  /** The terrain state of the instance */
  readonly terrain?: TerrainContext;
  readonly ledger: GpuLedger;
  /** Counts the rows packed and the chunks built */
  readonly stats: { rowsPacked: number; chunksBuilt: number };
  /** Whether a set keeps the chunks of the frames the drape paints and of the others apart */
  readonly bothSides: boolean;
}

/**
 * What the chunks read of what draws the rows, and tell it
 *
 * @internal
 */
export interface RowChunksHost<G extends object, S extends RowSet<G>> {
  readonly rows: RowsToDraw<G>;
  /** What the chunks of a set are to be cut for now */
  cutOf(set: S): RowsCut;
  /** The ranges decided for a set (null: every row of it is looked at to cut it) */
  rangesOf(set: S): PreparedRanges | null;
  /**
   * How a row is drawn on a frame the drape does not paint (null for a row without a geometry)
   *
   * @param oneDraw Whether it is for the drawing in one draw (else by kind)
   * @param onSurface Whether the rows are drawn on the terrain or the globe
   */
  kindOf(set: S, row: number, oneDraw: boolean, onSurface: boolean): TableRunKind | null;
  stylesOf(set: S): RowsStyles<G>;
  /** The layer the styles of the features of a set are resolved with, drawn by kind (if any) */
  layerOf?(set: S): Layer | undefined;
  /** The feature of a row, `drawn` when it is to be drawn one at a time in this frame */
  featureOf(set: S, row: number, drawn: boolean): Feature | undefined;
  /** Whether a row is left out of what is drawn now */
  hidden(set: S, row: number): boolean;
  /** Whether a row drawn one at a time meets the frame */
  inView(set: S, row: number): boolean;
  /** The texture of the state of the rows of a set, as they are to be drawn (null without one) */
  textureOf(set: S): RowStateTexture | null;
  /** What the pictures of the points of a set are drawn from (every point without one when none) */
  picturesOf?(set: S): DrawnPictures | null;
  turnsOf(set: S, chunk: RowChunk, frame: TableTurnFrame): readonly number[];
  /** The motions a chunk is drawn with (none when undefined) */
  motionOf(set: S, chunk: RowsChunkState): RowsMotion | undefined;
  /** The frame a chunk is built in, when it is not that of the pass */
  buildFrameOf?(set: S, chunk: RowChunk, frame: ChunkSchedulerFrame): ChunkSchedulerFrame;
  /** Takes a chunk built, before it is drawn; false makes it be built again */
  built(set: S, chunk: RowsChunkState, gpu: RowsChunk): boolean;
  /** Draws a row one at a time from its feature */
  drawOne(set: S, row: number, feature: Feature): void;
  /** Ends a run of rows drawn one at a time (`drawOne`) */
  endOnes(): void;
  /** The chunks a set draws were replaced by built ones */
  adopted?(set: S): void;
  /** Which rows of a set are drawn one at a time may have changed: a new cut, or its other side */
  recut?(set: S, side: boolean): void;
  /** A range of rows was drawn */
  record?(set: S, kind: TableRunKind, from: number, to: number): void;
  /** Lets go of the chunks of the frames the drape paints that are not drawn now */
  makeRoom?(): void;
  /** Triangulates the fills of a chunk (on the spot when omitted) */
  triangulatorOf?(set: S, chunk: RowChunk): PolygonTriangulator;
}

/** The whole world: the view before the first pass */
function world(): BBox {
  return [-540, -90, 540, 90];
}

/**
 * The GPU chunks of sets of rows
 *
 * @internal
 */
export class RowChunks<G extends object, S extends RowSet<G>> {
  /** What the chunks drawn in one draw were cut with on the surfaces */
  readonly cuts: RowChunkCuts;
  /** The drawing of the chunks of rows on their turns */
  readonly turns: TableTurns<S>;
  /** The rows as the chunks of the frames the drape paints are packed from them */
  private readonly drapedRows: RowsToDraw<G>;
  private rows: RowsRenderer | null = null;
  private renderers: RetainedRendererSet | null = null;
  private pass: RowChunksPass | null = null;
  /** The frame of the pass, for the builds */
  private readonly schedule: {
    -readonly [K in keyof ChunkSchedulerFrame]: ChunkSchedulerFrame[K];
  } = { bounds: world(), zoom: 0, settled: true, budget: createChunkBuildBudget(0) };
  /** The view of the frame, on every copy of the world */
  private view: TableTurnFrame = { bounds: world() };
  /** The set whose chunks are advanced, for the hosts of the scheduler */
  private current: S | null = null;
  /** The drawing the sets are cut for while the other side of one is built (null otherwise) */
  private otherDrawing: RowsDrawing | null = null;
  private left = false;
  /** What the building asks of the chunks drawn in one draw (the tests slow its builds down) */
  readonly rowsHost: ChunkSchedulerHost<RowsChunkState, RowsChunk>;
  private readonly kindHost: ChunkSchedulerHost<KindChunkState, KindBatch>;

  constructor(
    private readonly host: RowChunksHost<G, S>,
    private readonly env: RowChunksEnv,
  ) {
    this.cuts = new RowChunkCuts(env.terrain, env.stats);
    this.turns = new TableTurns({
      rows: () => this.rows,
      turnsOf: (set, chunk, frame) => host.turnsOf(set, chunk, frame),
      motionOf: (set, chunk) => host.motionOf(set, chunk),
      picturesOf: (set) => host.picturesOf?.(set) ?? null,
      record: (set, kind, from, to) => host.record?.(set, kind, from, to),
    });
    this.drapedRows = withoutDrapedRows(host.rows);
    this.rowsHost = {
      isStale: () => false,
      startJob: (chunk, origin) => {
        // The rows written before the build starts are packed by it as they are written
        chunk.written = null;
        return this.rowsJob(this.current as S, chunk, origin);
      },
      adoptJob: () => host.adopted?.(this.current as S),
      disposeBatches: (gpu) => {
        this.cuts.drop(gpu);
        this.rows?.disposeChunk(gpu);
      },
      draw: () => true,
      packedOf: (chunk) => chunk.batches?.data ?? null,
      turnsOf: (chunk, frame) => host.turnsOf(this.current as S, chunk, frame),
    };
    this.kindHost = {
      isStale: () => false,
      startJob: (chunk, origin) => this.kindJob(this.current as S, chunk, origin),
      adoptJob: () => {},
      disposeBatches: (batch) => {
        if (this.renderers) disposeKindBatch(batch, this.renderers);
      },
      draw: () => true,
    };
  }

  /** Whether work was left for later frames since the frame began */
  get pending(): boolean {
    return this.left;
  }

  /** Sets the surface the rows are drawn on in this frame */
  setSurface(surface: TableLayerSurface): void {
    this.cuts.setSurface(surface);
  }

  /** Starts a frame (no work is left yet) */
  beginFrame(): void {
    this.left = false;
  }

  /** Starts a pass: what the chunks are advanced and drawn with until the next one */
  beginPass(pass: RowChunksPass): void {
    this.pass = pass;
    this.rows = pass.rows;
    this.renderers = pass.renderers;
    this.view = { bounds: pass.bounds, range: pass.range };
    const schedule = this.schedule;
    schedule.bounds = pass.bounds;
    schedule.range = pass.range;
    schedule.shift = pass.shift;
    schedule.zoom = pass.zoom;
    schedule.settled = pass.settled;
    schedule.budget = pass.budget;
  }

  /**
   * Advances the chunks of a set drawn in this pass, within the budget: the cut, the looks at the
   * rows, the builds and the checks against the surface; the chunks of the cut before go once those
   * of the new one are built in view
   */
  advance(set: S): void {
    this.useSide(set, isDraped(this.host.cutOf(set).drawing));
    const whole = this.takesOver(set, set.other);
    this.cut(set, whole);
    this.advanceBuilds(set, whole);
    const chunks = set.chunks ?? [];
    // The chunks in view cut for an older surface check their rows against this one
    for (const chunk of chunks) if (chunk.type === 'rows') this.checkCut(set, chunk);
    // In the view of every copy: a pass that sees none of them leaves the cut before to the other
    const built = set.chunks !== null && this.builtInView(set, chunks, this.view);
    if (built) set.shown = true;
    const retiring = set.retiring;
    if (!retiring) return;
    if (!built) {
      this.left = true;
      return;
    }
    const kept = new Set(chunks);
    for (const chunk of retiring) if (!kept.has(chunk)) this.invalidateChunk(chunk, false);
    set.retiring = null;
    this.host.adopted?.(set);
  }

  /** The chunks a set draws now, in the order of its rows (those of the cut before until then) */
  drawnChunks(set: S): readonly RowChunk[] {
    return set.retiring ?? set.chunks ?? [];
  }

  /** The chunks a set draws in one draw now that are built and in the view of the pass */
  chunksInView(set: S): RowsChunk[] {
    const inView: RowsChunk[] = [];
    for (const chunk of this.drawnChunks(set)) {
      if (chunk.type !== 'rows' || !chunk.batches || chunk.batches.refused > 0) continue;
      if (this.host.turnsOf(set, chunk, this.schedule).length > 0) inView.push(chunk.batches);
    }
    return inView;
  }

  /** Cuts a set not drawn yet, and builds its chunks in view, within the budget */
  build(set: S): void {
    this.cut(set, false);
    this.advanceBuilds(set, false);
  }

  /**
   * Cuts a set and builds every chunk of it now, in view or not (a set without ranges given: the
   * rows of a range are looked at only when it is in view)
   */
  buildWhole(set: S): void {
    const before = this.current;
    this.current = set;
    try {
      for (const chunk of this.cutNow(set)) {
        if (chunk.type === 'immediate') continue;
        const origin = centerOf(chunk.bounds);
        const job =
          chunk.type === 'rows'
            ? this.rowsJob(set, chunk, origin)
            : this.kindJob(set, chunk, origin);
        job.step(Number.POSITIVE_INFINITY, chunkClock);
        const built = job.take();
        if (!built) continue;
        (chunk as RetainedChunkState<RowsChunk | KindBatch>).batches = built;
        chunk.origin = origin;
      }
    } finally {
      this.current = before;
    }
  }

  /** Whether the chunks of a set in the view of a frame are built */
  builtInView(set: S, chunks: readonly RowChunk[], frame: TableTurnFrame): boolean {
    return chunks.every(
      (chunk) =>
        chunk.type === 'immediate' ||
        (chunk.batches && !chunk.stale) ||
        this.host.turnsOf(set, chunk, frame).length === 0,
    );
  }

  // === Letting go ===

  /**
   * Makes the chunks a set draws build again (with `keepDrawing`, drawn until they are built). A set
   * whose rows are to be cut again and must not be drawn as they were is released instead
   * (`release`): the chunks of a cut before are drawn until the new ones are built, empty ones too
   */
  invalidate(set: S, keepDrawing: boolean): void {
    for (const chunk of set.chunks ?? []) this.invalidateChunk(chunk, keepDrawing);
    if (keepDrawing) return;
    for (const chunk of set.retiring ?? []) this.invalidateChunk(chunk, false);
    set.retiring = null;
  }

  /** Makes a chunk build again (with `keepDrawing`, drawn until the new one is built) */
  invalidateChunk(chunk: RowChunk, keepDrawing: boolean): void {
    if (chunk.type === 'immediate') return;
    if (chunk.type === 'rows') {
      invalidateChunk<RowsChunkState, RowsChunk>(chunk, this.rowsHost, keepDrawing);
      chunk.written = null;
      return;
    }
    invalidateChunk<KindChunkState, KindBatch>(chunk, this.kindHost, keepDrawing);
  }

  /** Releases every chunk of a set */
  release(set: S): void {
    this.releaseSide(set);
    if (set.other) this.releaseSide(set.other);
    set.other = null;
  }

  /**
   * Lets go of the chunks of a set for the frames the drape paints: those kept apart, and with
   * `all` those it draws too. They are cut again when they are drawn
   */
  releaseDraped(set: S, all: boolean): void {
    if (set.other && isDraped(set.other.drawing)) {
      this.releaseSide(set.other);
      set.other = null;
    }
    if (all && isDraped(set.drawing)) this.releaseSide(set);
  }

  /** Forgets the renderers (every set was released) */
  dispose(): void {
    this.pass = null;
    this.rows = null;
    this.renderers = null;
  }

  private releaseSide(side: RowSetSide): void {
    for (const chunk of side.chunks ?? []) this.invalidateChunk(chunk, false);
    for (const chunk of side.retiring ?? []) this.invalidateChunk(chunk, false);
    Object.assign(side, newRowSetSide());
  }

  // === The cut ===

  /**
   * What rows are packed with
   *
   * @param surface The surface they are packed for (none on a flat map)
   * @param draped Whether it is for a chunk of the frames the drape paints
   * @param triangulator Triangulates the fills (on the spot when omitted)
   */
  packContext(
    styles: RowsStyles<G>,
    surface: RowsSurface | null,
    draped: boolean,
    triangulator?: PolygonTriangulator,
  ): RowsPackContext<G> {
    const rows = this.rowsOf(draped);
    return { rows, slots: styles.slots, rowsStyles: styles, surface, triangulator };
  }

  private rowsOf(draped: boolean): RowsToDraw<G> {
    return draped ? this.drapedRows : this.host.rows;
  }

  /**
   * The kind of the run of a row for a drawing (null for a row without a geometry): in a frame the
   * drape paints, `draped` for a row the drape paints, the kind the drawing in one draw gives a
   * point it draws (with that drawing), and one at a time for every other row
   */
  kindOf(
    set: S,
    row: number,
    drawing: RowsDrawing,
    surfaceKind: TableLayerSurface['kind'],
  ): TableRunKind | null {
    const { rows } = this.host;
    const onSurface = surfaceKind !== 'flat';
    if (!isDraped(drawing)) return this.host.kindOf(set, row, drawing === 'one-draw', onSurface);
    if (!rows.hasGeometry(set.group, row)) return null;
    const type = rows.typeOf(set.group, row);
    if (DRAPED_TYPES.has(type)) return 'draped';
    if (drawing === 'draped' && (type === 'Point' || type === 'MultiPoint')) {
      return this.host.kindOf(set, row, true, onSurface) === 'rows' ? 'rows' : 'immediate';
    }
    return 'immediate';
  }

  /** What a set is to be cut for now (its other side, while that is built) */
  private wanted(set: S): RowsCut {
    const cut = this.host.cutOf(set);
    return this.otherDrawing === null ? cut : { ...cut, drawing: this.otherDrawing };
  }

  /**
   * Cuts a set when its drawing first needs it, and again when the classification of its rows
   * changed (the chunks of the cut before keep drawing until the new ones are built in view),
   * within the budget of the frames
   *
   * A set of one side is cut the first time whatever the budget, as its ranges are given; with
   * `whole`, any set is
   */
  private cut(set: S, whole: boolean): void {
    const { drawing, generation } = this.wanted(set);
    if (set.chunks && set.generation === generation && set.drawing === drawing) return;
    const budgeted = set.chunks ? set.drawing === drawing : this.env.bothSides;
    if (budgeted && !whole) {
      const { budget } = this.schedule;
      if (budget.canStep()) budget.step(() => this.cutNow(set));
      else this.left = true;
      return;
    }
    this.cutNow(set);
  }

  /**
   * Whether a side of a set takes over from the other: the rows were shown on the other and never on
   * this one, so they would be gone from the frame until this side is built
   */
  private takesOver(side: RowSetSide, other: RowSetSide | null): boolean {
    return this.env.bothSides && !side.shown && other?.shown === true;
  }

  /** Cuts a set into chunks for its drawing */
  private cutNow(set: S): RowChunk[] {
    const { drawing, surfaceKind, generation } = this.wanted(set);
    const prepared = this.host.rangesOf(set);
    const draped = isDraped(drawing);
    const chunks = prepared
      ? chunksOfRanges(prepared, draped)
      : this.chunksOfRows(set, drawing, surfaceKind);
    this.host.recut?.(set, false);
    const drawn = set.chunks;
    if (drawn && set.drawing === drawing) {
      this.retire(set);
    } else if (drawn) {
      // Those of another drawing go now
      for (const chunk of [...drawn, ...(set.retiring ?? [])]) this.invalidateChunk(chunk, false);
      set.retiring = null;
    }
    set.chunks = chunks;
    set.drawing = drawing;
    set.surfaceKind = surfaceKind;
    set.generation = generation;
    return chunks;
  }

  /**
   * Makes the chunks of a set give way to those of a new cut: they are drawn until the new ones are
   * built in view. While those of an older cut are still drawn, a set of one side goes on drawing
   * these (its newer ones may not be built, and would leave holes); a set of two sides draws the
   * newer ones, as far as they are built. A set of one side whose chunks in view were never all
   * built has no whole picture to go on with: they go, so that the new ones are drawn as they are
   * built, unless the camera moves (nothing is built until it is still)
   */
  private retire(set: S): void {
    if (!this.env.bothSides && !set.shown && this.schedule.settled) {
      for (const chunk of set.chunks ?? []) this.invalidateChunk(chunk, false);
      return;
    }
    const keepOlder = set.retiring !== null && !this.env.bothSides;
    for (const chunk of (keepOlder ? set.chunks : set.retiring) ?? []) {
      this.invalidateChunk(chunk, false);
    }
    if (!keepOlder) set.retiring = set.chunks;
  }

  /** Looks at rows of a set and cuts them into chunks (every row when no range is given) */
  private chunksOfRows(
    set: S,
    drawing: RowsDrawing,
    surfaceKind: TableLayerSurface['kind'],
    range?: OrderedChunkRange,
  ): RowChunk[] {
    const ranges = partitionRowGroup(
      this.host.rows,
      set.group,
      (row) => this.kindOf(set, row, drawing, surfaceKind),
      undefined,
      range,
    );
    return ranges.flatMap((each) => makeChunk(each, isDraped(drawing)));
  }

  /**
   * Makes a set draw the side of a drawing: the chunks of the frames the drape paints, or those of
   * the others. With `bothSides` the side drawn until now is kept apart, cut as it is; without it,
   * it is drawn until the chunks of the new side are built in view
   */
  useSide(set: S, draped: boolean): void {
    if (set.drawing === null || isDraped(set.drawing) === draped) return;
    if (this.env.bothSides) {
      // The chunks of a cut before are not kept
      for (const chunk of set.retiring ?? []) this.invalidateChunk(chunk, false);
      set.retiring = null;
      const other = set.other ?? newRowSetSide();
      set.other = sideOf(set);
      Object.assign(set, sideOf(other));
    } else {
      this.retire(set);
      Object.assign(set, newRowSetSide(), { retiring: set.retiring, shown: set.shown });
    }
    this.host.recut?.(set, true);
  }

  /** Runs `fn` with the other side of a set drawn, and draws its side again afterwards */
  onOtherSide<T>(set: S, fn: () => T): T {
    const other = set.other as RowSetSide;
    const kept = sideOf(set);
    Object.assign(set, sideOf(other));
    try {
      return fn();
    } finally {
      Object.assign(other, sideOf(set));
      Object.assign(set, kept);
    }
  }

  // === The builds ===

  /**
   * Looks at the rows of the chunks in view not looked at yet, and builds the chunks in view, each
   * in the order of the rows, within the budget (whatever the budget with `whole`)
   */
  private advanceBuilds(set: S, whole: boolean): void {
    const { schedule } = this;
    const { budget } = schedule;
    const before = this.current;
    this.current = set;
    if (whole) schedule.budget = createChunkBuildBudget(Number.POSITIVE_INFINITY);
    try {
      const chunks = set.chunks ?? [];
      let next: RowChunk[] | null = null;
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const looked = chunk.type === 'rows' && !chunk.seen ? this.look(set, chunk) : null;
        if (looked) next ??= chunks.slice(0, i);
        for (const each of looked ?? [chunk]) {
          this.advanceChunk(set, each);
          next?.push(each);
        }
      }
      if (next) set.chunks = next;
    } finally {
      schedule.budget = budget;
      this.current = before;
    }
  }

  /**
   * Looks at the kind of the rows of a range given, a step of the budget
   *
   * @returns The chunks that take its place (null when it is not looked at in this frame)
   */
  private look(set: S, chunk: RowsChunkState): RowChunk[] | null {
    const { schedule } = this;
    if (this.host.turnsOf(set, chunk, schedule).length === 0) return null;
    if (!schedule.settled || !schedule.budget.canStep()) {
      this.left = true;
      return null;
    }
    const { drawing, surfaceKind } = this.wanted(set);
    return schedule.budget.step(() => this.chunksOfRows(set, drawing, surfaceKind, chunk.range));
  }

  /** Builds a chunk in view (a step of its build, within the budget) */
  private advanceChunk(set: S, chunk: RowChunk): void {
    if (chunk.type === 'immediate' || (chunk.type === 'rows' && !chunk.seen)) return;
    const frame = this.host.buildFrameOf?.(set, chunk, this.schedule) ?? this.schedule;
    const left =
      chunk.type === 'rows'
        ? advanceChunkBuild(chunk, frame, this.rowsHost)
        : advanceChunkBuild(chunk, frame, this.kindHost);
    if (left) this.left = true;
  }

  /** Checks a chunk in view against the surface of the frame, when it was cut for an older one */
  private checkCut(set: S, chunk: RowsChunkState): void {
    const gpu = chunk.batches;
    if (!gpu || gpu.refused > 0 || chunk.job || chunk.stale) return;
    if (!this.cuts.outdated(gpu)) return;
    if (this.host.turnsOf(set, chunk, this.schedule).length === 0) return;
    if (!this.schedule.settled) {
      this.left = true;
      return;
    }
    const styles = this.host.stylesOf(set);
    if (!this.rows || gpu.data.palette !== styles.palette) return;
    const rows = this.rowsOf(chunk.draped);
    const triangulator = this.host.triangulatorOf?.(set, chunk);
    const checked = { gpu, group: set.group, rows, styles, triangulator };
    const result = this.cuts.check(checked, this.rows, this.schedule.budget);
    // What the chunk holds changed (its rows written in place, on the GPU before the next frame)
    if (result === 'changed') chunk.content++;
    if (result === 'unfit') this.invalidateChunk(chunk, true);
    if (result !== 'same') this.left = true;
  }

  /**
   * A build of a chunk drawn in one draw: the rows packed a slice at a time (for a frame the drape
   * paints, without the rows the drape paints). What draws the rows takes it before it is drawn
   * (`built`); when it refuses it, nothing is built and the chunk is built again
   */
  private rowsJob(
    set: S,
    chunk: RowsChunkState,
    origin: [number, number],
  ): RetainedChunkJob<RowsChunk> {
    const rows = this.rows as RowsRenderer;
    const { group } = set;
    const { range, draped } = chunk;
    const { stats } = this.env;
    // On the terrain or the globe the rows are packed for the surface of the frame the build
    // starts in: its fills with the step of the surface coarsened for the cells of the chunk
    const start = this.cuts.start();
    const base = start?.base ?? null;
    let cells = 0;
    let filled = false;
    let counted = !base;
    const styles = this.host.stylesOf(set);
    const { palette } = styles;
    const triangulator = this.host.triangulatorOf?.(set, chunk);
    const contextFor = (surface: RowsSurface | null) =>
      this.packContext(styles, surface, draped, triangulator);
    let context = contextFor(start ? this.cuts.surfaceOf(null) : null);
    const roundedOrigin: [number, number] = [Math.fround(origin[0]), Math.fround(origin[1])];
    const draft = new RowsDraft(range.to - range.from, range.from, range.vertices, palette);
    let at = range.from;
    let result: RowsChunk | null = null;
    let disposed = false;
    return {
      step: (deadline, now) => {
        while (!counted) {
          const end = Math.min(range.to, at + SLICE_ROWS);
          for (; at < end; at++) {
            cells += rowFillCells(group, at, context, base as TessellationStep);
            filled ||= hasFillType(context.rows, group, at);
          }
          if (at >= range.to) {
            counted = true;
            at = range.from;
            const terrain = this.env.terrain as TerrainContext;
            const step = surfaceFillStep(terrain, base as TessellationStep, cells);
            context = contextFor(this.cuts.surfaceOf(step));
          } else if (now() >= deadline) {
            return false;
          }
        }
        do {
          const end = Math.min(range.to, at + SLICE_ROWS);
          // Counted as they are packed, in the frame they are packed in
          stats.rowsPacked += end - at;
          for (; at < end; at++) {
            collectRow(group, at, at - range.from, draft, roundedOrigin, context);
          }
        } while (at < range.to && now() < deadline);
        if (at < range.to) return false;
        stats.chunksBuilt++;
        if (start) draft.spreadRuns();
        // The other side of a set draws the points of a chunk that gives way
        const part = draped && this.env.bothSides ? DRAPED_ROWS_PART : undefined;
        result = rows.createChunk(draft.finish(roundedOrigin, palette), part);
        if (start) this.cuts.keep(result, start, context.surface?.fill ?? null, filled, draft);
        if (!this.host.built(set, chunk, result)) {
          rows.disposeChunk(result);
          result = null;
          chunk.stale = true;
        }
        chunk.written = null;
        return true;
      },
      take: () => result,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (result) rows.disposeChunk(result);
        else draft.releaseStyles();
      },
    };
  }

  /** A build of a chunk drawn by kind: the batch of the features of its rows drawn */
  private kindJob(
    set: S,
    chunk: KindChunkState,
    origin: [number, number],
  ): RetainedChunkJob<KindBatch> {
    const { host } = this;
    const { range } = chunk;
    let result: KindBatch | null = null;
    return {
      step: () => {
        const features: Feature[] = [];
        for (let row = range.from; row < range.to; row++) {
          if (host.hidden(set, row) || !host.rows.hasGeometry(set.group, row)) continue;
          const feature = host.featureOf(set, row, false);
          if (feature) features.push(feature);
        }
        this.env.stats.chunksBuilt++;
        result = buildKindBatch(
          range.kind,
          features,
          host.layerOf?.(set),
          [Math.fround(origin[0]), Math.fround(origin[1])],
          this.renderers as RetainedRendererSet,
          host.triangulatorOf?.(set, chunk),
        );
        return true;
      },
      take: () => result,
      dispose: () => {
        if (result && this.renderers) disposeKindBatch(result, this.renderers);
      },
    };
  }

  // === Drawing ===

  /** Draws the rows `[from, to)` of a chunk of a set */
  drawRange(set: S, chunk: RowChunk, from: number, to: number): void {
    if (to <= from) return;
    const { host, schedule } = this;
    if (chunk.type === 'immediate') {
      this.drawOnes(set, from, to);
      host.record?.(set, 'immediate', from, to);
      return;
    }
    if (host.turnsOf(set, chunk, schedule).length === 0) return;
    const pass = this.pass as RowChunksPass;
    const texture = this.textureToDraw(set, chunk);
    // A chunk of the frames the drape paints that cannot be drawn (not built yet, or refused for
    // the share of the parts that give way) draws its points from the chunks of the other frames,
    // or waits for them
    if (!chunk.batches || !texture) {
      const refused = isRefused(chunk);
      if (refused) this.refusedChunk(chunk as RowsChunkState);
      else this.left = true;
      if (refused || (chunk.type === 'rows' && chunk.draped)) {
        this.drawFromOtherSide(set, from, to, refused);
      }
      return;
    }
    if (chunk.type === 'rows') {
      this.cuts.reportCoarsening(chunk.batches);
      this.turns.drawRows(set, chunk, from, to, pass, texture);
      return;
    }
    drawKindBatch(chunk.batches, pass.renderers, pass.zoom, pass.projectionData, pass.factors);
    host.record?.(set, chunk.range.kind, from, to);
  }

  /**
   * The rows a chunk of a set draws in this pass (`drawRange`), so that what is drawn among them is
   * drawn with them: all of its rows when it is in view and on the GPU; in a frame the drape
   * paints, those of the chunks of the other frames its points are drawn from; else none
   */
  rowsDrawn(set: S, chunk: RowChunk): ReadonlyArray<Pick<OrderedChunkRange, 'from' | 'to'>> {
    if (chunk.type === 'immediate') return [chunk.range];
    if (this.host.turnsOf(set, chunk, this.schedule).length === 0) return [];
    if (this.textureToDraw(set, chunk)) return [chunk.range];
    if (chunk.type !== 'rows' || !chunk.draped) return [];
    const refused = isRefused(chunk);
    if (refused) this.releaseRefused(chunk);
    const { from, to } = chunk.range;
    return this.otherSideInView(set, from, to, refused)
      .filter(({ batches }) => batches?.uploaded === true)
      .map(({ range }) => range);
  }

  /**
   * The texture of the state of the rows of a set when a chunk of it can be drawn from its batches
   * (null while they are not built or not on the GPU, and when they were refused). A set drawn for
   * the first time, and a chunk built in this frame, are written now (in the pass before the main
   * one otherwise), so that what the frame before drew is drawn in it
   */
  private textureToDraw(set: S, chunk: RowsChunkState | KindChunkState): RowStateTexture | null {
    if (!chunk.batches) return null;
    const texture = this.host.textureOf(set);
    if (chunk.type === 'retained') return texture;
    if (!chunk.batches.uploaded) this.rows?.flushUploads();
    return chunk.batches.refused === 0 && chunk.batches.uploaded ? texture : null;
  }

  /**
   * Draws rows of a set one at a time, from their features, the ones in view
   *
   * @param skipDraped Whether the rows the drape paints are passed over (rows not cut for a frame
   *   the drape paints, or the rows that join the points of a chunk of it); the rows of a chunk
   *   drawn at once of such a frame are none of them
   */
  drawOnes(set: S, from: number, to: number, skipDraped = false): void {
    const { host } = this;
    const { rows } = host;
    for (let row = from; row < to; row++) {
      if (skipDraped && DRAPED_TYPES.has(rows.typeOf(set.group, row))) continue;
      // Compared before anything of the row is made
      if (host.hidden(set, row) || !rows.hasGeometry(set.group, row)) continue;
      if (!host.inView(set, row)) continue;
      const feature = host.featureOf(set, row, true);
      if (feature) host.drawOne(set, row, feature);
    }
    host.endOnes();
  }

  /**
   * Draws the points of the rows `[from, to)` of a chunk of the frames the drape paints from the
   * chunks of the other frames of their set, which hold them as well (only their points, tested
   * against the terrain: the drape paints the rest). With `build`, the chunks of the other frames
   * are cut and built for it when they are not (as the other frames would); else only those built
   * for the surface of the frame are drawn. The rows not drawn wait for a later frame
   */
  private drawFromOtherSide(set: S, from: number, to: number, build: boolean): void {
    const pass = this.pass as RowChunksPass;
    const texture = this.host.textureOf(set);
    for (const chunk of this.otherSideInView(set, from, to, build)) {
      if (!chunk.batches?.uploaded || !texture) {
        this.left = true;
        continue;
      }
      const a = Math.max(from, chunk.range.from);
      const b = Math.min(to, chunk.range.to);
      this.turns.drawOtherSide(set, chunk, a, b, pass, texture);
    }
  }

  /**
   * The chunks of the other frames of a set that hold rows of `[from, to)` in view, for a frame the
   * drape paints (`drawFromOtherSide`), those built written to the GPU
   */
  private otherSideInView(set: S, from: number, to: number, build: boolean): RowsChunkState[] {
    if (!this.env.bothSides || this.host.cutOf(set).drawing !== 'draped') return [];
    const chunks = build ? this.builtOtherSide(set) : this.otherSideReady(set);
    if (!chunks) {
      this.left = true;
      return [];
    }
    const inView: RowsChunkState[] = [];
    for (const chunk of chunks) {
      if (chunk.type !== 'rows' || chunk.range.to <= from || chunk.range.from >= to) continue;
      if (this.host.turnsOf(set, chunk, this.schedule).length === 0) continue;
      if (chunk.batches && !chunk.batches.uploaded) this.rows?.flushUploads();
      inView.push(chunk);
    }
    return inView;
  }

  /**
   * The chunks of the other frames of a set when they are cut for the surface of the frame (null
   * otherwise)
   */
  private otherSideReady(set: S): RowChunk[] | null {
    const { other } = set;
    const { generation, surfaceKind } = this.host.cutOf(set);
    if (!other?.chunks || other.drawing !== 'one-draw') return null;
    if (other.generation !== generation || other.surfaceKind !== surfaceKind) return null;
    return other.chunks;
  }

  /**
   * The chunks of the other frames of a set, cut and built for the surface of the frame as the
   * other frames would cut and build them (within the budget, but whatever it when they take over
   * from the chunks of these frames): the chunks of the cut before while those of the new cut are not built
   */
  private builtOtherSide(set: S): readonly RowChunk[] {
    set.other ??= newRowSetSide();
    const whole = this.takesOver(set.other, set);
    return this.onOtherSide(set, () => {
      this.otherDrawing = 'one-draw';
      try {
        this.cut(set, whole);
        this.advanceBuilds(set, whole);
        const chunks = set.chunks ?? [];
        for (const chunk of chunks) if (chunk.type === 'rows') this.checkCut(set, chunk);
        // In the view of the pass, unlike `advance`: only a pass that sees a chunk refused comes
        // here, and builds what it sees; one seen on the other copy alone may have none to build it
        if (set.chunks && this.builtInView(set, chunks, this.schedule)) {
          set.shown = true;
          return chunks;
        }
        this.left = true;
        return this.drawnChunks(set);
      } finally {
        this.otherDrawing = null;
      }
    });
  }

  /**
   * A chunk of the frames the drape paints was refused for the share of the parts that give way:
   * the chunks of those frames not used in this one are let go, and the chunk is built again once
   * what it holds fits (its points are drawn from the chunks of the other frames until then)
   */
  private refusedChunk(chunk: RowsChunkState): void {
    this.releaseRefused(chunk);
    if (this.env.ledger.fits((chunk.batches as RowsChunk).refused)) {
      this.invalidateChunk(chunk, false);
      this.left = true;
    }
  }

  /** Lets go of a chunk refused, and of the chunks of its frames not used in this one */
  private releaseRefused(chunk: RowsChunkState): void {
    const gpu = chunk.batches as RowsChunk;
    if (gpu.disposed) return;
    this.cuts.drop(gpu);
    this.rows?.disposeChunk(gpu);
    this.host.makeRoom?.();
  }
}

/** Whether the batches of a chunk were refused for the share of the parts that give way */
function isRefused(chunk: RowChunk): boolean {
  return chunk.type === 'rows' && chunk.batches !== null && chunk.batches.refused > 0;
}

/** The fields of the side a set draws, apart from the set */
function sideOf({ chunks, drawing, surfaceKind, generation, retiring, shown }: RowSetSide) {
  return { chunks, drawing, surfaceKind, generation, retiring, shown };
}

/** A chunk for a range of rows (none for a range of a chunk without a box) */
function makeChunk(range: OrderedChunkRange, draped: boolean, seen = true): RowChunk[] {
  if (range.kind === 'immediate') return [{ type: 'immediate', range }];
  // A run of rows the drape paints is drawn by no chunk
  if (range.kind === 'draped' || !range.bounds) return [];
  const state = { range, ...newRetainedChunkState(range.bounds) };
  return [
    range.kind === 'rows'
      ? ({ type: 'rows', ...state, draped, seen, written: null } as RowsChunkState)
      : ({ type: 'retained', ...state } as KindChunkState),
  ];
}

/** A chunk not looked at yet for each range given that has a box */
function chunksOfRanges({ offsets, bounds }: PreparedRanges, draped: boolean): RowChunk[] {
  const chunks: RowChunk[] = [];
  for (let c = 0; c + 1 < offsets.length; c++) {
    const box: BBox = [bounds[c * 4], bounds[c * 4 + 1], bounds[c * 4 + 2], bounds[c * 4 + 3]];
    if (Number.isNaN(box[0])) continue;
    const range = { kind: 'rows', from: offsets[c], to: offsets[c + 1], vertices: 0, bounds: box };
    chunks.push(...makeChunk(range as OrderedChunkRange, draped, false));
  }
  return chunks;
}

/** The origin of a chunk built at once: the center of its extent */
function centerOf(bounds: BBox): [number, number] {
  return [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
}

/**
 * The rows as a chunk of the points of the frames the drape paints is packed from them: the rows
 * the drape paints have no geometry there (they join the chunk and draw nothing in it)
 */
function withoutDrapedRows<G extends object>(rows: RowsToDraw<G>): RowsToDraw<G> {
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
  };
}
