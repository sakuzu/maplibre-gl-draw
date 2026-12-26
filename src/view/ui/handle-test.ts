// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Handle hit testing
 *
 * Performs hit testing for the selection handles (resize, rotate, vertex, midpoint)
 *
 * Handles are drawn in screen coordinates, so hit testing is also done in screen
 * coordinates by checking whether the click position is inside the handle's rectangle
 * (bounding box). This yields accurate hit testing that matches the rendering.
 */

import type { HandleType } from '../../shared/config/constants.js';
import type { SelectionUIConfig } from '../../shared/config/selection.js';
import type { CoordinateTransform } from '../../shared/math/index.js';
import { nearestLongitude } from '../../shared/math/longitude.js';
import type { Coordinate, Feature, VertexRef } from '../../store/types.js';
import type { FrameBoxes } from '../sketch/frame-boxes.js';
import type {
  AuxiliaryHandleCandidate,
  AuxiliaryHandleContext,
  AuxiliaryHandleHit,
} from './auxiliary-handles.js';
import {
  computeCombinedGeoBoundingBox,
  computeFeatureGeoBoundingBox,
  isPointInGeoBoundingBox,
  widenBox,
} from './bounds.js';
import type { VisibleHandleSet } from './handle-thinning.js';
import { resolveMidpointCoordinate, resolveVertexCoordinate } from './handle-thinning.js';
import type { HandleInfo } from './handles.js';
import {
  computeCircleRadiusHandle,
  computeMidpointHandles,
  computeResizeHandles,
  computeRotateHandle,
  computeVertexHandles,
  supportsVertexEditing,
} from './handles.js';
import type { SelectionScope } from './selection-scope.js';
import type { BoundingBoxCoords } from './selection-ui/index.js';
import {
  computeBoundingBox,
  computeCombinedBoundingBox,
  hasZeroArea,
  isLevelBox,
} from './selection-ui/index.js';

/**
 * Handle hit test result
 *
 * @internal
 */
export interface HandleHitResult {
  /** Kind of the handle that was hit */
  type: 'rotate' | 'resize' | 'vertex' | 'midpoint' | 'move' | 'radius' | 'auxiliary';
  /** Handle type (for resize) */
  handle?: HandleType;
  /** Vertex reference (for vertex/midpoint; part number + ring number + vertex index) */
  vertexRef?: VertexRef;
  /** Feature ID (for vertex/midpoint/auxiliary handles) */
  featureId?: string;
  /** Hit information of the auxiliary handle (for auxiliary handles) */
  auxiliary?: AuxiliaryHandleHit;
  /** Cursor specified by the auxiliary handle (for auxiliary handles; undefined if unset) */
  cursor?: string;
}

/**
 * Callback that enumerates the auxiliary handles
 *
 * Passed only for a single selection (assembled by modes/select/hit-helpers).
 * If it is not passed, auxiliary handles are not tested at all.
 *
 * @internal
 */
export type AuxiliaryHandlesCallback = (
  context: AuxiliaryHandleContext,
) => AuxiliaryHandleCandidate[];

/**
 * Hit test parameters in screen coordinates
 */
interface HitTestParams {
  screenPoint: { x: number; y: number };
  transform: CoordinateTransform;
  /** The selection scope of the draw instance (the displayed thinned handle sets) */
  scope: SelectionScope;
}

/**
 * A transform that projects every longitude on the copy of the world nearest to the pointer
 *
 * The handles are tested around the pointer. Across the antimeridian the feature on the other
 * side of the line is drawn as a second copy, moved by 360 degrees, while its coordinates stay
 * stored in [-180, 180] and the pointer unprojects to the unwrapped longitude of the view. The
 * copy nearest to the pointer is the copy drawn there, so a handle is projected on it. Away from
 * the antimeridian no longitude moves (nearestLongitude leaves anything within 180 degrees).
 */
function alignToPointer(
  transform: CoordinateTransform,
  screenPoint: { x: number; y: number },
): CoordinateTransform {
  const reference = transform.unproject(screenPoint).lng;
  return {
    project: (lngLat) => transform.project([nearestLongitude(lngLat[0], reference), lngLat[1]]),
    unproject: (point) => transform.unproject(point),
    isBeyondHorizon: (lngLat) => transform.isBeyondHorizon?.(lngLat) ?? false,
    isGlobe: () => transform.isGlobe?.() ?? false,
  };
}

