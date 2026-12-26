// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Coordinate transformation utilities
 *
 * Converts between geographic coordinates and screen coordinates in both directions.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';

import type { Coordinate } from '../types/model.js';
import { isGlobeProjection } from '../utils/map.js';
import { haversineDistanceMeters, pixelsToDegreesLat, pixelsToDegreesLng } from './distance.js';

/**
 * How far from a coordinate the ground seen at its projection may be before the coordinate counts
 * as beyond the horizon (meters)
 *
 * Over terrain the ground seen there is another one than at the coordinate, a ridge in front of
 * it at most, so the tolerance is wider than a ridge hides. A coordinate of the far side nearer
 * than this to what is seen is at the very edge of the globe.
 */
const BEYOND_HORIZON_METERS = 200_000;

/**
 * Clamps a latitude into the valid range
 *
 * MapLibre's project() throws an error when the latitude is outside the range -90 to 90, and
 * the latitude can fall outside that range, for example when a large image is placed at a low
 * zoom level.
 *
 * @param latitude - The latitude to clamp (degrees)
 * @returns The latitude clamped into the range -89.9 to 89.9
 */
export function clampLatitude(latitude: number): number {
  return Math.max(-89.9, Math.min(89.9, latitude));
}

/**
 * Clamps the latitude of a coordinate into the valid range
 *
 * @param coord - The coordinate to clamp [lng, lat]
 * @returns The coordinate with its latitude clamped
 */
export function clampCoordinate(coord: Coordinate): Coordinate {
  return [coord[0], clampLatitude(coord[1])];
}

/**
 * Mercator coordinate (in the range 0-1)
 */
export type MercatorCoord = [number, number];

/**
 * Converts a longitude/latitude into a Mercator coordinate (in the range 0-1)
 *
 * @param coord Longitude/latitude coordinate [lng, lat]
 * @returns Mercator coordinate [x, y] (in the range 0-1)
 */
export function lngLatToMercator(coord: Coordinate): MercatorCoord {
  const x = (coord[0] + 180) / 360;
  const y =
    (1 -
      Math.log(Math.tan((coord[1] * Math.PI) / 180) + 1 / Math.cos((coord[1] * Math.PI) / 180)) /
        Math.PI) /
    2;
  return [x, y];
}

/**
 * A point on the screen in CSS pixels, from the top-left corner of the map
 */
export interface ScreenPoint {
  /** The distance from the left edge */
  x: number;
  /** The distance from the top edge */
  y: number;
}

/**
 * A geographic position as an object, in degrees
 */
export interface LngLat {
  /** The longitude */
  lng: number;
  /** The latitude */
  lat: number;
}

/**
 * Coordinate transformation interface
 *
 * Wraps MapLibre's map.project() / map.unproject() and supports both the Mercator projection
 * and the globe projection.
 */
export interface CoordinateTransform {
  /** Converts a geographic coordinate into a screen coordinate */
  project(lngLat: Coordinate): ScreenPoint;

  /** Converts a screen coordinate into a geographic coordinate */
  unproject(point: ScreenPoint): LngLat;

  /**
   * Whether a coordinate lies on the far side of the globe, where nothing of it is seen although
   * `project` puts it on the disc (absent: no coordinate does, as on a flat map)
   */
  isBeyondHorizon?(lngLat: Coordinate): boolean;

  /**
   * Whether the map is a globe: `unproject` then gives longitudes in [-180, 180] and no place of
   * the far side, so that `project` and `unproject` are not the inverse of each other (absent: no)
   */
  isGlobe?(): boolean;
}

/**
 * Injection point for the terrain-aware anchor projection
 *
 * When terrain is enabled, this is the only path that maps a UI anchor (longitude/latitude +
 * ground elevation) into screen coordinates. So that the rendering side (the vertex shader)
 * and the hit-testing side (this transformation) are structurally guaranteed to go through the
 * same elevation, the same matrices and the same branches, the implementation is owned by the
 * view layer (`view/terrain/anchor.ts`) and handed in here. shared cannot depend on view, so
 * the direction is reversed into "shared opens a socket and view plugs into it". Each draw
 * instance holds the projector of its own terrain state and passes it to
 * `createCoordinateTransform`.
 *
 * When project returns null (terrain is disabled, or the frame state is not yet established),
 * it falls back to MapLibre's project. The path taken when there is no terrain is exactly the
 * same as before the injection existed (which guarantees zero regression).
 */
