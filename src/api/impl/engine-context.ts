// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The context of the engine: the options it was built with, resolved, and the components
 * every part of the engine shares
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { createCoreBoxSelectionStrategies } from '../../dispatcher/hit-test/box-strategies.js';
import { BoxSelectionStrategyRegistry } from '../../dispatcher/hit-test/box-strategy.js';
import { createGlobeShapeResolver } from '../../dispatcher/hit-test/globe-shape.js';
import type { HitTestService } from '../../dispatcher/hit-test/service.js';
import { HitTestServiceImpl } from '../../dispatcher/hit-test/service.js';
import { DEFAULT_HIT_TEST_OPTIONS } from '../../dispatcher/hit-test/strategies/base.js';
import { type Messages, resolveMessages } from '../../messages.js';
import type { ModeManager } from '../../modes/manager.js';
import { ModeManagerImpl } from '../../modes/manager.js';
import type { FeatureStyleConfig } from '../../shared/config/feature-style.js';
import {
  DEFAULT_FEATURE_STYLE_CONFIG,
  mergeFeatureStyleConfig,
} from '../../shared/config/feature-style.js';
import type { RenderingConfig } from '../../shared/config/rendering.js';
import { DEFAULT_RENDERING_CONFIG, mergeRenderingConfig } from '../../shared/config/rendering.js';
import type { SelectionUIConfig } from '../../shared/config/selection.js';
import { DEFAULT_SELECTION_CONFIG, mergeSelectionUIConfig } from '../../shared/config/selection.js';
import type { TopologyConfig } from '../../shared/config/topology.js';
import { DEFAULT_TOPOLOGY_CONFIG, mergeTopologyConfig } from '../../shared/config/topology.js';
import type { TraceConfig, TraceOptions } from '../../shared/config/trace.js';
import { DEFAULT_TRACE_CONFIG, mergeTraceConfig } from '../../shared/config/trace.js';
import { sampleOf } from '../../shared/feature-sample.js';
import { type AnchorProjector, createCoordinateTransform } from '../../shared/math/index.js';
import { createFieldsReader, type FieldsResolver } from '../../shared/transform-fields.js';
import { deepFreeze } from '../../shared/utils/deep-freeze.js';
import type { EventEmitter } from '../../shared/utils/event-emitter.js';
import { EventEmitterImpl } from '../../shared/utils/event-emitter.js';
import { createId } from '../../shared/utils/id.js';
import type { AutoNameConfig } from '../../shared/utils/name-generator.js';
import { AutoNameGenerator } from '../../shared/utils/name-generator.js';
import type { PixelRatioSource } from '../../shared/utils/pixel-ratio.js';
import { createPixelRatioSource } from '../../shared/utils/pixel-ratio.js';
import { workCountsOf } from '../../shared/work-counts.js';
import {
  createSnapTargetsRegistry,
  type SnapTargetsRegistry,
} from '../../snapping/custom-targets.js';
import { createSnapIndicatorLook, type SnapIndicatorLook } from '../../snapping/indicator.js';
import { createSnapService } from '../../snapping/service.js';
import type { ResolvedSnapOptions, SnapOptions, SnapService } from '../../snapping/types.js';
import {
  DEFAULT_SNAP_OPTIONS,
  resolveGuideStepDegrees,
  resolveSnapKinds,
} from '../../snapping/types.js';
import { createStore } from '../../store/built-in/create-store.js';
import { positionsOfRows } from '../../store/built-in/drawn-rows.js';
import type { Store } from '../../store/built-in/types.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { isFeatureLocked } from '../../store/lock.js';
import { StoreSpatialIndex } from '../../store/spatial/store-spatial-index.js';
import type { Feature, Layer, Mode } from '../../store/types.js';
import { resolveWritableLayerId } from '../../store/writable-layer.js';
import { pointMarkerReachPx } from '../../view/renderers/point/point-style.js';
import { createDrawnIndex, type DrawnIndex } from '../../view/sketch/drawn-hits.js';
import { createDrawnShapes, type DrawnShapes } from '../../view/sketch/drawn-shapes.js';
import { memberRowsOf } from '../../view/sketch/selected-members.js';
import { Sketches } from '../../view/sketch/sketches.js';
import { resolveLayerStyle } from '../../view/style-rule.js';
import { createSelectionScope, type SelectionScope } from '../../view/ui/selection-scope.js';
import type { FeatureTypesCollection } from '../extensions.js';
import { type AcceptedIds, createAcceptedIds } from './accepted-ids.js';
import { createDocumentAccess } from './document-access.js';
import { registeredTypeOf } from './extensions.js';

