// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The origin of a retained batch and the precision it leaves
 *
 * A retained batch bakes its vertices as Float32 offsets from an origin, and each frame the
 * shader adds the Float32 uniform `u_origin_shift` (origin minus screen center). Both terms are
 * rounded to 24 bits, so a vertex seen at the screen center is off by about
 * `2^-24 * (|vertex - origin| + |origin - center|)`: roughly twice the distance from the origin
 * to what is on screen, times 2^-24. The error is fixed by the distance, not by the zoom, so it
 * grows on screen with every zoom level, and the part that comes from the shift changes as the
 * camera pans (it shakes).
 *
 * The rule is therefore that the origin stays near what is on screen: a batch is built with the
 * center of its extent as the origin, and when the error for the region on screen would exceed
 * `RETAINED_ORIGIN_TOLERANCE_PX`, the batch is built again with the center of that region as the
 * origin. At the zoom levels where the data spreads over a large part of the screen the error is
 * far below a pixel, so this only happens at high zoom, where the region on screen is small.
 */

import type { BBox } from '../../geometry/types.js';
import { nearestLongitude } from '../../shared/math/longitude.js';
import type { BoundingBox } from '../../store/types.js';
import { type CopyShare, copyShares, turnRange, turnReach, type ViewRange } from '../viewport.js';

/** The largest screen error of the baked offsets that is accepted (CSS px) */
export const RETAINED_ORIGIN_TOLERANCE_PX = 0.1;

/** The unit roundoff of Float32 */
const FLOAT32_ROUNDOFF = 2 ** -24;

/** The width of the world in CSS px at zoom 0 (the tile size of maplibre) */
const WORLD_SIZE_PX = 512;

/** The latitude where Web Mercator stops (the scale diverges at the poles) */
const MAX_MERCATOR_LATITUDE = 85.0511287798;

/**
 * The center of a bounding box
 */
export function boundsCenter(bounds: BoundingBox): [number, number] {
  return [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2];
}

/**
 * The screen error (CSS px) that the baked offsets of a batch leave in a region
 *
 * It is the bound described in the module comment, measured at the corner of the region
 * farthest from the origin. A latitude difference is longer on screen by 1 / cos φ, so it is
 * weighted with the highest latitude of the region.
 *
 * @param origin The origin of the batch
 * @param region The region on screen (longitude / latitude)
 * @param zoom The zoom of the camera
 */
export function retainedOriginErrorPx(
  origin: readonly [number, number],
  region: BoundingBox,
  zoom: number,
): number {
  const dLng = Math.max(Math.abs(region.minX - origin[0]), Math.abs(region.maxX - origin[0]));
  const dLat = Math.max(Math.abs(region.minY - origin[1]), Math.abs(region.maxY - origin[1]));
  const lat = Math.min(
    Math.max(Math.abs(region.minY), Math.abs(region.maxY)),
    MAX_MERCATOR_LATITUDE,
  );
  const latScale = 1 / Math.cos((lat * Math.PI) / 180);
  const pxPerDegree = (WORLD_SIZE_PX * 2 ** zoom) / 360;
  return 2 * FLOAT32_ROUNDOFF * Math.max(dLng, dLat * latScale) * pxPerDegree;
}

/**
 * The origin a batch should be built with again for the current view (null = keep it)
 *
 * The region on screen is the extent of the batch clipped to the view. When the current origin
 * leaves more than the tolerance there, the center of that region is proposed, provided it at
 * least halves the error (so that a region that is large on screen, where no origin can do
 * better, does not rebuild every frame).
 *
 * @param origin The origin the batch was built with
 * @param extent The extent of the batch (null when unknown: kept)
 * @param view The view (null when unknown: the whole extent is taken as on screen)
 * @param zoom The zoom of the camera
 */
