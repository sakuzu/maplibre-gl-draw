// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The engine of a draw instance: it builds the context, the rendering, the input handling,
 * the modes, the extensions and the events, and registers the release of each one for
 * destroy.
 *
 * The Store is the single source of truth: input goes through the dispatcher into the Store,
 * and the view and the events follow the Store's notifications. The draw instance is built
 * on the pieces the engine returns.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { createDisplayInteractions } from '../../dataset/interaction.js';
import type { DatasetManager } from '../../dataset/manager.js';
import { createDatasetManager } from '../../dataset/manager.js';
import { effectiveZoomForCamera } from '../../dataset/thinning.js';
import { TriangulationScheduler } from '../../dataset/triangulation.js';
import { toleranceDegrees } from '../../dispatcher/hit-test/local-frame.js';
import { createTopmostHitTester } from '../../dispatcher/hit-test/topmost.js';
import type { InputRouter } from '../../dispatcher/input-router.js';
import { createInputRouter } from '../../dispatcher/input-router.js';
import { createInputNormalizer } from '../../dispatcher/normalizer.js';
import {
  DrawImageMode,
  drawCircleMode,
  drawFreehandMode,
  drawLineMode,
  drawPointMode,
  drawPolygonMode,
} from '../../modes/draw/index.js';
import type { EngineModeContext } from '../../modes/handler.js';
import type { ModeManager } from '../../modes/manager.js';
import { SelectMode } from '../../modes/select/mode.js';
import type { TransformStarter } from '../../operations/bulk-transform.js';
import type { FieldsResolver } from '../../shared/transform-fields.js';
import { workCountsOf } from '../../shared/work-counts.js';
import { SnapIndicatorRenderer } from '../../snapping/indicator.js';
import { createDisplaySnapProviders } from '../../snapping/providers/display.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { Mode } from '../../store/types.js';
import { createRenderCoordinator } from '../../view/coordinator.js';
import { ExternalFiles } from '../../view/external-files.js';
import { createFeatureCompanionRegistry } from '../../view/feature-companion.js';
import { HighlightSets } from '../../view/highlight-sets.js';
import { attachSlotLayers } from '../../view/layer/attach.js';
import type { CustomLayerInterface } from '../../view/layer/index.js';
import { createCustomLayer } from '../../view/layer/index.js';
import type { ExtentReadback } from '../../view/motion-extents/extent-readback.js';
import type { DrawnShapes } from '../../view/sketch/drawn-shapes.js';
import type { Sketches } from '../../view/sketch/sketches.js';
import {
  DEFAULT_VIEWPORT_EXPANSION_FACTOR,
  getExpandedViewportBounds,
} from '../../view/viewport.js';
import type { BulkEdits } from './bulk-edits.js';
import { createBulkEdits } from './bulk-edits.js';
import { type ChangeSummary, summaryOfChange } from './document-access.js';
import type { Context, EngineOptions } from './engine-context.js';
import { createContext } from './engine-context.js';
import type { EventHub } from './events.js';
import { connectEngineEvents, connectStoreEvents, createEventHub } from './events.js';
import type { ExtensionHost } from './extension-host.js';
import { createExtensionHost } from './extension-host.js';
import { createFeaturePatches } from './feature-patches.js';
import { createTransformStarter } from './features.js';

/**
 * The releases of one draw instance, run in the reverse order of the acquisitions
 *
 * Each resource is registered right where it is acquired, so nothing acquired can be missed
 * by destroy. Running is done once: a second run is ignored. A release that throws does not
 * stop the others; the first error is rethrown after all of them have run.
 */
function createTeardown() {
  const releases: Array<() => void> = [];
  let done = false;
  return {
    get done(): boolean {
      return done;
    },
    add(release: () => void): void {
      releases.push(release);
    },
    run(): void {
      if (done) return;
      done = true;
      let firstError: unknown = null;
      while (releases.length > 0) {
        const release = releases.pop() as () => void;
        try {
          release();
        } catch (error) {
          firstError ??= error;
        }
      }
      if (firstError !== null) throw firstError;
    },
  };
}

/**
 * The pieces of one draw instance
 *
 * @internal
 */
