// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing of the rows of a dataset (`DatasetRowsDrawing`), in the order of the rows
 *
 * The rows are drawn from GPU chunks (`view/layer/row-chunks.ts`), a set of them for each segment
 * of the rows (`rows.ts`). The chunks are the ranges decided when the contents were prepared, so
 * nothing walks the rows until a range is in view. What differs from the drawing of the layers:
 *
 * - Nothing is built while the camera moves, and no chunk is built whatever the budget: zooming out
 *   brings many chunks into view at once, and building them would make the gesture stutter
 * - One side of chunks is kept: when the analytic drape takes the polygons and the lines over, or
 *   gives them back, the chunks before are drawn until the new ones are built
 * - The rows the collision thinning leaves out are marked in the texture of the state of the rows,
 *   so another zoom band builds no chunk again. The chunks drawn by kind that hold them are built
 *   again, once the camera is still: until then they draw the points of the band before
 * - The polygons of very many vertices are triangulated over the frames (`triangulation.ts`): their
 *   outline is drawn until their triangles are there and their chunk is built again
 *
 * The points drawn with a picture are packed with the number of it, and where the pictures in view
 * are in the atlas is asked before the chunks are drawn (`pictures.ts`).
 *
 * A new style is drawn once the chunks with it are built, and the chunks before until then. The
 * chunks go at once when the contents are replaced.
 */

import type { Feature } from '../shared/types/model.js';
import { type PixelRatioInput, resolvePixelRatio } from '../shared/utils/pixel-ratio.js';
import { DATASET_SEGMENT_ROWS } from '../table/partition.js';
import {
  type CompanionDocument,
  createFeatureCompanionRegistry,
  type FeatureCompanionRegistry,
} from '../view/feature-companion.js';
import { type PreparedRanges, RowChunks } from '../view/layer/row-chunks.js';
import {
  newRowSetSide,
  type RowChunk,
  type RowSet,
  RowSetDrawn,
  type RowsCut,
} from '../view/layer/row-sets.js';
import { drawThroughStops, passStops, type RowStop } from '../view/layer/row-stops.js';
import { AtOnceFeatures } from '../view/layer/table-at-once.js';
import { RowStyleSlots, RowsStyles } from '../view/layer/table-collect.js';
import { classifyRow, type TableRunKind } from '../view/layer/table-partition.js';
import { listTurns } from '../view/layer/table-view-turns.js';
import type { RetainedDrawFactors } from '../view/renderers/draw-factors.js';
import type { PolygonTriangulator } from '../view/renderers/polygon/triangulator.js';
import type { RetainedStyleResolver } from '../view/renderers/retained.js';
import {
  createRowStateTexture,
  ROW_STATE_HIDDEN,
  type RowStateTexture,
  releaseRowStateTexture,
  uploadRowState,
} from '../view/renderers/row-state.js';
import { RowsPalette } from '../view/renderers/rows/rows-format.js';
import type { ChunkBuildBudget } from '../view/retained/chunk-scheduler.js';
import { getAnchorElevationGeneration } from '../view/terrain/anchor.js';
import type { TerrainContext } from '../view/terrain/context.js';
import { DatasetPictures } from './pictures.js';
import { DatasetRows, type DatasetSegment } from './rows.js';
import type { DisplaySource } from './source.js';
import type { DisplayFeatureStyler } from './style.js';
import type { DrawnRowMask } from './thinning.js';
import { globalTriangulationScheduler, type TriangulationScheduler } from './triangulation.js';
import type { DatasetFrame, DatasetPass, DatasetPointPictures } from './types.js';

/**
 * What the drawing of the rows reads of its dataset, and tells it
 *
 * @internal
 */
export interface DatasetRowsDrawingHost {
  readonly datasetId: string;
  /** The rule colors and the base style */
  readonly styler: DisplayFeatureStyler;
  /** The rows to draw now (the collision thinning; null for every row) */
  drawnRows(): DrawnRowMask;
  /** Whether the polygons and the lines are on the analytic drape now */
  drapedFills(): boolean;
  requestRepaint(): void;
  /** The pixel ratio changed since the last frame drawn */
  onPixelRatioChange(): void;
  readonly pixelRatio?: PixelRatioInput;
  /** The scheduler of the triangulation of huge polygons (the global one when omitted) */
  readonly triangulationScheduler?: TriangulationScheduler;
}

