// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * SelectionUIRenderer
 *
 * Draws the visual feedback of the selection state (the BoundingBox of each feature and of all of
 * them). The BoundingBox computation logic itself is separated into ./bounding-box.ts, and this
 * file concentrates on orchestrating the rendering and the application of the margin.
 *
 * The boxes are read from the boxes of the frames of the frame (`FrameBoxes`) when they are given:
 * the box of a feature a `transform` sketch moves is the box the document holds it in with its
 * corners and its center moved (`sketch/frame-boxes.ts`), a quad that leans as the feature turns,
 * and the box of all of them that box moved when one move moves every one of them. Without them,
 * the boxes are those of the features given.
 */

import type { ProjectionData } from 'maplibre-gl';
import type { SelectionUIConfig } from '../../../shared/config/selection.js';
import {
  applyMarginToBoundingBox,
  type CoordinateTransform,
  type ScreenPoint,
} from '../../../shared/math/index.js';
import type { StrokeStyle } from '../../../shared/types/style.js';
import type { Coordinate, Feature } from '../../../store/types.js';
import {
  boxSizesOf,
  longestSideOf,
  type MovingBox,
  type MovingSelection,
} from '../../motion-extents/aggregate-box.js';
import type { AnchoredOutlineRenderer } from '../../renderers/anchored-outline.js';
import type { StrokeRenderer } from '../../renderers/stroke.js';
import type { FrameBoxes } from '../../sketch/frame-boxes.js';
import { anchorElevationMeters, isAnchorActive, projectAnchorAt } from '../../terrain/anchor.js';
import { TerrainContext } from '../../terrain/context.js';
import { anchorGhostOpacity } from '../../terrain/occlusion.js';
import { computeBoundingBox, computeCombinedBoundingBox, hasZeroArea } from './bounding-box.js';
import type { SelectionExtensionRegistry } from './extension-registry.js';
import type { BoundingBoxCoords, FramePoint } from './types.js';

/** The frame of a single-coordinate feature: the corners on the screen around its anchor */
interface PointFrame {
  /** The position, `[lng, lat]` (the anchor of the outline) */
  anchor: Coordinate;
  /** Its height, in meters (0 without terrain) */
  elevationMeters: number;
  /** Its point on the screen, in CSS px */
  center: ScreenPoint;
  /** The corners of the frame on the screen, in CSS px (not closed) */
  corners: FramePoint[];
}

export class SelectionUIRenderer {
  readonly #strokeRenderer: StrokeRenderer;
  /** Draws the frames of points, which are figures of the screen */
  readonly #outlineRenderer: AnchoredOutlineRenderer;
  /** The Selection UI extension points of the draw instance this renderer belongs to */
  readonly #extensions: SelectionExtensionRegistry;
  /** The terrain state of the draw instance (an inactive one projects with the map) */
  readonly #terrain: TerrainContext;
  #config: SelectionUIConfig;
  #transform: CoordinateTransform | null = null;
  #projectionData: ProjectionData | null = null;

  constructor(
    strokeRenderer: StrokeRenderer,
    outlineRenderer: AnchoredOutlineRenderer,
    config: SelectionUIConfig,
    extensions: SelectionExtensionRegistry,
    terrain: TerrainContext = new TerrainContext(),
  ) {
    this.#strokeRenderer = strokeRenderer;
    this.#outlineRenderer = outlineRenderer;
    this.#config = config;
    this.#extensions = extensions;
    this.#terrain = terrain;
  }

  /** The selection extension points of the draw instance this renderer belongs to */
  get extensions(): SelectionExtensionRegistry {
    return this.#extensions;
  }