export interface AnchorProjector {
  /**
   * Maps longitude/latitude + ground elevation into a screen coordinate (CSS pixels). null
   * when it cannot be used.
   */
  project(lng: number, lat: number): ScreenPoint | null;
}

/**
 * Creates a CoordinateTransform from a MapLibre map
 *
 * When terrain is enabled, project goes through the anchor projection (elevation included, one
 * matrix pass). With terrain enabled, MapLibre's map.project internally raycasts against the
 * terrain mesh, which measured at roughly 307μs per point (roughly 1μs without terrain). Hit
 * testing calls project for every vertex, so editing would not hold up as is.
 *
 * unproject is called for only a single screen point (roughly 43μs), so MapLibre's is used as
 * is. That is also because it has to solve the intersection with the terrain mesh by
 * raycasting, which cannot be obtained from matrices alone.
 *
 * The anchor projection belongs to the draw instance (the projection of its own terrain state),
 * so the caller always says which one: the projector of its instance, or null where there is
 * none. A map can carry several draw instances, and the projection of one never serves the hit
 * testing of another.
 *
 * @param map MapLibre map instance
 * @param projector The anchor projection of the draw instance, or null for none
 * @returns A CoordinateTransform instance
 */
export function createCoordinateTransform(
  map: MapLibreMap,
  projector: AnchorProjector | null,
): CoordinateTransform {
  const project = (coord: Coordinate): ScreenPoint => {
    const anchored = projector?.project(coord[0], coord[1]);
    if (anchored) return anchored;
    const p = map.project([coord[0], coord[1]]);
    return { x: p.x, y: p.y };
  };
  const unproject = (point: ScreenPoint): LngLat => {
    const ll = map.unproject([point.x, point.y]);
    return { lng: ll.lng, lat: ll.lat };
  };
  return {
    project,
    unproject,
    isGlobe: () => isGlobeProjection(map),
    isBeyondHorizon: (coord) => {
      if (!isGlobeProjection(map)) return false;
      // What is seen where the coordinate is projected is the near side
      const seen = unproject(project(coord));
      return haversineDistanceMeters(coord, [seen.lng, seen.lat]) > BEYOND_HORIZON_METERS;
    },
  };
}

/**
 * Moves every edge of a four-cornered outline outward by a margin
 *
 * The corners are in the order top left, top right, bottom right, bottom left of the shape as
 * it stands unturned, in a space whose y axis points down (the screen). Each corner moves by
 * the margin along both edges that meet at it, so the frame keeps the margin on every side and
 * its corners stay on the diagonals of the outline turned as it is. An edge of no length (the
 * outline of a straight horizontal or vertical line) takes the direction square to the other
 * one, and an outline of no size is widened as an unturned square.
 *
 * @param corners The four corners
 * @param margin The margin, in the unit of the corners
 * @returns The four corners moved outward, in the same order
 */
export function expandQuad(
  corners: readonly { x: number; y: number }[],
  margin: number,
): { x: number; y: number }[] {
  const [tl, tr, br, bl] = corners;
  const unit = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    return length > 0 ? { x: dx / length, y: dy / length } : null;
  };
  let u = unit(tl, tr) ?? unit(bl, br);
  let v = unit(tl, bl) ?? unit(tr, br);
  // With y pointing down, the bottom direction is the right direction turned clockwise
  if (!u && v) u = { x: v.y, y: -v.x };
  if (u && !v) v = { x: -u.y, y: u.x };
  const right = u ?? { x: 1, y: 0 };
  const down = v ?? { x: 0, y: 1 };
  const at = (corner: { x: number; y: number }, alongRight: number, alongDown: number) => ({
    x: corner.x + (right.x * alongRight + down.x * alongDown) * margin,
    y: corner.y + (right.y * alongRight + down.y * alongDown) * margin,
  });
  return [at(tl, -1, -1), at(tr, 1, -1), at(br, 1, 1), at(bl, -1, 1)];
}

