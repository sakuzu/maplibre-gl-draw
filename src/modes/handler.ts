// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The modes of the engine: the handler the mode manager runs and the context it hands to the
 * modes that are built in without the extension contract (select and image)
 *
 * The modes of the extension contract reach the engine through the bridge of
 * `api/impl/input.ts`, which turns them into handlers of this shape.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import type { IdSet } from '../api/model.js';
import type {
  DragNormalizedEvent,
  KeyNormalizedEvent,
  MouseNormalizedEvent,
} from '../dispatcher/types.js';
import type { Mode } from '../store/types.js';
import type { DragLeave } from './select/drag/operation.js';

/**
 * An input whose coordinates go through snapping, as asked about by
 * {@link EngineModeHandler.isSnapEnabledFor}.
 *
 * Corresponds one to one with the inputs whose coordinates InputRouter passes through snapping
 * (click / mousemove / dragstart / dragmove / dragend).
 *
 * @internal
 */
export type SnapInputKind = 'click' | 'mousemove' | 'dragstart' | 'dragmove' | 'dragend';

/**
 * What the select mode asks the plugins: the interaction hooks of the installed plugins, in
 * the order they were added. A plugin that throws is reported and skipped.
 *
 * @internal
 */
export interface PluginInteractions {
  /**
   * Narrows the features a click or a box would select: a set of them, read without an array of
   * them (the candidates themselves when no plugin narrows them)
   */
  filterSelectionCandidates(candidateIds: IdSet): IdSet;
  /** Offers a click on a feature to the plugins; true when one consumed it */
  handleFeatureClick(featureId: string, event?: MouseNormalizedEvent): boolean;
  /** Offers a double click on a feature to the plugins; true when one consumed it */
  handleFeatureDoubleClick(featureId: string, event?: MouseNormalizedEvent): boolean;
  /** Whether a plugin is in the middle of an interaction of its own */
  isPluginInteracting(): boolean;
  /** Asks the plugins to finish their interaction */
  finishPluginInteraction(): void;
  /** Asks the plugins to abandon their interaction */
  cancelPluginInteraction(): void;
  /** The element of the interaction in progress, where a click inside is not a click outside */
  getPluginInteractionContainer(): HTMLElement | null;
  /** Tells the plugins that a drawing committed a feature */
  notifyFeatureCreated(featureId: string): void;
}

/**
 * What writes patches to features as `features.update` writes them: the writes of the drags of
 * vertices and of handles, when they are let go of
 *
 * @internal
 */
export interface FeaturePatches {
  /**
   * Checks a patch for a feature as `features.update` does
   *
   * @throws `DrawError` with the code `invalidInput` for a wrong patch
   */
  check(
    feature: import('../store/types.js').Feature,
    patch: import('../api/model.js').FeaturePatch,
  ): void;
  /**
   * Writes patches to features as `features.update` writes each, in one transaction, as the
   * operation of the number given. The edits under way are applied first to each
   * feature, and the patch of each is then made from the feature as it is (`patchOf`; null
   * writes nothing to it). A feature that is not there or is locked, and every feature of a
   * read-only document, is not written
   *
   * @returns How many features were written
   * @throws `DrawError` with the code `invalidInput` for a wrong patch (nothing is written)
   */
  write(
    featureIds: Iterable<string>,
    patchOf: (
      feature: import('../store/types.js').Feature,
    ) => import('../api/model.js').FeaturePatch | null,
    options: { readonly operationId: number },
  ): number;
}

/**
 * The services of the draw instance an engine mode works with, passed to
 * {@link EngineModeHandler.onStart}.
 *
 * Note: the redraw is triggered automatically by RenderCoordinator subscribing to Store changes,
 *       so a mode does not need to call requestRepaint() explicitly.
 *
 * @internal
 */