/**
 * How far (CSS pixels) from a point of the screen its coordinate is projected at most, where the
 * point is on the globe
 */
const OFF_GLOBE_PIXELS = 2;

/**
 * Whether a point of the screen is on the map: beside the globe there is none of it, and
 * `unproject` gives the nearest place of its edge
 */
function isOnMap(
  screenPoint: { x: number; y: number },
  transform: CoordinateTransform,
  { lng, lat }: { lng: number; lat: number },
): boolean {
  if (!transform.isGlobe?.()) return true;
  const { x, y } = transform.project([lng, lat]);
  return Math.hypot(x - screenPoint.x, y - screenPoint.y) <= OFF_GLOBE_PIXELS;
}

/**
 * Determines, in screen coordinates, whether the point is on the handle
 *
 * Builds a rectangle from the handle's center position on the screen and its radius (size/2),
 * and determines whether the click position is inside that rectangle. A handle on the far side
 * of the globe is not drawn, though it is projected on the near side, so no point is on it. That
 * is asked last, of the few handles projected at the point.
 */
function isPointOnHandle(
  screenPoint: { x: number; y: number },
  position: Coordinate,
  halfSize: number,
  transform: CoordinateTransform,
): boolean {
  const center = transform.project(position);
  return (
    screenPoint.x >= center.x - halfSize &&
    screenPoint.x <= center.x + halfSize &&
    screenPoint.y >= center.y - halfSize &&
    screenPoint.y <= center.y + halfSize &&
    !transform.isBeyondHorizon?.(position)
  );
}

/**
 * Hit test for the rotate handle
 */
function hitTestRotateHandle(
  marginedBbox: BoundingBoxCoords,
  config: SelectionUIConfig,
  zoom: number,
  params: Pick<HitTestParams, 'screenPoint' | 'transform'>,
): HandleHitResult | null {
  const handle = computeRotateHandle(marginedBbox, config.rotateHandle.distance, zoom);
  const halfSize = config.rotateHandle.point.size / 2;

  if (isPointOnHandle(params.screenPoint, handle.position, halfSize, params.transform)) {
    return { type: 'rotate' };
  }

  return null;
}

/**
 * Hit test for the resize handles
 *
 * @param marginedBbox Bounding box after the margin is applied
 * @param config Configuration of the selection UI
 * @param params Hit test parameters
 * @param getAdditionalHandles Callback that computes the additional handles (it receives
 *   the bbox after the margin is applied)
 */
function hitTestResizeHandles(
  marginedBbox: BoundingBoxCoords,
  config: SelectionUIConfig,
  params: Pick<HitTestParams, 'screenPoint' | 'transform'>,
  getAdditionalHandles?: (marginedBbox: BoundingBoxCoords) => HandleInfo[],
): HandleHitResult | null {
  const additionalHandles = getAdditionalHandles?.(marginedBbox);
  const handles = computeResizeHandles(marginedBbox, additionalHandles);
  const halfSize = config.resizeHandle.point.size / 2;

  for (const handle of handles) {
    if (isPointOnHandle(params.screenPoint, handle.position, halfSize, params.transform)) {
      return {
        type: 'resize',
        handle: handle.type,
      };
    }
  }

  return null;
}

/** Extra margin added to the pointer rectangle used for pre-filtering (pixels) */
const POINTER_BOUNDS_MARGIN_PX = 2;

/** Longitude/latitude rectangle used for pre-filtering */
interface PointerBounds {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
}

/**
 * Computes the longitude/latitude rectangle around the pointer
 *
 * Unprojects the four corners of the screen rectangle centered on the press point and
 * builds their bounding box. Hit testing while thinning uses it to discard vertices outside
 * this rectangle without projecting them. When it crosses longitude +/-180, pre-filtering
 * is given up (null).
 */
