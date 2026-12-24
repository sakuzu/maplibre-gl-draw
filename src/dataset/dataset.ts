// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Implementation of a dataset
 *
 * It holds large numbers of features independently of the Store and feeds them to the existing
 * batched rendering (SDFPolygon / SDFLine / PointInstance). It does not go through the mechanisms
 * of editing, undo or events.
 *
 * This class is the thin surface that ties the parts of a dataset together and holds its
 * public API, its events and its contents (a `DisplaySource`: the rows, their ranges and their
 * spatial index; and the selection). The contents are read only through that contract, whatever
 * form they were given in (an array of GeoJSON features, or a table). The work is done by the
 * parts:
 *
 * - `source.ts` (`FeatureArraySource`) and `table-source.ts` (`TableSource`): the contents
 * - `rows-drawing.ts` (`DatasetRowsDrawing`): the drawing of the rows, in their order
 * - `provider.ts` (`DisplayProviderLoader`): the loading and the updates through a provider
 * - `thinning.ts` (`CollisionThinningState`): the collision thinning
 * - `selection.ts`: the selection highlight and the hit testing
 * - `style.ts` (`DisplayFeatureStyler`): the rule colors and the base style
 *
 * In an environment where the retained-mode renderers are not available (a test without GL, for
 * example) it falls back to the immediate mode used before (narrowing one feature at a time with
 * the spatial index and feeding them to the batches). The hit testing path uses the spatial index
 * in retained mode as well.
 */

import { DEFAULT_FEATURE_STYLE_CONFIG } from '../shared/config/feature-style.js';
import type { BoundingBox, Coordinate, Feature, StyleRule } from '../shared/types/model.js';
import type { PreparedTable, Table } from '../table/types.js';
import { type RetainedDrawFactors, sanitizeDrawFactors } from '../view/renderers/draw-factors.js';
import type { PointStyle } from '../view/renderers/point/point-shape.js';
import type { ChunkBuildBudget } from '../view/retained/chunk-scheduler.js';
import { TerrainContext } from '../view/terrain/context.js';
import { DisplayProviderLoader } from './provider.js';
import { DatasetRowsDrawing } from './rows-drawing.js';
import {
  type DisplayRowHit,
  drawSelectionHighlight,
  hitTestDisplayFeatures,
  sameFeatureIds,
} from './selection.js';
import { type DisplaySource, FeatureArraySource } from './source.js';
import { DisplayFeatureStyler } from './style.js';
import { TableSource } from './table-source.js';
import type {
  DatasetCollisionThinning,
  DatasetThinningStats,
  ResolvedCollisionThinning,
} from './thinning.js';
import { CollisionThinningState, pointMarkerRadiusPx } from './thinning.js';
import type {
  Dataset,
  DatasetBaseStyle,
  DatasetDeps,
  DatasetEventMap,
  DatasetFrame,
  DatasetOptions,
  DatasetOrder,
  DatasetPass,
  DatasetPointPictures,
  DatasetRow,
  DatasetZoomScale,
  DisplayHitTestFn,
} from './types.js';
import { normalizeDisplayFeature } from './types.js';

// The importers of these moved names keep their path (the definitions live in the parts)
export type { DisplayBatchTarget, DisplayHitTestFn } from './types.js';

/**
 * Implementation of a dataset
 *
 * @internal
 */
export class DatasetImpl implements Dataset {
  readonly id: string;
  readonly interactive: boolean;

  /** The current side. It is rewritten by the reordering of the manager */
  private currentOrder: DatasetOrder;

  /** Whether it is shown. While it is false, neither rendering nor hit testing happens */
  private isVisible = true;

  /** The contents (the rows, their ranges and their spatial index) */
  private source: DisplaySource = new FeatureArraySource([]);
  private readonly styler: DisplayFeatureStyler;
  /** Zoom-dependent drawing factors (no factors when not set) */
  private zoomScale: DatasetZoomScale | null = null;