export interface EngineModeContext {
  /** The map the draw instance is attached to */
  map: MapLibreMap;
  /**
   * The anchor projection of the draw instance, which the hit testing of the selection projects
   * through while the terrain is on (it returns null otherwise)
   */
  anchorProjector: import('../shared/math/transform.js').AnchorProjector;
  /** The Store of the document; a mode writes features through it */
  store: import('../store/document-access.js').InstanceDocument;
  /**
   * The bulk edits of the instance, which write any number of features in parts, one edit at a
   * time (the Delete key deletes the selection with them)
   */
  bulkEdits: import('../operations/bulk-work.js').BulkEditStarter;
  /**
   * What starts the moves, rotations and scalings of features as `features.translate`, `rotate`
   * and `scale` do: a drag of the selection writes so when it is let go of
   */
  transforms: import('../operations/bulk-transform.js').TransformStarter;
  /**
   * What writes a patch to a feature as `features.update` writes it: a drag of a handle that
   * gives a patch writes so when it is let go of
   */
  patches: FeaturePatches;
  /**
   * The sketches of the instance: a drag of the selection draws the features it moves with one,
   * without writing them, until it is let go of
   */
  sketches: import('../view/sketch/sketches.js').Sketches;
  /**
   * The features as they are drawn, with the sketches applied: a drag of a handle gives the
   * feature drawn so to the extension that makes its patch; a drag of a midpoint starts on the
   * segment as the document holds it on a feature another sketch moves (the sketches applied to
   * it, `sketches`); no drag of vertices takes a feature another sketch gives a geometry to
   * (`givesGeometry`); the handles of a few features selected are hit where their frames are drawn
   * (`frameBoxes`)
   */
  drawn: Pick<
    import('../view/sketch/drawn-shapes.js').DrawnShapes,
    'over' | 'givesGeometry' | 'frameBoxes'
  >;
  /**
   * The queries of the spatial index of the document (it is derived from the Store, so a mode only
   * reads it): what reads the document, such as the shared vertices of a drag of vertices
   */
  spatialIndex: import('../store/spatial/spatial-index.js').SpatialQuery;
  /**
   * The index of the shapes as they are drawn: the box selection finds the features where they are
   * drawn in it. The index of the document is read when it is left out
   */
  drawnIndex?: import('../view/sketch/drawn-hits.js').DrawnIndex;
  /** The hit test of the features of the Store alone */
  hitTestService: import('../dispatcher/hit-test/service.js').HitTestService;
  /**
   * Returns the foreground hit in the visual stacking order (unified z traversal)
   *
   * Traverses the features of the Store and the datasets in a single
   * stacking order. Selection, drag and cursor decisions use this one (`hitTestService.hitTest`
   * looks only at the Store, so it would grab a feature that is occluded by a dataset).
   */
  hitTestTopmost: import('../dispatcher/hit-test/topmost.js').HitTestTopmost;
  /**
   * The reading of the selection the selection UI is drawn from, when many features are selected
   * and the layers are drawn from their rows: the pointer over the selection is answered from it,
   * without the features selected being read. Null when a few are selected, or the layers are not
   * drawn from their rows (or when it is omitted): the features selected are read then
   */
  getManySelection?(): import('../view/ui/bulk-selection.js').ManySelection | null;
  /**
   * The boxes of the frames of a few features selected as they are drawn now, read for all of them
   * at once while a sketch moves them. Null when the layers are not drawn from their rows, or not
   * yet (or when it is omitted): the boxes are worked out from the features then
   */
  getSelectionFrames?(
    features: readonly import('../store/types.js').Feature[],
  ): import('../view/sketch/frame-boxes.js').FrameBoxes | null;
  /**
   * Provider of the companion rendering and the companion hits (the ones of this draw instance)
   *
   * Used to return a consumed companion hit to the provider.
   */
  featureCompanions: import('../view/feature-companion.js').FeatureCompanionRegistry;
  /**
   * The selection scope of this draw instance (the extension points of the custom feature
   * types, the auxiliary handles and the thinned handle sets)
   *
   * The same object the CustomLayer draws the selection UI with, so hit testing and rendering
   * agree, and a second draw instance on the page never takes part.
   */
  selectionScope: import('../view/ui/selection-scope.js').SelectionScope;
  /**
   * The position of the click being handled, or null outside a click (a mode entered from a
   * listener of a click reads where it was)
   */
  getClickPosition?(): [number, number] | null;
  /** The emitter of the signals of the engine (the drag, the image request) */
  eventEmitter: import('../shared/utils/event-emitter.js').EventEmitter;
  /** The resolved colors and sizes of the selection UI */
  selectionStyle: import('../shared/config/selection.js').SelectionUIConfig;
  /**
   * Topology configuration (simultaneous movement of shared vertices, and so on)
   *
   * When omitted, it is treated as the default value (everything disabled).
   */
  topology?: import('../shared/config/topology.js').TopologyConfig;
  /**
   * Trace configuration (whether edge tracing is enabled or disabled)
   *
   * When omitted, it is treated as the default value (enabled). It is the same object that
   * `draw.options.update` rewrites, so a switch at runtime takes effect on the very next input.
   */
  trace?: import('../shared/config/trace.js').TraceConfig;
  /**
   * The resolved snapping options
   *
   * Read so that the simultaneous movement of shared vertices shares the "modifier key for
   * temporary disabling" with snapping. When snapping is not configured, it is omitted and
   * the default 'alt' is assumed.
   */
  snapOptions?: import('../snapping/types.js').ResolvedSnapOptions;
  /** Generates the default name of a new feature (such as "Polygon 3") */
  autoNameGenerator: import('../shared/utils/name-generator.js').AutoNameGenerator;
  /** The box selection strategies by feature type */
  boxSelectionRegistry: import('../dispatcher/hit-test/box-strategy.js').BoxSelectionStrategyRegistry;
  /** The interaction hooks of the plugins (omitted when none are set up) */
  plugins?: PluginInteractions;
  /** Requests a mode change, as `draw.setMode` does (the same refusals apply) */
  setMode: (mode: Mode) => void;
  /** Generates a new unique feature id */
  generateFeatureId: () => string;
  /**
   * Gets the ID of the writable layer, the layer that new features are written into
   *
   * The active layer when it exists, is not locked, is visible and is not locally hidden,
   * otherwise the first such layer from the back, otherwise an empty string. A mode reads it when it
   * commits a feature; when it is an empty string the mode must not create the feature: it
   * discards the drawing (clears the tentative state) and returns to select.
   */
  getCurrentLayerId: () => string;
  /**
   * Whether the line widths of the features a drawing mode creates follow the zoom (the
   * `scaleWithZoom` option of the instance)
   *
   * When it is true, a mode writes the zoom of the commit into `properties` under
   * `maplibre-gl-draw:createdZoom`, and the widths of the feature grow and shrink with the map
   * from there. When it is false, it writes no created zoom and the widths stay the same on
   * the screen, unless the layer has a zoom of its own (`resolveCreatedZoom`).
   */
  scaleWithZoom: boolean;
}