/** The chunks of a segment of the rows, and the state of its rows */
interface SegmentSet extends RowSet<DatasetSegment> {
  readonly ranges: PreparedRanges;
  /** The state of the rows (null until the thinning leaves one out) */
  state: Uint16Array | null;
  texture: RowStateTexture | null;
  /** Whether the state was written since the texture was */
  dirty: boolean;
}

/** The document of the companions of the features: the features of a dataset have none */
const NO_DOCUMENT: CompanionDocument = Object.freeze({
  featuresMatchingSample: () => [],
  subscribe: () => () => {},
});

/**
 * The drawing of the rows of one dataset
 *
 * @internal
 */
export class DatasetRowsDrawing {
  /** The work done, for the tests */
  readonly stats = { rowsPacked: 0, chunksBuilt: 0 };
  private rows: DatasetRows | null = null;
  private sets: SegmentSet[] = [];
  private chunks: RowChunks<DatasetSegment, SegmentSet> | null = null;
  private styles: RowsStyles<DatasetSegment> | null = null;
  /** Whether the styles are to be resolved again */
  private restyled = false;
  /** The ratio the chunks drawn by kind were built with */
  private pixelRatio: number | null = null;
  /** What the sets are cut for, and the generation that advances when they are to be cut again */
  private readonly cut: { -readonly [K in keyof RowsCut]: RowsCut[K] } = {
    drawing: 'one-draw',
    surfaceKind: 'flat',
    generation: 0,
  };
  /** The terrain the chunks drawn by kind were built for (null before the first draw) */
  private terrainSeen: { readonly surface: string; readonly anchor: number } | null = null;
  /** The rows the state was written for */
  private drawn: DrawnRowMask = null;
  private frame: DatasetFrame | null = null;
  private budget: ChunkBuildBudget | null = null;
  private pass: DatasetPass | null = null;
  private factors: RetainedDrawFactors | undefined;
  private frameCount = 0;
  /** Whether a run of rows drawn one at a time is begun */
  private begun = false;
  /** Whether the contents were replaced since the last draw */
  private replaced = false;
  /** Whether the painting of the drape in the last frame was cut for the chunks before */
  private miscut = false;
  /** Advances when the contents are replaced: a triangulation asked before builds nothing again */
  private contents = 0;
  /** What is called when the triangles of a polygon of a chunk are there */
  private readonly told = new WeakMap<RowChunk, () => void>();
  /** Those of them the scheduler may still call */
  private readonly waiting = new Set<() => void>();
  private readonly companions: FeatureCompanionRegistry = createFeatureCompanionRegistry();
  private readonly customTypes: ReadonlyMap<string, unknown> = new Map();
  /** The features of the rows drawn one at a time, by their numbers */
  private readonly atOnce = new AtOnceFeatures((row) => this.styledFeature(Number(row)));
  private readonly pictures: DatasetPictures;

  constructor(private readonly host: DatasetRowsDrawingHost) {
    this.pictures = new DatasetPictures(host.datasetId);
  }

  /** Whether the points are drawn with pictures (`setPointPictures`) */
  get pictured(): boolean {
    return this.pictures.on;
  }

  /**
   * Whether the last frame drawn left a chunk unbuilt, was drawn among sections of the drape cut
   * for other chunks, or the contents were replaced since
   */
  get hasPendingBuild(): boolean {
    return this.replaced || this.miscut || this.chunks?.pending === true;
  }

  /**
   * Whether polygons and lines are drawn here in this frame: the analytic drape has not taken them
   * over, or a chunk with them is still drawn until those without them are built
   */
  get drawsOwnFills(): boolean {
    const { chunks } = this;
    if (!this.host.drapedFills()) return true;
    if (!chunks) return false;
    return this.sets.some((set) =>
      chunks.drawnChunks(set).some((chunk) => chunk.type === 'retained' || !chunk.draped),
    );
  }

  // === What changes ===

