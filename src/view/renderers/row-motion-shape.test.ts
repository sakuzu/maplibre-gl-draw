// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A row that keeps its shape (a Circle) moved by a set of motion on the GPU, against the ring the
 * write leaves it drawn with
 *
 * The chunk holds a Circle as the ring of its radius about the center the document holds
 * (`generateCirclePolygon`). The program of the rows moves each position of the ring by the
 * motion of the set for the rows that keep their shape (bit 5). The write moves the center with
 * the same motion and multiplies the radius by `sizeFactor`, and the ring is drawn about it again.
 *
 * For a short move, each position of the ring moved through the float32 copy of the motion in
 * JavaScript is within a pixel of the same position of the ring written, at zoom 18 and 22 (the
 * center of the camera within 450 pixels of the position) and at the zoom where the circle fits a
 * screen of 1,000 pixels, for circles of 300 m around Tokyo.
 *
 * For a long move, a rotation and a scaling the ring moved, even in float64 (the built-in
 * computation itself), lies more than a pixel off the ring written: the motion of the ellipsoid
 * does not keep the ring a circle of the sphere it is drawn on, and a rotation turns the ring,
 * which the write draws from the north again. This is why the program of the rows does not move
 * the positions of the ring of a Circle by the motion of its set: it places them about the center
 * of the Circle moved, not turned (`rowMotionOffset`, `row-motion-ring.ts`).
 */