export function rebasedRetainedOrigin(
  origin: readonly [number, number],
  extent: BoundingBox | null,
  view: BoundingBox | null,
  zoom: number,
): [number, number] | null {
  if (!extent) return null;
  const region: BoundingBox = view
    ? {
        minX: Math.max(extent.minX, view.minX),
        minY: Math.max(extent.minY, view.minY),
        maxX: Math.min(extent.maxX, view.maxX),
        maxY: Math.min(extent.maxY, view.maxY),
      }
    : extent;
  if (!(region.minX <= region.maxX && region.minY <= region.maxY)) return null;

  const error = retainedOriginErrorPx(origin, region, zoom);
  if (!(error > RETAINED_ORIGIN_TOLERANCE_PX)) return null;

  const candidate = boundsCenter(region);
  return retainedOriginErrorPx(candidate, region, zoom) < error / 2 ? candidate : null;
}

/**
 * Where the rows of a chunk lie as they are packed
 *
 * Each part of a row (a point, a line, a polygon) is packed on the turn that brings its middle
 * nearest to the origin of the chunk, so the parts lie within 180 degrees of the origin and half
 * of the width of the widest of them.
 */
export interface PackedExtent {
  /**
   * The box of the parts on the turns they are packed on (west, south, east, north; Infinity,
   * Infinity, -Infinity, -Infinity when there are none). It is widened in place
   */
  readonly packedBounds: Float64Array;
  /** Half of the width of the widest part, in degrees of longitude (0 when there are none) */
  partHalfWidth: number;
}

/** The part of a chunk in view that its origin is chosen for */
interface TargetPart {
  /** The turn the box is seen on */
  readonly turn: number;
  readonly region: BoundingBox;
  /** The error the origin measured leaves in the region, in CSS px */
  readonly error: number;
}

/**
 * The part of a chunk in view that holds the center of the camera, or else the nearest to it
 *
 * The box moved by whole turns may meet the view on more than one of them. Of the parts as near as
 * each other, it is the one the origin leaves the smallest error in, then the one on the first
 * turn: a part packed far from the origin is not taken when another shows the same place.
 *
 * @param turns The turns the box is drawn on, in ascending order (when null, every turn a chunk may
 *   be drawn on, `turnReach`, that meets the view)
 * @returns null when no part is in view
 */
function targetPartOf(
  box: ArrayLike<number>,
  turns: readonly number[] | null,
  origin: readonly [number, number],
  range: ViewRange,
  zoom: number,
): TargetPart | null {
  const view: BoundingBox =
    range.mode === 'once'
      ? range.box
      : { minX: range.west, minY: range.south, maxX: range.east, maxY: range.north };
  const minY = Math.max(box[1], view.minY);
  const maxY = Math.min(box[3], view.maxY);
  if (!(minY <= maxY)) return null;

  let target: TargetPart | null = null;
  let targetDistance = Number.POSITIVE_INFINITY;
  const measure = (turn: number): void => {
    const minX = Math.max(box[0] + 360 * turn, view.minX);
    const maxX = Math.min(box[2] + 360 * turn, view.maxX);
    if (!(minX <= maxX)) return;
    const distance = Math.max(minX - range.center, range.center - maxX, 0);
    if (distance > targetDistance) return;
    const region: BoundingBox = { minX, minY, maxX, maxY };
    const error = retainedOriginErrorPx([origin[0] + 360 * turn, origin[1]], region, zoom);
    if (target && distance === targetDistance && !(error < target.error)) return;
    target = { turn, region, error };
    targetDistance = distance;
  };
  if (turns) {
    for (const turn of turns) measure(turn);
  } else {
    const met = turnRange(box, view.minX, view.maxX, 'both');
    const [first, last] = turnReach(range);
    if (met) {
      const end = Math.min(met[1], last);
      for (let turn = Math.max(met[0], first); turn <= end; turn++) measure(turn);
    }
  }
  return target;
}

/** Whether two origins are packed as the same one (they are rounded to Float32 for it) */
function sameOrigin(a: readonly [number, number], b: readonly [number, number]): boolean {
  return Math.fround(a[0]) === Math.fround(b[0]) && Math.fround(a[1]) === Math.fround(b[1]);
}