  /**
   * Takes new contents
   *
   * @param ranges The rows of each chunk, in the order of the rows; a chunk starts where a segment
   *   does
   */
  replace(source: DisplaySource, ranges: PreparedRanges): void {
    this.releaseSets();
    this.chunks = null;
    this.contents++;
    this.atOnce.clear();
    const { host } = this;
    const rows = new DatasetRows(source, host.datasetId);
    this.rows = rows;
    this.askPictures();
    this.sets = rows.segments.map((segment) => ({
      ...newRowSetSide(),
      group: segment,
      other: null,
      drawnIn: new RowSetDrawn(),
      ranges: rangesIn(segment, ranges),
      state: null,
      texture: null,
      dirty: false,
    }));
    this.replaced = this.sets.length > 0;
    this.drawn = null;
    this.restyled = true;
  }

  /** The styles changed. The chunks before are drawn until the new ones are built */
  restyle(): void {
    this.rows?.askPicturesAgain();
    this.atOnce.clear();
    this.restyled = true;
  }

  /**
   * Takes what the pictures of the points come from (null for none), and asks every row again. The
   * chunks before are drawn until the new ones are built
   */
  setPointPictures(pictures: DatasetPointPictures | null): void {
    this.pictures.give(pictures);
    this.askPictures();
    this.restyle();
  }

  private askPictures(): void {
    const { pictures } = this;
    this.rows?.askPictures(pictures.on ? (row) => pictures.nameOf(this.styledFeature(row)) : null);
  }

  /** Releases what is on the GPU (it is made again when the dataset is next drawn) */
  releaseRetained(): void {
    this.releaseSets();
    this.chunks?.dispose();
    this.chunks = null;
    this.frame = null;
    this.budget = null;
    this.pass = null;
    this.miscut = false;
  }

  /** Releases everything, and waits for no triangulation any more */
  dispose(): void {
    this.releaseRetained();
    this.contents++;
    for (const ready of this.waiting) this.scheduler().forget(ready);
    this.waiting.clear();
    this.atOnce.clear();
    this.rows = null;
    this.sets = [];
    this.replaced = false;
  }

  /** Releases the chunks and the textures of the sets, and the styles */
  private releaseSets(): void {
    const { frame } = this;
    for (const set of this.sets) {
      this.chunks?.release(set);
      if (set.texture && frame) releaseRowStateTexture(frame.gl, frame.ledger, set.texture);
      set.texture = null;
    }
    if (this.styles) frame?.rows.retirePalette(this.styles.palette);
    this.styles = null;
    this.pictures.release();
  }

  // === The frame ===

  /**
   * Starts a frame: the state of the rows the thinning changed is written
   *
   * @param budget The budget of the builds of the frame, shared by the datasets
   */
  beginFrame(frame: DatasetFrame, budget: ChunkBuildBudget): void {
    this.frame = frame;
    this.budget = budget;
    this.frameCount++;
    this.miscut = false;
    this.chunks?.beginFrame();
    this.followDrawnRows();
    for (const set of this.sets) if (set.texture && set.dirty) this.textureOf(set);
  }

  /** Draws the rows on one copy of the world, building what is in view within the budget */
  draw(pass: DatasetPass, factors: RetainedDrawFactors): void {
    const { frame } = this;
    const budget = this.budget;
    const renderers = pass.target.getRetainedRenderers?.();
    if (!frame || !budget || !renderers) return;
    this.replaced = false;
    this.pass = pass;
    this.factors = factors;
    this.chunks ??= this.makeChunks(frame, pass.target.getTerrain?.());
    const { chunks } = this;
    this.followDrawnRows();
    this.followStyles(frame, renderers.styles);
    this.followCut(frame, pass);
    this.followTerrain(pass.target.getTerrain?.());
    chunks.setSurface(pass.surface);
    const { bounds } = pass;
    chunks.beginPass({
      projectionData: pass.projectionData,
      zoom: frame.zoom,
      bounds: bounds ? [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY] : [-540, -90, 540, 90],
      range: pass.range,
      shift: pass.shift,
      baseCamera: pass.baseCamera,
      factors,
      budget,
      settled: frame.settled,
      rows: frame.rows,
      renderers,
    });
    // A run of rows drawn one at a time that threw does not go on in this frame
    this.begun = false;
    const { drawsOwnFills } = this;
    for (const set of this.sets) chunks.advance(set);
    // The painting of the drape was cut for what was drawn here before the chunks changed
    if (this.drawsOwnFills !== drawsOwnFills) this.miscut = true;
    if (this.pictures.on) this.resolvePictures(frame, chunks, factors);
    const { sections } = pass;
    const stops = (sections?.of(this.host.datasetId)?.inside ?? []).map(({ index, before }) => ({
      index,
      row: Number(before),
    }));
    const stop = (at: RowStop): void => sections?.paintThrough(at);
    for (const set of this.sets) {
      const start = set.group.from;
      for (const chunk of chunks.drawnChunks(set)) {
        const { from, to } = chunk.range;
        const draw = (a: number, b: number): void =>
          chunks.drawRange(set, chunk, a - start, b - start);
        drawThroughStops(stops, start + from, start + to, draw, stop);
      }
    }
    // What is painted after the last row, before the highlight of the selection is drawn
    passStops(stops, Number.POSITIVE_INFINITY, stop);
    if (chunks.pending || this.miscut) this.host.requestRepaint();
  }