/**
 * Applies a margin in pixels to a bounding box
 *
 * Every edge moves outward by the margin ({@link expandQuad}).
 *
 * When zoom is passed, the expansion is done on the map plane. When it is not passed, the
 * expansion round-trips through screen coordinates. It must not round-trip when there is
 * terrain: with terrain enabled, project projects a point at the height of the ground surface
 * and unproject casts a ray from the screen onto the ground surface and comes back, so the
 * round trip is no longer the identity mapping. With a tilted view, the returned values drift
 * by kilometers, and the box appears far away from the feature, with a different shape too.
 *
 * @param coords Coordinates of the 4 corners of the bounding box
 *   [topLeft, topRight, bottomRight, bottomLeft]
 * @param margin Margin size (pixels)
 * @param transform Coordinate transformation interface
 * @param zoom Current zoom (when passed, the expansion is done on the map plane; required when
 *   there is terrain)
 * @returns Coordinates of the 4 corners after the margin is applied
 */
export function applyMarginToBoundingBox(
  coords: {
    topLeft: Coordinate;
    topRight: Coordinate;
    bottomRight: Coordinate;
    bottomLeft: Coordinate;
  },
  margin: number,
  transform: CoordinateTransform,
  zoom?: number,
): {
  topLeft: Coordinate;
  topRight: Coordinate;
  bottomRight: Coordinate;
  bottomLeft: Coordinate;
} {
  if (zoom !== undefined) return marginOnMapPlane(coords, margin, zoom);

  // Convert the 4 corners into screen coordinates (clamp the latitude to prevent
  // out-of-range errors)
  const corners = [
    transform.project(clampCoordinate(coords.topLeft)),
    transform.project(clampCoordinate(coords.topRight)),
    transform.project(clampCoordinate(coords.bottomRight)),
    transform.project(clampCoordinate(coords.bottomLeft)),
  ];

  // Move every edge outward by the margin
  const expandedCorners = expandQuad(corners, margin);

  // Convert into geographic coordinates
  const topLeftResult = transform.unproject(expandedCorners[0]);
  const topRightResult = transform.unproject(expandedCorners[1]);
  const bottomRightResult = transform.unproject(expandedCorners[2]);
  const bottomLeftResult = transform.unproject(expandedCorners[3]);

  return {
    topLeft: [topLeftResult.lng, topLeftResult.lat],
    topRight: [topRightResult.lng, topRightResult.lat],
    bottomRight: [bottomRightResult.lng, bottomRightResult.lat],
    bottomLeft: [bottomLeftResult.lng, bottomLeftResult.lat],
  };
}

/**
 * Widens the 4 corners outward from the center on the map plane
 *
 * It does not round-trip through screen coordinates, so it is affected by neither terrain nor
 * tilt. How many degrees one pixel amounts to is derived from the latitude of the center and
 * the current zoom.
 */
function marginOnMapPlane(
  coords: {
    topLeft: Coordinate;
    topRight: Coordinate;
    bottomRight: Coordinate;
    bottomLeft: Coordinate;
  },
  margin: number,
  zoom: number,
): {
  topLeft: Coordinate;
  topRight: Coordinate;
  bottomRight: Coordinate;
  bottomLeft: Coordinate;
} {
  const corners = [coords.topLeft, coords.topRight, coords.bottomRight, coords.bottomLeft];
  const centerLng = (corners[0][0] + corners[1][0] + corners[2][0] + corners[3][0]) / 4;
  const centerLat = (corners[0][1] + corners[1][1] + corners[2][1] + corners[3][1]) / 4;
  const degPerPxLng = pixelsToDegreesLng(1, centerLat, zoom);
  const degPerPxLat = pixelsToDegreesLat(1, centerLat, zoom);
  if (!(degPerPxLng > 0) || !(degPerPxLat > 0)) {
    return {
      topLeft: coords.topLeft,
      topRight: coords.topRight,
      bottomRight: coords.bottomRight,
      bottomLeft: coords.bottomLeft,
    };
  }

  // The vertical and horizontal scales differ, so convert into pixels (y down, as on the
  // screen) first and then widen
  const expanded = expandQuad(
    corners.map(([lng, lat]) => ({
      x: (lng - centerLng) / degPerPxLng,
      y: -(lat - centerLat) / degPerPxLat,
    })),
    margin,
  ).map(({ x, y }): Coordinate => [centerLng + x * degPerPxLng, centerLat - y * degPerPxLat]);

  return {
    topLeft: expanded[0],
    topRight: expanded[1],
    bottomRight: expanded[2],
    bottomLeft: expanded[3],
  };
}
