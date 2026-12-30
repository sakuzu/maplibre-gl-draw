// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing of the layers from their rows (`TableLayerRenderer`), on every surface
 *
 * A layer is drawn in the order of its rows: its row groups in their order, and the GPU chunks of
 * a group in theirs, with the rows of the parts of its delta at their places among them. How the
 * chunks of a group are cut, built, kept true to the surface and drawn is in `row-chunks.ts`
 * (`RowChunks`), which reads through its host what is of the layers: the rows, their kinds
 * (`table-partition.ts`), their styles, the textures of their states, the motions of their sets,
 * and the drawing of the rows that cannot be in a chunk (images, custom types,
 * shapes that are not instanced, and by kind the dashed lines and the features with companions),
 * drawn at once from their features. The companions of the rows of the chunks are drawn among
 * them (`table-companions.ts`). The chunks of a group are cut and built within the budget of
 * the frames, the first time too, and a group keeps the chunks of the frames the analytic drape
 * paints and those of the other frames apart (`RowChunksEnv.bothSides`): those of one that take
 * over from the other are built in the frame, whatever the budget.
 *
 * The next versions of the row groups wait until their chunks in view are built
 * (`GroupVersionReceiver`), so a group is drawn from the chunks of its version from the frame the
 * version is swapped in.
 *
 * The state of the rows (not drawn, selected, moving, the number of the set framed in a color) is
 * not in the chunks: every row group has a texture of two bytes per row (`renderers/row-state.ts`),
 * made by the drawing from the state of the copies of the rows and from the state of this client
 * (what it hides, what it selects, the sets it frames: `row-highlights.ts`), and written again when
 * it changes (`table-row-state.ts`, which also swaps in the next versions of the groups). A row hidden, selected or framed on this client writes the bytes of its rows only;
 * the chunks are never made again for it (nor those drawn by kind, for a set).
 *
 * A row written in place is written into the chunk that draws it (its coordinates, its style, or
 * the row packed again into its place); a row that does not fit its place is put into the delta of
 * its layer, and drawn from there.
 *
 * For tests and measurements it can record the ranges it draws in order (`recordDraws`) and counts
 * its work (`stats`).
 *
 * The frames of a selection of many features and of the sets framed in a color
 * (`ui/bulk-frames.ts`) read what it drew in a frame (`forEachDrawnGroup`, `forEachDrawnAtOnce`,
 * `rowDrawnAtOnce`, `rowSelected`): the row groups with the textures of the state of their rows and
 * whether one of their rows is in a set, the features drawn at once, the mark of a row selected and
 * the number of its set. These reads change nothing.
 */

import type { PixelRatioInput } from '../../shared/utils/pixel-ratio.js';
import type {
  DeltaInsert,
  DrawnRows,
  GroupVersion,
  GroupVersionReceiver,
  InPlaceRowWrite,
  RowGroup,
  RowGroupHandle,
  RowTable,
} from '../../store/built-in/drawn-rows.js';
import {
  ROW_WRITE_GEOMETRY,
  ROW_WRITE_STYLE,
  sampleOfDrawnRow,
} from '../../store/built-in/drawn-rows.js';
import type { DocumentAccess } from '../../store/document-access.js';
import type { Feature, Layer } from '../../store/types.js';
import { type CompanionDocument, drawFeatureCompanionsInFrame } from '../feature-companion.js';
import type { GpuLedger } from '../gpu-ledger.js';
import { layerDrawFactors } from '../renderers/draw-factors.js';
import {
  ROW_STATE_HIDDEN,
  ROW_STATE_HIGHLIGHT_MASK,
  ROW_STATE_HIGHLIGHT_SHIFT,
  ROW_STATE_SELECTED,
  releaseRowStateTexture,
} from '../renderers/row-state.js';
import { RowsPalette } from '../renderers/rows/rows-format.js';
import {
  DRAPED_ROWS_PART,
  type RowsChunk,
  type RowsRenderer,
} from '../renderers/rows/rows-renderer.js';
import { type ChunkBuildBudget, createChunkBuildBudget } from '../retained/chunk-scheduler.js';
import type { DrawnShapes } from '../sketch/drawn-shapes.js';
import { getAnchorElevationGeneration } from '../terrain/anchor.js';
import type { TerrainContext } from '../terrain/context.js';
import { getTerrainDrapeDebug } from '../terrain/state.js';
import type { TessellationStep } from '../terrain/tessellation.js';
import { rowInRanges } from '../viewport.js';
import type { LayerPointPictures } from './layer-pictures.js';
import type { TableLayerSurface } from './row-chunk-cuts.js';
import { RowChunks } from './row-chunks.js';
import {
  type ClientState,
  emptyClientState,
  forEachRowChanged,
  RowHighlights,
  readClientState,
  type SelectionRead,
} from './row-highlights.js';
import { isDraped, type RowsChunkState, type RowsDrawing, world } from './row-sets.js';
import { type RowsToDraw, rowsToDrawOf } from './rows-to-draw.js';
import { AtOnceFeatures } from './table-at-once.js';
import {
  ROWS_LAYOUT,
  RowStyleSlots,
  type RowsPackContext,
  RowsStyles,
  type RowsSurface,
  resolveRowStyle,
  styleDecisionOf,
} from './table-collect.js';
import { companionsCutRows, TableCompanions } from './table-companions.js';
import type {
  TableDrawDeps,
  TableDrawRecord,
  TableImmediateTarget,
  TableLayerFrame,
  TableWorkStats,
} from './table-draw-types.js';
import {
  type DrawnRowGroup,
  drawnPicturesOf,
  followTable,
  type GroupCache,
  type LayerCache,
  newGroupCache,
  newLayerCache,
  type TableChunk,
} from './table-group-cache.js';
import {
  extensionReads,
  keepWritten,
  type PendingWrite,
  packedKeyWritten,
  packRowInPlace,
  ruleKeyWritten,
  styleCreatedZoom,
  writeAgain,
} from './table-in-place.js';
import { TableMotion } from './table-motion.js';
import {
  classifyRow,
  customRendererOf,
  drawnRowBox,
  type TableRunKind,
} from './table-partition.js';
import { drawsNoRows, TableRowState } from './table-row-state.js';
import type { TableTurns } from './table-turns.js';
import { type TableWalkHost, tableStopsOf, walkGroup, walkInsert } from './table-walk.js';

export type { TableLayerSurface } from './row-chunk-cuts.js';

/**
 * The time the builds of the chunks may take in one frame (ms)
 *
 * The same as the budget of the chunks of a dataset.
 */
const TABLE_BUILD_BUDGET_MS = 12;

/**
 * What the drawing of the rows is made with
 *
 * @internal
 */