  /** Asks where the pictures of the chunks about to be drawn are */
  private resolvePictures(
    frame: DatasetFrame,
    chunks: RowChunks<DatasetSegment, SegmentSet>,
    { scale }: RetainedDrawFactors,
  ): void {
    const rows = this.rows as DatasetRows;
    this.pictures.resolve(
      this.sets.flatMap((set) => chunks.chunksInView(set)),
      {
        gl: frame.gl,
        ledger: frame.ledger,
        settled: frame.settled,
        pixelRatio: resolvePixelRatio(this.host.pixelRatio),
        scale,
        nameOf: (number) => rows.pictureNameOf(number),
      },
    );
  }

  // === The selected rows ===

  /**
   * Whether a row is a point drawn with a picture in a chunk of rows drawn in one draw: `redrawRow`
   * then draws it over the highlight of the selection, as the chunk drew it. A point thinned out is
   * drawn by no chunk: it has its mark over the highlight, as a point without a picture
   */
  redrawsRow(row: number): boolean {
    if (this.isThinnedOut(row)) return false;
    const at = this.placeOf(row);
    if (at?.chunk.type !== 'rows') return false;
    return (this.rows as DatasetRows).pictureNumberOf(at.set.group, at.row) > 0;
  }

  /** Draws one row again from its chunk, in the pass drawn last (nothing while it is not built) */
  redrawRow(row: number): void {
    const at = this.placeOf(row);
    if (at) this.chunks?.drawRange(at.set, at.chunk, at.row, at.row + 1);
  }

  private isThinnedOut(row: number): boolean {
    return this.drawn !== null && this.drawn[row] === 0;
  }

  /** The set and the chunk that draw a row, and its number in the set */
  private placeOf(row: number): { set: SegmentSet; chunk: RowChunk; row: number } | null {
    const set = this.sets[Math.floor(row / DATASET_SEGMENT_ROWS)];
    if (!set) return null;
    const at = row - set.group.from;
    const chunk = this.chunks
      ?.drawnChunks(set)
      .find(({ range }) => range.from <= at && at < range.to);
    return chunk ? { set, chunk, row: at } : null;
  }

  private makeChunks(
    frame: DatasetFrame,
    terrain: TerrainContext | undefined,
  ): RowChunks<DatasetSegment, SegmentSet> {
    return new RowChunks<DatasetSegment, SegmentSet>(
      {
        rows: this.rows as DatasetRows,
        cutOf: () => this.cut,
        rangesOf: (set) => set.ranges,
        kindOf: (set, row, oneDraw, onSurface) => this.kindOf(set, row, oneDraw, onSurface),
        stylesOf: () => this.styles as RowsStyles<DatasetSegment>,
        featureOf: (set, row, drawn) => {
          const at = set.group.from + row;
          return drawn
            ? this.atOnce.featureOf(String(at), this.frameCount)
            : this.styledFeature(at);
        },
        hidden: (set, row) => this.isThinnedOut(set.group.from + row),
        inView: (set, row) => this.inView(set.group.from + row),
        textureOf: (set) => this.textureOf(set),
        picturesOf: () => this.pictures.drawn,
        turnsOf: (_set, chunk, view) => {
          const turns: number[] = [];
          listTurns(chunk, view, null, turns);
          return turns;
        },
        motionOf: () => undefined,
        built: () => true,
        drawOne: (_set, _row, feature) => this.drawOne(feature),
        endOnes: () => {
          if (this.begun) this.pass?.target.endFrame();
          this.begun = false;
        },
        triangulatorOf: (_set, chunk) => this.triangulatorOf(chunk),
      },
      {
        terrain,
        ledger: frame.ledger,
        stats: this.stats,
        bothSides: false,
      },
    );
  }

