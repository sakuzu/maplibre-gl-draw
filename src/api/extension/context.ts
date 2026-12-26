// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The contexts an extension works through
 *
 * Each kind of extension receives one narrow context with only what that kind needs. Every
 * type a context holds is part of the public API and follows semver.
 */

import type { Position } from 'geojson';
import type { BBox } from '../../geometry/types.js';
import type { Store } from '../../store/built-in/types.js';
import type { DatasetRow } from '../datasets.js';
import type { Draw } from '../draw.js';
import type { DrawingResource } from '../drawing.js';
import type { DrawEvents, ScreenPoint } from '../events.js';
import type { ExtensionsCollections } from '../extensions.js';
import type { Feature, FeatureInput, FeatureType, Layer } from '../model.js';
import type { SelectionStyleOptions } from '../options.js';
import type { Mode, SnapResult } from '../state.js';
import type { Hit } from './provider.js';

/** The positions and the heights on the terrain, for placing things on it. */
export interface TerrainAnchors {
  /**
   * The point on the screen of a position lifted to the ground.
   *
   * @returns The point, or `null` when the terrain is off or not ready, or the map is drawn as a
   *   globe: `map.project` gives the point then
   */
  project(lngLat: Position): ScreenPoint | null;
  /**
   * The height of the ground at a position.
   *
   * @returns The height in meters; 0 when the terrain is off
   */
  getElevationMeters(lngLat: Position): number;
  /**
   * The opacity for a mark at a position: lower when the terrain hides it from the camera.
   *
   * @returns A value from 0 to 1; 1 when the terrain is off
   */
  getOpacity(lngLat: Position): number;
  /** A number that changes whenever the heights `getElevationMeters` returns may have changed. */
  getRevision(): number;
}

/**
 * The automatic names of new features, layers and groups.
 *
 * The number of a name is never used twice while the document is open: the numbers this
 * instance gave are kept, so that a name deleted ("Point 7") is not given again. When a document
 * is opened (loaded, or read into the Store), the numbers start after the largest number of the
 * automatic names it holds.
 */
export interface NameGenerator {
  /**
   * The next name for a type.
   *
   * @returns The name, or `undefined` for a feature when automatic names are off
   */
  next(type: FeatureType | 'Layer' | 'Group'): string | undefined;
}

/** The conversion between positions on the map and points on the screen. */
export interface ScreenContext {
  /** The point on the screen of a position. */
  project(lngLat: Position): ScreenPoint;
  /** The position on the map of a point on the screen. */
  unproject(point: ScreenPoint): Position;
  /**
   * The extent on the screen, in pixels, of the feature given, as it is given (a feature of
   * `draw.rendered` where it is drawn, see {@link SketchesCollection}); a feature off the screen
   * still has one.
   *
   * @returns The corners of the extent, or `null` when the feature has nothing to draw
   */
  getBounds(feature: Feature): { min: ScreenPoint; max: ScreenPoint } | null;
  /**
   * The outline of the selection frame of the feature given on the screen, in pixels, as it is
   * given (see {@link SketchesCollection}), without the
   * margin the frame is drawn with (`selectionStyle.boundingBox.margin`): its four corners in
   * the order top left, top right, bottom right, bottom left of the shape as it stands
   * unturned. It answers for every type: an image and any other turned shape give the turned
   * corners, a line or an area the corners of its extent, a point the square its marker
   * spans (its radius and its outline), and a custom type the corners of its `getOutline`, or of
   * its `getBounds` when it has none. A feature
   * off the screen still has one. The engine draws the frame with every edge moved the margin
   * outward from these corners.
   *
   * A custom type must not call it for its own features from its `getOutline` or `getBounds`, which
   * it calls.
   *
   * @returns The four corners, or an empty array when the feature has nothing to draw
   */
  getOutline(feature: Feature): ScreenPoint[];
  /** The zoom of the map */
  readonly zoom: number;
  /** The pixel ratio the drawing uses */
  readonly pixelRatio: number;
}

/**
 * What every context of an extension has: the public API, the Store, the events, the
 * terrain, the automatic names, the screen and a way to redraw, the shape being drawn, and the
 * hit testing and the snapping.
 */