import { generateCirclePolygon } from '@sakuzu/geo-shapes/coordinates';
import { describe, expect, it } from 'vitest';
import { applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import type { TransformInput, TransformOperation } from '../../shared/types/model.js';
import { MotionUniformValues, motionSlotOf, moveOffsetFloat32 } from './row-motion.js';

const DEG = Math.PI / 180;
const TILE = 512;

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

/** The positions the built-in computation writes for points (as a feature that keeps its shape) */
function written(points: readonly LngLat[], operation: TransformOperation): LngLat[] {
  const n = points.length;
  const coordinates = new Float64Array(points.flat());
  const input: TransformInput = {
    operationId: 1,
    featureCount: n,
    coordinates,
    valuesPerPosition: 2,
    positionStarts: Int32Array.from({ length: n + 1 }, (_, i) => i),
    rotationDegrees: null,
    bearingDegrees: null,
    size: null,
    isScaledUniformly: new Uint8Array(n).fill(1),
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

/** The factor a scaling gives the radius of a Circle (1 for another operation) */
function radiusFactor(operation: TransformOperation): number {
  return operation.kind === 'scale' ? operation.sizeFactor : 1;
}

/**
 * The largest gap in pixels between the ring of a Circle moved by the motion of a set for the rows
 * that keep their shape and the ring of the Circle written
 */
function worstRingGap(
  center: LngLat,
  radius: number,
  operation: TransformOperation,
  zoom: number | 'fit',
): number {
  const next = random(7);
  const ring = generateCirclePolygon(center, radius) as LngLat[];
  const [movedCenter] = written([center], operation);
  const done = generateCirclePolygon(movedCenter, radius * radiusFactor(operation)) as LngLat[];
  // The origin of the chunk and the fallback of the reference point: the center of the circle
  const origin = f32(center);
  const box = ring.map(world);
  const span = Math.max(
    Math.max(...box.map((w) => w[0])) - Math.min(...box.map((w) => w[0])),
    Math.max(...box.map((w) => w[1])) - Math.min(...box.map((w) => w[1])),
  );
  const fitZoom = Math.log2(1000 / (TILE * span));
  const slot = motionSlotOf(1, true);
  let worst = 0;
  for (let i = 0; i < ring.length; i++) {
    const to = done[i] as LngLat;
    let z: number;
    let camera: LngLat;
    if (zoom === 'fit') {
      z = fitZoom;
      camera = f32(movedCenter);
    } else {
      z = zoom;
      const w = world(to);
      const reach = 450 / (TILE * 2 ** zoom);
      camera = f32(fromWorld([w[0] + (2 * next() - 1) * reach, w[1] + (2 * next() - 1) * reach]));
    }
    const values = new MotionUniformValues();
    values.writeSet(1, operation, camera, origin);
    values.writeOrigin(origin);
    const p = ring[i] as LngLat;
    const offset: LngLat = [Math.fround(p[0] - origin[0]), Math.fround(p[1] - origin[1])];
    const moved = moveOffsetFloat32(values, slot, offset);
    worst = Math.max(worst, pixels([camera[0] + moved[0], camera[1] + moved[1]], to, z));
  }
  return worst;
}

const TOKYO: LngLat = [139.7, 35.68];
const JAPAN: LngLat = [137, 38];

/** Circles of 300 m around Tokyo, with the moves of them */
const MOVES: Array<[string, LngLat, number, TransformOperation]> = [
  ['a move east', [139.75, 35.7], 300, { kind: 'translate', from: TOKYO, to: [139.8, 35.68] }],
  [
    'a move to Yokohama',
    [139.71, 35.75],
    300,
    { kind: 'translate', from: TOKYO, to: [139.638, 35.444] },
  ],
];

/** The farthest a position of one ring is from the edges of the other, both ways, in pixels */
function outlineGap(a: readonly LngLat[], b: readonly LngLat[], zoom: number): number {
  const wa = a.map(world);
  const wb = b.map(world);
  const fromEdges = (p: LngLat, ring: readonly LngLat[]): number => {
    let nearest = Number.POSITIVE_INFINITY;
    for (let k = 0; k + 1 < ring.length; k++) {
      const s0 = ring[k] as LngLat;
      const s1 = ring[k + 1] as LngLat;
      const dx = s1[0] - s0[0];
      const dy = s1[1] - s0[1];
      const t = Math.max(
        0,
        Math.min(1, ((p[0] - s0[0]) * dx + (p[1] - s0[1]) * dy) / (dx * dx + dy * dy)),
      );
      nearest = Math.min(nearest, Math.hypot(p[0] - s0[0] - t * dx, p[1] - s0[1] - t * dy));
    }
    return nearest;
  };
  let worst = 0;
  for (const p of wa) worst = Math.max(worst, fromEdges(p, wb));
  for (const p of wb) worst = Math.max(worst, fromEdges(p, wa));
  return worst * TILE * 2 ** zoom;
}

/** The ring of a Circle moved position by position, and the ring the write draws */
function ringsOf(
  center: LngLat,
  radius: number,
  operation: TransformOperation,
): [moved: LngLat[], done: LngLat[]] {
  const moved = written(generateCirclePolygon(center, radius) as LngLat[], operation);
  const [movedCenter] = written([center], operation);
  const done = generateCirclePolygon(movedCenter, radius * radiusFactor(operation)) as LngLat[];
  return [moved, done];
}

describe('a Circle moved by a set of motion on the GPU', () => {
  for (const [name, center, radius, operation] of MOVES) {
    it(`draws its ring within a pixel of the ring written: ${name}`, () => {
      for (const zoom of [18, 22, 'fit'] as const) {
        expect(worstRingGap(center, radius, operation, zoom), `zoom ${zoom}`).toBeLessThan(1);
      }
    });
  }

  it('would draw its ring turned more than a pixel off the ring written', () => {
    // Half the angle between two positions of the ring of 64
    const operation: TransformOperation = {
      kind: 'rotate',
      center: TOKYO,
      counterclockwiseDegrees: 360 / 64 / 2,
    };
    const [moved, done] = ringsOf([139.75, 35.7], 500, operation);
    expect(outlineGap(moved, done, 18)).toBeGreaterThan(1);
  });

  it('would draw its ring scaled more than a pixel off the ring written', () => {
    const operation: TransformOperation = {
      kind: 'scale',
      center: TOKYO,
      eastFactor: 1.5,
      northFactor: 1.5,
      sizeFactor: 1.5,
    };
    // A circle of 300 m, 18 km from the center of the scaling, at zoom 22
    const [nearMoved, nearDone] = ringsOf([139.9, 35.68], 300, operation);
    expect(outlineGap(nearMoved, nearDone, 22)).toBeGreaterThan(1);
    // A circle of 20 km over Japan at zoom 18
    const japan: TransformOperation = { ...operation, center: JAPAN };
    const [farMoved, farDone] = ringsOf([140.5, 39], 20_000, japan);
    expect(outlineGap(farMoved, farDone, 18)).toBeGreaterThan(1);
  });

  it('would draw its ring moved far more than a pixel off the ring written', () => {
    // A circle of 20 km moved from Tokyo to Sapporo, at zoom 18
    const operation: TransformOperation = {
      kind: 'translate',
      from: TOKYO,
      to: [141.3544, 43.0621],
    };
    const [moved, done] = ringsOf([139.9, 36.2], 20_000, operation);
    expect(outlineGap(moved, done, 18)).toBeGreaterThan(100);
  });
});