/**
 * A mode as the mode manager runs it: it receives the normalized input while it is the
 * current mode. The context is passed in `onStart()`; every handler is optional. The
 * coordinates of the pointer events have already gone through snapping (see
 * `isSnapEnabledFor`).
 *
 * @internal
 */
export interface EngineModeHandler {
  /** The name the mode is registered under */
  readonly modeName: Mode;

  /**
   * Whether the mode writes new features into a layer
   *
   * A mode that declares true is entered only while a layer can be written (while
   * `EngineModeContext.getCurrentLayerId` returns a non-empty string); otherwise setMode is
   * ignored and the current mode is kept. The drawing modes declare it. The declaration does not remove
   * the check at commit time: the layer can stop being writable while the mode is active.
   */
  readonly writesFeatures?: boolean;

  /** Called when the mode becomes the current mode; keep the context for later */
  onStart?(context: EngineModeContext): void;

  /** Called when another mode replaces it or the draw instance is destroyed */
  onStop?(): void;

  /**
   * Takes features, or vertices of a feature, out of the drag of the mode going on
   * (`draw.drag.remove`); a mode without such drags leaves it out
   *
   * @param write - Whether they are written where the drag shows them first
   * @returns False when no drag goes on, or none of them is in it
   */
  takeOutOfDrag?(target: DragLeave, write?: boolean): boolean;

