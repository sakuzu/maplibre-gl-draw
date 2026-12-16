// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The motion of a set of motion on the GPU, through its float32 copy in JavaScript, for positions
 * moved more than a quarter turn from where the center of the camera is moved to, along the
 * longitude or the latitude (the globe seen from far shows them): each is drawn where the
 * built-in computation writes it (`applyBuiltInTransform`, float64), not on the opposite side of
 * the earth, as the arctangent of the ratio alone would take it
 */

import { describe, expect, it } from 'vitest';
import { applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import type { TransformInput, TransformOperation } from '../../shared/types/model.js';
import { MotionUniformValues, moveOffsetFloat32 } from './row-motion.js';

type LngLat = [number, number];

/** The positions the built-in computation writes for points */
function written(points: readonly LngLat[], operation: TransformOperation): LngLat[] {
  const n = points.length;
  const coordinates = new Float64Array(n * 2);
  points.forEach((p, i) => {
    coordinates.set(p, i * 2);
  });
  const input: TransformInput = {
    operationId: 1,
    featureCount: n,
    coordinates,
    valuesPerPosition: 2,
    positionStarts: Int32Array.from({ length: n + 1 }, (_, i) => i),
    rotationDegrees: null,
    bearingDegrees: null,
    size: null,
    isScaledUniformly: null,
  };
  const output = {
    coordinates: new Float64Array(n * 2),
    rotationDegrees: null,
    bearingDegrees: null,
    size: null,
  };
  applyBuiltInTransform(operation, input, output);
  return points.map((_, i): LngLat => [output.coordinates[i * 2], output.coordinates[i * 2 + 1]]);
}

/** The degrees between a position drawn and one written (the longitudes a turn apart nearest) */
function gap(a: LngLat, b: LngLat): number {
  const dLng = a[0] - b[0] - 360 * Math.round((a[0] - b[0]) / 360);
  return Math.max(Math.abs(dLng) * Math.cos((b[1] * Math.PI) / 180), Math.abs(a[1] - b[1]));
}

/** The largest gap in degrees between where points are drawn moved and where they are written */
function worstGap(
  points: readonly LngLat[],
  operation: TransformOperation,
  center: LngLat,
  origin: LngLat,
): number {
  const values = new MotionUniformValues();
  expect(values.writeSet(1, operation, center, center)).toBe(true);
  values.writeOrigin(origin);
  const done = written(points, operation);
  let worst = 0;
  points.forEach((point, i) => {
    const offset: LngLat = [Math.fround(point[0] - origin[0]), Math.fround(point[1] - origin[1])];
    const moved = moveOffsetFloat32(values, 0, offset);
    worst = Math.max(worst, gap([center[0] + moved[0], center[1] + moved[1]], done[i] as LngLat));
  });
  return worst;
}

/** Points along a parallel, every 2 degrees of the longitude */
function along(lat: number, west: number, east: number): LngLat[] {
  const points: LngLat[] = [];
  for (let lng = west; lng <= east; lng += 2) points.push([lng, lat]);
  return points;
}

// A pixel of the globe at zoom 1.5 spans about 0.25 degrees at the equator
const PIXEL = 360 / (512 * 2 ** 1.5);

describe('the motion of a set of motion on the GPU, far from the center of the camera', () => {
  const center: LngLat = [0, 20];

  it('draws a position moved more than a quarter turn east or west of the center', () => {
    // The camera of a globe seen from far: the rows span 140 degrees of the longitude, and the
    // move takes those at its east end past a quarter turn from where the center is moved to
    const points = along(-22, -70, 70);
    const operation: TransformOperation = {
      kind: 'translate',
      from: center,
      to: [20.9, 6.1],
    };
    expect(worstGap(points, operation, center, center)).toBeLessThan(PIXEL / 4);
    expect(worstGap(points, operation, center, [-30, -20])).toBeLessThan(PIXEL / 4);
  });

  it('draws a position turned more than a quarter turn north or south of the center', () => {
    const points = [...along(-70, -40, 40), ...along(80, -40, 40)];
    const operation: TransformOperation = {
      kind: 'rotate',
      center,
      counterclockwiseDegrees: 8,
    };
    expect(worstGap(points, operation, center, center)).toBeLessThan(PIXEL / 4);
  });
});
