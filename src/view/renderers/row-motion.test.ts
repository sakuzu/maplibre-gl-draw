// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The motion of a set of motion on the GPU, through its float32 copy in JavaScript
 *
 * - What is drawn moved is within a pixel of what the built-in computation writes once let go
 *   (`applyBuiltInTransform`, float64), at zoom 18 and 22 for the points seen on the screen (the
 *   center of the camera within 450 pixels of each, the origin of the chunk near where the
 *   center is moved from), and at the zoom where the selection fits a screen of 1,000 pixels
 *   (the origin left at the center of the selection): over 0.2 degrees around Tokyo (moves to the
 *   east and to the north, a rotation, scalings), over the whole of Japan (a move from Tokyo to
 *   Sapporo, a rotation, a scaling), near the pole (at the north edge of the flat map) and across
 *   the 180 degree meridian. The center of a rotation or a scaling is one of the points. The
 *   moved offsets are taken from the center of the camera, as the projection takes them (without
 *   the shift of the origin of the chunk)
 * - Near the pole, from the reference point given in place of one that does not settle (the
 *   center of the box of the selection), at the zoom where the selection fits the screen
 * - A row that keeps its shape is scaled by `sizeFactor`
 * - An operation that moves nothing has no motion; a set whose operation moves only the rows that
 *   keep their shape moves the others by the motion that moves nothing; a set taken away has none
 * - When no position moves onto the center of the camera (a scaling that shrinks the rows into a
 *   patch away from it), the reference point is the one given, and the rows are drawn within a
 *   pixel from it
 */

import { describe, expect, it } from 'vitest';
import { affineOf, applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import type { TransformInput, TransformOperation } from '../../shared/types/model.js';
import {
  type MotionFrame,
  MotionUniformValues,
  motionFrameAt,
  motionFrameOf,
  motionSlotOf,
  moveOffsetFloat32,
  referenceOf,
} from './row-motion.js';

const DEG = Math.PI / 180;

/** The values of the motion of an operation from the point a set falls back to, whatever settles */
function fromFallback(
  operation: TransformOperation,
  uniform: boolean,
  center: readonly [number, number],
  fallback: readonly [number, number],
): MotionFrame | null {
  const affine = affineOf(operation, uniform);
  return affine ? motionFrameAt(affine.L, affine.t, center, fallback) : null;
}
const TILE = 512;

type LngLat = [number, number];

/** A random number generator of a fixed seed (mulberry32) */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The corners of a box and 1,500 points in it */
function scatter(seed: number, west: number, south: number, east: number, north: number): LngLat[] {
  const next = random(seed);
  const out: LngLat[] = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
  ];
  for (let i = 0; i < 1500; i++) {
    out.push([west + (east - west) * next(), south + (north - south) * next()]);
  }
  return out;
}