  /**
   * The boxes of the features themselves, as they are given: what the frames are drawn from when
   * no boxes of the frame are given
   */
  #ownBoxes(): FrameBoxes {
    return {
      movedOf: () => null,
      movedAlone: () => false,
      heldOf: (feature) => computeBoundingBox(feature, this.#extensions),
      boxOf: (feature) => computeBoundingBox(feature, this.#extensions),
      wholeOf: (features) => computeCombinedBoundingBox([...features], this.#extensions),
      wholeTurns: () => false,
    };
  }

  /** Compute the BoundingBox of a feature (also usable from outside) */
  computeFeatureBoundingBox(feature: Feature): BoundingBoxCoords | null {
    return computeBoundingBox(feature, this.#extensions);
  }

  /** Compute the combined BoundingBox of several features (also usable from outside) */
  computeCombinedFeatureBoundingBox(features: Feature[]): BoundingBoxCoords | null {
    return computeCombinedBoundingBox(features, this.#extensions);
  }

  setTransform(transform: CoordinateTransform): void {
    this.#transform = transform;
  }

  setProjectionData(projectionData: ProjectionData): void {
    this.#projectionData = projectionData;
  }

  updateConfig(config: SelectionUIConfig): void {
    this.#config = config;
  }

  /**
   * Draw the UI of the selected features, from the boxes of their frames in this frame (those of
   * the features given when omitted); while a sketch moves rows of them (`moving`), the box of all
   * of them from the target of the aggregates, and no frame of those framed from their rows
   */
  draw(
    features: Feature[],
    zoom: number,
    frames: FrameBoxes = this.#ownBoxes(),
    moving: MovingSelection | null = null,
  ): void {
    if (features.length === 0) return;

    // A single selection
    if (features.length === 1) {
      const feature = features[0];
      const bbox = frames.boxOf(feature);
      if (bbox && hasZeroArea(bbox)) {
        if (moving?.framed.has(feature.id)) return;
        this.#drawPointBoundingBox(feature, bbox.center, zoom);
      } else {
        this.#drawBoundingBoxWithMargin(frames.wholeOf(features), zoom, moving?.whole);
      }
      return;
    }

    // A multi-selection: the individual bboxes + the combined bbox
    for (const feature of features) {
      if (moving?.framed.has(feature.id)) continue;
      this.#drawMemberBoundingBox(feature, zoom, frames);
    }
    this.#drawBoundingBoxWithMargin(frames.wholeOf(features), zoom, moving?.whole);
  }

  /**
   * Draw the UI of a selection of many features whose rows are framed on the GPU: the frame of
   * each feature given (the ones framed from their features), as for a selection of several, and
   * the frame of every feature selected, from the box of all of them (`bbox`, as
   * computeCombinedBoundingBox gives it, its corners moved while a sketch moves them; no such
   * frame when it is null). The features given are framed from the boxes of their frames in this
   * frame (those of the features when omitted), as for several. While a sketch moves rows of them
   * (`moving`), the frame of all of them is drawn from the target of the aggregates.
   */
  drawMany(
    features: readonly Feature[],
    bbox: BoundingBoxCoords | null,
    zoom: number,
    frames: FrameBoxes = this.#ownBoxes(),
    moving: MovingBox | null = null,
  ): void {
    for (const feature of features) this.#drawMemberBoundingBox(feature, zoom, frames);
    this.#drawBoundingBoxWithMargin(bbox, zoom, moving);
  }

  /**
   * Draw the frames of features of the sets framed in a color, one at a time: the frame of each
   * feature as for a selection of several (the frame of a point for a feature of no extent, else
   * its box, from the boxes of the frames of the frame when given), in the color given with it,
   * solid, with the width and the margin given (CSS px)
   */
  drawSetFrames(
    entries: readonly { readonly feature: Feature; readonly color: readonly number[] }[],
    style: { readonly width: number; readonly margin: number },
    zoom: number,
    frames: FrameBoxes = this.#ownBoxes(),
  ): void {
    for (const { feature, color } of entries) {
      const stroke: StrokeStyle = {
        width: style.width,
        color: [color[0], color[1], color[2], 1],
        opacity: 1,
        lineStyle: 'solid',
      };
      const bbox = frames.boxOf(feature);
      if (!bbox) continue;
      if (hasZeroArea(bbox)) {
        this.#drawPointBoundingBox(feature, bbox.center, zoom, style.margin, stroke);
      } else {
        this.#strokeBoundingBox(this.#applyMargin(bbox, zoom, style.margin), zoom, stroke);
      }
    }
  }

  /**
   * Draw the box of a set framed in a color: a box `[west, south, east, north]` with the margin
   * given (CSS px), in the color given, with the width and the dashes given, and no handle; or, with
   * `corners` (top left, top right, bottom right, bottom left, one pair after the other), the quad
   * of those corners in its place. While a sketch moves rows of the set (`moving`), the box is
   * drawn from the target of the aggregates
   */
  drawSetBox(
    box: readonly [number, number, number, number],
    color: readonly number[],
    style: { readonly width: number; readonly margin: number; readonly dash: readonly number[] },
    zoom: number,
    corners?: ArrayLike<number> | null,
    moving?: MovingBox | null,
  ): void {
    const [west, south, east, north] = box;
    const at = corners ?? [west, north, east, north, east, south, west, south];
    const bbox: BoundingBoxCoords = {
      topLeft: [at[0], at[1]],
      topRight: [at[2], at[3]],
      bottomRight: [at[4], at[5]],
      bottomLeft: [at[6], at[7]],
      center: [(west + east) / 2, (south + north) / 2],
    };
    const stroke: StrokeStyle = {
      width: style.width,
      color: [color[0], color[1], color[2], 1],
      opacity: 1,
      lineStyle: 'dashed',
      dashArray: [...style.dash],
    };
    if (moving && this.#strokeMoving(moving, bbox, zoom, style.margin, stroke)) return;
    this.#strokeBoundingBox(this.#applyMargin(bbox, zoom, style.margin), zoom, stroke);
  }

  /** The configuration the frames are drawn with */
  get config(): SelectionUIConfig {
    return this.#config;
  }

  /**
   * Draw the frame of one feature of a selection of several: the frame of a point for a feature
   * of no extent, else its box with the margin
   */
  #drawMemberBoundingBox(feature: Feature, zoom: number, frames: FrameBoxes): void {
    const bbox = frames.boxOf(feature);
    if (!bbox) return;
    if (hasZeroArea(bbox)) {
      this.#drawPointBoundingBox(feature, bbox.center, zoom);
    } else {
      this.#strokeBoundingBox(this.#applyMargin(bbox, zoom), zoom);
    }
  }

  /**
   * Draw the BoundingBox with a margin: the frame of a single selection, and the combined frame
   * of a multi-selection
   *
   * The combined frame is the box the resize and rotate handles are placed on
   * (computeCombinedBoundingBox, where a point counts by its coordinate, with the same margin as
   * the handles), so its corners are the corner handles on every map. It is drawn on the map like
   * any frame with an area, so the far side of the globe clips it as it clips the features. While a
   * sketch moves rows selected, it is the box of the aggregate (`moving`), as its handles are.
   */
  #drawBoundingBoxWithMargin(
    bbox: BoundingBoxCoords | null,
    zoom: number,
    moving?: MovingBox | null,
  ): void {
    if (!bbox) return;
    const { margin, stroke } = this.#config.boundingBox;
    if (moving && this.#strokeMoving(moving, bbox, zoom, margin, stroke)) return;
    this.#strokeBoundingBox(this.#applyMargin(bbox, zoom), zoom);
  }

  /**
   * Stroke the box of an aggregate read from the target of the aggregates (`StrokeRenderer.drawBox`),
   * widened by a margin (CSS px)
   *
   * @param estimate The box as the CPU estimates it
   * @returns Whether it is drawn (the estimate is drawn when it is not)
   */
  #strokeMoving(
    { box, segmentLength }: MovingBox,
    estimate: BoundingBoxCoords,
    zoom: number,
    margin: number,
    stroke: StrokeStyle,
  ): boolean {
    const sizes = boxSizesOf(zoom, margin);
    return this.#strokeRenderer.drawBox(
      box,
      { path: 'box', sizes, segmentLength, longest: longestSideOf(estimate, sizes) },
      stroke,
      zoom,
      this.#projectionData ?? undefined,
    );
  }

  /**
   * Draw the BoundingBox of a single-coordinate feature (expanding the extent of the
   * point frame by the margin)
   *
   * The half width and half height of the frame can be registered per type
   * (SelectionExtensionRegistry.resolvePointFrameCorners), as an outline or as an extent.
   * Without a registration it is the extent of the marker of a built-in point, else a 12px
   * square. The
   * zero-area treatment itself does not change, so no resize / rotate handle appears for
   * a feature that passes through here.
   *
   * The coordinate received is the center of the bbox (features other than Point can be
   * zero-area too, e.g. a MultiPoint with a single point, so coordinates must not be
   * treated as a Coordinate).
   *
   * The frame is a figure of the screen laid around the point as its marker is (see
   * #pointFrame): it is seen where the marker is seen, and faint where the terrain makes the
   * marker faint.
   */
  #drawPointBoundingBox(
    feature: Feature,
    coord: Coordinate,
    zoom: number,
    margin = this.#config.boundingBox.margin,
    stroke = this.#config.boundingBox.stroke,
  ): void {
    const frame = this.#pointFrame(feature, coord, margin);
    const projectionData = this.#projectionData;
    if (!frame || !projectionData) return;
    const { x, y } = frame.center;
    this.#outlineRenderer.draw(
      [coord[0], coord[1]],
      frame.elevationMeters,
      frame.corners.map((corner) => ({ x: corner.x - x, y: corner.y - y })),
      stroke,
      anchorGhostOpacity(this.#terrain, coord[0], coord[1]),
      zoom,
      projectionData,
    );
  }

  /**
   * The frame of a single-coordinate feature: the extent of its marker + the margin, on the
   * screen around the point
   *
   * The center is projected on the CPU as the marker is drawn: at the elevation of the point
   * (`anchorElevationMeters`), with the anchor projection while the terrain is on and with the
   * map's projection otherwise. The corners stay on the screen; the frame is drawn around the
   * point projected in the shader, the way the marker is, so it is never carried back onto the
   * map.
   *
   * @returns null when the point cannot be projected (behind the camera)
   */
  #pointFrame(feature: Feature, coord: Coordinate, margin: number): PointFrame | null {
    const transform = this.#transform;
    if (!transform) return null;
    const terrain = this.#terrain;
    const elevationMeters = anchorElevationMeters(terrain, coord[0], coord[1]);
    const center = isAnchorActive(terrain)
      ? projectAnchorAt(terrain, coord[0], coord[1], elevationMeters)
      : transform.project(coord);
    if (!center) return null;
    const corners = this.#extensions.resolvePointFrameCorners(feature, center, margin);
    return { anchor: coord, elevationMeters, center, corners };
  }

  // ---------------- helpers ----------------

  #applyMargin(
    bbox: BoundingBoxCoords,
    zoom: number,
    margin = this.#config.boundingBox.margin,
  ): BoundingBoxCoords {
    if (!this.#transform) return bbox;
    return {
      ...applyMarginToBoundingBox(bbox, margin, this.#transform, zoom),
      center: bbox.center,
    };
  }

  #strokeBoundingBox(
    bbox: BoundingBoxCoords,
    zoom: number,
    stroke = this.#config.boundingBox.stroke,
  ): void {
    const corners: Coordinate[] = [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft];
    this.#strokePath([...corners, bbox.topLeft], zoom, stroke);
  }

  /**
   * Draw the frame
   *
   * The frame follows the ground: the elevation of every point of the path is looked up with
   * the same function as the handles, so the corners of the frame match the corner handles and
   * never drift from the position that can be grabbed.
   */
  #strokePath(coords: Coordinate[], zoom: number, stroke = this.#config.boundingBox.stroke): void {
    this.#strokeRenderer.draw(
      coords,
      stroke,
      { widthUnit: 'pixels', closed: true, followTerrain: true },
      zoom,
      this.#projectionData ?? undefined,
    );
  }
}