export interface Engine {
  /** The map the instance draws on */
  readonly map: MapLibreMap;
  /** The context: the Store, the services and the resolved options */
  readonly context: Context;
  /** The bulk edits of the instance: one for the instance, made here, which the modes reach too */
  readonly edits: BulkEdits;
  /**
   * What starts the moves, rotations and scalings: one for the instance, made here, which
   * `draw.features` and the drags of the selection write with
   */
  readonly transforms: TransformStarter;
  /**
   * The fields of the features, by their types: one for the instance, made here, which the moves
   * written and the shapes as they are drawn read
   */
  readonly fieldsOf: FieldsResolver;
  /**
   * The sketches of the instance: one for the instance, made here, which the drags of the select
   * mode and `draw.sketches` put
   */
  readonly sketches: Sketches;
  /** The shapes as they are drawn with the sketches: what the drawing and the hits read */
  readonly drawn: DrawnShapes;
  /** The custom layer that draws the document and the datasets */
  readonly customLayer: CustomLayerInterface;
  /** The sets of features framed in a color (`draw.highlights`), which the custom layer draws */
  readonly highlights: HighlightSets;
  /**
   * The box of a set of `highlights` as it is drawn now, `[west, south, east, north]` (null for no
   * set of the ID, or none of its features drawn)
   */
  highlightBox(id: string): [number, number, number, number] | null;
  /** The modes */
  readonly modeManager: ModeManager;
  /** The datasets */
  readonly datasets: DatasetManager;
  /** The router of the input (the tests hand it synthetic events) */
  readonly inputRouter: InputRouter;
  /** The extensions of the extension contract: plugins, modes, feature types and the rest */
  readonly extensions: ExtensionHost;
  /**
   * The emitter of `DrawEvents`, the events of the instance that the application and the
   * extensions subscribe to
   */
  readonly events: EventHub;
  /** The switches of the input and the rendering that change while the instance runs */
  readonly runtime: {
    /** Changes how far the mouse moves before a press becomes a drag, in pixels */
    setDragThreshold(px: number): void;
    /** Turns the time slicing of the triangulation and of the drape on or off */
    setTimeSlicing(enabled: boolean): void;
  };
  /** Whether destroy has run */
  isDestroyed(): boolean;
  /**
   * Enters the default mode of the options. The engine does it by itself unless it was built
   * with `deferDefaultMode`, so that the draw instance the modes reach is attached first
   */
  enterDefaultMode(): void;
  /** Releases everything the engine acquired, in the reverse order (a second call is ignored) */
  destroy(): void;
}

/**
 * Has the sketches and the shapes as they are drawn of an instance read the changes of its
 * document, in this order, from one listener: the sketches read what the write of a sketch wrote
 * first (the rows each transaction of a change wrote, by layer, with the number of its operation
 * and whether it wrote their shapes: the geometry, or a field the type of a row moves, as the
 * fields written to the layer say), so that the shapes as they are drawn, which then read the
 * locks the change may have changed, draw the features written as the document holds them and do
 * not tell them again
 *
 * @returns The function that stops
 * @internal
 */
export function connectSketchWrites(
  store: InstanceDocument,
  sketches: Sketches,
  drawn: Pick<DrawnShapes, 'readChange'>,
  fieldsOf: FieldsResolver,
): () => void {
  /** Whether a write of fields of a layer wrote the shape of a row: the type of the row moves one */
  const wroteShapeOf =
    (layerId: string, fields: ReadonlySet<string>) =>
    (ref: number): boolean => {
      if (fields.has('geometry')) return true;
      const table = store.getTables().get(layerId);
      const type = table?.getRowType(ref);
      if (!type) return false;
      const id = store.getTables().getRowId(ref) ?? '';
      return fieldsOf(type, id).keys.some((key) => fields.has(`properties:${key}`));
    };
  return store.subscribe((changes) => {
    const summary = summaryOfChange(changes);
    if (summary) {
      sketches.noteChange({
        operationId: summary.operationId,
        reset: changes.reset === true,
        // A restore is told as features created; folded with the deletion it writes back (one
        // notification of several transactions), it may be told as updated: a change that deleted
        // rows may have brought some back too
        createsFeatures:
          (changes.features?.created?.length ?? 0) > 0 ||
          summary.rowsWritten.some(({ rows }) => rows.deleted.length > 0),
        *layers() {
          for (const { layerId, rows } of summary.rowsWritten) {
            yield {
              created: rows.created,
              updated: rows.updated,
              deleted: rows.deleted,
              wroteShape: wroteShapeOf(layerId, rows.fields),
            };
          }
        },
      });
    }
    // Without a summary, what the rows wrote is not known: every feature updated is read
    drawn.readChange(changes, summary ? rowsChangedBy(summary.rowsWritten) : undefined);
  });
}