  // === The styles and the cut ===

  /** Resolves the styles again when they changed, and follows the pixel ratio */
  private followStyles(frame: DatasetFrame, resolver: RetainedStyleResolver): void {
    const rows = this.rows as DatasetRows;
    const { styler, pixelRatio } = this.host;
    const before = this.styles;
    if (!before || this.restyled || before.slots.resolver !== resolver) {
      this.restyled = false;
      if (before) {
        frame.rows.retirePalette(before.palette);
        this.cut.generation++;
      }
      const slots = new RowStyleSlots(resolver, rows, styler.rule, (own, ruleColor, type) =>
        styler.effectiveStyle(own, ruleColor, type),
      );
      this.styles = new RowsStyles(slots, new RowsPalette(), pixelRatio, rows);
    } else if (before.setPixelRatio(pixelRatio)) {
      frame.rows.flushUploads();
    }
    const ratio = resolvePixelRatio(pixelRatio);
    if (this.pixelRatio === ratio) return;
    if (this.pixelRatio !== null) {
      this.host.onPixelRatioChange();
      this.rebuildKinds(() => true);
    }
    this.pixelRatio = ratio;
  }

  /** Follows what the rows are drawn as and on: they are cut again for another surface */
  private followCut(frame: DatasetFrame, { surface }: DatasetPass): void {
    const oneDraw = frame.rows.ready;
    const { cut } = this;
    if (this.host.drapedFills()) cut.drawing = oneDraw ? 'draped' : 'draped-at-once';
    else cut.drawing = oneDraw ? 'one-draw' : 'by-kind';
    if (cut.surfaceKind === surface.kind) return;
    cut.surfaceKind = surface.kind;
    cut.generation++;
  }

  /**
   * Builds the chunks drawn by kind again when what they were built for on the terrain or the
   * globe changed: the step of the terrain and the cells of the globe, or for the points alone the
   * elevations under them (the chunks drawn in one draw check their rows against it, `RowChunkCuts`)
   */
  private followTerrain(terrain: TerrainContext | undefined): void {
    if (!terrain) return;
    const { renderState, globeGeneration } = terrain;
    const anchor = getAnchorElevationGeneration(terrain);
    const surface = `${renderState.generation}|${globeGeneration}`;
    const before = this.terrainSeen;
    if (before?.surface === surface && before.anchor === anchor) return;
    this.terrainSeen = { surface, anchor };
    if (!before) return;
    const cut = before.surface !== surface;
    this.rebuildKinds((_from, _to, kind) => cut || kind.startsWith('point-'));
  }

  private kindOf({ group }: SegmentSet, row: number, oneDraw: boolean, onSurface: boolean) {
    const rows = this.rows as DatasetRows;
    return classifyRow(group, row, {
      rows,
      slots: (this.styles as RowsStyles<DatasetSegment>).slots,
      customTypes: this.customTypes,
      companions: this.companions,
      document: NO_DOCUMENT,
      // No renderer of a feature type draws the rows of a dataset (`customTypes` is empty)
      sampleOfRow: () => undefined,
      oneDraw,
      onSurface,
    });
  }

  /** Builds again the chunks drawn by kind whose rows changed (they are drawn until then) */
  private rebuildKinds(changed: (from: number, to: number, kind: TableRunKind) => boolean): void {
    for (const set of this.sets) {
      const { from } = set.group;
      for (const chunk of set.chunks ?? []) {
        if (chunk.type !== 'retained') continue;
        const { range } = chunk;
        if (changed(from + range.from, from + range.to, range.kind)) {
          this.chunks?.invalidateChunk(chunk, true);
        }
      }
    }
  }

  // === The rows left out by the thinning ===