/**
 * The options of the engine, in the shapes of its components. `createDraw` translates the
 * options of the draw instance into these (see `toEngineOptions` of `impl/options.ts`).
 *
 * @internal
 */
export interface EngineOptions {
  /** The mode entered when the engine starts */
  defaultMode?: Mode;
  /** How far from a feature a click still hits it, in pixels */
  clickTolerancePx?: number;
  /** How far the mouse moves before a press becomes a drag, in pixels */
  dragThresholdPx?: number;
  /** The default look of the features */
  style?: Partial<FeatureStyleConfig>;
  /** The look of the selection */
  selectionStyle?: Partial<SelectionUIConfig>;
  /** The switches and looks of the rendering */
  renderingStyle?: Partial<RenderingConfig>;
  /** The automatic names of new features, layers and groups */
  autoName?: AutoNameConfig | boolean;
  /** Whether the line widths of new features follow the zoom */
  scaleWithZoom?: boolean;
  /** The snapping */
  snap?: SnapOptions;
  /** The shared vertices */
  topology?: Partial<TopologyConfig>;
  /** The tracing along edges */
  trace?: TraceOptions;
  /** The Store to keep the document in, instead of a new built-in one */
  store?: Store;
  /** Whether the document starts with one empty layer (true by default) */
  initDefaultLayer?: boolean;
  /** Makes the ID of every feature, group, layer and file the engine creates (ULIDs by default) */
  generateId?: () => string;
  /**
   * Whether an ID given by the caller can name a new feature, group, layer or file (every ID is
   * taken by default)
   */
  acceptsId?: (id: string) => boolean;
  /** Tells the entries of the stacking order that are outside the document */
  isExternalEntry?: (entryId: string) => boolean;
  /** The pixel ratio to draw with, instead of the one of the map */
  pixelRatio?: number;
  /** The strings the engine shows */
  messages?: Partial<Messages>;
}

export const DEFAULT_OPTIONS = deepFreeze({
  defaultMode: 'select' as Mode,
  // One default for the hit test and the topmost hit (see DEFAULT_HIT_TEST_OPTIONS)
  clickTolerancePx: DEFAULT_HIT_TEST_OPTIONS.clickTolerancePx,
  dragThresholdPx: 3,
  scaleWithZoom: true,
});

/**
 * Context
 *
 * The container that holds the internal components of one engine
 *
 * @internal
 */