  /** Called on a click */
  onClick?(event: MouseNormalizedEvent): void;

  /**
   * Called on a double click
   * @returns returning true consumes the event (MapLibre does not zoom)
   */
  onDoubleClick?(event: MouseNormalizedEvent): boolean;

  /** Called on a mouse move */
  onMouseMove?(event: MouseNormalizedEvent): void;

  /**
   * Called on a mouse down
   * @returns returning true consumes the event (stops the propagation to MapLibre)
   */
  onMouseDown?(event: MouseNormalizedEvent): boolean | undefined;

  /** Called on a mouse up */
  onMouseUp?(event: MouseNormalizedEvent): void;

  /** Called when a drag starts */
  onDragStart?(event: DragNormalizedEvent): void;

  /** Called during a drag */
  onDragMove?(event: DragNormalizedEvent): void;

  /** Called when a drag ends */
  onDragEnd?(event: DragNormalizedEvent): void;

  /**
   * Called when a press ends without a release (a second finger touched the screen, or the
   * browser cancelled the touch)
   *
   * Nothing is decided: the mode abandons the press, restores what the press changed and
   * gives the pan back to MapLibre. It can arrive before onDragStart (a press that has not
   * become a drag yet). The coordinates are the last known position.
   */
  onDragCancel?(event: DragNormalizedEvent): void;

  /** Called on a key down (normalized) */
  onKeyDown?(event: KeyNormalizedEvent): void;

  /** Called on a key up (normalized) */
  onKeyUp?(event: KeyNormalizedEvent): void;

  /**
   * Called after an external state change
   *
   * Used to reset the internal state of the mode after an external state change
   * (a change applied from outside the mode) has been carried out.
   * Example: when the state is changed externally while drawing in the Circle mode,
   * the drawing state is reset.
   */
  onExternalStateChange?(): void;

  /**
   * Called after a selection change
   *
   * Used to update the internal state of the mode when the selection is changed from outside.
   */
  onSelectionChange?(): void;

  /**
   * Undoes a vertex while drawing
   *
   * Called when Cmd+Z/Ctrl+Z is pressed while drawing a LineString/Polygon.
   * @returns whether the undo was carried out
   */
  undoVertex?(): boolean;

  /**
   * Redoes a vertex that was undone
   *
   * Called when Cmd+Shift+Z/Ctrl+Y is pressed while drawing.
   * @returns whether the redo was carried out
   */
  redoVertex?(): boolean;

  /**
   * Returns the feature to prefer when snapping candidates are tied
   *
   * Read by InputRouter right before it passes the coordinates through snapping, and passed as
   * the preferFeature of SnapContext. A drawing mode returns the anchor of the trace (the
   * boundary it started tracing along), which prevents the snap target from jumping to another
   * feature whose coordinates overlap exactly.
   *
   * @returns the feature to prefer, or null if there is none
   */
  getSnapPreference?(): { featureId: string; datasetId?: string } | null;

  /**
   * Returns, per input type, whether snapping is to be applied
   *
   * Read by InputRouter right before it passes the coordinates through snapping. An input type
   * for which false is returned does not go through SnapService and reaches the mode with its
   * raw coordinates. When this is omitted (and when true is returned), snapping is applied as
   * before.
   *
   * The tolerance (10 pixels by default) is a value premised on "once per click", so in a
   * drag-driven drawing that passes several hundred points in a single stroke (freehand), the
   * intermediate sample points are pulled one after another to nearby vertices and a line drawn
   * straight ends up bent. A port that can be switched off per input type is provided so that
   * only the inside of the stroke can be let through untouched (the start point and the end
   * point can remain snapped).
   *
   * @param inputType the type of the input for which snapping is about to be applied
   * @returns true if snapping is to be applied
   */
  isSnapEnabledFor?(inputType: SnapInputKind): boolean;
}

/**
 * Creates a new {@link EngineModeHandler}; called every time the mode is entered.
 *
 * @internal
 */
export type EngineModeFactory = () => EngineModeHandler;
