// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The inside of the frames of the selection, for hit testing
 *
 * Each frame is tested where it is drawn: the box of what has an extent on the map plane, with the
 * place under the pointer in geographic coordinates, and the frame of a point on the screen, around
 * the point projected.
 */

import type { SelectionUIConfig } from '../../shared/config/selection.js';
import type { CoordinateTransform, ScreenPoint } from '../../shared/math/index.js';
import { applyMarginToBoundingBox, clampCoordinate } from '../../shared/math/index.js';
import { nearestLongitude } from '../../shared/math/longitude.js';
import type { Coordinate, Feature } from '../../store/types.js';
import {
  type BoundingBoxCoords,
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

/** What the frames are tested with */
export interface FramePress {
  readonly screenPoint: ScreenPoint;
  /** The place under the pointer, as `unproject` gives it, on any copy of the world */
  readonly lngLat: Coordinate;
  /** Whether that place is under the pointer: beside the globe it is the nearest one of its edge */
  readonly isOnMap: boolean;
  readonly zoom: number;
  readonly transform: CoordinateTransform;
}

/**
 * Whether a press is inside a frame drawn for the features selected
 *
 * The frames are the one around each feature and, of several, the one around all of them. The
 * frame of a point stands around its marker, so it can stick out of the one around all of them.
 *
 * @param press The press
 * @param features The features selected
 * @param boxOf The box the frame of a feature is drawn from
 * @param whole The box of all of them, widened ({@link widenBox})
 * @param config The selection UI configuration
 * @param extensions The draw instance's extension points (the frames of points)
 */
export function isInsideFrames(
  press: FramePress,
  features: readonly Feature[],
  boxOf: (feature: Feature) => BoundingBoxCoords | null,
  whole: BoundingBoxCoords,
  config: SelectionUIConfig,
  extensions?: SelectionExtensionRegistry,
): boolean {
  const { lngLat, isOnMap, zoom } = press;
  const { margin } = config.boundingBox;
  if (features.length > 1 && isOnMap && isPointInGeoBoundingBox(lngLat, whole)) return true;
  return features.some((feature) => {
    const box = boxOf(feature);
    if (!box) return false;
    // Not only a Point: a MultiPoint with a single point has no area either
    if (hasZeroArea(box)) return isInsidePointFrame(press, feature, box.center, margin, extensions);
    if (!isOnMap) return false;
    return isPointInGeoBoundingBox(lngLat, widenBox(box, margin, { zoom, pointerLng: lngLat[0] }));
  });
}

/**
 * Whether a press is inside the frame of a single coordinate
 *
 * The frame is drawn on the screen around the point projected (the outline or the extent of its
 * marker, and the margin), so it is tested there. A point on the far side of the globe is
 * projected on the near side and not drawn, which is asked of the points hit alone: without
 * terrain it costs a way back from the screen.
 */
function isInsidePointFrame(
  { screenPoint, lngLat, transform }: FramePress,
  feature: Feature,
  coord: Coordinate,
  margin: number,
  extensions: SelectionExtensionRegistry | undefined,
): boolean {
  const center = transform.project(coord);
  const corners = extensions
    ? extensions.resolvePointFrameCorners(feature, center, margin)
    : resolvePointFrameCornersWith(undefined, undefined, feature, center, margin);

  // The point is drawn on the copy of the world nearest to the pointer, and its frame with it
  const lng = nearestLongitude(coord[0], lngLat[0]);
  const drawn = lng === coord[0] ? center : transform.project([lng, coord[1]]);
  const x = screenPoint.x - (drawn.x - center.x);
  const y = screenPoint.y - (drawn.y - center.y);
  const isInside = isInsideQuad(
    [x, y],
    corners.map((corner): Coordinate => [corner.x, corner.y]),
  );
  return isInside && !transform.isBeyondHorizon?.(coord);
}

/**
 * Decide whether a point in geographic coordinates is inside a convex quadrilateral
 *
 * @param lngLat The geographic coordinate to test [lng, lat]
 * @param bbox The bounding box in geographic coordinates
 * @returns true when the point is inside the bbox
 */
export function isPointInGeoBoundingBox(lngLat: Coordinate, bbox: BoundingBoxCoords): boolean {
  return isInsideQuad(lngLat, [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft]);
}

/**
 * Whether a point is inside a convex quadrilateral, the corners in order (the cross product). No
 * point is inside one whose corners are not finite (the poles have no place on a flat map).
 */
function isInsideQuad(point: Coordinate, corners: readonly Coordinate[]): boolean {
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
    const toPointX = point[0] - p1[0];
    const toPointY = point[1] - p1[1];

    // The cross product (2D)
    const cross = edgeX * toPointY - edgeY * toPointX;
    if (!Number.isFinite(cross)) return false;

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