  /**
   * Whether the polygons and lines are handed to the analytic drape (decided per frame by the
   * rendering side)
   *
   * While they are handed over, the polygons and the lines are not packed into the chunks. This is
   * so that the same thing is not drawn twice and so that the whole cost of the subdivision that
   * matches the terrain mesh is skipped.
   */
  private drapedFills = false;
  /** The terrain used when the draw target provides none (inactive: draws flat) */
  private readonly flatTerrain = new TerrainContext();

  /**
   * The revision that triggers rebuilding the index of the drape
   *
   * It advances only when the contents, the style or the visibility changed. It does not advance
   * on a zoom, on the view or on the thinning (the drape draws no point; if it advanced on a
   * pan or a zoom band, the index would be rebuilt on every gesture).
   */
  private contentRevision = 0;
  /** Advances whenever the drawn rows change (`getDrawnRowsRevision`) */
  private drawnRowsRevision = 0;
  /**
   * The zoom of the most recent frame drawn (the zoom the sizes are drawn with; null before the
   * first frame). The band of the thinning is decided from it
   */
  private frameZoom: number | null = null;
  /** Whether this dataset was drawn in the most recent frame */
  private drawnInFrame = false;
  /**
   * Revision number of the style
   *
   * The footprint of the thinning is decided by the style (the rule, the base style, the zoom
   * factors), so the winners are picked again once it advances. It is part of the cache key.
   */
  private styleRevision = 0;

  /** Advances on every replacement of the contents (the thinning keeps what it picked by it) */
  private contentsGeneration = 0;
  /** The drawing of the rows */
  private readonly drawing: DatasetRowsDrawing;
  /** The collision thinning */
  private readonly thinning: CollisionThinningState;
  /** The loading through the provider (null without a provider) */
  private readonly loader: DisplayProviderLoader | null;

  private listeners = new Map<keyof DatasetEventMap, Set<(payload: never) => void>>();

  /** The features of the selected rows (in draw order; only the ids that exist are held) */
  private selected: Feature[] = [];
  /** The rows of them, in the same order */
  private selectedRows: number[] = [];

  private removed = false;
  /** Whether the 'change' of a band followed by a frame is waiting to be sent */
  private thinningNoticePending = false;
  /** Cancels the waiting picking of the winners of the nearby bands (null = nothing waits) */
  private cancelPrefetch: (() => void) | null = null;
  private readonly deps: DatasetDeps;

  /** Predicate that picks out the points drawn by an external renderer (null when not injected) */
  private externalPointRender: ((feature: Feature) => boolean) | null;

  /**
   * Whether it is a point drawn by an external renderer (core does not draw it)
   *
   * The three paths (retained, immediate, selection) look only at this one. Scattering the test
   * across each path would produce a disagreement such as "the circle comes back only when it is
   * selected" the moment one of them is forgotten. The line that puts `MultiPoint` out of scope
   * is also closed in here (when one feature has several points far apart, the unit to delegate
   * to the external renderer is undefined; it is the same line as the collision thinning). With
   * pictures given (`setPointPictures`) no point is left to an external renderer.
   */
  private readonly isExternallyRenderedPoint = (feature: Feature): boolean =>
    feature.type === 'Point' &&
    !this.drawing.pictured &&
    this.externalPointRender?.(feature) === true;