function computePointerBounds(params: HitTestParams, halfSize: number): PointerBounds | null {
  const size = halfSize + POINTER_BOUNDS_MARGIN_PX;
  const { x, y } = params.screenPoint;
  const corners = [
    params.transform.unproject({ x: x - size, y: y - size }),
    params.transform.unproject({ x: x + size, y: y - size }),
    params.transform.unproject({ x: x - size, y: y + size }),
    params.transform.unproject({ x: x + size, y: y + size }),
  ];

  let minLng = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const corner of corners) {
    minLng = Math.min(minLng, corner.lng);
    maxLng = Math.max(maxLng, corner.lng);
    minLat = Math.min(minLat, corner.lat);
    maxLat = Math.max(maxLat, corner.lat);
  }

  // A large longitude difference despite a tiny screen rectangle means the date line was
  // crossed
  if (maxLng - minLng > 180) return null;

  return { minLng, minLat, maxLng, maxLat };
}

/**
 * Whether the coordinate falls inside the pre-filter rectangle (always true if it is null)
 */
function isInPointerBounds(coord: Coordinate, bounds: PointerBounds | null): boolean {
  if (!bounds) return true;
  // The rectangle is in the unwrapped longitudes of the pointer (alignToPointer)
  const lng = nearestLongitude(coord[0], (bounds.minLng + bounds.maxLng) / 2);
  return (
    lng >= bounds.minLng &&
    lng <= bounds.maxLng &&
    coord[1] >= bounds.minLat &&
    coord[1] <= bounds.maxLat
  );
}

/**
 * Hit test against the set of handles currently displayed
 *
 * The path used while thinning. Candidates are narrowed by the pointer rectangle before
 * being projected, so it stays cheap however large the set is. The test itself is the same
 * as in the full-enumeration path (isPointOnHandle).
 */
function hitTestVisibleRefs(
  feature: Feature,
  refs: readonly VertexRef[],
  resolve: (feature: Feature, ref: VertexRef) => Coordinate | null,
  halfSize: number,
  params: HitTestParams,
): VertexRef | null {
  const bounds = computePointerBounds(params, halfSize);

  for (const ref of refs) {
    const position = resolve(feature, ref);
    if (!position) continue;
    if (!isInPointerBounds(position, bounds)) continue;

    if (isPointOnHandle(params.screenPoint, position, halfSize, params.transform)) {
      // Do not hand out the reference stored in the cache as is (the caller keeps it)
      return { ...ref };
    }
  }

  return null;
}

/**
 * Hit test for the vertex handles
 *
 * For a Polygon all rings (outer ring + inner rings) are covered, and for the Multi types
 * the vertices of all parts. Because it uses the same computeVertexHandles as the
 * rendering, every vertex that shows a handle can always be grabbed.
 *
 * While thinning, only the displayed set is covered. Circles that are not visible cannot be
 * grabbed, but in exchange everything that can be grabbed is visible.
 */
function hitTestVertexHandles(
  feature: Feature,
  config: SelectionUIConfig,
  params: HitTestParams,
): HandleHitResult | null {
  const halfSize = config.vertexHandle.point.size / 2;
  const displayed: VisibleHandleSet | null = params.scope.thinning.getDisplayedSet(feature);

  if (displayed) {
    const vertexRef = hitTestVisibleRefs(
      feature,
      displayed.vertexRefs,
      resolveVertexCoordinate,
      halfSize,
      params,
    );
    return vertexRef ? { type: 'vertex', vertexRef, featureId: feature.id } : null;
  }

  const handles = computeVertexHandles(feature);

  for (const handle of handles) {
    if (isPointOnHandle(params.screenPoint, handle.position, halfSize, params.transform)) {
      return {
        type: 'vertex',
        vertexRef: handle.vertexRef,
        featureId: feature.id,
      };
    }
  }

  return null;
}

/**
 * Hit test for the midpoint handles
 *
 * For a Polygon all rings (outer ring + inner rings) are covered, and for the Multi types
 * the edges of all parts. While thinning, only the displayed midpoints are covered.
 */
function hitTestMidpointHandles(
  feature: Feature,
  config: SelectionUIConfig,
  params: HitTestParams,
): HandleHitResult | null {
  const halfSize = config.midpointHandle.point.size / 2;
  const displayed: VisibleHandleSet | null = params.scope.thinning.getDisplayedSet(feature);

  if (displayed) {
    const vertexRef = hitTestVisibleRefs(
      feature,
      displayed.midpointRefs,
      resolveMidpointCoordinate,
      halfSize,
      params,
    );
    return vertexRef ? { type: 'midpoint', vertexRef, featureId: feature.id } : null;
  }

  const handles = computeMidpointHandles(feature);

  for (const handle of handles) {
    if (isPointOnHandle(params.screenPoint, handle.position, halfSize, params.transform)) {
      return {
        type: 'midpoint',
        vertexRef: handle.vertexRef,
        featureId: feature.id,
      };
    }
  }

  return null;
}