export interface Context {
  map: MapLibreMap;
  /** The layer over the Store, through which every part of the engine reads and writes it */
  store: InstanceDocument;
  /** The Store itself, which `draw.getStore()` and the contexts of the extensions hand out */
  exposedStore: Store;
  /**
   * The spatial index of the document, derived from the Store (it follows every Store change by
   * itself): what writes, and what answers the values of the document, query it
   */
  spatialIndex: StoreSpatialIndex;
  /**
   * The sketches of the instance (features drawn moved without the document changing), which the
   * drags of the select mode and `draw.sketches` put
   */
  sketches: Sketches;
  /**
   * The fields of the features, by their types: one resolver, which the moves written and the
   * shapes as they are drawn read
   */
  fieldsOf: FieldsResolver;
  /** The shapes as they are drawn with the sketches: what the drawing and the hits read */
  drawn: DrawnShapes;
  /**
   * The index of the shapes as they are drawn: what the hits, the box selection, the snapping and
   * the features drawn one at a time query, so that they find the features where they are drawn
   */
  drawnIndex: DrawnIndex;
  /** The hit test of the features as they are drawn (it queries `drawnIndex`) */
  hitTestService: HitTestService;
  /**
   * The anchor projection of this instance, which the hit testing, the modes and the selection
   * UI project through while the terrain is on
   *
   * It projects through the projection the drawing layer of this instance attaches (the one of
   * its own terrain state), and returns null while none is attached or the terrain is off. It
   * belongs to the instance, so a second instance on the same map never uses it.
   */
  anchorProjector: AnchorProjector;
  /** Attaches the anchor projection of the drawing layer of this instance (null detaches it) */
  attachAnchorProjector(projector: AnchorProjector | null): void;
  eventEmitter: EventEmitter;
  modeManager: ModeManager;
  featureStyle: FeatureStyleConfig;
  selectionStyle: SelectionUIConfig;
  renderingConfig: RenderingConfig;
  /**
   * The topology configuration (the actual object `draw.options.update` changes at runtime)
   */
  topology: TopologyConfig;
  /**
   * The trace configuration (the actual object `draw.options.update` changes at runtime)
   */
  trace: TraceConfig;
  options: Required<
    Omit<
      EngineOptions,
      | 'style'
      | 'selectionStyle'
      | 'renderingStyle'
      | 'autoName'
      | 'store'
      | 'initDefaultLayer'
      | 'generateId'
      | 'acceptsId'
      | 'topology'
      | 'snap'
      | 'trace'
      | 'pixelRatio'
      | 'isExternalEntry'
      | 'messages'
    >
  >;
  /**
   * The messages table of this instance (EngineOptions.messages over `MESSAGES_EN`). Every string
   * the library returns as a value is read from here
   */
  messages: Messages;
  /**
   * The injected render scale (undefined when nothing was injected)
   *
   * References must always go through `pixelRatioSource`. When it is undefined, the map's
   * `getPixelRatio()` is read on every call.
   */
  pixelRatio?: number;
  /** The predicate that identifies the "external entries" of the stacking order
   * (EngineOptions.isExternalEntry) */
  isExternalEntry?: (entryId: string) => boolean;
  /**
   * The source of the render scale (it includes the render scale that can be changed at
   * runtime)
   *
   * `pixelRatioSource.resolve` is distributed to each renderer and retained batch as a
   * `PixelRatioInput`. A change made through `draw.options.update` propagates through here to
   * every place that reads it directly.
   */
  pixelRatioSource: PixelRatioSource;
  /** The snapping options with the defaults filled in */
  snapOptions: ResolvedSnapOptions;
  /**
   * The snapping service (the InputRouter uses it to replace the coordinates): its candidates are
   * found in `drawnIndex`
   */
  snapService: SnapService;
  /** The look of the snapping indicator, which the options change in place */
  snapIndicator: SnapIndicatorLook;
  /** The automatic name generation utility */
  autoNameGenerator: AutoNameGenerator;
  /** The box selection strategy registry */
  boxSelectionRegistry: BoxSelectionStrategyRegistry;
  /**
   * The selection scope of this instance (the selection UI extension points of the custom
   * feature types, the auxiliary handles and the thinned handle sets). Shared by the
   * CustomLayer, the modes and the extension API, and never by another instance
   */
  selectionScope: SelectionScope;
  /** The snapping candidates of the custom feature types of this instance */
  snapTargets: SnapTargetsRegistry;
  generateFeatureId: () => string;
  /** The IDs given to a creation that can be used (the `acceptsId` option) */
  acceptedIds: AcceptedIds;
  getCurrentLayerId: () => string;
  setActiveLayerId: (id: string) => void;
  getActiveLayerId: () => string;
  /**
   * The layer that user drawing writes new features into (see `resolveWritableLayerId` in
   * store/writable-layer)
   *
   * An empty string when no layer can be written. The modes receive it as
   * `ModeContext.getCurrentLayerId`, and the ModeManager refuses to enter a mode that declares
   * `writesFeatures` while it is empty.
   */
  getWritableLayerId: () => string;
}

/**
 * Creates a Context
 *
 * @param featureTypes - The feature types of the instance, read once a feature is moved or drawn
 *   moved (after the extensions are made); none are known when it is left out
 * @internal
 */