  constructor(options: DatasetOptions, deps: DatasetDeps) {
    const given = [options.rows, options.table, options.provider].filter(
      (input) => input !== undefined,
    );
    if (given.length > 1) {
      throw new Error(`Dataset "${options.id}": only one of rows, table and provider can be given`);
    }

    this.id = options.id;
    this.currentOrder = options.order ?? 'belowLayers';
    this.interactive = options.interactive ?? false;
    this.styler = new DisplayFeatureStyler(options.styleRule, options.baseStyle);
    this.zoomScale = options.zoomScale ?? null;
    this.externalPointRender = options.externalPointRender ?? null;
    this.deps = deps;

    this.drawing = new DatasetRowsDrawing({
      datasetId: this.id,
      styler: this.styler,
      drawnRows: () => this.thinning.mask,
      // Not passed when it is not injected (no feature is made to ask)
      externalPointFilter: () =>
        this.externalPointRender && !this.drawing.pictured
          ? this.isExternallyRenderedPoint
          : undefined,
      drapedFills: () => this.drapedFills,
      requestRepaint: () => this.deps.requestRepaint(),
      onPixelRatioChange: () => {
        this.contentRevision++;
      },
      pixelRatio: deps.pixelRatio,
      triangulationScheduler: deps.triangulationScheduler,
    });
    if (options.pointPictures) this.drawing.setPointPictures(options.pointPictures);
    this.thinning = new CollisionThinningState(
      {
        rows: () => this.source,
        featuresGeneration: () => this.contentsGeneration,
        styleRevision: () => this.styleRevision,
        footprintPx: (band, marginPx) => {
          const defaults = this.pointDefaults();
          const scale = sanitizeDrawFactors(this.zoomScale?.(band)).scale;
          const baseStyle = this.styler.base;
          return (styleRadius) =>
            pointMarkerRadiusPx(styleRadius, baseStyle, defaults, scale) + marginPx;
        },
      },
      options.collisionThinning,
    );
    this.loader = options.provider
      ? new DisplayProviderLoader(options.provider, {
          id: this.id,
          debounceMs: deps.providerDebounceMs,
          apply: (features) => {
            this.applySource(new FeatureArraySource(features));
            this.deps.requestRepaint();
          },
        })
      : null;

    if (options.rows) {
      this.setRows(options.rows);
    } else if (options.table) {
      this.setTable(options.table);
    }
  }

  /** Draw order (the current side) */
  get order(): DatasetOrder {
    return this.currentOrder;
  }

  /** Whether it is shown */
  get visible(): boolean {
    return this.isVisible;
  }

  /** Whether it has a provider */
  get hasProvider(): boolean {
    return this.loader !== null;
  }

  /**
   * Whether it needs to know about the changes of the displayed range (moveend): only to call
   * its provider (the band of the thinning follows the frames drawn)
   */
  get needsViewportUpdates(): boolean {
    return this.loader !== null;
  }

  /** Whether it has been removed */
  get isRemoved(): boolean {
    return this.removed;
  }

  // === Public API ===

  setVisible(visible: boolean): void {
    if (this.isVisible === visible) return;
    this.isVisible = visible;
    this.contentRevision++;
    // The chunks are not discarded, so showing it again draws at once without a rebuild
    this.emit('change', { reason: 'visibility' });
    this.deps.requestRepaint();
  }

  setRows(rows: readonly DatasetRow[]): void {
    this.applySource(new FeatureArraySource(rows.map(normalizeDisplayFeature)));
    this.deps.requestRepaint();
  }

  setTable(table: Table | PreparedTable): void {
    this.applySource(new TableSource(table));
    this.deps.requestRepaint();
  }

  setStyleRule(rule: StyleRule | undefined): void {
    this.styler.setRule(rule);
    this.restyle(true);
  }

  setBaseStyle(style: DatasetBaseStyle | undefined): void {
    this.styler.setBase(style);
    this.restyle(true);
  }

  setExternalPointRender(predicate: ((feature: Feature) => boolean) | undefined): void {
    this.externalPointRender = predicate ?? null;
    // The chunks go at once, and are not drawn until the new ones are built: the pictures of the
    // external renderer would be laid over the points they hold
    this.styler.clear();
    this.restyle(false);
  }

  setPointPictures(pictures: DatasetPointPictures | undefined): void {
    if (!pictures && !this.drawing.pictured) return;
    // Neither the footprint of the thinning nor what the drape draws comes from the pictures
    this.drawing.setPointPictures(pictures ?? null);
    this.emit('change', { reason: 'style' });
    this.deps.requestRepaint();
  }

  setZoomScale(zoomScale: DatasetZoomScale | null): void {
    // The factors are only multiplied in at draw time, so the chunks are untouched
    this.zoomScale = zoomScale;
    // The footprint of the thinning does change with the factors, so the winners are picked
    // again
    this.styleRevision++;
    this.syncThinning('change');
    this.schedulePrefetch();
    this.deps.requestRepaint();
  }

  getZoomScale(): DatasetZoomScale | null {
    return this.zoomScale;
  }

