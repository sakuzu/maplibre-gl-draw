// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Computing the selection bounding box
 *
 * Computes the bounding box in geographic coordinates uniformly for every feature type.
 * Used by hit testing.
 *
 * The basic policy (see docs/internals/architecture.md):
 * - Data and computation are in geographic coordinates
 * - Hit testing unprojects the click position and decides in geographic coordinates
 * - Only rendering converts into screen coordinates
 */

import type { SelectionUIConfig } from '../../shared/config/selection.js';
import type { CoordinateTransform } from '../../shared/math/index.js';
import { applyMarginToBoundingBox, clampCoordinate } from '../../shared/math/index.js';
import { nearestLongitude } from '../../shared/math/longitude.js';
import type { Coordinate, Feature } from '../../store/types.js';
import {
  type BoundingBoxCoords,
  computeBoundingBox,
  hasZeroArea,
  resolvePointFrameCornersWith,
  type SelectionExtensionRegistry,
} from './selection-ui/index.js';

/** Where a box is asked for: the zoom, and the longitude under the pointer it is compared with */
export interface GeoBoxPlace {
  readonly zoom: number;
  /** As `unproject` gives it, on any copy of the world */
  readonly pointerLng: number;
}

/**
 * Widens a box by the margin of the frame, for the test of a point against it and its handles
 *
 * The box is widened on the map plane, as its frame is drawn: a tilted map, the terrain and the
 * globe do not move the test away from what is on the screen. It is moved as a whole to the copy
 * of the world nearest to the pointer.
 */
export function widenBox(
  bbox: BoundingBoxCoords,
  margin: number,
  place: GeoBoxPlace,
): BoundingBoxCoords {
  const wide = applyMarginToBoundingBox(bbox, margin, place.zoom);
  const middle = (wide.topLeft[0] + wide.bottomRight[0]) / 2;
  const shift = nearestLongitude(middle, place.pointerLng) - middle;
  // The margin can pass a pole, and the map projects no latitude beyond it
  const at = ([lng, lat]: Coordinate): Coordinate => clampCoordinate([lng + shift, lat]);
  return {
    topLeft: at(wide.topLeft),
    topRight: at(wide.topRight),
    bottomRight: at(wide.bottomRight),
    bottomLeft: at(wide.bottomLeft),
    center: bbox.center,
  };
}

/**
 * Compute the bounding box with a margin of a feature in geographic coordinates
 *
 * Supports every feature type:
 * - Point: the icon size + the margin are computed in screen coordinates and converted
 *   into geographic coordinates
 * - LineString/Polygon: the margin is applied by applyMarginToBoundingBox
 *
 * @param feature The target feature
 * @param transform The coordinate transform
 * @param config The selection UI configuration
 * @param place The zoom and the pointer
 * @returns The bounding box with a margin in geographic coordinates, or null when it
 * cannot be computed, or when the feature is a point on the far side of the globe (its marker is
 * not drawn, and has no place on the screen)
 */
export function computeFeatureGeoBoundingBox(
  feature: Feature,
  transform: CoordinateTransform,
  config: SelectionUIConfig,
  place: GeoBoxPlace,
  extensions?: SelectionExtensionRegistry,
): BoundingBoxCoords | null {
  const margin = config.boundingBox.margin;

  // Compute the bbox for the selection UI (the draw instance's custom types included)
  const selectionBbox = computeBoundingBox(feature, extensions);
  if (!selectionBbox) return null;

  // Zero area (a single-coordinate feature such as Point) is expanded in pixels on screen
  if (hasZeroArea(selectionBbox)) {
    if (transform.isBeyondHorizon?.(selectionBbox.center)) return null;
    return computeSingleCoordGeoBoundingBox(
      feature,
      selectionBbox.center,
      transform,
      margin,
      place,
      extensions,
    );
  }

  // A bbox that has a size is expanded by the margin
  return widenBox(selectionBbox, margin, place);
}