export interface TableLayerRendererOptions {
  readonly gl: WebGL2RenderingContext;
  /** What the drawing reads of the rows of the built-in Store, as they are drawn */
  readonly reader: DrawnRows;
  /** The layer over the Store: the features of the rows drawn at once, and this client */
  readonly store: DocumentAccess & CompanionDocument;
  /** The features of the rows drawn at once as they are drawn, from those of the document */
  readonly drawn: Pick<DrawnShapes, 'over'>;
  /** Where the textures of the state of the rows are recorded */
  readonly ledger: GpuLedger;
  /** The rendering pixel ratio (read from window when omitted) */
  readonly pixelRatio?: PixelRatioInput;
  /** The time the builds may take in a frame ({@link TABLE_BUILD_BUDGET_MS} when omitted) */
  readonly buildBudgetMs?: number;
  /** Asks for another frame */
  readonly requestRepaint: () => void;
  /**
   * Whether the work is spread over the frames (when it is not, every build of a frame is done in
   * it; read at each frame)
   */
  readonly timeSlicing?: () => boolean;
  /** Told when the rows are drawn by kind because the program of the drawing in one draw failed */
  readonly drawnByKind?: () => void;
  /** The terrain state of the instance (its changes make the chunks drawn by kind again) */
  readonly terrain?: TerrainContext;
  /** The rows of the sets framed in a color, shared with their boxes (none when omitted) */
  readonly highlights?: RowHighlights;
}

/**
 * The drawing of the layers from their rows
 *
 * @internal
 */
export class TableLayerRenderer {
  private readonly layers = new Map<string, LayerCache>();
  private readonly reader: DrawnRows;
  private readonly store: DocumentAccess;
  private budget: ChunkBuildBudget | null = null;
  private frameCount = 0;
  private pending = false;
  private prepared = false;
  /** Whether the rows are drawn by kind even where they can be drawn in one draw */
  private byKind = false;
  /** The surface of the frame */
  private surface: TableLayerSurface = { kind: 'flat', draped: false };
  /** The generations of the terrain the chunks were built for (-1 before the first frame) */
  private readonly terrainSeen = { render: -1, globe: -1, anchor: -1 };
  /** The chunks of the groups */
  private readonly chunks: RowChunks<RowGroup, GroupCache>;
  /** What the rows of the chunks drawn in one draw were cut with on the surface */
  private readonly cuts: RowChunks<RowGroup, GroupCache>['cuts']['held'];
  /** What the building asks of the chunks drawn in one draw (the tests slow its builds down) */
  readonly rowsHost: RowChunks<RowGroup, GroupCache>['rowsHost'];
  /** The drawing of the companions of the rows of the chunks */
  private readonly companions: TableCompanions;
  private rows: RowsRenderer | null = null;
  private record: TableDrawRecord[] | null = null;
  /** What this client hides and selects, as last read */
  private client: ClientState = emptyClientState();
  /** The selection as last read, and the rows of its features then (null for none) */
  private selectionRead: SelectionRead = null;
  /** The rows of the sets framed in a color, and the rows with a number of each group */
  private readonly lit: RowHighlights;
  /** The state of the rows of the groups, and the next versions of the groups */
  private readonly state: TableRowState;
  /** The motion of the sets of the rows: what is read of them, the uniforms, the culling */
  readonly motion: TableMotion;
  /** The drawing of the chunks of rows on their turns */
  private readonly turns: TableTurns<GroupCache>;
  /** The center of the camera of the stored copy, which the layer drawn projects its rows from */
  private baseCenter: readonly [number, number] | null = null;
  /** The rows written in place since the last pass before the main one, by layer and group */
  private readonly written = new Map<string, Map<RowGroupHandle, Map<number, PendingWrite>>>();
  /** What is kept for the groups of the next versions built, until they are swapped in */
  private readonly pendingCaches = new Map<GroupVersion, GroupCache[]>();
  /** The features of the rows drawn at once, kept while their rows do not change */
  private readonly atOnce = new AtOnceFeatures((id) => {
    this.stats.featuresMade++;
    return this.store.getFeature(id);
  });
  /** The box of a row compared with the ranges of the frame */
  private readonly rowBox = new Float64Array(4);
  /**
   * Advances whenever which rows are drawn at once may have changed without a new classification
   * (a group drawn from its other side, a chunk of the frames the drape paints drawn at once or
   * from its rows again): the frames of a selection of many features read them again
   */
  private atOnceRevision = 0;
  /** The rows as the chunks are packed from them */
  private readonly packedRows: RowsToDraw<RowGroup>;
  /** What the pictures of the points come from (null: every point is drawn in its shape) */
  private pointPictures: LayerPointPictures | null = null;
  /** Whether the camera is still in the frame */
  private settled = true;
  /**
   * The layers whose parts of the delta are to be packed or released: a part came or left, or the
   * rows are to be packed again (a new classification, new styles, a row written that did not fit)
   */
  private readonly deltaStale = new Set<string>();
  private readonly detach: Array<() => void> = [];
  /** The work counted for the tests */
  readonly stats: TableWorkStats = {
    rowsPacked: 0,
    stateRowsRead: 0,
    stateRowsWritten: 0,
    statesUploaded: 0,
    chunksBuilt: 0,
    featuresMade: 0,
    rowsWrittenInPlace: 0,
  };
  /** What the next versions of the row groups ask of the drawing */
  private readonly receiver: GroupVersionReceiver = {
    uploaded: (version) => this.state.versionUploaded(version),
    swapped: (version) => this.state.versionSwapped(version),
    dropped: (version) => this.state.versionDropped(version),
  };
  /** The frame of the layer drawn, and the place of the group drawn in its order */
  private frame: TableLayerFrame | null = null;
  private groupIndex = -1;
  /** Whether the chunks advanced are those of the groups of the order (not of a next version) */
  private drawing = true;
  /** What draws the run of rows drawn at once begun (null when none is) */
  private batchManager: TableImmediateTarget | null = null;