/** Whether a copy draws a box on two turns or more (a turn that only touches its part is not one) */
function drawnOnTwoTurns(box: ArrayLike<number>, shares: readonly CopyShare[]): boolean {
  return shares.some(({ west, east }) => {
    const turns = turnRange(box, west, east, 'none');
    return turns !== null && turns[1] > turns[0];
  });
}

/**
 * The origin a chunk should be built with again for what a frame shows (null = keep it)
 *
 * It reads what the whole frame shows, not the view of one copy of the world, so every copy gets
 * the same answer: a chunk with rows on both sides of the antimeridian is not built again for each
 * copy in turn. There are two rules, in this order.
 *
 * - The part of the chunk in view nearest to the center of the camera is measured. When the origin
 *   leaves more than the tolerance there, and the center of that part at least halves the error,
 *   the center is the new origin.
 * - 180 degrees from the origin is a seam, where parts packed on different turns lie next to each
 *   other. When the seam is in view, one copy draws the chunk on two turns, and its rows out of
 *   their order. An origin that takes the seam out of the view is then chosen: the center of the
 *   extent of the chunk, with which every part keeps its stored longitudes (when the error allows
 *   it), or else the center of the part in view. When neither does, the origin is kept.
 *
 * The new origin stays near the stored longitudes of the rows wherever the camera is. For a chunk
 * whose parts are packed on turns it is on the turn nearest to the center of the extent. For one
 * packed at its stored longitudes it is where the part in view is stored, as the turn nearest to the
 * center can be another one when the extent is wider than the world.
 *
 * @param origin The origin the chunk was built with
 * @param packed Where the rows are packed (null when the chunk packs every row at its stored
 *   longitudes: its box is then the extent, seen on the turns of the copies alone, and it has no
 *   seam)
 * @param bounds The extent of the chunk, in stored longitudes
 * @param range What the frame shows
 * @param zoom The zoom of the camera
 */
export function rangeRebasedOrigin(
  origin: readonly [number, number],
  packed: PackedExtent | null,
  bounds: BBox,
  range: ViewRange,
  zoom: number,
): [number, number] | null {
  const copies = range.mode === 'copies';
  const shares = copies ? copyShares(range) : [];
  const storedTurns = packed ? null : copies ? shares.map(({ shift }) => shift / 360) : [0];
  const box = packed ? packed.packedBounds : bounds;
  const target = targetPartOf(box, storedTurns, origin, range, zoom);
  if (!target) return null;

  const [lng, lat] = boundsCenter(target.region);
  const middle: [number, number] = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const candidate: [number, number] = [
    packed ? nearestLongitude(lng, middle[0]) : lng - 360 * target.turn,
    lat,
  ];
  const candidateMoves = !sameOrigin(candidate, origin);
  if (
    candidateMoves &&
    target.error > RETAINED_ORIGIN_TOLERANCE_PX &&
    retainedOriginErrorPx([lng, lat], target.region, zoom) < target.error / 2
  ) {
    return candidate;
  }

  if (!packed || !copies || !drawnOnTwoTurns(box, shares)) return null;

  if (bounds[2] - bounds[0] <= 360 && !sameOrigin(middle, origin)) {
    // Every part is packed at its stored longitudes about this origin, so the extent is where the
    // rows will be: the part in view is chosen again from it, as the frame after the build does
    const after = targetPartOf(bounds, null, middle, range, zoom);
    if (after && after.error <= RETAINED_ORIGIN_TOLERANCE_PX && !drawnOnTwoTurns(bounds, shares)) {
      return middle;
    }
  }

  const reach = 180 + packed.partHalfWidth;
  const about = [candidate[0] - reach, bounds[1], candidate[0] + reach, bounds[3]];
  return candidateMoves && !drawnOnTwoTurns(about, shares) ? candidate : null;
}