/** Web Mercator world coordinates (0 to 1 over a turn) */
function world([lng, lat]: readonly number[]): LngLat {
  const s = Math.sin((lat as number) * DEG);
  return [((lng as number) + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}

function fromWorld([x, y]: readonly [number, number]): LngLat {
  return [x * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI];
}

/** The pixels between two points at a zoom (the longitudes a whole number of turns apart nearest) */
function pixels(a: readonly number[], b: readonly number[], zoom: number): number {
  const wa = world(a);
  const wb = world(b);
  const dx = wa[0] - wb[0] - Math.round(wa[0] - wb[0]);
  return Math.hypot(dx, wa[1] - wb[1]) * TILE * 2 ** zoom;
}

/** The positions the built-in computation writes for points */
function written(points: readonly LngLat[], operation: TransformOperation, uniform: boolean) {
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
    isScaledUniformly: uniform ? new Uint8Array(n).fill(1) : null,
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

/** The box of points in Web Mercator world coordinates */
function boxOf(list: readonly (readonly number[])[]): readonly [number, number, number, number] {
  const w = list.map(world);
  const xs = w.map((v) => v[0]);
  const ys = w.map((v) => v[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The center of a box of world coordinates, as a longitude and a latitude */
function centerOf(box: readonly [number, number, number, number]): LngLat {
  return fromWorld([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]);
}

const f32 = (p: readonly number[]): LngLat => [
  Math.fround(p[0] as number),
  Math.fround(p[1] as number),
];

/**
 * Where a point is drawn: its offset from the origin of the chunk moved by the motion, the shift
 * of the origin taken away and added again by the projection (float32), from the center
 */
function drawnAt(frame: MotionFrame, origin: LngLat, center: LngLat, point: LngLat): LngLat {
  const values = new MotionUniformValues();
  values.writeFrame(0, frame);
  values.writeOrigin(origin);
  const offset: LngLat = [Math.fround(point[0] - origin[0]), Math.fround(point[1] - origin[1])];
  const moved = moveOffsetFloat32(values, 0, offset);
  return [center[0] + moved[0], center[1] + moved[1]];
}

/** How the reference point of a test is chosen */
type Reference = 'found' | 'fallback';

/** The largest gap in pixels between what is drawn and what is written */
function worstGap(
  points: readonly LngLat[],
  operation: TransformOperation,
  zoom: number | 'fit',
  uniform = false,
  reference: Reference = 'found',
): number {
  const next = random(99);
  const done = written(points, operation, uniform);
  const before = boxOf(points);
  // The fallback of the reference point: the center of the box before the move
  const fallback = f32(centerOf(before));
  const fitZoom = Math.log2(1000 / (TILE * Math.max(before[2] - before[0], before[3] - before[1])));
  const fitCenter = f32(centerOf(boxOf(done)));
  let worst = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i] as LngLat;
    const to = done[i] as LngLat;
    let center: LngLat;
    let z: number;
    if (zoom === 'fit') {
      z = fitZoom;
      center = fitCenter;
    } else {
      z = zoom;
      const w = world(to);
      const span = 450 / (TILE * 2 ** zoom);
      center = f32(fromWorld([w[0] + (2 * next() - 1) * span, w[1] + (2 * next() - 1) * span]));
    }
    const frame =
      reference === 'found'
        ? motionFrameOf(operation, uniform, center, fallback)
        : fromFallback(operation, uniform, center, fallback);
    if (!frame) throw new Error('no motion');
    // The origin of the chunk: near where the center is moved from, or the center of the selection
    const origin: LngLat =
      zoom === 'fit' || reference === 'fallback'
        ? fallback
        : f32([frame.fromLon + 360 * Math.round((p[0] - frame.fromLon) / 360), frame.fromLat]);
    worst = Math.max(worst, pixels(drawnAt(frame, origin, center, p), to, z));
  }
  return worst;
}

const TOKYO_CENTER: LngLat = [139.7, 35.68];
const JAPAN_CENTER: LngLat = [137, 38];
const TOKYO: LngLat = [139.6917, 35.6895];
const SAPPORO: LngLat = [141.3544, 43.0621];
const POLE_CENTER: LngLat = [20, 84.5];
const MERIDIAN_CENTER: LngLat = [180, 50.1];

const SCENES: Array<[string, readonly LngLat[], TransformOperation]> = (() => {
  const tokyo = [...scatter(1, 139.6, 35.58, 139.8, 35.78), TOKYO_CENTER];
  const japan = [...scatter(2, 129, 31, 145, 45), JAPAN_CENTER];
  const pole = [...scatter(4, 15, 84, 25, 85), POLE_CENTER];
  const meridian = [...scatter(5, 179.8, 50, 180.2, 50.2), MERIDIAN_CENTER];
  return [
    ['Tokyo, east', tokyo, { kind: 'translate', from: TOKYO_CENTER, to: [139.75, 35.68] }],
    ['Tokyo, north', tokyo, { kind: 'translate', from: TOKYO_CENTER, to: [139.7, 35.73] }],
    [
      'Tokyo, 30 degrees',
      tokyo,
      { kind: 'rotate', center: TOKYO_CENTER, counterclockwiseDegrees: 30 },
    ],
    [
      'Tokyo, 1.5 times',
      tokyo,
      { kind: 'scale', center: TOKYO_CENTER, eastFactor: 1.5, northFactor: 1.5, sizeFactor: 1.5 },
    ],
    [
      'Tokyo, 2 times east',
      tokyo,
      { kind: 'scale', center: TOKYO_CENTER, eastFactor: 2, northFactor: 1, sizeFactor: 1 },
    ],
    ['Japan, Tokyo to Sapporo', japan, { kind: 'translate', from: TOKYO, to: SAPPORO }],
    [
      'Japan, 30 degrees',
      japan,
      { kind: 'rotate', center: JAPAN_CENTER, counterclockwiseDegrees: 30 },
    ],
    [
      'Japan, 1.5 times',
      japan,
      { kind: 'scale', center: JAPAN_CENTER, eastFactor: 1.5, northFactor: 1.5, sizeFactor: 1.5 },
    ],
    ['near the pole, north', pole, { kind: 'translate', from: POLE_CENTER, to: [22, 84.9] }],
    [
      'near the pole, 30 degrees',
      pole,
      { kind: 'rotate', center: POLE_CENTER, counterclockwiseDegrees: 30 },
    ],
    [
      'near the pole, 1.5 times',
      pole,
      { kind: 'scale', center: POLE_CENTER, eastFactor: 1.5, northFactor: 1.5, sizeFactor: 1.5 },
    ],
    [
      'across the meridian, east',
      meridian,
      { kind: 'translate', from: MERIDIAN_CENTER, to: [180.3, 50.1] },
    ],
    [
      'across the meridian, 30 degrees',
      meridian,
      { kind: 'rotate', center: MERIDIAN_CENTER, counterclockwiseDegrees: 30 },
    ],
    [
      'across the meridian, 1.5 times',
      meridian,
      {
        kind: 'scale',
        center: MERIDIAN_CENTER,
        eastFactor: 1.5,
        northFactor: 1.5,
        sizeFactor: 1.5,
      },
    ],
  ];
})();

describe('the motion of a set of motion on the GPU', () => {
  for (const [name, points, operation] of SCENES) {
    it(`draws within a pixel of what the built-in computation writes: ${name}`, () => {
      expect(worstGap(points, operation, 18)).toBeLessThan(1);
      expect(worstGap(points, operation, 22)).toBeLessThan(1);
      expect(worstGap(points, operation, 'fit')).toBeLessThan(1);
    });
  }

  it('draws within a pixel near the pole from the reference point given in place', () => {
    // The reference point is given in place when no position moves onto the center of the
    // camera, so the rows are seen away from it, at a zoom that shows them: the zoom where they
    // fit the screen
    for (const [name, points, operation] of SCENES.filter(([n]) => n.startsWith('near'))) {
      expect(worstGap(points, operation, 'fit', false, 'fallback'), name).toBeLessThan(1);
    }
  });

  it('scales a row that keeps its shape by the factor of the size', () => {
    const points = scatter(3, 139.6, 35.58, 139.8, 35.78);
    const operation: TransformOperation = {
      kind: 'scale',
      center: TOKYO_CENTER,
      eastFactor: 2,
      northFactor: 0.5,
      sizeFactor: 1.25,
    };
    expect(worstGap(points, operation, 22, true)).toBeLessThan(1);
    expect(worstGap(points, operation, 'fit', true)).toBeLessThan(1);
  });

  it('has no motion for an operation that moves nothing', () => {
    expect(
      motionFrameOf(
        { kind: 'rotate', center: TOKYO_CENTER, counterclockwiseDegrees: 0 },
        false,
        TOKYO,
        TOKYO,
      ),
    ).toBe(null);
    expect(
      motionFrameOf({ kind: 'translate', from: TOKYO, to: [...TOKYO] }, false, TOKYO, TOKYO),
    ).toBe(null);
    const values = new MotionUniformValues();
    expect(
      values.writeSet(
        3,
        { kind: 'scale', center: TOKYO_CENTER, eastFactor: 1, northFactor: 1, sizeFactor: 1 },
        TOKYO,
        TOKYO,
      ),
    ).toBe(false);
    expect(values.moving).toBe(0);
  });

  it('moves the rows that do not keep their shape by nothing when only the others move', () => {
    const values = new MotionUniformValues();
    const operation: TransformOperation = {
      kind: 'scale',
      center: TOKYO_CENTER,
      eastFactor: 1,
      northFactor: 1,
      sizeFactor: 2,
    };
    const center = f32(TOKYO);
    expect(values.writeSet(2, operation, center, TOKYO_CENTER)).toBe(true);
    expect(values.moving).toBe(1 << 2);
    const origin = f32(TOKYO_CENTER);
    values.writeOrigin(origin);
    const point: LngLat = [139.71, 35.69];
    const offset: LngLat = [Math.fround(point[0] - origin[0]), Math.fround(point[1] - origin[1])];
    const still = moveOffsetFloat32(values, motionSlotOf(2, false), offset);
    expect(pixels([center[0] + still[0], center[1] + still[1]], point, 22)).toBeLessThan(1);
    const moved = moveOffsetFloat32(values, motionSlotOf(2, true), offset);
    const [to] = written([point], operation, true);
    expect(pixels([center[0] + moved[0], center[1] + moved[1]], to as LngLat, 22)).toBeLessThan(1);
    // A set taken away has no motion
    expect(values.writeSet(2, null, center, TOKYO_CENTER)).toBe(false);
    expect(values.moving).toBe(0);
  });

  it('takes the reference point given when no position moves onto the center of the camera', () => {
    // Scaled down a thousand times, the rows are a patch of 50 metres around Tokyo: nothing moves
    // onto a center 50 kilometres away
    const operation: TransformOperation = {
      kind: 'scale',
      center: TOKYO_CENTER,
      eastFactor: 0.001,
      northFactor: 0.001,
      sizeFactor: 0.001,
    };
    const affine = affineOf(operation, false);
    if (!affine) throw new Error('no affine map');
    const far: LngLat = [140.2, 35.68];
    expect(referenceOf(affine.L, affine.t, far)).toBe(null);
    const fallback: LngLat = [139.65, 35.65];
    const frame = motionFrameOf(operation, false, far, fallback);
    expect(frame?.fromLon).toBe(fallback[0]);
    expect(frame?.fromLat).toBe(fallback[1]);
    // Near the patch, a position moves onto the center
    const near: LngLat = [139.7002, 35.6801];
    const found = referenceOf(affine.L, affine.t, near);
    expect(found).not.toBe(null);
    // The rows of 0.2 degrees around Tokyo, shrunk into the patch, seen from that center at the
    // zoom where the patch is 400 pixels from it: drawn within a pixel from the reference point
    // given (the center of their box before)
    const points = scatter(6, 139.6, 35.58, 139.8, 35.78);
    const box = f32(centerOf(boxOf(points)));
    const center = f32(far);
    const zoom = Math.log2(400 / (TILE * (world(far)[0] - world(TOKYO_CENTER)[0])));
    const shrunk = motionFrameOf(operation, false, center, box);
    if (!shrunk) throw new Error('no motion');
    expect([shrunk.fromLon, shrunk.fromLat]).toEqual(box);
    const done = written(points, operation, false);
    let worst = 0;
    points.forEach((p, i) => {
      const gap = pixels(drawnAt(shrunk, box, center, p), done[i] as LngLat, zoom);
      worst = Math.max(worst, gap);
    });
    expect(worst).toBeLessThan(1);
  });
});
