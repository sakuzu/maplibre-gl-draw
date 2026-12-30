// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The ring of a Circle a set composed for a drag started again places about its center moved by
 * two operations, one over the other (5.4, 6.2), against the ring the two writes draw, and the bound
 * of `ringGapPixels` taken over the chain. The writes draw the ring again from the north about the
 * center each moves, with the radius times each `sizeFactor`; the program moves the center by the
 * composed motion and places each position at its offset, not turned, times the product of the
 * factors and, along the east, the ratio of the cosines of the first and the last latitude.
 */

import { generateCirclePolygon } from '@sakuzu/geo-shapes/coordinates';
import { describe, expect, it } from 'vitest';
import { applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { MotionUniformValues, motionSlotOf, moveRingFloat32 } from './row-motion.js';
import { RING_GAP_PIXELS, ringGapPixels } from './row-motion-ring.js';

const DEG = Math.PI / 180;
const TILE = 512;

type LngLat = [number, number];

function world([lng, lat]: readonly number[]): LngLat {
  const s = Math.sin((lat as number) * DEG);
  return [((lng as number) + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}

function pixels(a: readonly number[], b: readonly number[], zoom: number): number {
  const wa = world(a);
  const wb = world(b);
  return Math.hypot(wa[0] - wb[0], wa[1] - wb[1]) * TILE * 2 ** zoom;
}

/** The center of a Circle written by an operation of the built-in computation */
function writtenCenter(center: LngLat, operation: TransformOperation): LngLat {
  const out = new Float64Array(2);
  applyBuiltInTransform(
    operation,
    {
      operationId: 1,
      featureCount: 1,
      coordinates: new Float64Array(center),
      valuesPerPosition: 2,
      positionStarts: Int32Array.of(0, 1),
      rotationDegrees: null,
      bearingDegrees: null,
      size: null,
      isScaledUniformly: Uint8Array.of(1),
    },
    { coordinates: out, rotationDegrees: null, bearingDegrees: null, size: null },
  );
  return [out[0] as number, out[1] as number];
}

const sizeOf = (operation: TransformOperation) =>
  operation.kind === 'scale' ? operation.sizeFactor : 1;

/** The center and the radius after the writes of the operations, one after the other */
function written(center: LngLat, radius: number, chain: readonly TransformOperation[]) {
  let at = center;
  let r = radius;
  for (const operation of chain) {
    at = writtenCenter(at, operation);
    r *= sizeOf(operation);
  }
  return { at, ring: generateCirclePolygon(at, r) as LngLat[] };
}

const f32 = (p: readonly number[]): LngLat => [
  Math.fround(p[0] as number),
  Math.fround(p[1] as number),
];

/** The largest gap in pixels of the ring the program places, in float32, from the ring written */
function worstGap(center: LngLat, radius: number, chain: TransformOperation[], zoom: number) {
  const ring = generateCirclePolygon(center, radius) as LngLat[];
  const done = written(center, radius, chain).ring;
  const origin = f32([center[0] + 0.003, center[1] - 0.002]);
  const held = f32([center[0] - origin[0], center[1] - origin[1]]);
  const slot = motionSlotOf(1, true);
  const [under, top] = [chain.slice(0, -1), chain.at(-1) as TransformOperation];
  let worst = 0;
  for (let i = 0; i < ring.length; i++) {
    const to = done[i] as LngLat;
    const camera = f32(to);
    const values = new MotionUniformValues();
    values.writeSet(1, top, camera, origin, under);
    values.writeOrigin(origin);
    const p = ring[i] as LngLat;
    const moved = moveRingFloat32(values, slot, held, f32([p[0] - origin[0], p[1] - origin[1]]));
    worst = Math.max(worst, pixels([camera[0] + moved[0], camera[1] + moved[1]], to, zoom));
  }
  return worst;
}

/** The same gap with the formula of the program in float64 (what the bound bounds) */
function formulaGap(center: LngLat, radius: number, chain: TransformOperation[], zoom: number) {
  const ring = generateCirclePolygon(center, radius) as LngLat[];
  const { at, ring: done } = written(center, radius, chain);
  const s = chain.reduce((product, operation) => product * sizeOf(operation), 1);
  const east = (s * Math.cos(center[1] * DEG)) / Math.cos(at[1] * DEG);
  let worst = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i] as LngLat;
    const placed = [at[0] + (p[0] - center[0]) * east, at[1] + (p[1] - center[1]) * s];
    worst = Math.max(worst, pixels(placed, done[i] as LngLat, zoom));
  }
  return worst;
}

const TOKYO: LngLat = [139.7, 35.68];
const SAPPORO: LngLat = [141.3544, 43.0621];

/** Two drags of a hand at zoom 18 about Tokyo, a fraction of a screen each */
const HAND: Array<[string, TransformOperation[]]> = [
  [
    'a move over a move',
    [
      { kind: 'translate', from: TOKYO, to: [TOKYO[0] + 0.002, TOKYO[1] + 0.001] },
      { kind: 'translate', from: TOKYO, to: [TOKYO[0] - 0.001, TOKYO[1] + 0.002] },
    ],
  ],
  [
    'a rotation over a scaling',
    [
      { kind: 'scale', center: TOKYO, eastFactor: 1.25, northFactor: 0.85, sizeFactor: 1.1 },
      { kind: 'rotate', center: [TOKYO[0] + 0.001, TOKYO[1]], counterclockwiseDegrees: 45 },
    ],
  ],
  [
    'a scaling over a move',
    [
      { kind: 'translate', from: TOKYO, to: [TOKYO[0] + 0.002, TOKYO[1]] },
      { kind: 'scale', center: TOKYO, eastFactor: 2, northFactor: 2, sizeFactor: 2 },
    ],
  ],
];

describe('the ring of a Circle moved by two operations stacked', () => {
  it('lies within a pixel of the ring the two writes draw, under the bound, for two hand drags', () => {
    for (const [name, chain] of HAND) {
      expect(worstGap(TOKYO, 100, chain, 18), name).toBeLessThan(1);
      const box: [number, number, number, number] = [TOKYO[0], TOKYO[1], TOKYO[0], TOKYO[1]];
      const [top, under] = [chain[1] as TransformOperation, [chain[0] as TransformOperation]];
      const bound = ringGapPixels(top, { radius: 100, box }, 18, under);
      expect(bound, name).toBeLessThan(RING_GAP_PIXELS);
      expect(bound, name).toBeGreaterThan(formulaGap(TOKYO, 100, chain, 18) * 0.999 - 1e-6);
    }
  });

  it('takes the moves under the operation into the bound: far under, a hair on top', () => {
    const far: TransformOperation = { kind: 'translate', from: TOKYO, to: SAPPORO };
    const hair: TransformOperation = {
      kind: 'translate',
      from: SAPPORO,
      to: [SAPPORO[0] + 0.0001, SAPPORO[1]],
    };
    const box: [number, number, number, number] = [TOKYO[0], TOKYO[1], TOKYO[0], TOKYO[1]];
    const spread = { radius: 5_000, box };
    expect(ringGapPixels(hair, spread, 18)).toBeLessThan(RING_GAP_PIXELS);
    const bound = ringGapPixels(hair, spread, 18, [far]);
    expect(bound).toBeGreaterThan(RING_GAP_PIXELS);
    expect(bound).toBeGreaterThan(formulaGap(TOKYO, 5_000, [far, hair], 18) * 0.999 - 1e-6);
  });

  it('multiplies the factors of the sizes under it', () => {
    const grow: TransformOperation = {
      kind: 'scale',
      center: TOKYO,
      eastFactor: 3,
      northFactor: 3,
      sizeFactor: 3,
    };
    const box: [number, number, number, number] = [TOKYO[0], TOKYO[1], TOKYO[0], TOKYO[1]];
    const spread = { radius: 2_000, box };
    const once = ringGapPixels(grow, spread, 18);
    const twice = ringGapPixels(grow, spread, 18, [grow]);
    expect(twice).toBeGreaterThan(once);
    expect(twice).toBeGreaterThan(formulaGap(TOKYO, 2_000, [grow, grow], 18) * 0.999 - 1e-6);
  });
});