/**
 * Hit test for the radius handle of a Circle
 */
function hitTestCircleRadiusHandle(
  feature: Feature,
  config: SelectionUIConfig,
  params: HitTestParams,
): HandleHitResult | null {
  const handle = computeCircleRadiusHandle(feature);
  if (!handle) return null;

  const halfSize = config.radiusHandle.point.size / 2;

  if (isPointOnHandle(params.screenPoint, handle.position, halfSize, params.transform)) {
    return { type: 'radius', featureId: feature.id };
  }

  return null;
}

/**
 * Hit test for the auxiliary handles (provided by an extension implementation)
 *
 * Enumerating the handles is left to the callback (the aggregation of the providers), while
 * the test is done with the same screen-px rectangle as the existing handles. To keep the
 * grab feel uniform, the test size is the same as for the vertex handles, which is also the
 * size the selection UI draws them at.
 */
function hitTestAuxiliaryHandles(
  feature: Feature,
  config: SelectionUIConfig,
  zoom: number,
  params: HitTestParams,
  getAuxiliaryHandles: AuxiliaryHandlesCallback,
): HandleHitResult | null {
  const context: AuxiliaryHandleContext = {
    point: params.screenPoint,
    project: (lngLat) => params.transform.project(lngLat),
    unproject: (point) => params.transform.unproject(point),
    zoom,
  };

  const halfSize = config.vertexHandle.point.size / 2;

  for (const { providerId, handle } of getAuxiliaryHandles(context)) {
    if (isPointOnHandle(params.screenPoint, handle.position, halfSize, params.transform)) {
      return {
        type: 'auxiliary',
        featureId: feature.id,
        auxiliary: { providerId, handleId: handle.id, featureId: feature.id },
        cursor: handle.cursor,
      };
    }
  }

  return null;
}

/**
 * Hit test for the selection-independent auxiliary handles
 *
 * It can be called even when the selection is empty (hitTestHandles assumes a selection, so
 * this is a separate entry point). The test size, the handling of the cursor and the shape
 * of the returned HandleHitResult are identical to the auxiliary handles of the selection,
 * and drag delegation goes through the same auxiliary path. The only difference is that
 * "there is no feature it sits on", which is expressed by global / an empty featureId on
 * the hit.
 *
 * @param getGlobalHandles Callback that enumerates the handles (when omitted, no test is
 *   performed)
 *
 * @internal
 */
export function hitTestGlobalAuxiliaryHandles(
  screenPoint: { x: number; y: number },
  transform: CoordinateTransform,
  config: SelectionUIConfig,
  zoom: number,
  getGlobalHandles?: AuxiliaryHandlesCallback,
): HandleHitResult | null {
  if (!getGlobalHandles) return null;
  transform = alignToPointer(transform, screenPoint);

  const context: AuxiliaryHandleContext = {
    point: screenPoint,
    project: (lngLat) => transform.project(lngLat),
    unproject: (point) => transform.unproject(point),
    zoom,
  };

  const halfSize = config.vertexHandle.point.size / 2;

  for (const { providerId, handle } of getGlobalHandles(context)) {
    if (isPointOnHandle(screenPoint, handle.position, halfSize, transform)) {
      return {
        type: 'auxiliary',
        auxiliary: { providerId, handleId: handle.id, featureId: '', global: true },
        cursor: handle.cursor,
      };
    }
  }

  return null;
}