export function createContext(
  map: MapLibreMap,
  options: EngineOptions = {},
  featureTypes?: () => Pick<FeatureTypesCollection, 'get'>,
): Context {
  const opts = {
    ...DEFAULT_OPTIONS,
    ...options,
    defaultMode: options.defaultMode ?? DEFAULT_OPTIONS.defaultMode,
    clickTolerancePx: options.clickTolerancePx ?? DEFAULT_OPTIONS.clickTolerancePx,
    dragThresholdPx: options.dragThresholdPx ?? DEFAULT_OPTIONS.dragThresholdPx,
    scaleWithZoom: options.scaleWithZoom ?? DEFAULT_OPTIONS.scaleWithZoom,
  };

  // Merge the style configurations. They are the actual objects the runtime options change in
  // place, so each is a copy even without options (the defaults are frozen and every instance
  // reads them)
  const featureStyle = mergeFeatureStyleConfig(DEFAULT_FEATURE_STYLE_CONFIG, options.style ?? {});

  // Merge the selection UI style configuration
  const selectionStyle = mergeSelectionUIConfig(
    DEFAULT_SELECTION_CONFIG,
    options.selectionStyle ?? {},
  );

  // Merge the rendering configuration
  const renderingConfig = mergeRenderingConfig(
    DEFAULT_RENDERING_CONFIG,
    options.renderingStyle ?? {},
  );

  // Merge the topology configuration (everything is disabled by default). It is the actual
  // object the runtime options change, so always copy it so that the default is not shared
  const topology: TopologyConfig = mergeTopologyConfig(
    DEFAULT_TOPOLOGY_CONFIG,
    options.topology ?? {},
  );

  // Merge the trace configuration (it is enabled by default). It is the actual object the
  // runtime options change, so always copy it so that the default is not shared
  const trace: TraceConfig = mergeTraceConfig(DEFAULT_TRACE_CONFIG, options.trace ?? {});

  // The internal components. The Store keeps the document; the state of this client belongs to
  // the instance, which keeps it in the layer over the Store
  const exposedStore: Store = options.store ?? createStore();
  // The layer over the Store: one for this instance, handed to every part of it
  const store = createDocumentAccess(exposedStore);
  // Derived from the Store: it subscribes before any other component, so a listener that
  // queries it during a notification already sees the change
  const spatialIndex = new StoreSpatialIndex(store);
  // The anchor projection of this instance. The drawing layer attaches the projection of its
  // terrain state when it is made; until then, and while the terrain is off, it returns null
  let attachedAnchorProjector: AnchorProjector | null = null;
  const anchorProjector: AnchorProjector = {
    project: (lng, lat) => attachedAnchorProjector?.project(lng, lat) ?? null,
    isBeyondHorizon: (lng, lat) => attachedAnchorProjector?.isBeyondHorizon?.(lng, lat) ?? null,
  };
  const attachAnchorProjector = (projector: AnchorProjector | null): void => {
    attachedAnchorProjector = projector;
  };
  // The sketches of the instance (features drawn moved without the document changing), and the
  // shapes as they are drawn with them, which the drawing, the hits and the snapping read
  const sketches = new Sketches({
    // The features of layers named by a sketch, read once as a copy of the references of their rows
    captureLayers: (layerIds) =>
      store.featureSetOfRows(memberRowsOf(store, 'layer', { iterate: () => layerIds.values() })),
    rowsOf: (ids) => store.rowsOfFeatureSet(ids),
    setOfRows: (refs) => store.featureSetOfRows(refs),
    rowOf: (id) => store.getTables().getRowRef(id),
    idOf: (ref) => store.getTables().getRowId(ref),
    rowMembership: (ids) => store.rowMembershipOf(ids),
    positionsOf: (refs, most) => positionsOfRows(store.getTables(), refs, most),
  });
  // The feature types of the instance, read once a feature is moved or drawn moved
  let typeOf: ReturnType<typeof registeredTypeOf> | null = null;
  const fieldsReader = createFieldsReader((type) => {
    if (!featureTypes) return undefined;
    typeOf ??= registeredTypeOf(featureTypes());
    return typeOf(type);
  });
  const sampleOfId = (id: string) => sampleOf(store.getFeature(id));
  const fieldsOf: FieldsResolver = (type, id) => fieldsReader(type, sampleOfId, id);
  const drawn = createDrawnShapes({
    sketches,
    fieldsOf,
    // The locks of the document: a locked feature a sketch names is drawn as the document holds it
    isRowLocked: (ref) => store.isRowLocked(ref),
    lockedRowsOf: (runs) => store.lockedRowsOf(runs),
    fieldsReader,
    isFeatureLocked: (feature) => isFeatureLocked(feature, store),
    rowOf: (id) => store.getTables().getRowRef(id),
    rowsOf: (ids) => store.rowsOfFeatureSet(ids),
    featureOf: (id) => store.getFeature(id),
    indexedBoxOf: (feature) => spatialIndex.boxOfFeature(feature),
    counts: workCountsOf(exposedStore),
  });
  // What hits the features where they are drawn queries this, not the index of the document
  const drawnIndex = createDrawnIndex({
    index: spatialIndex,
    sketches,
    drawn,
    document: store,
    fieldsOf,
    fieldsReader,
  });
  /** How far the marker of a point reaches from its position, as the built-in type draws it */
  const builtInMarkerReachPx = (feature: Feature): number => {
    const layer = store.getLayer(feature.layerId);
    const style = resolveLayerStyle(feature.style, layer, feature.type);
    return pointMarkerReachPx(style, featureStyle.point.point);
  };
  // A point drawn with nothing (a radius of 0 without an outline) is framed at the default size: the
  // frame is then all that shows it is selected
  const extentOfReach = (reach: number) =>
    reach > 0 ? { halfWidth: reach, halfHeight: reach } : null;
  // Hit testing for symbols (points) is done in screen space while terrain is enabled.
  // What is injected is the anchor projection of this instance, identical to the one the
  // rendering uses. When terrain is disabled, project returns null and the conventional
  // longitude and latitude path keeps working as before.
  const hitTestService: HitTestService = new HitTestServiceImpl(store, drawnIndex, {
    clickTolerancePx: opts.clickTolerancePx,
    // The candidates are tested as they are drawn, and the points on the ground where they are
    drawn: drawnIndex,
    anchorScreen: {
      project: (coord) => anchorProjector.project(coord[0], coord[1]),
      isBeyondHorizon: createCoordinateTransform(map, anchorProjector).isBeyondHorizon,
    },
    // On the globe the edges are tested along the path they are drawn along
    drawnShape: createGlobeShapeResolver(map),
    // A click on the marker of a point hits the point (the look of a point is read at each
    // hit, so a change of the style option applies at once). The candidates are searched as far
    // as the largest marker the points or the base styles of the layers name, or that of the style
    // option when it is larger
    pointMarker: {
      reachPx: builtInMarkerReachPx,
      maxReachPx: () => {
        const largest = store.largestPointMarker();
        const defaults = featureStyle.point.point;
        return (
          Math.max(largest.radius, defaults.size / 2) +
          Math.max(largest.strokeWidth, defaults.strokeWidth)
        );
      },
    },
  });

  // Create the BoxSelectionStrategyRegistry and register the core strategies
  const boxSelectionRegistry = new BoxSelectionStrategyRegistry();
  for (const strategy of createCoreBoxSelectionStrategies()) {
    boxSelectionRegistry.register(strategy);
  }

  const eventEmitter: EventEmitter = new EventEmitterImpl();
  // A mode that writes features is entered only while a layer can be written.
  // getWritableLayerId is defined below; the closure reads it only when a mode is set
  const modeManager: ModeManager = new ModeManagerImpl(store, {
    canEnter: (handler) => !handler.writesFeatures || getWritableLayerId() !== '',
  });

  // Create the snapping service (enabled by default, tolerance 10px, temporarily disabled
  // with Alt). The candidates come from the built-in providers (the vertices and edges of the
  // Store); the snap providers of the extensions are added through the extension host.
  const snapOptions: ResolvedSnapOptions = {
    ...DEFAULT_SNAP_OPTIONS,
    ...options.snap,
    // kinds is nested, so copy it (so that the default object is not shared)
    kinds: resolveSnapKinds(options.snap?.kinds),
    guideStepDegrees: resolveGuideStepDegrees(options.snap?.guideStepDegrees),
  };
  // The registries of the extension points belong to this instance (nothing is module-level)
  const selectionScope = createSelectionScope({
    // The frame of a point spans its marker, as far as a click on it hits it (the reach of the
    // built-in type, or of an override of it for the points it keeps): a plain point has a
    // 16 px frame before the margin, and a larger marker a larger one
    defaultPointFrameExtent: (feature) =>
      extentOfReach(hitTestService.getStrategy?.(feature.type)?.reachPx?.(feature) ?? 0),
    builtInPointFrameExtent: (feature) =>
      extentOfReach(
        feature.type === 'Point' || feature.type === 'MultiPoint'
          ? builtInMarkerReachPx(feature)
          : 0,
      ),
  });
  const snapTargets = createSnapTargetsRegistry();
  // The messages table belongs to this instance as well
  const messages = resolveMessages(options.messages);

  const snapService: SnapService = createSnapService({
    store,
    // The candidates are found where they are drawn
    spatialIndex: drawnIndex,
    snapTargets,
    eventEmitter,
    options: snapOptions,
    guide: { messages },
  });

  // Create the AutoNameGenerator
  const autoNameGenerator = new AutoNameGenerator(store, options.autoName);

  /**
   * Whether the Store holds a layer: the first one of the stacking order that is there, and the
   * layers only when the order names none
   */
  const holdsLayer = (document: typeof store): boolean => {
    for (const id of document.getLayerOrder()) if (document.getLayer(id)) return true;
    return document.listLayers().length > 0;
  };
  // Create the default layer (only when initDefaultLayer !== false, and the Store holds no layer)
  let activeLayerId: string;
  if (options.initDefaultLayer !== false && !holdsLayer(store)) {
    const defaultLayerName = autoNameGenerator.generateLayerName();
    const defaultLayer: Layer = {
      id: 'default-layer',
      name: defaultLayerName,
      visible: true,
      locked: false,
      opacity: 1.0,
      styleRule: undefined,
      metadata: undefined,
    };
    store.createLayer(defaultLayer);
    activeLayerId = 'default-layer';
  } else {
    // Creating the layers is the responsibility of the application, or the Store holds them
    // The initial value is an empty string (it is set later)
    activeLayerId = '';
  }

  // The ID of everything the engine creates: the generator of the application, or a ULID
  const generateId = options.generateId;
  const generateFeatureId = generateId ? () => generateId() : createId;

  const setActiveLayerId = (id: string): void => {
    if (store.getLayer(id)) {
      activeLayerId = id;
    }
  };

  const getActiveLayerId = (): string => {
    // If the active layer was deleted, make the first layer active
    if (!store.getLayer(activeLayerId)) {
      const layers = store.listLayers();
      if (layers.length > 0) {
        activeLayerId = layers[0].id;
      }
    }
    return activeLayerId;
  };

  const getWritableLayerId = (): string => resolveWritableLayerId(store, getActiveLayerId());

  return {
    map,
    store,
    exposedStore,
    spatialIndex,
    sketches,
    fieldsOf,
    drawn,
    drawnIndex,
    hitTestService,
    anchorProjector,
    attachAnchorProjector,
    eventEmitter,
    modeManager,
    featureStyle,
    selectionStyle,
    renderingConfig,
    topology,
    trace,
    options: opts,
    messages,
    pixelRatio: options.pixelRatio,
    isExternalEntry: options.isExternalEntry,
    // The ratio of the map is the default: it follows a pixelRatio the map was created with
    pixelRatioSource: createPixelRatioSource(options.pixelRatio, () => map.getPixelRatio()),
    snapOptions,
    snapService,
    snapIndicator: createSnapIndicatorLook(),
    autoNameGenerator,
    boxSelectionRegistry,
    selectionScope,
    snapTargets,
    generateFeatureId,
    acceptedIds: createAcceptedIds(options.acceptsId),
    getCurrentLayerId: getActiveLayerId,
    setActiveLayerId,
    getActiveLayerId,
    getWritableLayerId,
  };
}
