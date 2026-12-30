// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The ring of a Circle the program of the rows places about its center moved by a set of motion
 * (`row-motion.ts`), against the ring the write draws, and the bound the drawing reads it by
 * (`row-motion-ring.ts`)
 *
 * The write moves the center by the motion of the rows that keep their shape and draws the ring
 * again from the north about it, with the radius times `sizeFactor`. The program moves the center
 * held in the chunk by the same motion and places each position of the ring at its offset from the
 * center held, not turned, times `sizeFactor` and, along the east, the ratio of the cosines of the
 * two latitudes. Position i of one ring is compared with position i of the other, both drawn from
 * the north.
 *
 * Under a move, a rotation and a scaling a hand drag reaches (Circles on the screen, the drag at
 * most three screens long, at zoom 18 and 22, the center of the camera within 450 pixels of the
 * position) every position, moved through the float32 copy of the program, is within a pixel of
 * the position written. The bound is above the gap of the formula in float64 for every scene, and
 * under half a pixel for the scenes of a hand drag; for a set of large Circles moved far to the
 * north it is above half a pixel, and the drawing packs those Circles as drawn.
 */

import { generateCirclePolygon } from '@sakuzu/geo-shapes/coordinates';
import { describe, expect, it } from 'vitest';
import { applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import type { TransformInput, TransformOperation } from '../../shared/types/model.js';
import { MotionUniformValues, motionSlotOf, moveRingFloat32 } from './row-motion.js';
import { RING_GAP_PIXELS, ringGapPixels } from './row-motion-ring.js';

const DEG = Math.PI / 180;
const TILE = 512;
const SEMI_MAJOR_AXIS = 6378137;

type LngLat = [number, number];

/** Web Mercator world coordinates (0 to 1 over a turn) */
function world([lng, lat]: readonly number[]): LngLat {
  const s = Math.sin((lat as number) * DEG);
  return [((lng as number) + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}

function fromWorld([x, y]: readonly [number, number]): LngLat {
  return [x * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI];
}

/** The pixels between two points at a zoom */
function pixels(a: readonly number[], b: readonly number[], zoom: number): number {
  const wa = world(a);
  const wb = world(b);
  return Math.hypot(wa[0] - wb[0], wa[1] - wb[1]) * TILE * 2 ** zoom;
}

/** The meters of a pixel at a latitude and a zoom */
function metersPerPixel(lat: number, zoom: number): number {
  return (2 * Math.PI * SEMI_MAJOR_AXIS * Math.cos(lat * DEG)) / (TILE * 2 ** zoom);
}

/** The center of a Circle written by the built-in computation (it keeps its shape) */
function writtenCenter(center: LngLat, operation: TransformOperation): LngLat {
  const input: TransformInput = {
    operationId: 1,
    featureCount: 1,
    coordinates: new Float64Array(center),
    valuesPerPosition: 2,
    positionStarts: Int32Array.of(0, 1),
    rotationDegrees: null,
    bearingDegrees: null,
    size: null,
    isScaledUniformly: Uint8Array.of(1),
  };
  const output = {
    coordinates: new Float64Array(2),
    rotationDegrees: null,
    bearingDegrees: null,
    size: null,
  };
  applyBuiltInTransform(operation, input, output);
  return [output.coordinates[0] as number, output.coordinates[1] as number];
}

const f32 = (p: readonly number[]): LngLat => [
  Math.fround(p[0] as number),
  Math.fround(p[1] as number),
];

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

function sizeOf(operation: TransformOperation): number {
  return operation.kind === 'scale' ? operation.sizeFactor : 1;
}

/** The ring the write draws for a Circle */
function writtenRing(center: LngLat, radius: number, operation: TransformOperation): LngLat[] {
  return generateCirclePolygon(
    writtenCenter(center, operation),
    radius * sizeOf(operation),
  ) as LngLat[];
}

/**
 * The largest gap in pixels between the ring the program places about the center moved, every
 * operation in float32, and the ring written; the chunk's origin is a point near the Circle, the
 * center of the camera within 450 pixels of each position
 */
function worstGap(
  center: LngLat,
  radius: number,
  operation: TransformOperation,
  zoom: number,
  seed: number,
): number {
  const next = random(seed);
  const ring = generateCirclePolygon(center, radius) as LngLat[];
  const done = writtenRing(center, radius, operation);
  const origin = f32([center[0] + 0.003, center[1] - 0.002]);
  const held: LngLat = f32([center[0] - origin[0], center[1] - origin[1]]);
  const slot = motionSlotOf(1, true);
  let worst = 0;
  for (let i = 0; i < ring.length; i++) {
    const to = done[i] as LngLat;
    const w = world(to);
    const reach = 450 / (TILE * 2 ** zoom);
    const camera = f32(
      fromWorld([w[0] + (2 * next() - 1) * reach, w[1] + (2 * next() - 1) * reach]),
    );
    const values = new MotionUniformValues();
    values.writeSet(1, operation, camera, origin);
    values.writeOrigin(origin);
    const p = ring[i] as LngLat;
    const offset = f32([p[0] - origin[0], p[1] - origin[1]]);
    const moved = moveRingFloat32(values, slot, held, offset);
    worst = Math.max(worst, pixels([camera[0] + moved[0], camera[1] + moved[1]], to, zoom));
  }
  return worst;
}

/** The same gap with the formula of the program in float64 (what the bound bounds) */
function formulaGap(
  center: LngLat,
  radius: number,
  operation: TransformOperation,
  zoom: number,
): number {
  const ring = generateCirclePolygon(center, radius) as LngLat[];
  const done = writtenRing(center, radius, operation);
  const moved = writtenCenter(center, operation);
  const s = sizeOf(operation);
  const east = (s * Math.cos(center[1] * DEG)) / Math.cos(moved[1] * DEG);
  let worst = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i] as LngLat;
    const placed = [moved[0] + (p[0] - center[0]) * east, moved[1] + (p[1] - center[1]) * s];
    worst = Math.max(worst, pixels(placed, done[i] as LngLat, zoom));
  }
  return worst;
}

const TOKYO: LngLat = [139.7, 35.68];
const SAPPORO: LngLat = [141.3544, 43.0621];

/** The degrees of longitude and latitude of a number of screens of 1,000 pixels at a zoom */
function screens(n: number, at: LngLat, zoom: number): LngLat {
  const meters = n * 1000 * metersPerPixel(at[1], zoom);
  return [meters / (111_320 * Math.cos(at[1] * DEG)), meters / 110_574];
}

/** The operations of a hand drag at a zoom, about a Circle at `at`: at most three screens long */
function handOperations(at: LngLat, zoom: number): Array<[string, TransformOperation]> {
  const [dLon, dLat] = screens(3, at, zoom);
  const [oLon, oLat] = screens(1, at, zoom);
  const pivot: LngLat = [at[0] - oLon, at[1] + oLat];
  return [
    ['a move north-east', { kind: 'translate', from: at, to: [at[0] + dLon, at[1] + dLat] }],
    ['a move south', { kind: 'translate', from: at, to: [at[0], at[1] - dLat] }],
    ['a rotation of 8 degrees', { kind: 'rotate', center: pivot, counterclockwiseDegrees: 8 }],
    ['a rotation of 45 degrees', { kind: 'rotate', center: pivot, counterclockwiseDegrees: 45 }],
    ['a rotation of 180 degrees', { kind: 'rotate', center: pivot, counterclockwiseDegrees: 180 }],
    [
      'a uniform scaling up',
      { kind: 'scale', center: pivot, eastFactor: 2, northFactor: 2, sizeFactor: 2 },
    ],
    [
      'a uniform scaling down',
      { kind: 'scale', center: pivot, eastFactor: 0.5, northFactor: 0.5, sizeFactor: 0.5 },
    ],
    [
      'a non-uniform scaling',
      { kind: 'scale', center: pivot, eastFactor: 1.25, northFactor: 0.85, sizeFactor: 1.1 },
    ],
  ];
}

/** Circles on the screen at a zoom: a radius of a quarter and of a tenth of a screen */
function handRadii(at: LngLat, zoom: number): number[] {
  const screen = 1000 * metersPerPixel(at[1], zoom);
  return [screen / 4, screen / 10];
}

const PLACES: Array<[string, LngLat]> = [
  ['Tokyo', TOKYO],
  ['Sapporo', SAPPORO],
  ['Naha', [127.68, 26.21]],
  ['Oslo', [10.75, 59.91]],
];

describe('the ring of a Circle a set of motion moves on the GPU', () => {
  for (const [place, at] of PLACES) {
    it(`lies within a pixel of the ring written under a hand drag about ${place}`, () => {
      let seed = 1;
      for (const zoom of [18, 22]) {
        for (const radius of handRadii(at, zoom)) {
          for (const [name, operation] of handOperations(at, zoom)) {
            const gap = worstGap(at, radius, operation, zoom, seed++);
            expect(gap, `${name}, radius ${radius.toFixed(1)} m, zoom ${zoom}`).toBeLessThan(1);
          }
        }
      }
    });
  }

  it('lies within a pixel at the zoom where a Circle of 300 m fills a screen', () => {
    // The diameter, 600 m, over 1,000 pixels
    const zoom = Math.log2(
      (2 * Math.PI * SEMI_MAJOR_AXIS * Math.cos(TOKYO[1] * DEG)) / (TILE * 0.6),
    );
    for (const [name, operation] of handOperations(TOKYO, zoom)) {
      expect(worstGap(TOKYO, 300, operation, zoom, 3), name).toBeLessThan(1);
    }
  });
});

describe('the bound of the gap of the rings of the Circles of a set', () => {
  it('is above the gap of the formula for every scene', () => {
    const next = random(11);
    for (let n = 0; n < 200; n++) {
      const at: LngLat = [-170 + 340 * next(), -70 + 140 * next()];
      const radius = 10 ** (1 + 4 * next());
      const zoom = 4 + 18 * next();
      const far = 2 * (next() - 0.5) * 20;
      const kinds: TransformOperation[] = [
        { kind: 'translate', from: at, to: [at[0] + far, at[1] + far / 2] },
        { kind: 'rotate', center: [at[0] + far / 10, at[1]], counterclockwiseDegrees: 90 * next() },
        {
          kind: 'scale',
          center: [at[0], at[1] + far / 10],
          eastFactor: 0.5 + next(),
          northFactor: 0.5 + next(),
          sizeFactor: 0.5 + next(),
        },
      ];
      for (const operation of kinds) {
        const moved = writtenCenter(at, operation);
        if (Math.abs(moved[1]) > 80) continue;
        const bound = ringGapPixels(operation, { radius, box: [at[0], at[1], at[0], at[1]] }, zoom);
        const gap = formulaGap(at, radius, operation, zoom);
        expect(bound, `${operation.kind} at ${at}, ${radius} m, zoom ${zoom}`).toBeGreaterThan(
          gap * 0.999 - 1e-6,
        );
      }
    }
  });

  it('is under half a pixel for the scenes of a hand drag', () => {
    for (const [place, at] of PLACES) {
      for (const zoom of [18, 22]) {
        const radius = Math.max(...handRadii(at, zoom));
        const box: [number, number, number, number] = [at[0] - 0.01, at[1] - 0.01, at[0], at[1]];
        for (const [name, operation] of handOperations(at, zoom)) {
          const bound = ringGapPixels(operation, { radius, box }, zoom);
          expect(bound, `${name} about ${place} at zoom ${zoom}`).toBeLessThan(RING_GAP_PIXELS);
        }
      }
    }
  });

  it('is above half a pixel for Circles of 20 km moved from Tokyo to Sapporo at zoom 18', () => {
    const operation: TransformOperation = { kind: 'translate', from: TOKYO, to: SAPPORO };
    const box: [number, number, number, number] = [139.6, 35.6, 139.9, 36.2];
    const bound = ringGapPixels(operation, { radius: 20_000, box }, 18);
    expect(bound).toBeGreaterThan(RING_GAP_PIXELS);
    // And the rings would be drawn far off: the drawing packs them as drawn
    expect(formulaGap([139.9, 36.2], 20_000, operation, 18)).toBeGreaterThan(1);
  });
});