  constructor(private readonly options: TableLayerRendererOptions) {
    this.motion = new TableMotion(options.reader, {
      layers: this.layers,
      rowsWritten: (layerId, writes) => this.rowsWritten(layerId, writes),
      requestRepaint: () => options.requestRepaint(),
      cameraCenter: () => this.baseCenter ?? this.rows?.cameraCenter ?? null,
      rowState: () => this.state,
      rowsPacked: () => this.stats.rowsPacked,
    });
    this.reader = this.motion.reader;
    this.store = options.store;
    const reader = this.reader;
    this.lit = options.highlights ?? new RowHighlights(options.store, reader, undefined);
    this.detach.push(this.lit.attach(), () => this.motion.writes.dispose());
    this.state = new TableRowState({
      gl: options.gl,
      ledger: options.ledger,
      reader: options.reader,
      lit: this.lit,
      stats: this.stats,
      layers: this.layers,
      pendingCaches: this.pendingCaches,
      client: () => this.client,
      frame: () => this.frameCount,
      requestRepaint: () => options.requestRepaint(),
      invalidate: (chunk, keepDrawing) => this.invalidate(chunk, keepDrawing),
      disposeGroup: (groupCache) => this.disposeGroup(groupCache),
      builtInView: (...asked) => this.chunks.builtInView(...asked),
      motion: () => this.motion,
    });
    this.packedRows = rowsToDrawOf(reader);
    this.chunks = this.makeChunks();
    this.cuts = this.chunks.cuts.held;
    this.turns = this.chunks.turns;
    this.rowsHost = this.chunks.rowsHost;
    this.companions = new TableCompanions({
      reader,
      chunks: this.chunks,
      over: (feature) => options.drawn.over(feature),
      hidden: (groupCache, row) => this.rowHidden(groupCache, row),
      inView: (groupCache, row) => this.rowInView(groupCache, row),
    });
    this.detach.push(reader.attachReceiver(this.receiver));
    this.detach.push(reader.onPendingWork(() => options.requestRepaint()));
    this.detach.push(reader.onRowsWritten((layerId, writes) => this.rowsWritten(layerId, writes)));
    this.detach.push(options.store.subscribe((change) => this.atOnce.forget(change)));
    this.detach.push(
      reader.onDeltaChanged((layerId, change) => {
        // A part that came in is packed once, a part that left is released; a part whose rows
        // are marked gone writes the bytes of their state only (`uploadState`)
        if (change.addedParts.length > 0 || change.removedParts.length > 0) {
          this.deltaStale.add(layerId);
        }
        options.requestRepaint();
      }),
    );
  }

  /** The chunks of the groups, reading what is of the layers from here */
  private makeChunks(): RowChunks<RowGroup, GroupCache> {
    const { motion } = this;
    return new RowChunks<RowGroup, GroupCache>(
      {
        rows: this.packedRows,
        rowsOf: (groupCache) => groupCache.layer.rows,
        picturesOf: (groupCache) => groupCache.layer.pictures.drawn,
        cutOf: (groupCache) => groupCache.layer,
        rangesOf: () => null,
        kindOf: (...asked) => this.classify(...asked),
        stylesOf: (groupCache) => groupCache.layer.rowsStyles as RowsStyles,
        layerOf: (groupCache) => groupCache.layer.layer ?? undefined,
        featureOf: (groupCache, row, drawn) => this.featureOfRow(groupCache.group, row, drawn),
        hidden: (groupCache, row) => this.rowHidden(groupCache, row),
        inView: (groupCache, row) => this.rowInView(groupCache, row),
        textureOf: (groupCache) => {
          const { layerId } = groupCache.layer;
          if (!groupCache.texture) this.state.uploadState(this.options.gl, layerId, groupCache);
          return groupCache.texture;
        },
        turnsOf: (...asked) => motion.turnsOf(...asked),
        motionOf: (groupCache, chunk) => motion.motionOf(groupCache, chunk),
        buildFrameOf: (...asked) => motion.buildFrame(...asked),
        built: (groupCache, chunk, gpu) => this.takeBuilt(groupCache, chunk, gpu),
        drawOne: (groupCache, _row, feature) => this.drawAtOnce(groupCache.layer, feature),
        endOnes: () => {
          this.batchManager?.endFrame();
          this.batchManager = null;
        },
        adopted: (groupCache) => motion.writes.adopted(groupCache),
        // Which rows are drawn at once may change with the cut of a group drawn (a group of a next
        // version, and a part of a delta, are new groups: their frames are made for them anyway)
        recut: (groupCache, side) => {
          if (side || (this.drawing && groupCache.part === null)) this.atOnceRevision++;
        },
        record: (...range) => this.recordRange(...range),
        makeRoom: () => this.releaseDrapedSides(false),
      },
      {
        terrain: this.options.terrain,
        ledger: this.options.ledger,
        stats: this.stats,
        bothSides: true,
      },
    );
  }

  /** Whether the last frame left work for later frames */
  get hasPendingWork(): boolean {
    if (this.pending || this.chunks.pending) return true;
    return this.rows?.hasPendingUploads === true || this.reader.hasPendingWork;
  }

  /** Records every range drawn into an array, in order (null stops the recording) */
  recordDraws(record: TableDrawRecord[] | null): void {
    this.record = record;
  }

  /** Draws the rows by kind even where they can be drawn in one draw (for the tests) */
  setDrawingByKind(byKind: boolean): void {
    this.byKind = byKind;
  }

  /** Sets the surface the layers are drawn on in this frame */
  setSurface(surface: TableLayerSurface): void {
    this.surface = surface;
    const terrain = this.options.terrain;
    // The drape did not fit in the share of the parts that give way: the chunks of its frames,
    // not used in this one, are let go for it
    if (
      !surface.draped &&
      terrain &&
      getTerrainDrapeDebug(terrain).reason.startsWith('gpu-limit')
    ) {
      this.releaseDrapedSides(true);
    }
    this.chunks.setSurface(surface);
  }

  /**
   * Starts a frame: the budget of the builds, the work of the tables in it, and what this client
   * hides and selects read again
   *
   * @param settled Whether the camera is still, told to what holds the pictures of the points
   */
  beginFrame(settled = true): void {
    this.settled = settled;
    if (!this.prepared) this.prepareUploads();
    this.frameCount++;
    this.prepared = false;
    this.pending = false;
    this.chunks.beginFrame();
    this.budget = createChunkBuildBudget(
      this.options.timeSlicing?.() === false
        ? Number.POSITIVE_INFINITY
        : (this.options.buildBudgetMs ?? TABLE_BUILD_BUDGET_MS),
    );
    if (this.reader.advance(this.budget)) this.pending = true;
    this.followTerrain();
    this.readClientState();
    // What this client hides or selects now takes effect in this frame
    if (this.state.statesWritten) {
      this.state.statesWritten = false;
      this.state.uploadStates();
    }
  }

  /**
   * Ends a frame: what is kept of a layer that left the document is released, and another frame is
   * asked for when work is left
   */
  endFrame(): void {
    for (const [layerId, cache] of this.layers) {
      if (cache.drawnFrame === this.frameCount || this.store.getLayer(layerId)) continue;
      this.releaseLayer(cache);
      this.layers.delete(layerId);
    }
    if (this.hasPendingWork) this.options.requestRepaint();
  }

  /**
   * Writes what is queued to the GPU before the main pass of the frame: the writes in place, the
   * parts of the deltas, the state of the rows, the chunks built; then swaps in the next versions
   * whose chunks are built, and writes what that changed
   */
  prerender(): void {
    this.prepareUploads();
    this.prepared = true;
  }