/**
 * Whether a place is inside a frame drawn for the features selected
 *
 * The frames are the one around each feature and, of several, the one around all of them. The
 * frame of a point stands around its marker, so it can stick out of the one around all of them.
 *
 * @param place The place under the pointer, and the zoom
 * @param features The features selected
 * @param whole The box of all of them, widened ({@link widenBox})
 * @param transform The coordinate transform
 * @param config The selection UI configuration
 * @param extensions The draw instance's extension points (custom bounding boxes and point
 *   frame extents)
 */
export function isInsideFrames(
  place: { readonly lngLat: Coordinate; readonly zoom: number },
  features: Feature[],
  whole: BoundingBoxCoords,
  transform: CoordinateTransform,
  config: SelectionUIConfig,
  extensions?: SelectionExtensionRegistry,
): boolean {
  const { lngLat, zoom } = place;
  if (features.length > 1 && isPointInGeoBoundingBox(lngLat, whole)) return true;
  return features.some((feature) => {
    const at = { zoom, pointerLng: lngLat[0] };
    const box = computeFeatureGeoBoundingBox(feature, transform, config, at, extensions);
    return box !== null && isPointInGeoBoundingBox(lngLat, box);
  });
}

/**
 * Compute the bounding box with a margin of a single-coordinate feature in geographic coordinates
 *
 * The extent of the frame of a point (registrable per type; the marker of a built-in point, or
 * a 12px square when unregistered)
 * plus the margin is computed in screen coordinates and converted into geographic ones.
 * The coordinate received is the center of the bbox (since features other than Point can
 * also be zero-area, e.g. a MultiPoint with a single point; coordinates must not be
 * treated as a Coordinate).
 */
function computeSingleCoordGeoBoundingBox(
  feature: Feature,
  coord: Coordinate,
  transform: CoordinateTransform,
  margin: number,
  place: GeoBoxPlace,
  extensions: SelectionExtensionRegistry | undefined,
): BoundingBoxCoords {
  const center = transform.project(coord);

  // The corners of the frame of the point (its outline, or its extent) + the margin
  const corners = extensions
    ? extensions.resolvePointFrameCorners(feature, center, margin)
    : resolvePointFrameCornersWith(undefined, undefined, feature, center, margin);

  // Convert the 4 corners in screen coordinates into geographic coordinates, on the copy of the
  // world nearest to the pointer: a globe gives the corners across the antimeridian on another one
  const lng = nearestLongitude(coord[0], place.pointerLng);
  const [topLeft, topRight, bottomRight, bottomLeft] = corners.map((corner): Coordinate => {
    const at = transform.unproject(corner);
    return [nearestLongitude(at.lng, lng), at.lat];
  });

  return { topLeft, topRight, bottomRight, bottomLeft, center: coord };
}

/**
 * Decide whether a point in geographic coordinates is inside a convex quadrilateral
 *
 * Uses the cross product method. It decides whether the point is inside the convex
 * quadrilateral enclosed by the 4 corners.
 *
 * @param lngLat The geographic coordinate to test [lng, lat]
 * @param bbox The bounding box in geographic coordinates
 * @returns true when the point is inside the bbox
 */
export function isPointInGeoBoundingBox(lngLat: Coordinate, bbox: BoundingBoxCoords): boolean {
  // Inside test for a convex quadrilateral (the cross product method)
  const corners = [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft];

  // For each edge, decide which side the point is on
  // If it is on the same side for every edge, it is inside
  let sign: number | null = null;

  for (let i = 0; i < 4; i++) {
    const p1 = corners[i];
    const p2 = corners[(i + 1) % 4];

    // The edge vector
    const edgeX = p2[0] - p1[0];
    const edgeY = p2[1] - p1[1];

    // The vector to the point
    const toPointX = lngLat[0] - p1[0];
    const toPointY = lngLat[1] - p1[1];

    // The cross product (2D)
    const cross = edgeX * toPointY - edgeY * toPointX;

    if (sign === null) {
      sign = cross >= 0 ? 1 : -1;
    } else {
      if ((cross >= 0 ? 1 : -1) !== sign) {
        return false;
      }
    }
  }

  return true;
}