  /** Follows the rows the thinning draws: the state of the rows, and the chunks drawn by kind */
  private followDrawnRows(): void {
    const drawn = this.host.drawnRows();
    const before = this.drawn;
    if (drawn === before) return;
    this.drawn = drawn;
    for (const set of this.sets) {
      if (!set.state && !drawn) continue;
      set.state ??= new Uint16Array(set.group.length);
      const { state } = set;
      const { from, length } = set.group;
      for (let row = 0; row < length; row++) {
        const value = drawn && drawn[from + row] === 0 ? ROW_STATE_HIDDEN : 0;
        if (state[row] === value) continue;
        state[row] = value;
        set.dirty = true;
      }
    }
    this.rebuildKinds((from, to) => {
      for (let row = from; row < to; row++) {
        if ((drawn ? drawn[row] : 1) !== (before ? before[row] : 1)) return true;
      }
      return false;
    });
  }

  /** The texture of the state of the rows of a set, as they are drawn now */
  private textureOf(set: SegmentSet): RowStateTexture | null {
    const { gl, ledger } = this.frame as DatasetFrame;
    if (!set.texture) {
      set.texture = createRowStateTexture(gl, ledger, set.group.length);
      set.dirty = set.state !== null;
    }
    if (set.texture && set.dirty) {
      uploadRowState(gl, set.texture, set.state as Uint16Array);
      set.dirty = false;
    }
    return set.texture;
  }

  // === The rows drawn one at a time ===

  /** The feature of a row with the rule colors and the base style */
  private styledFeature(row: number): Feature {
    return this.host.styler.prepareIfStyled((this.rows as DatasetRows).source.featureAt(row));
  }

  /** Whether the box of a row meets the pass */
  private inView(row: number): boolean {
    const view = this.pass?.bounds;
    if (!view) return true;
    const { bounds } = (this.rows as DatasetRows).source;
    const at = row * 4;
    return (
      bounds[at] <= view.maxX &&
      bounds[at + 2] >= view.minX &&
      bounds[at + 1] <= view.maxY &&
      bounds[at + 3] >= view.minY
    );
  }

  private drawOne(feature: Feature): void {
    const { target, projectionData } = this.pass as DatasetPass;
    if (!this.begun) {
      const { zoom } = this.frame as DatasetFrame;
      target.beginFrame(projectionData, zoom, undefined, this.factors);
      this.begun = true;
    }
    target.processFeature(feature, false);
  }

  // === The polygons of very many vertices ===

  private scheduler(): TriangulationScheduler {
    return this.host.triangulationScheduler ?? globalTriangulationScheduler;
  }

  /**
   * The triangulation of the polygons of a chunk: over the frames for a huge one, whose chunk is
   * built again when its triangles are there
   */
  private triangulatorOf(chunk: RowChunk): PolygonTriangulator {
    let ready = this.told.get(chunk);
    if (!ready) {
      const { contents } = this;
      const tell = (): void => {
        // The other huge polygons of the chunk may not be there yet
        if (!this.scheduler().awaits(tell)) this.waiting.delete(tell);
        // The contents may have been replaced by the time it is there, or the dataset removed
        if (contents !== this.contents) return;
        this.chunks?.invalidateChunk(chunk, true);
        this.host.requestRepaint();
      };
      ready = tell;
      this.told.set(chunk, tell);
    }
    const tell = ready;
    return {
      triangulate: (request) => {
        // A chunk drawn by kind asks with the ids of the features, which another dataset may hold
        const { featureId } = request;
        const scoped =
          chunk.type === 'retained' && featureId
            ? { ...request, featureId: `${this.host.datasetId}/${featureId}` }
            : request;
        const triangles = this.scheduler().request(scoped, tell);
        if (triangles === null) this.waiting.add(tell);
        return triangles;
      },
    };
  }
}

/**
 * The ranges of a segment, numbered from its first row (no range holds rows of two segments)
 *
 * @internal
 */
export function rangesIn(
  segment: DatasetSegment,
  { offsets, bounds }: PreparedRanges,
): PreparedRanges {
  const end = segment.from + segment.length;
  let first = 0;
  while (first + 1 < offsets.length && offsets[first] < segment.from) first++;
  let last = first;
  while (last + 1 < offsets.length && offsets[last] < end) last++;
  return {
    offsets: Int32Array.from({ length: last - first + 1 }, (_, i) =>
      Math.max(0, offsets[first + i] - segment.from),
    ),
    bounds: Array.prototype.slice.call(bounds, first * 4, last * 4),
  };
}