export interface ExtensionContext {
  /** The whole public API; an extension reads and writes the document through it */
  readonly draw: Draw;
  /**
   * The Store of the document, the one `draw.getStore()` returns: for an extension that writes
   * into the document a change made outside this instance (one it read from elsewhere, or a
   * large document built in a Worker), with the source `'remote'`. A
   * write to it does not go through the checks of read-only and the locks, so an edit of the
   * user, and the writing back of the values a change had before, go through `draw` instead;
   * the state of this client is read through `draw` too
   */
  readonly store: Store;
  /**
   * Subscribes to an event, with the same names as `draw.on`. The subscription ends by itself
   * when the extension is removed.
   *
   * @returns The function that unsubscribes
   */
  on<K extends keyof DrawEvents>(event: K, listener: (payload: DrawEvents[K]) => void): () => void;
  /** Unsubscribes from an event. */
  off<K extends keyof DrawEvents>(event: K, listener: (payload: DrawEvents[K]) => void): void;
  /**
   * Subscribes to the next occurrence of an event only.
   *
   * @returns The function that unsubscribes before it occurs
   */
  once<K extends keyof DrawEvents>(
    event: K,
    listener: (payload: DrawEvents[K]) => void,
  ): () => void;
  /** The positions and the heights on the terrain */
  readonly terrain: TerrainAnchors;
  /** The automatic names of new features, layers and groups */
  readonly names: NameGenerator;
  /** The conversion between the map and the screen */
  readonly screen: ScreenContext;
  /**
   * Asks for the features to be drawn again, and for the files of the images that no
   * {@link FileProvider} gave.
   *
   * @param filter - Only the features of this type, or with these IDs; every feature when it
   *   is left out
   */
  invalidate(filter?: { type?: string; ids?: string[] }): void;
  /**
   * The shape the current drawing mode is drawing: the same object as `draw.drawing`, to place,
   * finish, cancel, undo and redo its vertices
   */
  readonly drawing: DrawingResource;
  /**
   * The topmost feature or dataset row at a point on the screen, the features as they are
   * drawn (with the sketches, see {@link SketchesCollection}).
   *
   * @param options - `tolerancePx` is how far from the point a hit may be, in pixels;
   *   `exceptIds` are the IDs of the features not to hit, whose companions are not hit
   *   either, so that what lies under them is hit (a feature being dragged that must not hit
   *   itself); `datasets` false hits no row of a dataset but the feature under it (the rows
   *   are hit when it is left out)
   * @returns What was hit, or `null`
   */
  hitTest(
    point: ScreenPoint,
    options?: { tolerancePx?: number; exceptIds?: ReadonlySet<string>; datasets?: boolean },
  ): Hit | null;
  /**
   * Where a point on the screen snaps to, the features as they are drawn (see
   * {@link SketchesCollection}); its own position when nothing is snapped to.
   */
  snap(point: ScreenPoint): SnapResult;
}

/**
 * The context of a plugin.
 */
export interface PluginContext extends ExtensionContext {
  /**
   * The same collections as `draw.extensions`. What a plugin adds through them is removed by
   * itself when the plugin is removed.
   */
  readonly extensions: ExtensionsCollections;
}

/**
 * The context of a mode.
 */
export interface ModeContext extends ExtensionContext {
  /**
   * Changes the mode.
   *
   * @returns False when the mode cannot be entered now
   */
  setMode(mode: Mode): boolean;
  /**
   * Creates a feature the way the built-in modes do: the writable layer, the ID, the
   * automatic name and the reference zoom follow the same rules.
   *
   * @returns The new feature, or `null` when it is refused (read-only, a lock)
   */
  commitFeature(input: FeatureInput): Feature | null;
  /** Shows the shape being drawn before it is created. */
  readonly preview: {
    /**
     * Shows this shape as the one being drawn.
     *
     * @param options - `confirmedVertices` is how many vertices from the start are placed:
     *   the line up to them is drawn solid and the rest, up to the pointer, dashed (every
     *   vertex when it is left out); `highlightVertex` is the index of a vertex drawn
     *   highlighted, such as the first vertex of an area the next click would close
     */
    set(
      feature: FeatureInput,
      options?: { confirmedVertices?: number; highlightVertex?: number },
    ): void;
    /** Stops showing it */
    clear(): void;
  };
  /** The cursor of the map. */
  readonly cursor: {
    /** Sets the cursor, as a CSS cursor value */
    set(cursor: string): void;
    /**
     * Goes back to the cursor of the mode: the one it set in `onEnter`, or the cursor of the
     * map when it set none there. The cursor the mode set is taken back when it is left.
     */
    reset(): void;
  };
  /** The look of the selected features. */
  readonly selectionStyle: Required<SelectionStyleOptions>;
  /**
   * The layer a new feature goes into: the active layer when it can be written (it exists,
   * is visible, is not locked and not hidden on this client), otherwise the first layer that
   * can.
   *
   * @returns The layer, or `null` when no layer can be written
   */
  getWritableLayer(): Layer | null;
  /**
   * The rows of the datasets that a shape can trace along, within an extent. Empty when
   * snapping to the datasets is off.
   *
   * @param bbox - The extent, as `[west, south, east, north]` in degrees
   * @returns The rows, each with the ID of its dataset and its index there; the dataset finds
   *   a row by the ID of a snapping target with `draw.datasets.get(datasetId).findRow(id)`
   */
  listTraceRows(bbox: BBox): { datasetId: string; rowIndex: number; row: DatasetRow }[];
}

/** What a hit test of a custom feature type or a companion receives. */
export interface HitTestContext {
  /** The point on the screen */
  point: ScreenPoint;
  /** The position on the map */
  lngLat: Position;
  /** How far from the point a hit may be, in pixels */
  tolerancePx: number;
  /** The conversion between the map and the screen */
  screen: ScreenContext;
}

/** What a provider of snapping candidates receives. */
export interface SnapContext {
  /** The point on the screen */
  point: ScreenPoint;
  /** The position on the map */
  lngLat: Position;
  /** How far from the point a candidate may be, in pixels */
  tolerancePx: number;
  /** The conversion between the map and the screen */
  screen: ScreenContext;
  /** The IDs of the features that must not be snapped to, such as the one being drawn */
  exceptIds: ReadonlySet<string>;
}