/** The fields of rows whose writes change which rows a reading of many rows takes, and how */
const ROWS_READ_FIELDS: ReadonlySet<string> = new Set(['type', 'visible', 'locked', 'parent']);

/**
 * Whether the rows a change wrote change which rows a reading of many rows takes, or how: rows
 * created or deleted, or their types, their visibility, their locks or their parents written
 */
function rowsChangedBy(written: ChangeSummary['rowsWritten']): boolean {
  for (const { rows } of written) {
    if (rows.created.length > 0 || rows.deleted.length > 0) return true;
    for (const field of rows.fields) if (ROWS_READ_FIELDS.has(field)) return true;
  }
  return false;
}

/**
 * Builds the engine of a draw instance on a map
 *
 * @internal
 */
export function createEngine(
  map: MapLibreMap,
  options: EngineOptions = {},
  build: {
    /** Leaves the entering of the default mode to `enterDefaultMode` */
    deferDefaultMode?: boolean;
    /** How the CPU gets the extents of the rows moved (`CustomLayerDeps.extentReadback`) */
    extentReadback?: ExtentReadback;
  } = {},
): Engine {
  // 1. Create the context, with the sketches, the fields of the features (by the feature types of
  // the extensions, read once a feature is moved or drawn moved, after the extensions are made),
  // the shapes as they are drawn and their index, which the hits and the snapping query
  const context = createContext(map, options, () => extensions.collections.featureTypes);
  const {
    store,
    modeManager,
    eventEmitter,
    spatialIndex,
    hitTestService,
    featureStyle,
    selectionStyle,
    renderingConfig,
    topology,
    trace,
    snapService,
    pixelRatioSource,
    sketches,
    fieldsOf,
    drawn,
    drawnIndex,
  } = context;

  // The edits of any number of features, written in parts, one at a time: the resources of the
  // draw instance and the modes start them
  const edits = createBulkEdits(store, context.exposedStore);

  // Everything acquired below is released by destroy, in the reverse order
  const teardown = createTeardown();
  teardown.add(connectSketchWrites(store, sketches, drawn, fieldsOf));
  // The registrations of the extension points belong to this instance and end with it
  teardown.add(() => {
    context.selectionScope.clear();
    context.snapTargets.clear();
  });

  const triangulationScheduler = new TriangulationScheduler();
  triangulationScheduler.setSlicing(renderingConfig.timeSlicing !== false);

  // 2.5 Create the manager of the datasets.
  // Culls with the same expanded viewport as the rendering loop, and calls the
  // provider on a change of the displayed range (moveend). It never touches the
  // Store.
  const datasets = createDatasetManager({
    getViewportBounds: () => getExpandedViewportBounds(map, DEFAULT_VIEWPORT_EXPANSION_FACTOR),
    getZoom: () => map.getZoom(),
    // The band of the collision thinning is decided by "the shallowest
    // effective zoom on screen" (pitch correction)
    getEffectiveZoom: () => effectiveZoomForCamera(map),
    // The providers are called when the displayed range changed
    onViewportChange: (handler) => {
      // A destroyed instance attaches nothing to the map again
      if (teardown.done) return () => {};
      map.on('moveend', handler);
      return () => {
        map.off('moveend', handler);
      };
    },
    requestRepaint: () => map.triggerRepaint(),
    pixelRatio: pixelRatioSource,
    // Read so that the collision thinning knows "the size of the point that is
    // actually drawn"
    featureStyle,
    // The time slicing of the triangulation belongs to this instance (its queue
    // and its finished triangles are never shared with another instance).
    // Rendering that draws complete frames (printing, thumbnails) turns off time
    // slicing and triangulates on the spot: setting the threshold to infinity
    // puts every polygon on the synchronous path
    triangulationScheduler,
    // Read when a dataset is added, so a change at runtime applies to the datasets added after
    get timeSlicing() {
      return renderingConfig.timeSlicing;
    },
    // Announce the datasets that come and go and their reordering
    onDatasetAdd: (datasetId) => eventEmitter.emit('dataset.add', { datasetId }),
    onDatasetRemove: (datasetId) => eventEmitter.emit('dataset.remove', { datasetId }),
    onDatasetsReorder: (order) => eventEmitter.emit('dataset.reorder', { order }),
  });
  // Also disposes of the timers and the subscriptions of the datasets
  teardown.add(() => datasets.destroy());

  // 2.6 Hit testing with a unified z traversal.
  // Walks the features of the Store and the datasets in a
  // single stacking order (aboveLayers -> the stacking order from the front ->
  // belowLayers) and returns the frontmost one.
  // The select mode and the interception of the datasets see
  // the same result.
  // The providers of companion rendering and companion hits are held one per
  // draw instance (the same scope as the renderers of custom feature types).
  // If they were shared, the provider of the hidden renderer used for printing,
  // thumbnails and previews would intercept with the geometry of its
  // own Store.
  const featureCompanions = createFeatureCompanionRegistry();

  const unproject = (p: { x: number; y: number }) => map.unproject([p.x, p.y]);
  const topmostDeps: Parameters<typeof createTopmostHitTester>[0] = {
    store,
    hitTestService,
    // The features with companions are given to their providers as they are drawn
    drawn: drawnIndex,
    unproject,
    // The same bearing-independent tolerance as the HitTestService
    toleranceLngLat: (point) =>
      toleranceDegrees(unproject, point, context.options.clickTolerancePx),
    datasets,
    // Context of the companion hits (feature companion). A companion decides
    // its hit by its appearance in screen px, so the projection, the zoom and
    // the tolerance are passed.
    project: (lngLat) => {
      const projected = map.project(lngLat);
      return { x: projected.x, y: projected.y };
    },
    getZoom: () => map.getZoom(),
    // Read at each hit, so a change of the option applies at once
    get clickTolerancePx() {
      return context.options.clickTolerancePx;
    },
    companions: featureCompanions,
  };
  const hitTestTopmost = createTopmostHitTester(topmostDeps);

  // 2.7 Snapping to data (datasets).
  // Adds the vertices, edges and intersections of the displayed datasets as
  // snapping candidates. The data itself is only read, and whether it is
  // enabled is held by options.datasets of the SnapService.
  const displaySnap = createDisplaySnapProviders({
    datasets,
    store,
    // The features of the Store are found where they are drawn
    spatialIndex: drawnIndex,
    snapTargets: context.snapTargets,
    isEnabled: () => snapService.isDatasetsEnabled(),
    // The resolved messages table of this instance (the description of an intersection)
    messages: context.messages,
  });
  for (const provider of displaySnap.providers) {
    teardown.add(snapService.register(provider));
  }

  // 3. Create the CustomLayer, with the sets of features framed in a color it draws (removed when
  // the instance goes)
  const highlights = new HighlightSets(() => map.triggerRepaint());
  teardown.add(() => highlights.clear());
  // The contents of the images the document does not hold, from the file providers
  const externalFiles = new ExternalFiles(() => map.triggerRepaint());
  teardown.add(() => externalFiles.dispose());
  const customLayer = createCustomLayer({
    map,
    store,
    // The features drawn one at a time are those in view where they are drawn
    spatialIndex: drawnIndex,
    featureStyle,
    selectionConfig: selectionStyle,
    renderingConfig,
    datasets,
    pixelRatio: pixelRatioSource,
    featureCompanions,
    // The selection UI extension points, the auxiliary handles and the thinned handle sets of
    // this instance (the modes hit test against the same scope)
    selectionScope: context.selectionScope,
    drawn,
    // The separators of the stacking order (external entries) and the frames.
    // Additions and removals of separators are announced (layerStack.changed)
    isExternalEntry: context.isExternalEntry,
    onSlotsChange: (slots) => eventEmitter.emit('layerStack.change', { slots }),
    images: {
      files: externalFiles,
      // The failure of the image of an Image feature (the image.failed event)
      onError: (featureId, error) =>
        eventEmitter.emit('load.error', { source: 'image', featureId, error }),
    },
    highlights,
    extentReadback: build.extentReadback,
  });
  // Runs after the layers are taken off the map (the releases run in the reverse order): what
  // the drawing still holds on the GPU is given back, and what a part forgot is counted
  teardown.add(() => customLayer.destroyGpu());
  // The hit testing, the modes and the selection UI of this instance project through the anchor
  // projection of its own terrain state
  context.attachAnchorProjector(customLayer.anchorProjector);
  teardown.add(() => context.attachAnchorProjector(null));

  // 3.5 Add the snapping indicator as a built-in overlay
  // (it comes in front of the selection UI because order: 'overlay')
  customLayer.addOverlay(new SnapIndicatorRenderer({ snapService, look: context.snapIndicator }));

  // Repaint when the snapping result changes (the Store does not change, so
  // the RenderCoordinator does not run)
  const repaintOnSnapChange = () => map.triggerRepaint();
  eventEmitter.on('snap.change', repaintOnSnapChange);
  teardown.add(() => eventEmitter.off('snap.change', repaintOnSnapChange));

  // A snap belongs to the input of the mode that made it: leaving the mode clears it (any
  // mode, built-in or added), so neither the indicator nor snap.changed keeps a stale target
  teardown.add(
    store.subscribe((changes) => {
      if (changes.mode) snapService.clear();
    }),
  );

  // 4. Create the RenderCoordinator (triggers a repaint automatically when the
  // Store changes)
  const renderCoordinator = createRenderCoordinator({ map, store });

  // 5. Set up the ModeManager
  modeManager.registerMode('select', () => new SelectMode());
  modeManager.registerMode('drawImage', () => new DrawImageMode());

  // 6.5 Create the host of the extensions of the extension contract, and add the built-in
  // modes written to that contract through it
  const extensions = createExtensionHost({
    map,
    context,
    customLayer,
    modeManager,
    featureCompanions,
    externalFiles,
    hitTestTopmost,
    hitTestTopmostWith: (tolerancePx) =>
      createTopmostHitTester({
        ...topmostDeps,
        toleranceLngLat: (point) => toleranceDegrees(unproject, point, tolerancePx),
        clickTolerancePx: tolerancePx,
      }),
    listTraceRows: (bbox) =>
      snapService.isDatasetsEnabled()
        ? displaySnap.queryRows(bbox).map(({ datasetId, feature }) => ({
            datasetId,
            rowIndex: datasets.get(datasetId)?.findRow(feature.id) ?? -1,
            feature,
          }))
        : [],
  });
  extensions.collections.modes.addMany([
    { name: 'drawPoint', factory: drawPointMode },
    { name: 'drawLine', factory: drawLineMode },
    { name: 'drawPolygon', factory: drawPolygonMode },
    { name: 'drawCircle', factory: drawCircleMode },
    { name: 'drawFreehand', factory: drawFreehandMode },
  ]);

  // The position of the click being handled, for what a click causes
  let clickPosition: [number, number] | null = null;

  // What starts the moves, rotations and scalings: features.translate, rotate and scale, and the
  // drags of the selection, which write as they do
  const transforms = createTransformStarter({
    edits,
    extensions: extensions.collections,
    counts: workCountsOf(context.exposedStore),
    fieldsOf,
  });

  // What writes a patch as features.update does: the drags of the handles that give a patch
  // write so when they are let go of, as the operation the drag took
  const patches = createFeaturePatches(store);

  // 7. The context of the modes of the engine (select and image)
  const modeContext: EngineModeContext = {
    map,
    anchorProjector: context.anchorProjector,
    store,
    bulkEdits: edits,
    transforms,
    patches,
    sketches,
    drawn,
    spatialIndex,
    drawnIndex,
    hitTestService,
    hitTestTopmost,
    getManySelection: () => customLayer.getManySelection(),
    getSelectionFrames: (features) => customLayer.getSelectionFrames(features),
    featureCompanions,
    selectionScope: context.selectionScope,
    eventEmitter,
    selectionStyle,
    topology,
    trace,
    autoNameGenerator: context.autoNameGenerator,
    boxSelectionRegistry: context.boxSelectionRegistry,
    plugins: extensions.interactions,
    generateFeatureId: context.generateFeatureId,
    getCurrentLayerId: context.getWritableLayerId,
    // Read when a feature is committed, so a change of the option applies at once
    get scaleWithZoom() {
      return context.options.scaleWithZoom;
    },
    setMode: (mode: Mode) => modeManager.setMode(mode),
    getClickPosition: () => clickPosition,
    // The key that temporarily disables shared vertices is shared with the
    // disableKey of the snapping
    snapOptions: context.snapOptions,
  };
  modeManager.setContext(modeContext);

  // 7. Create the InputNormalizer and the InputRouter.
  // The hit testing of the datasets comes in as an
  // interception of the InputRouter.
  // The delivery target is decided by the result of the unified z traversal
  // (only the dataset in front receives it).
  const displayInteractions = createDisplayInteractions({
    manager: datasets,
    hitTestTopmost: (event) => hitTestTopmost(event.point),
    // Emit the resolved result of a click as a public event
    // (draw.dataset.click)
    notifyClick: (payload) => eventEmitter.emit('dataset.click', payload),
  });

  // The drag threshold of the options is the one of the mouse (a finger and a pen take a
  // larger one of their own)
  const inputNormalizer = createInputNormalizer(map, {
    dragThresholdPx: context.options.dragThresholdPx,
  });
  const inputRouter = createInputRouter({
    normalizer: inputNormalizer,
    modeManager,
    context: modeContext,
    map,
    displayInteractions,
    // Emit a click in select mode as a public event (draw.map.click)
    notifyMapClick: (payload) => eventEmitter.emit('map.click', payload),
    trackClick: (lngLat) => {
      clickPosition = lngLat;
    },
    snapService,
    drawn,
    drawnIndex,
    extensionInput: extensions.input,
  });

  // 8. Set up
  // The events of the instance follow the Store and the signals of the engine
  const events = createEventHub();
  const stopStoreEvents = connectStoreEvents(events, store);
  const stopEngineEvents = connectEngineEvents(events, eventEmitter, {
    hitAt: (point) => extensions.hitAt(point),
  });
  teardown.add(() => {
    stopStoreEvents();
    stopEngineEvents();
    events.clear();
  });
  renderCoordinator.start();

  // Keep the frames of the stacking order on the map. They are added as soon as the style
  // accepts layers, whenever the draw instance is created (before, during or after the map
  // loads), and they are restored after a style change. The native layers of the separators
  // are placed between the frames by the host, which receives layerStack.changed
  teardown.add(attachSlotLayers(map, () => customLayer.getSlotLayers()));

  inputNormalizer.attach();
  inputRouter.start();
  extensions.start();
  modeManager.start();

  // Disable the boxZoom of MapLibre (because Shift + drag is used for box
  // selection), and give it back in the state it was found in: the host or another draw
  // instance may have turned it off already.
  // It must be called after inputNormalizer.attach()
  const boxZoomWasEnabled = map.boxZoom.isEnabled();
  map.boxZoom.disable();
  teardown.add(() => {
    if (boxZoomWasEnabled) map.boxZoom.enable();
    else map.boxZoom.disable();
  });

  // Set the default mode (unless the caller attaches the public object of the modes first)
  const enterDefaultMode = (): void => {
    if (!teardown.done) modeManager.setMode(context.options.defaultMode);
  };
  if (!build.deferDefaultMode) enterDefaultMode();

  // 9. The release of what was set up above: the input, the modes, the rendering and the
  // layers on the map, then the rest in the reverse order
  teardown.add(() => {
    inputRouter.stop();
    inputNormalizer.detach();
    modeManager.stop();
    renderCoordinator.stop();
    context.autoNameGenerator.dispose();
    // There can be several frames, so remove all of them
    for (const layer of customLayer.getSlotLayers()) {
      if (map.getLayer(layer.id)) map.removeLayer(layer.id);
    }
    // After the plugins are removed (their onRemove can still read the index)
    spatialIndex.destroy();
  });
  // The extensions go first, while everything they use is there
  teardown.add(() => extensions.destroy());

  return {
    map,
    context,
    edits,
    transforms,
    fieldsOf,
    sketches,
    drawn,
    customLayer,
    highlights,
    highlightBox: (id: string) => customLayer.getHighlightBox(id),
    modeManager,
    datasets,
    inputRouter,
    extensions,
    events,
    runtime: {
      setDragThreshold: (px) => inputNormalizer.setDragThreshold(px),
      setTimeSlicing(enabled) {
        renderingConfig.timeSlicing = enabled;
        triangulationScheduler.setSlicing(enabled);
      },
    },
    isDestroyed: () => teardown.done,
    enterDefaultMode,
    destroy: () => teardown.run(),
  };
}