  getBaseStyle(): DatasetBaseStyle | undefined {
    return this.styler.base;
  }

  getStyleRule(): StyleRule | undefined {
    return this.styler.rule;
  }

  getFeatures(): Feature[] {
    return this.source.features();
  }

  setSelectedIds(ids: string[]): void {
    // Keep the draw order and drop the ids that do not exist
    const rows = ids.length === 0 ? [] : this.source.rowsOfIds(new Set(ids));
    const next = rows.map((row) => this.source.featureAt(row));
    if (sameFeatureIds(this.selected, next)) return;

    this.selected = next;
    this.selectedRows = rows;
    this.emit('change', { reason: 'selection' });
    this.deps.requestRepaint();
  }

  getSelectedIds(): string[] {
    return this.selected.map((feature) => feature.id);
  }

  setCollisionThinning(options: DatasetCollisionThinning | null): void {
    const result = this.thinning.setOptions(options, this.thinningZoom());
    if (!result) return;
    if (result.drawnChanged) this.drawnRowsChanged('change');
    this.schedulePrefetch();
  }

  getCollisionThinning(): ResolvedCollisionThinning | null {
    return this.thinning.options;
  }

  getVisibleFeatureIds(): ReadonlySet<string> | null {
    return this.thinning.drawable;
  }

  getThinningStats(): DatasetThinningStats {
    return this.thinning.stats(this.source.length);
  }

  getDrawnRowsRevision(): number {
    return this.drawnRowsRevision;
  }

  findRow(id: string): number | null {
    const row = this.source.rowOfId(id);
    return row >= 0 ? row : null;
  }

  invalidateProviderCache(): void {
    if (!this.loader || this.removed) return;

    const { bounds, zoom } = this.deps.getViewportState();
    this.loader.invalidate(bounds, zoom);
  }