  private prepareUploads(): void {
    this.applyWrites();
    this.packDeltas();
    this.state.uploadStates();
    this.rows?.flushUploads();
    this.reader.swap();
    this.applyWrites();
    this.packDeltas();
    this.state.uploadStates();
    this.rows?.flushUploads();
  }

  /**
   * Takes rows written in place: they are written into the chunks that draw them in the pass
   * before the main one of the next frame
   */
  private rowsWritten(layerId: string, writes: readonly InPlaceRowWrite[]): void {
    if (writes.length === 0) return;
    let groups = this.written.get(layerId);
    if (!groups) {
      groups = new Map();
      this.written.set(layerId, groups);
    }
    for (const write of writes) {
      let rows = groups.get(write.group);
      if (!rows) {
        rows = new Map();
        groups.set(write.group, rows);
      }
      const held = rows.get(write.row);
      if (!held) {
        rows.set(write.row, {
          what: write.what,
          sameShape: write.sameShape,
          from: write.from,
          to: write.to,
          keys: write.keys.length > 0 ? new Set(write.keys) : null,
        });
        continue;
      }
      if ((write.what & ROW_WRITE_GEOMETRY) !== 0) {
        if ((held.what & ROW_WRITE_GEOMETRY) !== 0) {
          held.sameShape &&= write.sameShape;
          if (write.to > write.from) {
            held.from = held.to > held.from ? Math.min(held.from, write.from) : write.from;
            held.to = Math.max(held.to, write.to);
          }
        } else {
          held.sameShape = write.sameShape;
          held.from = write.from;
          held.to = write.to;
        }
      }
      held.what |= write.what;
      if (write.keys.length > 0) {
        held.keys ??= new Set();
        for (const key of write.keys) held.keys.add(key);
      }
    }
    this.options.requestRepaint();
  }

  /**
   * Makes the chunks drawn by kind for the terrain or the globe again when what they were built
   * for changed: the step of the terrain, the subdivision of the globe, the elevations of the
   * anchors (the chunks drawn in one draw check their rows against it, `RowChunkCuts`)
   */
  private followTerrain(): void {
    const terrain = this.options.terrain;
    if (!terrain) return;
    const seen = this.terrainSeen;
    const render = terrain.renderState.generation;
    const globe = terrain.globeGeneration;
    const anchor = getAnchorElevationGeneration(terrain);
    const first = seen.render === -1;
    const changed = render !== seen.render || globe !== seen.globe || anchor !== seen.anchor;
    seen.render = render;
    seen.globe = globe;
    seen.anchor = anchor;
    if (!changed || first) return;
    for (const cache of this.layers.values()) {
      if (cache.drawing === 'by-kind') cache.slots = null;
    }
  }

  // === What this client hides and selects ===

  /**
   * Reads what this client hides and selects, and writes the bytes of the rows whose state it
   * changed: the rows of the features named only; every row of a layer, or of a group, named
   */
  private readClientState(): void {
    const before = this.client;
    const { next, read, groupsChanged } = readClientState(this.store, before, this.selectionRead);
    this.client = next;
    this.selectionRead = read;
    if (groupsChanged) {
      // Every group's bytes are made again with the next upload
      this.state.clientGeneration++;
      this.state.statesWritten = true;
    }
    forEachRowChanged(
      before,
      next,
      (id) => this.state.writeRowOf(id),
      (ref) => this.state.writeRowOfRef(ref),
    );
    this.lit.read((ref) => this.state.writeRowOfRef(ref));
  }

  /**
   * Builds the chunks of the next versions of the groups of a layer that are built and wait,
   * without drawing them (within the budget)
   */
  private buildVersions(cache: LayerCache): void {
    const versions = this.reader.builtVersions(cache.layerId);
    if (versions.length === 0) return;
    this.drawing = false;
    for (const version of versions) {
      let caches = this.pendingCaches.get(version);
      if (!caches) {
        caches = (version.groups ?? []).map((group) => newGroupCache(group, cache));
        this.pendingCaches.set(version, caches);
      }
      for (const groupCache of caches) {
        groupCache.layer = cache;
        this.chunks.build(groupCache);
      }
    }
    this.drawing = true;
    this.pending = true;
  }

  // === Invalidation ===

  /**
   * Makes every chunk again (a new pixel ratio, a renderer of a custom type came or went): the chunks keep being drawn until the new ones are built
   */
  reclassify(): void {
    for (const cache of this.layers.values()) {
      cache.slots = null;
    }
  }

  /**
   * Takes what the pictures of the points of the layers come from (null for none). What picks those
   * of a layer is asked when the layer is drawn next
   */
  setPointPictures(pictures: LayerPointPictures | null): void {
    this.pointPictures = pictures;
    this.reclassify();
  }

  /** Releases every GPU resource and what is kept of the layers */
  dispose(): void {
    for (const caches of this.pendingCaches.values()) {
      for (const groupCache of caches) this.disposeGroup(groupCache);
    }
    this.pendingCaches.clear();
    for (const cache of this.layers.values()) this.releaseLayer(cache);
    this.layers.clear();
    for (const detach of this.detach.splice(0)) detach();
    this.written.clear();
    this.atOnce.clear();
    this.chunks.dispose();
    this.rows = null;
  }

  // === What the frames of a selection of many features read ===

  /** What the drawing reads of the rows of the Store */
  get rowsRead(): DrawnRows {
    return this.reader;
  }

  /**
   * Calls `fn` with every row group (and every part of the delta) of the layers whose rows were
   * drawn in the last frame, with the texture of the state of its rows as it is written (null
   * before it is made). Nothing is changed
   *
   * @param before - The frames ago they were drawn (1 at the start of a frame, before its layers
   *   are drawn)
   */
  forEachDrawnGroup(fn: (group: DrawnRowGroup) => void, before = 0): void {
    for (const [layerId, cache] of this.layers) {
      if (cache.drawnFrame !== this.frameCount - before) continue;
      if (drawsNoRows(cache, this.client)) continue;
      for (const groupCache of [...cache.groups.values(), ...cache.extras.values()]) {
        fn({
          layerId,
          group: groupCache.group,
          texture: groupCache.texture,
          generation: cache.generation + this.atOnceRevision,
          highlighted: this.lit.holds(groupCache.bytes),
          selected: this.state.selectedBySet(groupCache),
          drawnAtOnce: (row) => this.drawnAtOnceIn(groupCache, row),
          pictures: drawnPicturesOf(cache, groupCache.group),
          waiting: this.motion.waitingIn(groupCache),
        });
      }
    }
  }

