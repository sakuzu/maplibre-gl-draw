// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The motion of a set of motion on the GPU, through its float32 copy in JavaScript, for positions
 * moved more than a quarter turn from where the center of the camera is moved to, along the
 * longitude or the latitude (the globe seen from far shows them): each is drawn where the
 * built-in computation writes it (`applyBuiltInTransform`, float64), not on the opposite side of
 * the earth, as the arctangent of the ratio alone would take it. On the flat map, a position moved
 * more than half a turn from there (a line across the antimeridian, held past 180 degrees) is drawn
 * at the longitude written, continuous with the one it had, wherever the origin of its chunk is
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

/**
 * Where points are drawn moved on the flat map, from the center of the camera, as positions: the
 * longitude as far from the center as it is drawn (the flat map draws a longitude past the
 * antimeridian where it is, a turn from its copy)
 */
function drawnFlat(
  points: readonly LngLat[],
  operation: TransformOperation,
  center: LngLat,
  origin: LngLat,
): LngLat[] {
  const values = new MotionUniformValues();
  expect(values.writeSet(1, operation, center, center)).toBe(true);
  values.writeOrigin(origin);
  return points.map((point): LngLat => {
    const offset: LngLat = [Math.fround(point[0] - origin[0]), Math.fround(point[1] - origin[1])];
    const moved = moveOffsetFloat32(values, 0, offset);
    return [center[0] + moved[0], center[1] + moved[1]];
  });
}

describe('the motion of a set of motion on the GPU, half a turn from the center of the camera', () => {
  // Points of a line across the antimeridian, its longitudes held past 180 degrees as the write
  // keeps them
  const points: LngLat[] = [177, 179, 181, 200].map((lng): LngLat => [lng, 10]);

  it('draws a position moved past half a turn from the center at the longitude written', () => {
    const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [2, 0] };
    const done = written(points, operation);
    expect(done.map(([lng]) => Math.round(lng))).toEqual([179, 181, 183, 202]);
    // The chunk of the points from the center, or from the antimeridian
    for (const origin of [
      [0, 0],
      [180, 10],
    ] as LngLat[]) {
      drawnFlat(points, operation, [0, 0], origin).forEach((drawn, i) => {
        const to = done[i] as LngLat;
        expect(Math.abs(drawn[0] - to[0])).toBeLessThan(PIXEL / 4);
        expect(Math.abs(drawn[1] - to[1])).toBeLessThan(PIXEL / 4);
      });
    }
  });

  it('draws a position turned past half a turn from the center at the longitude written', () => {
    const operation: TransformOperation = {
      kind: 'rotate',
      center: [100, 0],
      counterclockwiseDegrees: 3,
    };
    const far: LngLat[] = [
      [279, 5],
      [281, -5],
    ];
    const done = written(far, operation);
    drawnFlat(far, operation, [100, 0], [280, 0]).forEach((drawn, i) => {
      const to = done[i] as LngLat;
      expect(Math.abs(drawn[0] - to[0])).toBeLessThan(PIXEL / 4);
      expect(Math.abs(drawn[1] - to[1])).toBeLessThan(PIXEL / 4);
    });
  });
});

describe('the motion of a set of motion on the GPU, its longitude taken as the write takes it', () => {
  /** Expects points to be drawn on the flat map where they are written, from chunks of origins */
  function expectWritten(
    points: readonly LngLat[],
    operation: TransformOperation,
    center: LngLat,
    origins: readonly LngLat[],
  ): void {
    const done = written(points, operation);
    for (const origin of origins) {
      drawnFlat(points, operation, center, origin).forEach((drawn, i) => {
        const to = done[i] as LngLat;
        expect(Math.abs(drawn[0] - to[0]), `${points[i]} from ${origin}`).toBeLessThan(PIXEL / 4);
        expect(Math.abs(drawn[1] - to[1]), `${points[i]} from ${origin}`).toBeLessThan(PIXEL / 4);
      });
    }
  }

  it('draws a position turned far about a center away from the camera where it is written', () => {
    // A third of a turn about (0, 0), the camera at (20, 0): (80, 0) is written at -70.57, nearest
    // the longitude it had, not a turn from there nearest where the center of the camera goes
    const operation: TransformOperation = {
      kind: 'rotate',
      center: [0, 0],
      counterclockwiseDegrees: 120,
    };
    const point: LngLat = [80, 0];
    expect(written([point], operation)[0]?.[0]).toBeCloseTo(-70.57, 2);
    expectWritten([point], operation, [20, 0], [point, [0, 0]]);
  });

  it('draws positions turned half a turn about a center away from the camera where written', () => {
    const operation: TransformOperation = {
      kind: 'rotate',
      center: [0, 0],
      counterclockwiseDegrees: 180,
    };
    const points: LngLat[] = [
      [50, 10],
      [70, 10],
      [90, 10],
      [120, 5],
    ];
    expect(written(points, operation).map(([lng]) => Math.round(lng))).toEqual([
      -50, -70, 270, 240,
    ]);
    expectWritten(
      points,
      operation,
      [30, 0],
      [
        [0, 0],
        [90, 10],
      ],
    );
  });

  it('draws a position moved more than half a turn where it is written', () => {
    const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [200, 0] };
    const points: LngLat[] = [
      [10, 10],
      [-30, 0],
    ];
    expect(written(points, operation).map(([lng]) => Math.round(lng))).toEqual([210, 170]);
    expectWritten(
      points,
      operation,
      [0, 0],
      [
        [0, 0],
        [-30, 0],
      ],
    );
  });

  it('draws a position moved by moves stacked past half a turn where they write it', () => {
    // A drag grabbed again while the write of a move of 200 degrees arrives: the move under it is
    // written first, then the operation from where it left the position
    const under: TransformOperation = { kind: 'translate', from: [0, 0], to: [200, 0] };
    const operation: TransformOperation = { kind: 'translate', from: [200, 0], to: [202, 0] };
    const points: LngLat[] = [
      [10, 10],
      [-30, 0],
      [-178, -60],
    ];
    const done = written(written(points, under), operation);
    expect(done.map(([lng]) => Math.round(lng))).toEqual([212, 172, 24]);
    const center: LngLat = [0, 0];
    for (const origin of [[0, 0] as LngLat, [-30, 0] as LngLat]) {
      const values = new MotionUniformValues();
      expect(values.writeSet(1, operation, center, center, [under])).toBe(true);
      values.writeOrigin(origin);
      points.forEach((point, i) => {
        const offset: LngLat = [
          Math.fround(point[0] - origin[0]),
          Math.fround(point[1] - origin[1]),
        ];
        const moved = moveOffsetFloat32(values, 0, offset);
        const to = done[i] as LngLat;
        expect(Math.abs(center[0] + moved[0] - to[0]), `${point} from ${origin}`).toBeLessThan(
          PIXEL / 4,
        );
        expect(Math.abs(center[1] + moved[1] - to[1]), `${point} from ${origin}`).toBeLessThan(
          PIXEL / 4,
        );
      });
    }
  });
});