/**
 * Hit test against all handles
 *
 * Priority order:
 * 1. Rotate handle
 * 2. Resize handles (the four corners + the additional handles)
 * 3. Auxiliary handles (provided by an extension implementation; single selection only)
 * 4. Vertex handles
 * 5. Midpoint handles
 * 6. Inside of the bounding box (move)
 *
 * @param screenPoint Screen coordinates
 * @param features The selected features
 * @param transform Coordinate transform
 * @param config Configuration of the selection UI
 * @param zoom Zoom level
 * @param scope The selection scope of the draw instance (extension points of the custom
 *   types and the thinned handle sets that are displayed)
 * @param getAdditionalResizeHandles Callback that computes the additional handles (it
 *   receives the bbox after the margin is applied)
 * @param getAuxiliaryHandles Callback that enumerates the auxiliary handles (when omitted,
 *   the auxiliary handles are not tested)
 * @param noVertices Whether the vertex and midpoint handles of the feature selected are left
 *   out (another sketch gives it a geometry: its vertices are named on the geometry the document
 *   holds, and none of its handles is drawn), so that the point is tested as where no handle is
 * @param frames The boxes the frames and the handles are drawn from, as the CPU reads them
 *   (`CustomLayerInterface.getSelectionFrames`): the rotate and resize handles are tested on them,
 *   on the newest box read back from the GPU while a `transform` sketch moves the features (on the
 *   boxes of the features given when omitted); the resize handles are not, as they are not drawn,
 *   while a sketch turns that box (`FrameBoxes.wholeTurns`: it leans until the move is written)
 *
 * @internal
 */
export function hitTestHandles(
  screenPoint: { x: number; y: number },
  features: Feature[],
  transform: CoordinateTransform,
  config: SelectionUIConfig,
  zoom: number,
  scope: SelectionScope,
  getAdditionalResizeHandles?: (marginedBbox: BoundingBoxCoords) => HandleInfo[],
  getAuxiliaryHandles?: AuxiliaryHandlesCallback,
  noVertices = false,
  frames?: Pick<FrameBoxes, 'boxOf' | 'wholeOf' | 'wholeTurns'>,
): HandleHitResult | null {
  if (features.length === 0) {
    return null;
  }
  transform = alignToPointer(transform, screenPoint);

  // Compute the bbox with the margin in geographic coordinates (for the move test)
  const { lng, lat } = transform.unproject(screenPoint);
  const place = { zoom, pointerLng: lng };
  const geoBbox = computeCombinedGeoBoundingBox(
    features,
    transform,
    config,
    place,
    scope.extensions,
  );
  if (!geoBbox) {
    return null;
  }

  // Compute the bbox without the margin (for computing the handle positions), as the frame is drawn
  const rawBbox = frames
    ? frames.wholeOf(features)
    : computeCombinedBoundingBox(features, scope.extensions);
  if (!rawBbox) {
    return null;
  }

  // The bbox after the margin is applied (for computing the handle positions)
  const margin = config.boundingBox.margin;
  const marginedBbox = widenBox(rawBbox, margin, place);

  const params: HitTestParams = {
    screenPoint,
    transform,
    scope,
  };

  // When only single-coordinate features (Point and the like) are selected, one or several, the
  // rotate and resize handles are not drawn, and are not tested
  const isPointOnly = !features.some((feature) => {
    const bbox = frames ? frames.boxOf(feature) : computeBoundingBox(feature, scope.extensions);
    return bbox !== null && !hasZeroArea(bbox);
  });
  // A Circle has no rotate handle; it has a radius handle instead
  const isCircle = features.length === 1 && features[0].type === 'Circle';

  if (!isPointOnly) {
    // For a Circle: the radius handle (in place of the rotate handle)
    if (isCircle) {
      const radiusHit = hitTestCircleRadiusHandle(features[0], config, params);
      if (radiusHit) return radiusHit;
    } else {
      // 1. Rotate handle (anything other than a Circle)
      const rotateHit = hitTestRotateHandle(marginedBbox, config, zoom, params);
      if (rotateHit) return rotateHit;
    }

    // 2. Resize handles (including the additional handles), but on a box a sketch turns
    const resizeHit = frames?.wholeTurns(features)
      ? null
      : hitTestResizeHandles(marginedBbox, config, params, getAdditionalResizeHandles);
    if (resizeHit) return resizeHit;
  }

  // 3. Auxiliary handles (single selection only; the same restriction as the existing
  //    additional handles). They are taken after resize and before vertex. When they
  //    overlap a vertex or a midpoint, the auxiliary handle wins (it is enough to move it
  //    aside and then grab the vertex).
  if (features.length === 1 && getAuxiliaryHandles) {
    const auxiliaryHit = hitTestAuxiliaryHandles(
      features[0],
      config,
      zoom,
      params,
      getAuxiliaryHandles,
    );
    if (auxiliaryHit) return auxiliaryHit;
  }

  // 4. Vertex handles (single selection only, and none of a feature another sketch gives a
  //    geometry to)
  if (features.length === 1 && !noVertices) {
    const feature = features[0];
    // Point, Text, Image, Circle and Freehand have no vertex handles (move only)
    // Freehand does not support vertex editing (because it is a free curve)
    if (supportsVertexEditing(feature.type)) {
      const vertexHit = hitTestVertexHandles(feature, config, params);
      if (vertexHit) return vertexHit;

      // 5. Midpoint handles (a MultiPoint has no edges, so the result is empty)
      const midpointHit = hitTestMidpointHandles(feature, config, params);
      if (midpointHit) return midpointHit;
    }
  }

  // 6. Inside of the bounding box (move)
  if (!isOnMap(screenPoint, transform, { lng, lat })) return null;
  const isInside = (box: BoundingBoxCoords | null) =>
    box !== null && isPointInGeoBoundingBox([lng, lat], box);
  if (isInside(geoBbox)) return { type: 'move' };
  // On a globe the box of several features is that of their coordinates, and the frame drawn
  // around the marker of an outer point sticks out of it
  if (transform.isGlobe?.() && features.length > 1) {
    const isInOne = features.some((feature) =>
      isInside(computeFeatureGeoBoundingBox(feature, transform, config, place, scope.extensions)),
    );
    if (isInOne) return { type: 'move' };
  }

  return null;
}

