// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing stages of a frame
 *
 * Every slot draws its segment (`renderSegment`: the analytic drape of the segment and the
 * per-layer rendering once per copy of the world, the drape before the layers or, where it is cut,
 * in sections among them), and the last slot draws the foreground pass
 * (`renderForeground`: the selection UI, the tentative geometry being drawn and the overlays).
 * The state of the frame is built beforehand by frame-state.ts, and the GL state of the slot is
 * set and restored through gl-state.ts.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import type { FeatureTypeHandler } from '../../extension/index.js';
import type { FeatureTypeRenderer } from '../../extension/renderers.js';
import { type AnchorProjector, createCoordinateTransform } from '../../shared/math/index.js';
import type { DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { DocumentAccess } from '../../store/document-access.js';
import type { BoundingBox, Feature } from '../../store/types.js';
import type { FeatureCompanionRegistry } from '../feature-companion.js';
import { type HighlightSets, highlightBoxStyle, highlightFrameStyle } from '../highlight-sets.js';
import type { SidesBox } from '../motion-extents/aggregate-box.js';
import type { FrameExtentSource } from '../motion-extents/extent-frames.js';
import { startMotionProgram } from '../motion-extents/motion-programs.js';
import type { DrawnShapes } from '../sketch/drawn-shapes.js';
import type { FrameBoxes } from '../sketch/frame-boxes.js';
import type { TerrainContext } from '../terrain/context.js';
import { hasElementIn } from '../terrain/drape/binning.js';
import type { DrapeMark } from '../terrain/drape/cuts.js';
import {
  setDrapePaintedDatasets,
  setQuadDrapeFrame,
  setTerrainRenderState,
  setTerrainShadeLight,
  setTerrainSurfacesFlattened,
} from '../terrain/state.js';
import {
  type BulkFrameRows,
  type BulkFramesView,
  boxedByFeature,
  segmentLengthOf,
} from '../ui/bulk-frames.js';
import type { ManySelection } from '../ui/bulk-selection.js';
import type { SelectionDocument } from '../ui/helper.js';
import { selectionDragOf } from '../ui/selection-drag.js';
import type { SelectionScope } from '../ui/selection-scope.js';
import {
  type BoundingBoxCoords,
  computeBoundingBox,
  hasZeroArea,
} from '../ui/selection-ui/index.js';
import {
  renderFollowedVertices,
  renderGlobalAuxiliaryHandles,
  renderManySelectionUI,
  renderSelectionUI,
} from '../ui/selection-ui-drawer.js';
import type { SetBoxes } from '../ui/set-boxes.js';
import type { SetColors } from '../ui/set-colors.js';
import { featureInRanges } from '../viewport.js';
import type { DrapePlanner } from './drape-planner.js';
import {
  createDrapeSections,
  type DrapePainter,
  type DrapeSlot,
  type DrapeSlotSections,
  drapeSlotOf,
  skipTo,
} from './drape-sections.js';
import {
  type AggregateFeatures,
  type FrameAggregates,
  fewMoving,
  manyMoving,
  setsMoving,
} from './frame-aggregates.js';
import { type CopyPass, type FrameState, readsDrawnShape } from './frame-state.js';
import {
  applyDrapeGlState,
  applySegmentDepthState,
  applySegmentGlState,
  enterSymbolGlState,
  restoreSegmentGlState,
  resumeDrapeGlState,
} from './gl-state.js';
import { fewFrames, manySelectionNow, type ReadAggregates, setBoxNow } from './read-aggregates.js';
import { renderLayers } from './render.js';
import type { Renderers } from './renderers.js';
import type { DrawnRowGroup } from './table-group-cache.js';
import { drawnRowBox } from './table-partition.js';
import type { TableLayerRenderer } from './table-retained.js';

/**
 * The datasets as the per-layer rendering takes them (the type is owned by
 * render.ts, so this file does not read a type from dataset/)
 */
type RenderedDatasets = Parameters<typeof renderLayers>[10];

/** What the drawing of a frame reads (the engine of the layer, while its GPU side exists) */
export interface FrameRenderDeps {
  gl: WebGL2RenderingContext;
  renderers: Renderers;
  map: MapLibreMap;
  store: DocumentAccess;
  terrainContext: TerrainContext;
  drape: DrapePlanner;
  customRenderers: Map<string, FeatureTypeHandler['renderer']>;
  featureCompanions: FeatureCompanionRegistry;
  datasets?: RenderedDatasets;
  /** The drawing of the layers from their rows (null when the Store does not hand out its rows) */
  tableRetained?: TableLayerRenderer | null;
  selectionScope: SelectionScope;
  /** The anchor projection of this draw instance, which the selection UI projects through */
  anchorProjector: AnchorProjector;
  /**
   * The features as they are drawn (with the sketches), and whether another sketch gives a feature
   * a geometry (the selection draws no vertex handle of it then), and the boxes of the frames
   * of the features drawn one at a time (the boxes of their shapes as they are drawn)
   */
  drawn: Pick<DrawnShapes, 'over' | 'givesGeometry' | 'frameBoxes'>;
  /** The sets of features framed in a color (none when omitted) */
  highlights?: HighlightSets;
  /** The boxes of those sets (none when omitted) */
  setBoxes?: SetBoxes;
  /** The extents of the rows moved the frames of the rows read (none when omitted) */
  rowExtents?: FrameExtentSource | null;
  /** The aggregates of the rows moved as the GPU gathered them (the boxes of the CPU when omitted) */
  aggregates?: FrameAggregates | null;
  /** What the boxes of those aggregates are read from on the CPU (none when omitted) */
  readAggregates?: ReadAggregates | null;
}

/** Makes the renderers draw on one copy of the world */
function applyCopy(deps: FrameRenderDeps, copy: CopyPass): void {
  const r = deps.renderers;
  r.shaderInitializer.setProjectionData(copy.projectionData);
  r.shaderInitializer.applyOffsetUniforms(copy.offsetUniforms);
  if (deps.terrainContext.renderState !== copy.terrainState) {
    setTerrainRenderState(deps.terrainContext, copy.terrainState);
  }
}

/**
 * The range [from, to) of the drape that corresponds to the segment of a slot
 *
 * The positions of the pack being drawn (entryStarts) refer to the stacking order at the moment it
 * was collected. Right after the order changes, the old pack keeps being drawn until the index
 * of the new pack is built, so an entry of the current order may be missing from them. It has no
 * element in the pack, so the boundary is then where the next entry of the pack starts.
 */
export function drapeRangeOf(
  f: Pick<
    FrameState,
    'segments' | 'layerOrder' | 'drapeEntryStarts' | 'drapeAboveStoreStart' | 'drapeEnd'
  >,
  index: number,
): { from: DrapeMark; to: DrapeMark } {
  const segment = f.segments[index];
  const first = index === 0;
  const last = index === f.segments.length - 1;
  const order = f.layerOrder;
  const startOf = (position: number): DrapeMark => {
    for (let i = position; i < order.length; i++) {
      const start = f.drapeEntryStarts.get(order[i]);
      if (start) return start;
    }
    return f.drapeAboveStoreStart;
  };
  const from = first ? DRAPE_START : startOf(segment.from);
  const to = last ? f.drapeEnd : startOf(segment.to);
  return { from, to: to.at < from.at ? from : to };
}

/** The position before everything the drape paints */
const DRAPE_START: DrapeMark = Object.freeze({ elements: 0, at: 0 });

/** The sections of the drape a slot paints (null when it paints none) */
function drapeSectionsOf(deps: FrameRenderDeps, f: FrameState, index: number): DrapeSlot | null {
  if (!deps.drape.renderer || !f.drapeUsable) return null;
  const first = index === 0;
  const last = index === f.segments.length - 1;
  if (!f.drapeReady) {
    if (first) drawFallbackQuads(deps, f);
    return null;
  }
  const range = drapeRangeOf(f, index);
  // What the slot before was to paint is painted in this one when the order changed under it, but
  // not when that slot was not drawn
  if (f.lastIndex !== index - 1) {
    for (const cursor of f.drapeCursors) skipTo(cursor, range.from, f.pendingQuads);
  }
  return drapeSlotOf(f.drapeBreaks, f.drapeCuts, range, last);
}

/** Draws the images that were to be pasted between the sections of a drape that is not ready */
function drawFallbackQuads(deps: FrameRenderDeps, f: FrameState): void {
  f.restoreBlendState();
  for (const feature of f.drapeFallbackQuads) drawImage(deps, f, feature);
}

function drawImage({ renderers, store }: FrameRenderDeps, f: FrameState, feature: Feature): void {
  const layer = store.getLayer(feature.layerId) ?? undefined;
  renderers.featureDrawer.drawFeature(feature, f.defaultProjectionData, f.zoom, layer);
}

/**
 * What paints the sections of the drape while a copy of the world is drawn
 *
 * @param copy The copy the layers are drawn on, set again after each section
 * @param tilesOf The copy whose tiles are painted, by its number (null: every tile)
 */
function drapePainterOf(
  deps: FrameRenderDeps,
  f: FrameState,
  copy: CopyPass,
  tilesOf: number | null,
): DrapePainter {
  const { gl, drape } = deps;
  const { quadDrapeFrame } = f;
  const painted = (wrap: number) => tilesOf === null || copyOfWrap(f.copies, wrap) === tilesOf;
  const tiles = f.drapeTileDraws.filter(({ wrap }) => painted(wrap));
  return {
    hasSelection: drape.hasSelection,
    begin: () => {
      // The tiles carry their copy, and the images are drawn on the stored one
      if (copy !== f.baseCopy) applyCopy(deps, f.baseCopy);
      if (quadDrapeFrame && tilesOf !== null) {
        quadDrapeFrame.drawsTile = ({ wrap = 0 }) => painted(wrap);
        // An image that cannot be painted onto the ground is drawn whole, once
        quadDrapeFrame.groundOnly = tilesOf > 0;
      }
      applyDrapeGlState(gl);
    },
    elements: (paintFrom, paintTo, closes) => {
      // The highlight reads every element of a pixel, so it is asked for only when there is one
      const segment = { paintFrom, paintTo, emitSelection: closes && drape.hasSelection };
      const { sourceFactors } = drape;
      for (const { draw, projection, elements } of tiles) {
        // A tile with nothing of the section is not drawn: every pixel of it would look for it
        if (!segment.emitSelection && !hasElementIn(elements, paintFrom, paintTo)) continue;
        drape.renderer?.drawTile(
          draw,
          projection,
          f.drapeLight,
          f.zoom,
          sourceFactors,
          f.dpr,
          1,
          segment,
        );
      }
    },
    image: (feature) => {
      // (without the drape of the quads every image is drawn whole)
      if (tilesOf && !quadDrapeFrame) return;
      // The quad drape draws with normal compositing (not premultiplied), so the blending is
      // restored, and the depth test is left raised for the next section (keepDepthTest is true
      // until the foreground). Afterwards the assumptions of the drape are established again.
      f.restoreBlendState();
      drawImage(deps, f, feature);
      resumeDrapeGlState(gl);
    },
    end: () => {
      if (quadDrapeFrame) {
        quadDrapeFrame.drawsTile = undefined;
        quadDrapeFrame.groundOnly = undefined;
      }
      f.restoreBlendState();
      // Back to the depth state of the layer rendering. What the drape could not paint (the
      // geometry being drawn, the features of extensions) is drawn next, by the vertex displacement
      // path, and the terrain must hide it as it does in a frame without the drape. Symbols switch
      // the depth test off themselves.
      applySegmentDepthState(gl, deps.terrainContext, f);
      if (copy !== f.baseCopy) applyCopy(deps, copy);
    },
  };
}

/** The number of the copy a tile is painted with (the first one for a tile of none of them) */
function copyOfWrap(copies: readonly CopyPass[], wrap: number): number {
  return Math.max(
    0,
    copies.findIndex(({ lngShift }) => lngShift === wrap * 360),
  );
}

/**
 * One slot (the drape of its segment and the layer rendering)
 *
 * The drape is painted before the layers, once for every copy of the world. Where it is cut between
 * them, it is painted with the layers instead, on each copy in turn: the tiles of a copy lie on its
 * side of the antimeridian, so what is drawn on it is among them.
 */
export function renderSegment(deps: FrameRenderDeps, f: FrameState, index: number): void {
  const { gl, renderers: r, store } = deps;
  const segment = f.segments[index];
  const first = index === 0;
  const last = index === f.segments.length - 1;

  applySegmentGlState(gl, deps.terrainContext, f);
  applyCopy(deps, f.baseCopy);

  const slot = drapeSectionsOf(deps, f, index);
  const cut = slot !== null && slot.stops.size > 0;
  if (slot && !cut) {
    const painter = drapePainterOf(deps, f, f.baseCopy, null);
    const [cursor, ...others] = f.drapeCursors;
    createDrapeSections(slot, f.pendingQuads, cursor, painter).finish();
    for (const other of others) Object.assign(other, cursor);
  }

  // Per-layer rendering (only the segment of this slot), once per copy of the world in view
  if (f.useRows) deps.tableRetained?.setSurface(f.tableSurface);
  const { projectionData, offsetUniforms, terrainState } = f.baseCopy;
  const baseCamera = { projectionData, offsetUniforms, terrainState };
  f.copies.forEach((copy, i) => {
    applyCopy(deps, copy);
    const pass = f.range && { range: f.range, shift: copy.lngShift, baseCamera };
    let sections: DrapeSlotSections | null = null;
    if (slot && cut) {
      const painter = drapePainterOf(deps, f, copy, f.copies.length > 1 ? i : null);
      sections = createDrapeSections(slot, f.pendingQuads, f.drapeCursors[i], painter);
      sections.paintThrough({ index: 0 });
    }
    renderLayers(
      r,
      store,
      copy.features,
      f.selectedIdSet,
      copy.projectionData,
      f.zoom,
      deps.customRenderers,
      copy.customRendererContext,
      deps.featureCompanions,
      f.layerAwareRenderers,
      deps.datasets,
      undefined,
      f.restoreBlendState,
      { from: segment.from, to: segment.to, first, last },
      copy.view,
      f.useRows ? (deps.tableRetained ?? undefined) : undefined,
      sections ? { ...pass, sections } : pass,
      f.tableSurface,
    );
    sections?.finish();
  });
  applyCopy(deps, f.baseCopy);

  if (!last) restoreSegmentGlState(gl, f);
}

/** The foreground pass (drawn by the last slot) */
export function renderForeground(deps: FrameRenderDeps, f: FrameState): void {
  const { gl, renderers: r, store, map, terrainContext } = deps;

  // From the selection UI onwards it is always drawn without depth (the symbols and the UI are
  // not buried in the terrain)
  enterSymbolGlState(gl);
  // The depth is not restored even if a quad is drawn from here on
  if (f.quadDrapeFrame) f.quadDrapeFrame.keepDepthTest = false;

  // Selection UI
  // Where a drag of the selection does not start (`selectionDragOf`: every feature selected
  // locked, an interaction lock or read-only), only the selection box is drawn and no handles
  // appear (the same look as locked). The box is shown even in read-only or under
  // an interaction lock (so that a viewer also gets the on-map feedback of "what is selected", in
  // the same grammar as the read-only mode of someone with edit permission).
  // A selection of many features is drawn from its rows: the frames of its rows on the GPU, and
  // the frame of all of them with its handles from what is read of the rows selected
  const many = f.manySelected ? manySelectionOf(deps, f, f.manySelected) : null;
  // A reading of many features held (the boxes of its rows kept under a write) goes once fewer are
  if (!f.manySelected) r.bulkFramesRenderer.selection.release();
  // The frames of the sets framed in a color: of their rows on the GPU, of the features drawn one
  // at a time from those features, up to the number the sets hold over every set
  const sets = setFramesOf(deps, f, many);
  // The boxes of the sets, read once a frame and drawn on each copy over the frames
  const boxes = deps.setBoxes?.drawn() ?? [];
  // While a sketch moves rows of them, the boxes are drawn from the target of the aggregates, as the
  // GPU moves the rows, and so are the frames of the rows of a few features
  const reads = aggregateFeaturesOf(deps);
  const segment = deps.aggregates?.gather.held
    ? segmentLengthOf({
        terrain: terrainContext,
        projectionData: f.defaultProjectionData,
        zoom: f.zoom,
      })
    : 0;
  const few = many
    ? null
    : fewMoving(
        deps.aggregates,
        f.selectedFeatures,
        f.frameBoxes,
        reads,
        segment,
        !terrainContext.anchorFrame.terrain,
      );
  const whole =
    many &&
    manyMoving(
      deps.aggregates,
      many.framed,
      many.frames,
      many.selection.held?.all ?? [],
      reads,
      segment,
    );
  const setsMoved = setsMoving(deps.aggregates, boxes, reads, segment);
  // The boxes as the CPU reads them: those drawn where the GPU draws none, and what tells the copy of
  // the world nearest the rows moved, which their extents are written about (the box of the
  // selection, else those of the sets)
  const readFrom = deps.readAggregates ?? null;
  const manyNow = many && readFrom ? manySelectionNow(readFrom, many.selection) : many?.selection;
  const frames =
    few && readFrom ? fewFrames(readFrom, f.selectedFeatures, f.frameBoxes, few) : f.frameBoxes;
  const setsNow = boxes.map((each) => ({ set: each.set, ...setBoxNow(readFrom, each) }));
  deps.rowExtents?.noteMovedSpan(
    movedSpanOf(manyNow ? manyNow.bbox : frames.wholeOf(f.selectedFeatures), setsNow),
  );
  const boxStyle = boxes.length > 0 ? highlightBoxStyle(r.selectionUIRenderer.config) : null;
  let oneAtATime = sets?.oneAtATime.length ?? 0;
  const selectionLocked = !selectionDragOf(
    store,
    many ? { many: many.selection } : { features: f.selectedFeatures },
  ).starts;
  const selectionUIDeps = {
    selectionUIRenderer: r.selectionUIRenderer,
    selectionHandlesRenderer: r.selectionHandlesRenderer,
    pointInstanceRenderer: r.pointInstanceRenderer,
    map,
    scope: deps.selectionScope,
    anchorProjector: deps.anchorProjector,
    givesGeometry: (id: string) => deps.drawn.givesGeometry(id),
  };
  const tentative = store.getTentative();
  const boxSelection = store.getBoxSelection();
  /** The box of a row compared with the range of a copy */
  const scratch = new Float64Array(4);
  const globalHandlesShown =
    store.getMode() === 'select' && !store.isReadOnly() && !store.isInteractionLocked();

  // Once per copy of the world in view (the selection UI of a feature on the other side of the
  // antimeridian is drawn on the copy the feature is drawn on)
  for (const copy of f.copies) {
    applyCopy(deps, copy);
    const view: BulkFramesView = {
      shaderData: f.shaderData,
      projectionData: copy.projectionData,
      offsetUniforms: copy.offsetUniforms,
      zoom: f.zoom,
      config: r.selectionUIRenderer.config,
      terrain: terrainContext,
      // The frames of the points the terrain hides fade with them on a frame the drape paints
      ghosts: f.drapeUsable,
      extents: deps.rowExtents,
    };
    // Drawn before the selection, which is drawn over them
    if (sets) {
      if (sets.gpu) {
        const { rows, groups, lit } = sets.gpu;
        r.bulkFramesRenderer.drawSets(view, rows, groups, lit, sets.colors, sets.style);
        f.restoreBlendState();
      }
      // From the rows: on each of two copies, the features in its range; else the features of
      // the copy, as many as are left to draw
      const ranges = f.copies.length > 1 && copy.view ? [copy.view.bounds] : undefined;
      let entries = sets.oneAtATime;
      if (sets.gpu && ranges) {
        const { reader } = sets.gpu.rows;
        entries = entries.filter((e) => featureInRanges(reader, e.feature.id, ranges, scratch));
      } else if (!sets.gpu && copy !== f.copies[0]) {
        entries = framedOneAtATime(deps.highlights, copy.features, [], oneAtATime);
        oneAtATime += entries.length;
      }
      const renderer = r.selectionUIRenderer;
      renderer.setTransform(createCoordinateTransform(map, deps.anchorProjector));
      renderer.setProjectionData(copy.projectionData);
      renderer.drawSetFrames(entries, sets.style, f.zoom, sets.frames);
    }
    if (boxStyle) {
      const renderer = r.selectionUIRenderer;
      renderer.setTransform(createCoordinateTransform(map, deps.anchorProjector));
      renderer.setProjectionData(copy.projectionData);
      for (const { set, box, corners } of setsNow) {
        renderer.drawSetBox(box, set.rgb, boxStyle, f.zoom, corners, setsMoved.get(set));
      }
    }
    if (many) {
      r.bulkFramesRenderer.drawGroups(view, many.rows, many.groups, many.selection.groups);
      f.restoreBlendState();
      // On one copy of the world, the frame of every feature selected; on each of two, the frame
      // of the features selected in its range, with the features framed from their features
      // drawn on it, as for a few selected. While a sketch moves rows of them, the frame of every
      // feature selected on each
      const ranges = f.copies.length > 1 && copy.view ? [copy.view.bounds] : undefined;
      const { reader } = many.rows;
      const framed = ranges
        ? many.framed.filter((feature) => featureInRanges(reader, feature.id, ranges, scratch))
        : many.framed;
      renderManySelectionUI(
        framed,
        ranges && !whole ? selectedInView(deps, many, ranges[0]) : (manyNow ?? many.selection),
        f.zoom,
        copy.projectionData,
        selectionUIDeps,
        store.getDragState(),
        selectionLocked,
        many.frames,
        whole,
      );
    } else {
      if (few?.instances) {
        const { made, groups } = few.instances;
        r.bulkFramesRenderer.drawListed(view, groups.rows, groups.groups, made, few.points);
        f.restoreBlendState();
      }
      renderSelectionUI(
        // While a sketch moves rows of them, the frame of all of them is drawn on each copy
        few ? f.selectedFeatures : copy.selectedFeatures,
        f.zoom,
        copy.projectionData,
        selectionUIDeps,
        store.getDragState(),
        store.getVertexSelection(),
        selectionLocked,
        frames,
        few,
      );
    }
    // The handles of the extensions that belong to no feature, while they can be grabbed
    if (globalHandlesShown) {
      renderGlobalAuxiliaryHandles(
        f.zoom,
        copy.projectionData,
        selectionUIDeps,
        store.getDragState(),
      );
    }

    // The vertices that follow along when a shared vertex is moved (raised only during a
    // drag), on the features as they are drawn (the drag places those vertices). The features
    // that follow are not selected, so they are drawn separately from the selection UI.
    renderFollowedVertices(
      store.getFollowedVertices?.() ?? null,
      {
        getFeature: (id) => deps.drawn.over(store.getFeature(id)),
        isHidden: (id) => store.isHidden(id),
      },
      f.zoom,
      copy.projectionData,
      selectionUIDeps,
    );

    // Draw the vertices of the tentative in the foreground
    if (tentative) {
      r.tentativeRenderer.drawVertices(tentative, f.zoom);
    }

    // Draw the vertices of the layer-aware renderers in the foreground
    for (const renderer of f.layerAwareRenderers) {
      if (renderer.drawVertices) {
        renderer.drawVertices(copy.projectionData, f.zoom, copy.customRendererContext);
        f.restoreBlendState();
      }
    }

    // Box selection UI (on the stored copy: its corners come from unproject around the
    // camera)
    //
    // This is a rubber band on the screen, so pinning it to the ground would stop it from
    // being a rectangle. Its renderers are built without the terrain (box-selection.ts), so it
    // is drawn flat.
    if (boxSelection && copy.lngShift === 0) {
      r.boxSelectionRenderer.draw(boxSelection, f.defaultProjectionData, f.zoom);
    }

    // Drawing of the overlays that are not layer-aware
    for (const renderer of f.otherRenderers) {
      if (renderer.order === 'overlay' || renderer.order === 'foreground') {
        renderer.draw(copy.projectionData, f.zoom, copy.customRendererContext);
        f.restoreBlendState();
      }
    }
  }
  applyCopy(deps, f.baseCopy);
  // The frames of the rows of the groups not drawn go; everything goes with no selection of many
  // and no set drawn on the GPU
  if (many || sets?.gpu) r.bulkFramesRenderer.endFrame();
  else r.bulkFramesRenderer.releaseAll();

  // What a drag of the selection draws with is built before it starts, and not during a drag nor
  // while a sketch moves rows selected or framed in a color: a program the motion needs is built
  // as it is first drawn with, and the others wait
  if (
    !selectionLocked &&
    deps.rowExtents &&
    !store.getDragState() &&
    !deps.aggregates?.gather.held &&
    startMotionProgram(gl, deps.rowExtents, r, f.shaderData)
  ) {
    map?.triggerRepaint();
  }

  restoreSegmentGlState(gl, f);

  // The report of the datasets being painted also lasts only for this frame
  setDrapePaintedDatasets(terrainContext, null);

  // The contract to draw flat lasts only for this frame (it is always restored so that it is
  // not read from outside the rendering)
  setTerrainSurfacesFlattened(terrainContext, false);

  // The light lasts only for this frame as well
  setTerrainShadeLight(terrainContext, null);

  // The entry point of the quads lasts only for this frame (it is always removed so that it is
  // not read from outside the rendering)
  if (f.quadDrapeFrame) setQuadDrapeFrame(terrainContext, null);
}

/**
 * How the features of an aggregate framed one at a time are read: in a frame, and when the box of an
 * aggregate is read back outside one
 *
 * @internal
 */
export function aggregateFeaturesOf(
  deps: Pick<FrameRenderDeps, 'store' | 'drawn' | 'selectionScope'>,
): AggregateFeatures {
  const { store, drawn, selectionScope } = deps;
  const { extensions } = selectionScope;
  return {
    featureOf: (id) => drawn.over(store.getFeature(id)),
    frameBoxes: (features) => drawn.frameBoxes(features, extensions),
    framesFromFeature: (type) => readsDrawnShape(type, extensions),
  };
}

/**
 * The west and the east of the newest box around the rows moved a frame holds: the box of the
 * selection as it is read back (the one from before the sketch until values come), or else the boxes
 * of the sets framed in a color (null for none)
 */
function movedSpanOf(
  selection: BoundingBoxCoords | null,
  boxes: readonly { readonly box: SidesBox }[],
): [number, number] | null {
  if (selection) {
    const { topLeft, topRight, bottomRight, bottomLeft } = selection;
    const longitudes = [topLeft[0], topRight[0], bottomRight[0], bottomLeft[0]];
    return [Math.min(...longitudes), Math.max(...longitudes)];
  }
  let west = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  for (const { box } of boxes) {
    west = Math.min(west, box[0]);
    east = Math.max(east, box[2]);
  }
  return west <= east ? [west, east] : null;
}

/** The reading of a selection of many features, and what its rows are drawn with */
interface ManySelectionRead {
  readonly selection: ManySelection;
  /** How the frames of the rows are read */
  readonly rows: BulkFrameRows;
  /** The row groups drawn in the last frame */
  readonly groups: readonly DrawnRowGroup[];
}

/** What the selection UI of a selection of many features is drawn with in a frame */
interface ManySelectionFrame extends ManySelectionRead {
  /** The features selected framed from their features, drawn in the frame */
  readonly framed: readonly Feature[];
  /** The boxes their frames are drawn from (moved while a `transform` sketch moves them) */
  readonly frames: FrameBoxes;
}

/**
 * Reads a selection of many features from the rows it is read from (`manySelectedRows`), in a
 * frame or outside one: the rows selected (read again only when something they come from changed)
 * and the row groups drawn (null without the drawing of the rows)
 *
 * The selection UI is drawn from this reading, and the select mode answers the pointer from it.
 *
 * @internal
 */
export function readManySelection(
  deps: Pick<
    FrameRenderDeps,
    | 'renderers'
    | 'store'
    | 'tableRetained'
    | 'customRenderers'
    | 'featureCompanions'
    | 'selectionScope'
    | 'drawn'
  >,
  reader: DrawnRows,
): ManySelectionRead | null {
  const drawnGroups = readDrawnGroups(deps, reader);
  if (!drawnGroups) return null;
  const { rows, groups, classification, framing } = drawnGroups;
  const { store, selectionScope } = deps;
  const extensions = selectionScope.extensions;
  // The selection of a group or a layer is read with the reads by position of the layer
  const selection = deps.renderers.bulkFramesRenderer.selection.read(store as SelectionDocument, {
    reader,
    featureOf: (id) => deps.drawn.over(store.getFeature(id)),
    documentFeatureOf: (id) => store.getFeature(id),
    boxedByFeature: (type) => boxedByFeature(extensions, type),
    classification,
    framing,
    extensions,
  });
  return { selection, rows, groups };
}

/**
 * The row groups drawn in a frame, and how the frames of their rows are read: whether a row is
 * framed from its feature (`framing` names what tells it), and the generations of what is kept of
 * the layers drawn with it (`classification`)
 *
 * @internal
 */
export interface DrawnGroups {
  readonly rows: BulkFrameRows;
  readonly groups: readonly DrawnRowGroup[];
  readonly classification: string;
  readonly framing: string;
}

/**
 * Reads the row groups drawn in the last frame and how the frames of their rows are read (null
 * without the drawing of the rows): what the frames of the selection and of the sets framed in a
 * color are drawn from, and what the extents of the rows moved are gathered for
 *
 * @param before - The frames ago the groups were drawn (1 from the start of a frame, before its
 *   layers are drawn)
 * @internal
 */
export function readDrawnGroups(
  deps: Pick<
    FrameRenderDeps,
    'tableRetained' | 'customRenderers' | 'featureCompanions' | 'selectionScope'
  >,
  reader: DrawnRows,
  before = 0,
): DrawnGroups | null {
  const table = deps.tableRetained;
  if (!table) return null;
  const { customRenderers, featureCompanions, selectionScope } = deps;
  const extensions = selectionScope.extensions;
  const groups: DrawnRowGroup[] = [];
  const generations = new Map<string, number>();
  table.forEachDrawnGroup((entry) => {
    groups.push(entry);
    generations.set(entry.layerId, entry.generation);
  }, before);
  const framing = `companions,${featureCompanions.generation()},types,${customRenderers.size}`;
  const classification = [...generations.entries(), framing].join(',');
  const rows: BulkFrameRows = {
    reader,
    revision: `${reader.revision}|${classification}`,
    classification,
    framedByFeature: (type) => {
      const renderer = customRenderers.get(type) as
        | Pick<FeatureTypeRenderer, 'appliesTo'>
        | undefined;
      return renderer !== undefined && !renderer.appliesTo;
    },
    pointExtent: (type, style, at, layerId, picturedBy) => {
      // The extent of the marker is read from the type, the style, the layer and what its picture
      // is picked from, as the frame of a point reads it from its feature. The rows framed here
      // are drawn in a chunk: one without a picture has the marker of the built-in type, as a
      // definition that overrides the type left it to that, and is not asked
      const feature = {
        id: '',
        type,
        geometry: { type: 'Point', coordinates: at },
        layerId,
        groupId: undefined,
        properties: picturedBy ?? {},
        style: style ?? {},
        visible: true,
        locked: false,
      } as Feature;
      const extent = picturedBy
        ? extensions.resolvePointFrameExtent(feature)
        : extensions.resolveBuiltInPointFrameExtent(feature);
      return [extent.halfWidth, extent.halfHeight];
    },
  };
  return { rows, groups, classification, framing };
}

/** A feature framed one at a time in the color of its set */
interface SetFrame {
  readonly feature: Feature;
  readonly color: readonly number[];
}

/** What the frames of the sets framed in a color are drawn with in a frame */
interface SetFramesFrame {
  /** The rows framed on the GPU: the row groups drawn, and those with a row in a set */
  readonly gpu: {
    readonly rows: BulkFrameRows;
    readonly groups: readonly DrawnRowGroup[];
    readonly lit: ReadonlySet<RowGroup>;
  } | null;
  /** The features framed one at a time (on the first copy without the drawing of the rows) */
  readonly oneAtATime: readonly SetFrame[];
  /** The boxes their frames are drawn from (moved while a `transform` sketch moves them) */
  readonly frames: FrameBoxes;
  readonly colors: SetColors;
  readonly style: { readonly width: number; readonly margin: number };
}

/**
 * Reads what the frames of the sets framed in a color are drawn with in a frame (null for no set):
 * the row groups with a row in a set, drawn on the GPU, and the features drawn one at a time in
 * the frame that are in a set (in the order they are drawn, up to the number the sets hold over
 * every set); without the drawing of the rows, the features drawn in the frame that are in a set
 */
function setFramesOf(
  deps: FrameRenderDeps,
  f: FrameState,
  many: ManySelectionFrame | null,
): SetFramesFrame | null {
  const sets = deps.highlights;
  if (!sets || sets.size === 0) return null;
  const quads = [...f.pendingQuads.map((quad) => quad.feature), ...f.drapeFallbackQuads];
  const colors = { colors: sets.colors(), version: sets.version };
  const style = highlightFrameStyle(deps.renderers.selectionUIRenderer.config);
  const table = deps.tableRetained;
  const drawnGroups = f.highlighted ? (many ?? readDrawnGroups(deps, f.highlighted)) : null;
  if (!table || !drawnGroups) {
    const oneAtATime = framedOneAtATime(sets, f.copies[0]?.features ?? [], quads, 0);
    return { gpu: null, oneAtATime, colors, style, frames: framesOf(deps, oneAtATime) };
  }
  const lit = new Set<RowGroup>();
  for (const entry of drawnGroups.groups) if (entry.highlighted) lit.add(entry.group);
  const most = sets.framesOneAtATime;
  const oneAtATime: SetFrame[] = [];
  table.forEachDrawnAtOnce((feature, _group, _row, _selected, number) => {
    const set = number > 0 && oneAtATime.length < most ? sets.byNumber(number) : undefined;
    if (set) oneAtATime.push({ feature, color: set.rgb });
  });
  oneAtATime.push(...framedOneAtATime(sets, [], quads, oneAtATime.length));
  return {
    gpu: { rows: drawnGroups.rows, groups: drawnGroups.groups, lit },
    oneAtATime,
    colors,
    style,
    frames: framesOf(deps, oneAtATime),
  };
}

/** The boxes the frames of the features framed one at a time in a color are drawn from */
function framesOf(deps: FrameRenderDeps, entries: readonly SetFrame[]): FrameBoxes {
  const features = entries.map((entry) => entry.feature);
  return deps.drawn.frameBoxes(features, deps.selectionScope.extensions);
}

/**
 * The features of a list that are in a set, each with the color of its set, as many as are left
 * to draw after `drawn`
 */
function framedOneAtATime(
  sets: HighlightSets | undefined,
  features: readonly Feature[],
  quads: readonly Feature[],
  drawn: number,
): SetFrame[] {
  const out: SetFrame[] = [];
  if (!sets) return out;
  const left = sets.framesOneAtATime - drawn;
  for (const feature of [...features, ...quads]) {
    if (out.length >= left) break;
    const set = sets.setOf(feature.id);
    if (set) out.push({ feature, color: set.rgb });
  }
  return out;
}

/**
 * Reads what the selection UI of a selection of many features is drawn with in a frame: the
 * reading of the selection, and the features selected drawn one at a time in the frame, which are
 * framed from their features (null without the drawing of the rows)
 */
function manySelectionOf(
  deps: FrameRenderDeps,
  f: FrameState,
  reader: DrawnRows,
): ManySelectionFrame | null {
  const table = deps.tableRetained;
  const read = readManySelection(deps, reader);
  if (!table || !read) return null;
  // Every row drawn one at a time in the frame is framed from its feature, as it is drawn (a point
  // the terrain fades gets its frame faded with it)
  const framed: Feature[] = [];
  table.forEachDrawnAtOnce((feature, _group, _row, selected) => {
    if (selected) framed.push(feature);
  });
  // The images the analytic drape draws are not drawn at once: their features are those of the
  // drape
  const chosen = deps.store.getSelection();
  for (const feature of [...f.pendingQuads.map((quad) => quad.feature), ...f.drapeFallbackQuads]) {
    if (selectedIn(chosen, feature)) framed.push(feature);
  }
  const frames = deps.drawn.frameBoxes(framed, deps.selectionScope.extensions);
  return { ...read, framed, frames };
}

/** Whether a feature is in a selection (by its ID, its group or its layer) */
function selectedIn(selection: ReturnType<DocumentAccess['getSelection']>, feature: Feature) {
  switch (selection.type) {
    case 'feature':
      return selection.ids.has(feature.id);
    case 'group':
      return feature.groupId !== undefined && selection.ids.has(feature.groupId);
    case 'layer':
      return selection.ids.has(feature.layerId);
    default:
      return false;
  }
}

/**
 * The box of the features selected in the range of one copy of the world, and whether one of them
 * has an area: read in every frame that draws two copies, from the rows in the range the copy
 * reads (the box of a row, or of its feature for a row whose box is that of its feature), as the
 * selection UI of a few features takes the features in the range of the copy
 */
function selectedInView(
  deps: FrameRenderDeps,
  many: ManySelectionFrame,
  bounds: BoundingBox,
): Pick<ManySelection, 'bbox' | 'hasArea'> {
  const table = deps.tableRetained;
  const reader = many.rows.reader;
  const extensions = deps.selectionScope.extensions;
  const box = new Float64Array(4);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let hasArea = false;
  const widen = (x0: number, y0: number, x1: number, y1: number): void => {
    minX = Math.min(minX, x0);
    minY = Math.min(minY, y0);
    maxX = Math.max(maxX, x1);
    maxY = Math.max(maxY, y1);
  };
  reader.forEachRowInBox(bounds, (ref) => {
    const place = reader.placeOf(ref);
    if (!place || !table?.rowSelected(place.group, place.row)) return;
    const { group, row } = place;
    if (!reader.hasGeometry(group, row)) return;
    const type = reader.typeOf(group, row);
    if (boxedByFeature(extensions, type)) {
      const id = reader.idOf(ref);
      const feature = id === undefined ? undefined : deps.drawn.over(deps.store.getFeature(id));
      const bbox = feature ? computeBoundingBox(feature, extensions) : null;
      if (!bbox) return;
      for (const [x, y] of [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft]) {
        widen(x, y, x, y);
      }
      if (!hasZeroArea(bbox)) hasArea = true;
      return;
    }
    if (!drawnRowBox(reader, group, row, box)) return;
    if (type !== 'Point' && type !== 'Circle' && box.every((value) => value === 0)) return;
    widen(box[0], box[1], box[2], box[3]);
    if (box[0] !== box[2] || box[1] !== box[3]) hasArea = true;
  });
  if (!Number.isFinite(minX)) return { bbox: null, hasArea: false };
  return {
    bbox: {
      topLeft: [minX, maxY],
      topRight: [maxX, maxY],
      bottomRight: [maxX, minY],
      bottomLeft: [minX, minY],
      center: [(minX + maxX) / 2, (minY + maxY) / 2],
    },
    hasArea,
  };
}