  on<K extends keyof DatasetEventMap>(
    event: K,
    handler: (payload: DatasetEventMap[K]) => void,
  ): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler as (payload: never) => void);
    return () => this.off(event, handler);
  }

  off<K extends keyof DatasetEventMap>(
    event: K,
    handler: (payload: DatasetEventMap[K]) => void,
  ): void {
    this.listeners.get(event)?.delete(handler as (payload: never) => void);
  }

  remove(): void {
    if (this.removed) return;
    this.removed = true;
    this.dispose();
    this.deps.onRemove(this.id);
    this.deps.requestRepaint();
  }

  // === Internal API (called from the manager) ===

  /**
   * Rewrites the side (the path of the reordering)
   *
   * Only where it is drawn changes, so neither the chunks, nor the visibility, nor the
   * state of the provider is touched. The repaint is requested by the manager.
   */
  setOrder(order: DatasetOrder): void {
    this.currentOrder = order;
  }

  /**
   * Fires an event
   *
   * click / hover are called only when interactive. change is called regardless of interactive
   * when the contents, the style or the visibility changed.
   */
  emit<K extends keyof DatasetEventMap>(event: K, payload: DatasetEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;

    // An exception in one handler is isolated so that it does not drag in the others or the
    // rendering path
    for (const handler of [...set]) {
      try {
        (handler as (p: DatasetEventMap[K]) => void)(payload);
      } catch (error) {
        console.error(`Error in Dataset "${this.id}" listener for "${event}":`, error);
      }
    }
  }

  // === Hand-off with the analytic drape ===

  /**
   * The revision that triggers rebuilding the index of the drape
   *
   * It advances only when the contents, the style, the thinning or the visibility changed.
   */
  get drapeRevision(): number {
    return this.contentRevision;
  }

  /**
   * The features handed to the analytic drape (with the rule colors applied, in draw order)
   *
   * The drape draws polygons and lines, and the thinning removes only points, so the drawn rows
   * play no part here (a change of the zoom band does not rebuild the index of the drape). They
   * are not narrowed by the view either. Narrowing them would change the order of the elements
   * whenever the view moves and force the tile index to be rebuilt (the narrowing is done with
   * the bounding box of each tile; `view/terrain/drape/binning.ts`).
   */
  drapeFeatures(): Feature[] {
    if (!this.isVisible) return [];
    const source = this.source;
    // A table of points has nothing for it (and its rows are not built into features for
    // nothing)
    if (source instanceof TableSource && source.table.onlyPoints) return [];
    const features: Feature[] = [];
    for (let row = 0; row < source.length; row++) {
      const type = source.typeOf(row);
      if (type === null || type === 'Point' || type === 'MultiPoint') continue;
      features.push(source.featureAt(row));
    }
    return this.styler.prepareAll(features);
  }

  /**
   * Reports whether the polygons and lines are handed to the analytic drape (decided per frame by
   * the rendering side)
   *
   * When it changes, the chunks before are drawn until the new ones are built, so the picture
   * never disappears at the switch.
   */
  setDrapedFills(draped: boolean): void {
    this.drapedFills = draped;
  }

  /**
   * Zoom-dependent drawing factors (passed to the uniforms of the analytic drape)
   *
   * They are the same values the chunks are drawn with.
   */
  drapeFactors(zoom: number): { scale: number; opacity: number } {
    return sanitizeDrawFactors(this.zoomScale?.(zoom));
  }

  /**
   * Returns the features inside the viewport in draw order (with the rule colors and the base
   * style applied)
   */
  collectVisible(bounds: BoundingBox): Feature[] {
    return this.styler.prepareAll(this.featuresOf(this.source.index.search(bounds)));
  }

  collectDrawnRows(bounds: BoundingBox): Int32Array {
    const source = this.source;
    const thinning = this.thinning;
    // The index holds only the rows with a geometry. `skip` is a hidden feature (a table has no
    // hidden rows)
    return source.index.searchWhere(
      bounds,
      (row) => thinning.isDrawnRow(row) && source.thinningRole(row) !== 'skip',
    );
  }

  getRow(index: number): Feature | undefined {
    if (!this.hasRow(index)) return undefined;
    return this.styler.prepareIfStyled(this.source.featureAt(index));
  }

  getRowId(row: number): string | null {
    return this.hasRow(row) ? this.source.idOf(row) : null;
  }

  getRowType(row: number): Feature['type'] | null {
    return this.hasRow(row) ? this.source.typeOf(row) : null;
  }

  getRowBounds(row: number): BoundingBox | null {
    if (!this.hasRow(row) || !this.source.hasGeometry(row)) return null;
    const bounds = this.source.bounds;
    const at = row * 4;
    return { minX: bounds[at], minY: bounds[at + 1], maxX: bounds[at + 2], maxY: bounds[at + 3] };
  }

  getRowPoint(row: number): Coordinate | null {
    if (this.getRowType(row) !== 'Point') return null;
    const point = this.source.pointOf(row);
    return [point[0], point[1]];
  }

  /** Whether the most recent frame left a chunk unbuilt, or the contents were replaced since */
  get hasPendingBuild(): boolean {
    return this.drawing.hasPendingBuild;
  }

  /**
   * Whether work remains that will change what this dataset draws without the host doing
   * anything: a chunk the most recent frame left unbuilt (only when it drew this dataset), or
   * a call of the provider waiting for its debounce or its response. A hidden dataset draws
   * nothing, so it has none
   */
  get hasPendingWork(): boolean {
    if (!this.isVisible) return false;
    if (this.loader?.busy === true) return true;
    return this.drawnInFrame && this.drawing.hasPendingBuild;
  }

  /**
   * The start of a frame (called by the manager before anything is drawn)
   *
   * The frame decides the zoom band of the thinning, once, from the zoom it draws with, before
   * any layer draws: every layer of the frame that reads the drawn rows then reads the rows this
   * frame draws. A hidden dataset only records the zoom (its rows follow once it is drawn).
   *
   * @param budget The budget of the builds of the frame, shared by the datasets
   */
  beginFrame(frame: DatasetFrame, budget: ChunkBuildBudget): void {
    this.frameZoom = frame.zoom;
    this.drawnInFrame = false;
    if (this.isVisible && !this.removed) this.syncThinning('frame');
    this.drawing.beginFrame(frame, budget);
  }

  /**
   * Draws the rows in view on one copy of the world, in their order
   *
   * They are drawn from the chunks on the GPU, built when they are first in view
   * (`DatasetRowsDrawing.draw`). In an environment where the retained-mode renderers are not
   * available, the features are narrowed one at a time with the spatial index and fed to the
   * batches.
   *
   * Nothing happens while it is hidden. The chunks are kept, so showing it again takes effect
   * without a build in between.
   *
   * The zoom-dependent factors are those of the zoom of the frame, for everything drawn in it. At a
   * zoom where the opacity becomes 0, the drawing itself is skipped.
   */
  draw(pass: DatasetPass, bounds: BoundingBox): void {
    const zoom = this.frameZoom;
    // One added since the frame began is drawn from the next frame
    if (!this.isVisible || zoom === null) return;

    // The rows follow a change made since the start of the frame (it normally finds nothing to do)
    this.syncThinning('frame');

    const factors = sanitizeDrawFactors(this.zoomScale?.(zoom));
    // Completely transparent means there is nothing to draw (the immediate path is skipped too)
    if (factors.opacity <= 0) return;
    this.drawnInFrame = true;

    const { target, projectionData } = pass;
    const renderers = target.getRetainedRenderers?.();
    if (renderers) this.drawing.draw({ ...pass, bounds }, factors);
    else this.drawImmediate(pass, zoom, bounds, factors);

    drawSelectionHighlight({
      target,
      projectionData,
      zoom,
      factors,
      bounds,
      selected: this.selected,
      styles: renderers?.styles,
      // The terrain state of the draw instance this dataset is drawn into
      terrain: target.getTerrain?.() ?? this.flatTerrain,
      datasetId: this.id,
      drapedFills: this.drapedFills,
      prepare: (feature) => this.styler.prepareIfStyled(feature),
      isExternalPoint: this.isExternallyRenderedPoint,
      pictures: this.drawing.pictured
        ? {
            rows: this.selectedRows,
            has: (row) => this.drawing.redrawsRow(row),
            redraw: (row) => this.drawing.redrawRow(row),
          }
        : undefined,
    });
  }

  /**
   * Returns the frontmost hit (`hitTestDisplayFeatures`)
   *
   * While it is hidden it always misses (what is not visible cannot be grabbed).
   */
  hitTest(coordinate: Coordinate, toleranceLngLat: number, test: DisplayHitTestFn): Feature | null {
    return this.hitTestRow(coordinate, toleranceLngLat, test)?.feature ?? null;
  }

  /**
   * Returns the frontmost hit with its row (`hitTestDisplayFeatures`)
   *
   * The feature carries the rule colors and the base style. While it is hidden it always misses.
   */
  hitTestRow(
    coordinate: Coordinate,
    toleranceLngLat: number,
    test: DisplayHitTestFn,
  ): DisplayRowHit | null {
    if (!this.isVisible) return null;

    // The hit radius of a point changes with the zoom, so it is computed from the current zoom on
    // every test
    const zoom = this.deps.getZoom();
    const source = this.source;
    const hit = hitTestDisplayFeatures({
      coordinate,
      toleranceLngLat,
      test,
      zoom,
      scale: sanitizeDrawFactors(this.zoomScale?.(zoom)).scale,
      baseStyle: this.styler.base,
      pointDefaults: this.pointDefaults(),
      maxStylePointRadius: source.maxStylePointRadius,
      search: (bounds) => source.index.search(bounds),
      featureAt: (row) => source.featureAt(row),
      isDrawn: (row) => this.thinning.isDrawnRow(row),
    });
    return hit ? { feature: this.styler.prepareIfStyled(hit.feature), row: hit.row } : null;
  }

  /**
   * Schedules the call of the provider according to the changes of the displayed range
   *
   * The range is handled through a key rounded to a zoom stage plus tile coordinates. Nothing
   * happens when it equals the key already applied; when it is in the cache it is applied at
   * once; otherwise the call is debounced. While a fetch is in flight, the previous result keeps
   * being shown.
   */
  scheduleProviderUpdate(bounds: BoundingBox, zoom: number): void {
    if (!this.loader || this.removed) return;
    this.loader.schedule(bounds, zoom);
  }

  /**
   * Releases the resources (timers, index, subscriptions)
   *
   * After it is disposed, a response in flight is not applied either (the path called directly
   * from the destroy of the manager is treated the same way).
   */
  dispose(): void {
    this.cancelPrefetch?.();
    this.cancelPrefetch = null;
    this.removed = true;
    this.loader?.dispose();
    this.drawing.dispose();
    this.source = new FeatureArraySource([]);
    this.selected = [];
    this.selectedRows = [];
    this.thinning.clear();
    this.styler.clear();
    this.listeners.clear();
  }

  /**
   * Releases only what is on the GPU
   *
   * It is called when the rendering layer is disposed (onRemove). The dataset itself stays
   * alive and the chunks are built again on the next draw once the layer is recreated.
   */
  disposeRetained(): void {
    this.contentRevision++;
    this.drawing.releaseRetained();
  }

  // === Internals ===

  /**
   * Default style of a point (the default of core when not injected)
   */
  private pointDefaults(): PointStyle {
    return this.deps.pointStyle ?? DEFAULT_FEATURE_STYLE_CONFIG.point.point;
  }

  /**
   * Draws in immediate mode (the path for an environment without the retained-mode renderers)
   *
   * The frame of the batch is started without passing a layer. The rules have already been
   * evaluated here, so the rule evaluation of the rendering side (FeatureDrawer) is not used. The
   * factors of the frame are passed, the same as to the retained batches.
   */
  private drawImmediate(
    { target, projectionData }: DatasetPass,
    zoom: number,
    bounds: BoundingBox,
    factors: RetainedDrawFactors,
  ): void {
    const rows = this.source.index.search(bounds).filter((row) => this.thinning.isDrawnRow(row));
    let visible = this.styler.prepareAll(this.featuresOf(rows));
    // A point drawn by an external renderer is not drawn by core (without a predicate it passes
    // straight through)
    if (this.externalPointRender) {
      visible = visible.filter((feature) => !this.isExternallyRenderedPoint(feature));
    }
    if (visible.length === 0) return;

    target.beginFrame(projectionData, zoom, undefined, factors);
    for (const feature of visible) {
      target.processFeature(feature, false);
    }
    target.endFrame();
  }

  /**
   * Applies new contents (the ranges, the index and the caches come with them): `setRows`,
   * `setTable` and the result of a provider
   */
  private applySource(source: DisplaySource): void {
    this.source = source;
    this.styler.clear();

    // An id that disappeared in the replacement is dropped from the selection (an id that
    // remained points at the row of the new contents)
    if (this.selected.length > 0) {
      const selectedIds = new Set(this.selected.map((feature) => feature.id));
      this.selectedRows = source.rowsOfIds(selectedIds);
      this.selected = this.selectedRows.map((row) => source.featureAt(row));
    }

    this.contentsGeneration++;
    this.contentRevision++;
    this.drawing.replace(source, source.ranges);

    // The winners are picked again together with the replacement (it is done before emit so that
    // a host receiving change does not read the old set). The rows themselves are new
    this.syncDrawnRows();
    this.drawnRowsRevision++;
    this.schedulePrefetch();

    this.emit('change', { reason: 'features' });
  }

  /** Whether a number is a row of the current contents */
  private hasRow(row: number): boolean {
    return Number.isInteger(row) && row >= 0 && row < this.source.length;
  }

  /** The features of rows (without the rule colors) */
  private featuresOf(rows: readonly number[]): Feature[] {
    const features: Feature[] = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) features[i] = this.source.featureAt(rows[i]);
    return features;
  }

  /**
   * The appearance changed: pick the winners again, build every chunk again and tell the listeners
   *
   * @param keepDrawing Whether the chunks before are drawn until the new ones are built
   */
  private restyle(keepDrawing: boolean): void {
    this.styleRevision++;
    // The chunks are rebuilt anyway; the change of the drawn rows is part of this change
    if (this.syncDrawnRows()) this.drawnRowsRevision++;
    this.schedulePrefetch();
    this.contentRevision++;
    this.drawing.restyle(keepDrawing);
    this.emit('change', { reason: 'style' });
    this.deps.requestRepaint();
  }

  /**
   * The zoom the band of the thinning is decided from: the zoom of the most recent frame (the
   * zoom the frame draws with; the zoom of the map before the first frame), lowered by the drop
   * of the pitch correction
   *
   * One zoom decides the band. The zoom of the map itself is not read again: the elevation
   * settlement of the terrain changes it without changing the picture, and the band would flip
   * while nothing moved.
   */
  private thinningZoom(): number {
    return (this.frameZoom ?? this.deps.getZoom()) - this.deps.getPitchZoomDrop();
  }

  /**
   * Brings the drawn rows up to the band of the zoom (`CollisionThinningState.sync`)
   *
   * @param cause `frame` for a frame about to draw, `change` for a change made by the host
   */
  private syncThinning(cause: 'frame' | 'change'): void {
    if (this.syncDrawnRows()) this.drawnRowsChanged(cause);
  }

  /**
   * `CollisionThinningState.sync` with the zoom of `thinningZoom` (nothing is measured while the
   * thinning is off)
   *
   * @returns Whether the drawn rows changed
   */
  private syncDrawnRows(): boolean {
    if (!this.thinning.enabled && !this.thinning.active) return false;
    return this.thinning.sync(this.thinningZoom());
  }

  /**
   * The drawn rows changed through the thinning (the only place that handles it)
   *
   * No chunk is built again: the rows left out are marked on the GPU before the frame draws
   * (`DatasetRowsDrawing.beginFrame`). The drawn rows, the hit testing and the queries switch
   * together, and the `change` event (`thinning`) is sent:
   *
   * - `frame`: the frame that picked them draws them; the event is sent after that frame, so a
   *   listener never runs in the middle of drawing and reads the rows that are on screen
   * - `change`: a change made by the host (the settings, the zoom factors); the event is sent at
   *   once, like the other events of a change, and the next frame draws them
   */
  private drawnRowsChanged(cause: 'frame' | 'change'): void {
    this.drawnRowsRevision++;
    this.schedulePrefetch();
    if (cause === 'change') {
      this.emit('change', { reason: 'thinning' });
      this.deps.requestRepaint();
      return;
    }
    if (this.thinningNoticePending) return;
    this.thinningNoticePending = true;
    queueMicrotask(() => {
      this.thinningNoticePending = false;
      if (!this.removed) this.emit('change', { reason: 'thinning' });
    });
  }

  /**
   * Picks the winners of the bands near the current one while the page is idle, in slices that
   * end with the idle period (`CollisionThinningState.prefetch`)
   */
  private schedulePrefetch(): void {
    if (this.cancelPrefetch || this.removed || !this.thinning.enabled) return;
    this.cancelPrefetch = whenIdle((deadline) => {
      this.cancelPrefetch = null;
      if (this.removed) return;
      if (this.thinning.prefetch(deadline, idleNow)) this.schedulePrefetch();
    });
  }
}

/**
 * The time given to one idle task where `requestIdleCallback` is missing (ms): a slice that
 * does not blow a frame
 */
const IDLE_FALLBACK_BUDGET_MS = 8;
/** How long to wait for an idle period where `requestIdleCallback` is missing (ms) */
const IDLE_FALLBACK_MS = 100;

/** The clock the idle deadlines are measured with */
function idleNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Runs `task` when the page is idle, with the time at which the idle period ends (a timer and a
 * fixed budget where `requestIdleCallback` is missing)
 *
 * @returns Cancels it
 */
function whenIdle(task: (deadline: number) => void): () => void {
  if (typeof globalThis.requestIdleCallback === 'function') {
    const handle = globalThis.requestIdleCallback((idle) => task(idleNow() + idle.timeRemaining()));
    return () => globalThis.cancelIdleCallback(handle);
  }
  const handle = setTimeout(() => task(idleNow() + IDLE_FALLBACK_BUDGET_MS), IDLE_FALLBACK_MS);
  return () => clearTimeout(handle);
}