/**
 * Hit test against the handles of a selection of many features, from the box of all of them (what
 * their frame is drawn with, `ManySelection`): the rotate handle and the resize handles when one of
 * them has an area (they are drawn only then; the resize handles not while the box leans, turned
 * by a sketch of a set until it is written), then the inside of the frame (move)
 *
 * The other handles belong to a single feature, so a selection of several has none of them.
 *
 * @param screenPoint Screen coordinates
 * @param many The box of the features selected, and whether one of them has an area
 * @param transform Coordinate transform
 * @param config Configuration of the selection UI
 * @param zoom Zoom level
 *
 * @internal
 */
export function hitTestManyHandles(
  screenPoint: { x: number; y: number },
  many: { readonly bbox: BoundingBoxCoords | null; readonly hasArea: boolean },
  transform: CoordinateTransform,
  config: SelectionUIConfig,
  zoom: number,
): HandleHitResult | null {
  const { bbox } = many;
  if (!bbox) return null;
  const params = { screenPoint, transform: alignToPointer(transform, screenPoint) };
  const { lng, lat } = params.transform.unproject(screenPoint);
  const marginedBbox = widenBox(bbox, config.boundingBox.margin, { zoom, pointerLng: lng });
  if (many.hasArea) {
    const hit =
      hitTestRotateHandle(marginedBbox, config, zoom, params) ??
      (isLevelBox(bbox) ? hitTestResizeHandles(marginedBbox, config, params) : null);
    if (hit) return hit;
  }
  const isInside =
    isOnMap(screenPoint, params.transform, { lng, lat }) &&
    isPointInGeoBoundingBox([lng, lat], marginedBbox);
  return isInside ? { type: 'move' } : null;
}

/**
 * Gets the cursor that corresponds to the handle type
 *
 * @internal
 */
export function getCursorForHandle(hitResult: HandleHitResult | null): string {
  if (!hitResult) return 'default';

  switch (hitResult.type) {
    case 'rotate':
      return 'grab';
    case 'resize': {
      // The resize cursor that matches the handle position
      switch (hitResult.handle) {
        case 'resize-nw':
          return 'nw-resize';
        case 'resize-n':
          return 'n-resize';
        case 'resize-ne':
          return 'ne-resize';
        case 'resize-e':
          return 'e-resize';
        case 'resize-se':
          return 'se-resize';
        case 'resize-s':
          return 's-resize';
        case 'resize-sw':
          return 'sw-resize';
        case 'resize-w':
          return 'w-resize';
        default:
          return 'default';
      }
    }
    case 'vertex':
      return 'pointer';
    case 'midpoint':
      return 'crosshair';
    case 'move':
      return 'move';
    case 'radius':
      return 'pointer';
    case 'auxiliary':
      // The cursor specified by the auxiliary handle; if unset, 'pointer' as for vertices
      return hitResult.cursor ?? 'pointer';
    default:
      return 'default';
  }
}
