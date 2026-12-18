// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How far the pattern of a dashed or dotted row the program of the rows moves (`row-motion.ts`)
 * may slide along it, for the dashed rows of a set of motion (user decision 11)
 *
 * The chunk holds, for each segment of a dashed row, the length of its line before the segment as
 * the CPU measured it on the Web Mercator plane when it packed the row (`dashSegmentLength`); the
 * program cuts the pattern by that length times the factor of the lengths of the motion
 * (`lengthFactorOf`). The write measures the line again where it moved it. A segment of length ℓ
 * moved by the motion is, on the Web Mercator plane, of a length between σ₂ ℓ and σ₁ ℓ, σ₁ ≥ σ₂
 * being the singular values of the Jacobian of the motion there (the ellipsoid makes the plane
 * stretch the east from the north by about e² cos² φ, so even a rotation changes the lengths by the
 * direction of a segment; a move far changes them by the ratio of the cosines of the latitudes).
 * So the pattern of a position slides by at most
 *
 *     Λ max(|σ₁ − f|, |σ₂ − f|)
 *
 * Λ being the length of the line before it and f the factor the program multiplies by. The
 * Jacobian is taken at the corners, the middles of the edges and the middle of the box of the
 * dashed rows, by the built-in computation, and the most of it is widened by a quarter for the
 * places between them. The drawing packs the dashed rows of a set as they are drawn once the
 * bound for the longest of them passes half the shortest dash or gap of their patterns
 * (`table-motion.ts`).
 *
 * A Circle is not counted: its ring is placed about its center moved, not turned, and sized as the
 * write sizes it, so the pattern of its outline does not slide (`rows-dash-slide.test.ts`).
 *
 * @internal
 */

import { applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { DASH_COEFFICIENTS } from './line/dash.js';
import { lengthFactorOf } from './row-motion.js';
import type { RowsDashes } from './rows/rows-format.js';

/**
 * The share of the shortest dash or gap of the patterns of the dashed rows of a set the bound of
 * their slide may reach for the drawing to read the motion of the set for them
 *
 * @internal
 */
export const DASH_SLIDE_SHARE = 0.5;

/** The room the most of the Jacobian at the places sampled is widened by */
const ROOM = 1.25;

/** The step of the differences the Jacobian is taken from, in degrees */
const STEP = 1e-5;

const DEGREE = Math.PI / 180;

/** The Web Mercator y of a latitude, in degrees of the plane (as a longitude is) */
function mercatorY(lat: number): number {
  return Math.log(Math.tan(Math.PI / 4 + (lat * DEGREE) / 2)) / DEGREE;
}

/** A longitude difference within [-180, 180) */
function wrapped(delta: number): number {
  return delta - 360 * Math.floor((delta + 180) / 360);
}

/**
 * The shortest dash or gap, in CSS px at a zoom, of the patterns of the dashed and dotted rows
 * noted (Infinity for none): the dash is `max(a, b w)` and the gap `max(w + 1, c w)` for a row `w`
 * pixels wide (`dash.ts`), each growing with `w`, so the narrowest row of each pattern has the
 * shortest
 *
 * @internal
 */
export function shortestDashPiece(dashes: RowsDashes, zoom: number): number {
  let shortest = Number.POSITIVE_INFINITY;
  for (const [at, pattern] of [
    [0, DASH_COEFFICIENTS.dashed],
    [2, DASH_COEFFICIENTS.dotted],
  ] as const) {
    const w = Math.min(dashes.widths[at] as number, (dashes.widths[at + 1] as number) * 2 ** zoom);
    if (!(w < Number.POSITIVE_INFINITY)) continue;
    const dash = Math.max(pattern.a, pattern.b * w);
    const gap = Math.max(w + 1, pattern.c * w);
    shortest = Math.min(shortest, dash, gap);
  }
  return shortest;
}

/**
 * The most, in CSS pixels at a zoom, the pattern of a dashed row of a set may slide along it while
 * the program of the rows moves it by the operations (in the order applied)
 *
 * @param box The box of the dashed rows (west, south, east, north, degrees)
 * @param length The length of the longest, in CSS px at zoom 0
 * @internal
 */
export function dashSlidePixels(
  operations: readonly TransformOperation[],
  box: readonly [number, number, number, number],
  length: number,
  zoom: number,
): number {
  if (!(length > 0)) return 0;
  let factor = 1;
  for (const operation of operations) factor *= lengthFactorOf(operation, false);
  const [west, south, east, north] = box;
  // Each place, and the places a step east, west, north and south of it
  const coordinates = new Float64Array(9 * 5 * 2);
  for (let i = 0; i < 9; i++) {
    const lng = [west, (west + east) / 2, east][i % 3] as number;
    const lat = [south, (south + north) / 2, north][Math.floor(i / 3)] as number;
    const near = [
      [lng, lat],
      [lng + STEP, lat],
      [lng - STEP, lat],
      [lng, lat + STEP],
      [lng, lat - STEP],
    ];
    for (let k = 0; k < 5; k++) coordinates.set(near[k] as number[], (i * 5 + k) * 2);
  }
  let moved: Float64Array = coordinates;
  for (const operation of operations) moved = movedPositions(operation, moved);
  let most = 0;
  for (let i = 0; i < 9; i++) {
    const at = (k: number, axis: number) => moved[(i * 5 + k) * 2 + axis] as number;
    const lat = coordinates[i * 10 + 1] as number;
    const dy = mercatorY(lat + STEP) - mercatorY(lat - STEP);
    // The Jacobian on the plane: the east and the north differences moved, over those before
    const a = wrapped(at(1, 0) - at(2, 0)) / (2 * STEP);
    const c = (mercatorY(at(1, 1)) - mercatorY(at(2, 1))) / (2 * STEP);
    const b = wrapped(at(3, 0) - at(4, 0)) / dy;
    const d = (mercatorY(at(3, 1)) - mercatorY(at(4, 1))) / dy;
    const squares = a * a + b * b + c * c + d * d;
    const det = Math.abs(a * d - b * c);
    const root = Math.sqrt(Math.max(squares * squares - 4 * det * det, 0));
    const high = Math.sqrt((squares + root) / 2);
    const low = Math.sqrt(Math.max((squares - root) / 2, 0));
    most = Math.max(most, Math.abs(high - factor), Math.abs(low - factor));
  }
  const px = length * 2 ** zoom * most * ROOM;
  return Number.isFinite(px) ? px : Number.POSITIVE_INFINITY;
}

/** The positions an operation writes for positions (two values each), each its own feature */
function movedPositions(operation: TransformOperation, coordinates: Float64Array): Float64Array {
  const count = coordinates.length / 2;
  const out = new Float64Array(coordinates.length);
  applyBuiltInTransform(
    operation,
    {
      operationId: 0,
      featureCount: count,
      coordinates,
      valuesPerPosition: 2,
      positionStarts: Int32Array.from({ length: count + 1 }, (_, i) => i),
      rotationDegrees: null,
      bearingDegrees: null,
      size: null,
      isScaledUniformly: new Uint8Array(count),
    },
    { coordinates: out, rotationDegrees: null, bearingDegrees: null, size: null },
  );
  return out;
}
