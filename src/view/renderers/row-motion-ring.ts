// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How far the ring of a Circle the program of the rows places about its center moved
 * (`row-motion.ts`) may lie from the ring the write draws, for the Circles of a set of motion
 *
 * The write moves the center of a Circle by the motion of the rows that keep their shape and draws
 * the ring again about it with the radius times `sizeFactor` (`generateCirclePolygon`, on the
 * sphere). The program of the rows places each position of the ring held at its offset from the
 * center, not turned, times `sizeFactor` along both and, along the east, the ratio of the cosines
 * of the latitudes of the center before and after the move. The two agree to the first order of
 * the angular radius δ = r / R: the offsets of the ring of a center at the latitude φ are, in
 * meters, `r (sin θ, cos θ)` plus a term of the second order whose size is at most `R δ² tan |φ|`
 * (the convergence of the meridians over the ring), the same in both up to the latitude and the
 * radius it is taken at. So the rings are off by at most
 *
 *     (r² / R) |s tan φ − s² tan φ'| + 2 (r³ / R²) (1 + tan² φ_max) (s + s³)
 *
 * meters, s being `sizeFactor` (1 for a move and a rotation) and φ, φ' the latitudes of a center
 * before and after the move; the last term bounds the third order. The latitudes are taken at the
 * corners, the middles of the edges and the middle of the box of the centers of the Circles of the
 * set, moved by the built-in computation. Under moves stacked under the operation (a set composed
 * for a drag started again while the write of the one before arrives), the write draws the ring
 * again about the center each operation moves, with the radius times each `sizeFactor`: the bound
 * is the same with the centers moved by all of them in turn, s the product of their factors and φ'
 * the latitude after the last. For a move, a rotation or a scaling a hand drag reaches
 * (the Circle on the screen, at most three screens away) it is far below a pixel; for a move of a
 * set of large Circles far to the north or the south, it is not: the drawing then packs the
 * Circles of that set as they are drawn (`table-motion.ts`).
 *
 * @internal
 */

import { EARTH_RADIUS_METERS } from '@sakuzu/geo-shapes/coordinates';
import { applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import type { TransformOperation } from '../../shared/types/model.js';

/**
 * The most a ring placed about its center moved may be off the ring the write draws, in CSS pixels,
 * for the drawing to read the motion of its set: half a pixel, the rest left to the float32 of the
 * motion of the center
 *
 * @internal
 */
export const RING_GAP_PIXELS = 0.5;

/** The semi-major axis of WGS 84 (the radius of the Web Mercator world), in metres */
const SEMI_MAJOR_AXIS = 6378137;

/** The CSS pixels of the side of a tile of maplibre */
const TILE_PX = 512;

const DEGREE = Math.PI / 180;

/**
 * The Circles of a set: the largest radius and the box of their centers
 *
 * @internal
 */
export interface RingSpread {
  /** In meters */
  readonly radius: number;
  /** West, south, east, north (degrees) */
  readonly box: readonly [number, number, number, number];
}

/** Nine centers moved by an operation of the built-in computation, as Circles (keeping shape) */
function movedCenters(operation: TransformOperation, coordinates: Float64Array): Float64Array {
  const moved = new Float64Array(18);
  applyBuiltInTransform(
    operation,
    {
      operationId: 0,
      featureCount: 9,
      coordinates,
      valuesPerPosition: 2,
      positionStarts: Int32Array.from({ length: 10 }, (_, i) => i),
      rotationDegrees: null,
      bearingDegrees: null,
      size: null,
      isScaledUniformly: new Uint8Array(9).fill(1),
    },
    { coordinates: moved, rotationDegrees: null, bearingDegrees: null, size: null },
  );
  return moved;
}

/**
 * The most, in CSS pixels at a zoom, the rings of the Circles of a set placed about their centers
 * moved may lie from the rings the write draws, for an operation over the operations under it
 *
 * @param under The operations applied before it, in order (moves stacked under it)
 * @internal
 */
export function ringGapPixels(
  operation: TransformOperation,
  spread: RingSpread,
  zoom: number,
  under: readonly TransformOperation[] = [],
): number {
  const [west, south, east, north] = spread.box;
  const xs = [west, (west + east) / 2, east];
  const ys = [south, (south + north) / 2, north];
  const coordinates = new Float64Array(18);
  for (let i = 0; i < 9; i++) {
    coordinates[i * 2] = xs[i % 3] as number;
    coordinates[i * 2 + 1] = ys[Math.floor(i / 3)] as number;
  }
  let moved: Float64Array = coordinates;
  let s = 1;
  for (const each of [...under, operation]) {
    moved = movedCenters(each, moved);
    if (each.kind === 'scale') s *= each.sizeFactor;
  }
  let second = 0;
  let tangents = 0;
  let cosine = 1;
  for (let i = 0; i < 9; i++) {
    const before = Math.tan((coordinates[i * 2 + 1] as number) * DEGREE);
    const latitude = (moved[i * 2 + 1] as number) * DEGREE;
    const after = Math.tan(latitude);
    second = Math.max(second, Math.abs(s * before - s * s * after));
    tangents = Math.max(tangents, before * before, after * after);
    cosine = Math.min(cosine, Math.cos(latitude));
  }
  const r = spread.radius;
  const R = EARTH_RADIUS_METERS;
  const meters = ((r * r) / R) * second + ((2 * r ** 3) / (R * R)) * (1 + tangents) * (s + s ** 3);
  const metersPerPixel =
    (2 * Math.PI * SEMI_MAJOR_AXIS * Math.max(cosine, 0)) / (TILE_PX * 2 ** zoom);
  if (!(metersPerPixel > 0) || !Number.isFinite(meters)) return Number.POSITIVE_INFINITY;
  return meters / metersPerPixel;
}