  /**
   * Whether a row is drawn at once from its feature, as the rows of its group are cut now (false
   * for a row of a group not drawn, and for the rows the analytic drape draws)
   */
  rowDrawnAtOnce(group: RowGroup, row: number): boolean {
    const groupCache = this.state.cacheOfGroup(group);
    return groupCache ? this.drawnAtOnceIn(groupCache, row) : false;
  }

  /**
   * Whether a row of a group is drawn at once: in a chunk drawn at once, or draped and not of a
   * type the analytic drape draws
   */
  private drawnAtOnceIn(groupCache: GroupCache, row: number): boolean {
    // The ranges of a cut are in the order of the rows and do not overlap
    const chunks = groupCache.chunks ?? [];
    let low = 0;
    let high = chunks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (chunks[middle].range.to <= row) low = middle + 1;
      else high = middle;
    }
    const chunk = chunks[low];
    return chunk !== undefined && chunk.range.from <= row && chunk.type === 'immediate';
  }

  /**
   * Whether the byte of the state of a row, as it is written, marks it as selected and not hidden
   * (false for a row of a group not drawn)
   */
  rowSelected(group: RowGroup, row: number): boolean {
    return this.state.rowSelected(group, row);
  }

  /** The number of the set framed in a color the byte of a row marks (0 for none, or not drawn) */
  rowHighlight(group: RowGroup, row: number): number {
    return this.state.rowHighlight(group, row);
  }

  /**
   * Calls `fn` with every feature drawn at once in the last frame (the features the drawing
   * keeps of the rows drawn at once), with the row it was drawn from, whether the byte of the
   * state of the row marks it as selected, and the number of the set framed in a color it marks
   * (0 for none). Nothing is changed, and no feature is made
   */
  forEachDrawnAtOnce(
    fn: (feature: Feature, group: RowGroup, row: number, selected: boolean, set: number) => void,
  ): void {
    if (this.atOnce.size === 0) return;
    this.atOnce.forEachDrawnIn(this.frameCount, (id, feature) => {
      const ref = this.reader.refOfId(id);
      const place = ref === undefined ? undefined : this.reader.placeOf(ref);
      if (!place) return;
      const byte = this.state.byteWritten(place.group, place.row);
      const set = (byte & ROW_STATE_HIGHLIGHT_MASK) >> ROW_STATE_HIGHLIGHT_SHIFT;
      fn(
        this.options.drawn.over(feature),
        place.group,
        place.row,
        (byte & ROW_STATE_SELECTED) !== 0,
        set,
      );
    });
  }

  private releaseLayer(cache: LayerCache): void {
    for (const groupCache of cache.groups.values()) this.disposeGroup(groupCache);
    for (const groupCache of cache.extras.values()) this.disposeGroup(groupCache);
    cache.groups.clear();
    cache.extras.clear();
    if (cache.rowsStyles) this.rows?.retirePalette(cache.rowsStyles.palette);
    cache.rowsStyles = null;
    cache.pictures.release();
  }

  // === Drawing ===

  /**
   * Draws a layer from its rows, in the order of its rows
   *
   * @returns false when the layer cannot be drawn from its rows (nothing is drawn)
   */
  drawLayer(layerId: string, layer: Layer, frame: TableLayerFrame, deps: TableDrawDeps): boolean {
    const table = this.reader.table(layerId);
    this.rows = deps.rows;
    const surface = this.surface;
    const oneDraw = deps.rows.ready && !this.byKind;
    const drawing: RowsDrawing = surface.draped
      ? oneDraw
        ? 'draped'
        : 'draped-at-once'
      : oneDraw
        ? 'one-draw'
        : 'by-kind';
    if (deps.rows.failed && !this.byKind) this.options.drawnByKind?.();
    const camera = drawing === 'one-draw' ? frame.baseCamera : undefined;
    this.baseCenter = camera?.offsetUniforms.centerLngLat ?? null;
    this.motion.frame(drawing === 'one-draw', surface.kind, this.frameCount, frame.zoom);
    const cache = this.layerCache(layerId, table, layer, deps, drawing);
    cache.view.bounds = frame.bounds ?? world();
    cache.view.range = frame.range;
    cache.drawnFrame = this.frameCount;
    this.budget ??= createChunkBuildBudget(TABLE_BUILD_BUDGET_MS);
    this.chunks.beginPass({
      bounds: cache.view.bounds,
      range: frame.range,
      shift: frame.shift,
      baseCamera: frame.baseCamera,
      projectionData: frame.projectionData,
      zoom: frame.zoom,
      factors: layerDrawFactors(layer),
      budget: this.budget,
      settled: true,
      rows: deps.rows,
      renderers: deps.renderers,
    });
    // The parts of a layer seen for the first time, or to be packed again, are packed now
    if (this.deltaStale.has(layerId)) this.packDelta(layerId, cache);
    if (!table) return true;
    // A layer hidden, or hidden on this client, draws nothing
    if (drawsNoRows(cache, this.client)) return true;

    // The rows of the parts of the delta, by the place of the group they come before
    const inserts = new Map<number, DeltaInsert[]>();
    for (const insert of this.reader.deltaInserts(table)) {
      let list = inserts.get(insert.group);
      if (!list) {
        list = [];
        inserts.set(insert.group, list);
      }
      list.push(insert);
      // A part not packed yet is drawn from its features (it is before the next frame)
      if (!cache.extras.has(insert.rows)) this.pending = true;
    }
    const { sections } = frame;
    const stops = tableStopsOf(sections?.of(layerId)?.inside ?? [], this.reader, layerId);
    const draped = isDraped(drawing);
    const walk: TableWalkHost = {
      drawRange: (set, chunk, from, to) => this.drawRange(cache, set, chunk, from, to),
      drawOnes: (set, from, to) => this.chunks.drawOnes(set, from, to, draped),
      record: (set, from, to) => this.recordRange(set, 'immediate', from, to),
      stop: (at) => sections?.paintThrough(at),
    };
    this.frame = frame;
    this.companions.begin(deps.companions, this.options.store, this.frameCount);
    try {
      // Every group is advanced before the first is drawn: the pictures of all the chunks about to
      // be drawn are asked for at once
      for (let g = 0; g < table.groupCount; g++) {
        const groupCache = cache.groups.get(table.groupAt(g).handle);
        if (groupCache) this.chunks.advance(groupCache);
      }
      if (cache.pictures.on) this.resolvePictures(cache, layer);
      for (let g = 0; g < table.groupCount; g++) {
        const group = table.groupAt(g);
        const groupCache = cache.groups.get(group.handle);
        this.groupIndex = g;
        const chunks = groupCache ? this.chunks.drawnChunks(groupCache) : [];
        walkGroup(cache, group, groupCache, chunks, inserts.get(g) ?? [], stops, walk);
      }
      for (const insert of inserts.get(-1) ?? []) walkInsert(cache, insert, stops, walk);
      this.buildVersions(cache);
    } finally {
      this.frame = null;
      this.drawing = true;
      // A run of rows drawn at once that threw does not go on in the next one
      this.batchManager = null;
    }
    return true;
  }

  /** Asks where the pictures of the chunks a layer is about to be drawn from are */
  private resolvePictures(cache: LayerCache, layer: Layer): void {
    const chunks = [...cache.groups.values(), ...cache.extras.values()].flatMap((groupCache) =>
      this.chunks.chunksToDraw(groupCache),
    );
    cache.pictures.resolve(chunks, this.options, this.settled, layerDrawFactors(layer).scale);
  }

  /** The cache of a layer, its groups following the groups of its table */
  private layerCache(
    layerId: string,
    table: RowTable | undefined,
    layer: Layer,
    deps: TableDrawDeps,
    drawing: RowsDrawing,
  ): LayerCache {
    let cache = this.layers.get(layerId);
    if (!cache) {
      cache = newLayerCache(layerId, this.reader, drawing, this.surface.kind);
      this.layers.set(layerId, cache);
      this.deltaStale.add(layerId);
    }
    cache.layer = layer;
    cache.deps = deps;
    const resolver = deps.renderers.styles;
    // What the classification reads: the resolution of the styles, the providers of companions
    // (where the chunks are cut at their rows); a new style rule changes the colors, and a new base
    // style any of the look (the shapes of the points included)
    const companions = companionsCutRows(drawing)
      ? deps.companions.generation()
      : cache.companionsGeneration;
    const rebased = cache.base !== layer.baseStyle;
    if (
      cache.slots?.resolver !== resolver ||
      cache.slots.rule !== layer.styleRule ||
      rebased ||
      cache.companionsGeneration !== companions
    ) {
      // What picks the pictures follows from the base style and from what the extensions registered
      // (`reclassify`)
      if (rebased || !cache.slots) cache.pictures.ask(this.pointPictures, layer);
      const decide = styleDecisionOf(layer);
      cache.slots = new RowStyleSlots(resolver, cache.rows, layer.styleRule, decide);
      cache.base = layer.baseStyle;
      cache.companionsGeneration = companions;
      cache.generation++;
      this.deltaStale.add(layerId);
    }
    // Another drawing: the groups draw the side of it (their other side is kept, cut as it was),
    // and the parts of the delta are packed for it
    if (cache.drawing !== drawing) {
      cache.drawing = drawing;
      this.deltaStale.add(layerId);
    }
    // Onto the terrain or the globe, or off them: the rows are classified and packed for it
    if (cache.surfaceKind !== this.surface.kind) {
      cache.surfaceKind = this.surface.kind;
      cache.generation++;
      this.deltaStale.add(layerId);
    }
    // The styles of the drawing in one draw: made again with a new resolution of the styles, and
    // with a new base style, as they are kept by the number of the style, the type and the color
    // of the rule alone
    const rowsStyles = cache.rowsStyles;
    if (!rowsStyles || rebased || rowsStyles.slots.resolver !== resolver) {
      if (rowsStyles) deps.rows.retirePalette(rowsStyles.palette);
      cache.rowsStyles = new RowsStyles(
        cache.slots,
        new RowsPalette(),
        this.options.pixelRatio,
        cache.rows,
      );
    } else {
      rowsStyles.slots = cache.slots;
      rowsStyles.setPixelRatio(this.options.pixelRatio);
    }
    followTable(cache, table, (groupCache) => this.disposeGroup(groupCache));
    return cache;
  }

  /**
   * The context the rows of a layer are packed with
   *
   * @param surface The surface they are packed for (none on a flat map)
   */
  private packContext(
    cache: LayerCache,
    surface: RowsSurface | null = null,
    draped = false,
  ): RowsPackContext {
    return this.chunks.packContext(cache.rows, cache.rowsStyles as RowsStyles, surface, draped);
  }

  /** The surface the rows are packed for with a step of the fills */
  private surfaceOf(step: TessellationStep | null): RowsSurface | null {
    return this.chunks.cuts.surfaceOf(step);
  }

  /** The step of the fills of the surface of the frame (none on a flat map) */
  baseFillStep(): TessellationStep | null {
    return this.chunks.cuts.baseFillStep();
  }

  /** The kind of the run of a row on a frame the drape does not paint (`classifyRow`) */
  private classify(
    { group, layer: cache }: GroupCache,
    row: number,
    oneDraw: boolean,
    onSurface: boolean,
  ): TableRunKind | null {
    const deps = cache.deps as TableDrawDeps;
    return classifyRow(group, row, {
      rows: cache.rows,
      slots: cache.slots as RowStyleSlots,
      customTypes: deps.customRenderers,
      companions: deps.companions,
      document: this.options.store,
      sampleOfRow: (g, r) => sampleOfDrawnRow(this.reader, g, r, cache.layerId),
      layer: cache.layer ?? undefined,
      oneDraw,
      onSurface,
    });
  }

  /**
   * The feature of a row: as it is drawn at once in this frame, from the features kept for it, or
   * made for the batches drawn by kind
   */
  private featureOfRow(group: RowGroup, row: number, drawn: boolean): Feature | undefined {
    const id = this.reader.idOf(this.reader.refOf(group, row));
    if (id === undefined) return undefined;
    if (drawn) return this.options.drawn.over(this.atOnce.featureOf(id, this.frameCount));
    this.stats.featuresMade++;
    return this.options.drawn.over(this.store.getFeature(id));
  }

  /** Whether a row meets the ranges of the frame, where it is drawn */
  private rowInView({ group }: GroupCache, row: number): boolean {
    const ranges = this.frame?.ranges;
    return !ranges || rowInRanges(this.motion.drawn, group, row, ranges, this.rowBox);
  }

  /** Whether a row is hidden: from its byte, or from its copy before its bytes are made */
  private rowHidden(groupCache: GroupCache, row: number): boolean {
    const byte =
      groupCache.stateVersion < 0
        ? this.state.byteOf(groupCache.layer.layerId, groupCache, row)
        : groupCache.bytes[row];
    return (byte & ROW_STATE_HIDDEN) !== 0;
  }

  /**
   * Lets go of the chunks of the frames the drape paints that are not drawn now: the sides kept
   * apart, and with `all`, those of the layers not drawn in the last frame too. Their groups cut
   * them again when they are drawn
   */
  private releaseDrapedSides(all: boolean): void {
    for (const cache of this.layers.values()) {
      const drawn = cache.drawnFrame === this.frameCount;
      for (const groupCache of [...cache.groups.values(), ...cache.extras.values()]) {
        this.chunks.releaseDraped(groupCache, all && !drawn);
      }
    }
    this.atOnceRevision++;
  }

  /** Draws rows of a chunk, the companions of each right before it */
  private drawRange(
    { deps }: LayerCache,
    groupCache: GroupCache,
    chunk: TableChunk,
    from: number,
    to: number,
  ): void {
    const frame = this.frame as TableLayerFrame;
    this.companions.drawRange(groupCache, chunk, from, to, frame, deps as TableDrawDeps);
  }

  /** Draws a row at once from its feature, in the run of rows drawn at once it begins or goes on */
  private drawAtOnce(cache: LayerCache, feature: Feature): void {
    const deps = cache.deps as TableDrawDeps;
    const { projectionData, zoom } = this.frame as TableLayerFrame;
    const layer = cache.layer ?? undefined;
    const { batchManager, customRenderers, customRendererContext } = deps;
    if (!this.batchManager) {
      batchManager.beginFrame(projectionData, zoom, layer);
      this.batchManager = batchManager;
    }
    drawFeatureCompanionsInFrame(
      deps.companions,
      feature,
      batchManager,
      projectionData,
      zoom,
      layer,
      customRendererContext,
      deps.restoreBlendState,
    );
    const renderer = customRendererOf(customRenderers, feature);
    if (!renderer) {
      batchManager.processFeature(feature, false);
      return;
    }
    batchManager.endFrame();
    renderer.draw(feature, projectionData, zoom, customRendererContext);
    deps.restoreBlendState?.();
    batchManager.beginFrame(projectionData, zoom, layer);
  }

  /** Records a range drawn */
  private recordRange(groupCache: GroupCache, kind: TableRunKind, from: number, to: number): void {
    if (!this.record) return;
    const { group, layer: cache } = groupCache;
    const delta = cache.extras.get(group) === groupCache;
    this.record.push({
      layerId: cache.layerId,
      group: group.handle,
      groupIndex: delta ? -1 : this.groupIndex,
      kind,
      from,
      to,
      ...(delta && { delta: true }),
    });
  }

  // === The builds ===

  /**
   * Takes a chunk built before it is drawn: the rows of it written in place while it was built are
   * written again into it
   *
   * @returns false when one does not fit there (the chunk is built again)
   */
  private takeBuilt({ group, layer: cache }: GroupCache, chunk: RowsChunkState, gpu: RowsChunk) {
    if (!chunk.written || !this.rows) return true;
    const cut = this.cuts.get(gpu);
    const context = this.packContext(cache, cut ? this.surfaceOf(cut.step) : null, chunk.draped);
    return writeAgain(this.rows, gpu, cut, chunk, group, context, this.stats);
  }

  /** Makes a chunk build again (with `keepDrawing`, drawn until the new one is built) */
  private invalidate(chunk: TableChunk, keepDrawing: boolean): void {
    this.chunks.invalidateChunk(chunk, keepDrawing);
  }

  private disposeGroup(groupCache: GroupCache): void {
    this.chunks.release(groupCache);
    if (groupCache.texture) {
      releaseRowStateTexture(this.options.gl, this.options.ledger, groupCache.texture);
      groupCache.texture = null;
    }
  }

  // === The rows read outside the row groups ===

  /** The cache of a group of rows read outside the row groups, by the handle of its group */
  private extraOf(cache: LayerCache, handle: RowGroupHandle): GroupCache | undefined {
    if (handle < 0) return undefined;
    for (const extra of cache.extras.values()) if (extra.group.handle === handle) return extra;
    return undefined;
  }

  /**
   * Packs the parts of the delta that came in since the last pass, of every layer drawn (whole: a
   * part is small), before the main pass, so they are on the GPU in the frame the copies in their
   * groups are hidden; releases the parts that left. A part is packed once, when it comes in, and
   * again only when the rows of its layer are to be packed again
   */
  private packDeltas(): void {
    if (this.deltaStale.size === 0) return;
    for (const layerId of [...this.deltaStale]) {
      const cache = this.layers.get(layerId);
      if (!cache) {
        this.deltaStale.delete(layerId);
        continue;
      }
      this.packDelta(layerId, cache);
    }
  }

  /** Packs the parts of the delta of a layer that are not packed as its rows are now */
  private packDelta(layerId: string, cache: LayerCache): void {
    // What the rows are packed with is there once the layer has been drawn
    const packable = cache.deps !== null && cache.slots !== null && cache.rowsStyles !== null;
    const table = this.reader.table(layerId);
    const parts = table ? this.reader.deltaParts(table) : [];
    const alive = new Set<RowGroup>();
    for (const part of parts) {
      const group = part.group;
      alive.add(group);
      const held = cache.extras.get(group);
      // The side of the drawing of the layer (the other side is kept, cut as it was)
      if (held) this.chunks.useSide(held, isDraped(cache.drawing));
      if (held?.chunks && held.generation === cache.generation && held.drawing === cache.drawing) {
        continue;
      }
      if (!packable) continue;
      if (held) this.disposeGroup(held);
      const partCache = newGroupCache(group, cache, part);
      cache.extras.set(group, partCache);
      // A part is small: every chunk of it is packed at once
      this.chunks.buildWhole(partCache);
    }
    for (const [group, partCache] of cache.extras) {
      if (alive.has(group)) continue;
      this.disposeGroup(partCache);
      cache.extras.delete(group);
    }
    if (packable) this.deltaStale.delete(layerId);
  }

  // === The writes in place ===

  /**
   * Writes the rows written in place since the last pass into the chunks that draw them: a row
   * that keeps its shape by its coordinates only, a row whose style changed within the layout of
   * its instances by its style only, another row packed again into its place in its chunk when it
   * fits. A row that does not fit its place is put into the delta of its layer; a row of a part
   * of the delta makes the part be packed again
   */
  private applyWrites(): void {
    this.motion.applyStates();
    if (this.written.size === 0) return;
    for (const [layerId, groups] of this.written) {
      const cache = this.layers.get(layerId);
      if (!cache) continue;
      const away: number[] = [];
      for (const [handle, rows] of groups) {
        const part = this.extraOf(cache, handle);
        const groupCache = part ?? cache.groups.get(handle);
        if (!groupCache) continue;
        for (const [row, write] of rows) {
          this.stats.rowsWrittenInPlace++;
          this.motion.writeOf(groupCache, row, write);
          const packed = this.stats.rowsPacked;
          const apply = () => this.applyWrite(cache, groupCache, row, write);
          let fits = apply();
          // Whether the batches drawn hold the row as written: those of the side drawn now, whatever
          // the other side holds (its byte waits for the side drawn only)
          const into = this.stats.rowsPacked > packed;
          // The chunks of the other side are written too, to be drawn as written when it is
          if (groupCache.other) fits = this.chunks.onOtherSide(groupCache, apply) && fits;
          // The set of a row is written with its shape, before the same upload (6.6)
          this.motion.writes.written(groupCache, row, write.what, fits, into);
          if (fits) continue;
          if (part) {
            // Packed again before the next frame
            cache.extras.delete(part.group);
            this.disposeGroup(part);
            this.deltaStale.add(layerId);
            break;
          }
          away.push(this.reader.refOf(groupCache.group, row));
        }
      }
      if (away.length > 0) this.reader.toDelta(away);
    }
    this.written.clear();
  }

  /**
   * Writes one row written in place into the chunk that draws it
   *
   * @returns false when the row cannot be written there (it does not fit its place, or it is
   *   classified otherwise)
   */
  private applyWrite(
    cache: LayerCache,
    groupCache: GroupCache,
    row: number,
    write: PendingWrite,
  ): boolean {
    const group = groupCache.group;
    // An attribute the packing reads is written as the geometry is
    const packed = packedKeyWritten(write.keys);
    const shaped = (write.what & ROW_WRITE_GEOMETRY) !== 0 || packed;
    const drawn =
      shaped || (write.what & ROW_WRITE_STYLE) !== 0 || ruleKeyWritten(cache, write.keys);
    const chunk = groupCache.chunks?.find((c) => row >= c.range.from && row < c.range.to);
    const drawing = groupCache.drawing;
    // The classification of the row may have changed (its type, its style, what an extension reads)
    const classified =
      drawing !== null &&
      cache.deps !== null &&
      cache.slots !== null &&
      (drawn || extensionReads({ deps: cache.deps, drawing }, write));
    const now = classified
      ? this.chunks.kindOf(groupCache, row, drawing, groupCache.surfaceKind)
      : null;
    if (!chunk) {
      // In a run of rows the drape paints, a row that is no longer one of them
      return !(isDraped(drawing) && now !== null && now !== 'draped');
    }
    // A row the drape paints joins a chunk of points, and draws nothing there
    if (
      now !== null &&
      now !== chunk.range.kind &&
      !(now === 'draped' && chunk.range.kind === 'rows')
    ) {
      // It goes to the delta, and its copy here is hidden: not written again into a build
      if (chunk.type === 'rows') chunk.written?.delete(row);
      return false;
    }
    if (shaped && chunk.type !== 'immediate') {
      // The extent of the chunk only widens, so a row moved out of it is not culled with it
      const b = new Float64Array(4);
      if (drawnRowBox(this.reader, group, row, b)) {
        chunk.bounds = [
          Math.min(chunk.bounds[0], b[0]),
          Math.min(chunk.bounds[1], b[1]),
          Math.max(chunk.bounds[2], b[2]),
          Math.max(chunk.bounds[3], b[3]),
        ];
      }
    }
    if (chunk.type === 'immediate') return true;
    if (chunk.type === 'retained') {
      // The batches by kind hold their rows: built again (drawn until then)
      if (drawn) this.invalidate(chunk, true);
      return true;
    }
    if (!drawn) return true;
    // Being re-packed: the row is written into the batches drawn, and kept to be written again into
    // the batches built before they are swapped in (6.6); past the rows kept, the build starts again
    // from the rows as written
    if (chunk.job && !keepWritten(chunk, row)) this.invalidate(chunk, true);
    const gpu = chunk.batches;
    const rows = this.rows;
    const rowsStyles = cache.rowsStyles;
    if (!gpu || !rows || !rowsStyles || !cache.slots) return true;
    // Refused: its rows are drawn at once from their features as they are now
    if (gpu.refused > 0) return true;
    if (gpu.data.palette !== rowsStyles.palette) {
      this.invalidate(chunk, true);
      return true;
    }
    // A row of a chunk cut for the surface is packed with what the chunk was cut with; a check
    // in progress starts again from the rows as written
    const cut = this.cuts.get(gpu);
    if (cut) this.chunks.cuts.drop(gpu);
    const context = this.packContext(
      cache,
      cut ? this.surfaceOf(cut.step) : null,
      gpu.part === DRAPED_ROWS_PART,
    );
    const local = row - chunk.range.from;
    const held = gpu.data.rowStyle[local];
    const styleWritten = (write.what & ROW_WRITE_STYLE) !== 0 || ruleKeyWritten(cache, write.keys);
    const layout = rowsStyles.layoutOf(held);
    const kind = layout & 7;
    // Counted as packed into the batches drawn, its byte written with it (`TableWrittenRows.written`);
    // taken back where the batches drawn keep the row as it was; what the chunk holds may change
    this.stats.rowsPacked++;
    chunk.content++;
    // The positions only: a point or a solid line that keeps its shape and its style (not on the
    // surface, where a point carries its elevation and a line its longest segment). A row with a
    // part that comes on another turn is packed again below
    if (
      !cut &&
      (write.what & ROW_WRITE_GEOMETRY) !== 0 &&
      !packed &&
      write.sameShape &&
      !styleWritten &&
      (layout & ROWS_LAYOUT.dashed) === 0 &&
      (kind === ROWS_LAYOUT.point || kind === ROWS_LAYOUT.line) &&
      this.turns.writePositions(gpu, group, row, local, write.from, write.to, context)
    ) {
      return true;
    }
    // The style only: a style of the same layout of instances (the picture of a point is in its
    // instance, and the largest size of it with the chunk)
    const pictured =
      kind === ROWS_LAYOUT.point &&
      (gpu.data.pictures != null || cache.rows.pictureNumberOf(group, row) > 0);
    if (!shaped && !pictured) {
      const style = resolveRowStyle(group, row, context);
      if (style === held) return true;
      if (style >= 0 && held >= 0 && rowsStyles.layoutOf(style) === rowsStyles.layoutOf(held)) {
        rowsStyles.palette.retain(style);
        rows.patchRowStyle(
          gpu,
          local,
          style,
          styleCreatedZoom(cache.rows, group, row, rowsStyles, style),
        );
        return true;
      }
    }
    // The row packed again into its place, when it fits
    const placed = packRowInPlace(rows, gpu, cut, context, group, row, local);
    if (placed === 'written') return true;
    this.stats.rowsPacked--;
    // A line drawn in the stations of its run, longer than its run: its byte waits for the chunk
    // built again with it, as a batch of lines is. A build running is not dropped: it has the row
    // kept, written again into what it builds (6.6). A row that does not fit goes to the delta, its
    // copy here hidden: not kept for the build
    if (placed !== 'longer') chunk.written?.delete(row);
    else if (!chunk.job) this.invalidate(chunk, true);
    return placed === 'longer';
  }
}
