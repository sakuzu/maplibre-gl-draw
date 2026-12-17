// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The affine map of an operation of the built-in computation (`affineOf`)
 *
 * - The map moves the earth-centred coordinates of positions at height 0 to where the built-in
 *   computation moves them (the height dropped), within a tenth of a millimetre, for a move,
 *   a rotation and a scaling, for the features that keep their shape and for the others
 * - An operation that moves no position has no map; a scaling whose `sizeFactor` is 1 has none
 *   for the features that keep their shape only
 * - The positions an operation takes to a point (`sourcesOf`) land on it, the poles among them
 * - Positions moved from their earth-centred coordinates read once (`movedFromEarthCentred`) land
 *   where the built-in computation moves them, bit for bit
 */

import { describe, expect, it } from 'vitest';
import type { TransformInput, TransformOperation } from '../types/model.js';
import {
  affineOf,
  applyBuiltInTransform,
  earthCentredOf,
  movedFromEarthCentred,
  sourcesOf,
} from './enu-transform.js';

const DEG = Math.PI / 180;
const A = 6378137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);

/** The earth-centred coordinates of a longitude and a latitude at height 0 */
function earthCentred(lon: number, lat: number): [number, number, number] {
  const s = Math.sin(lat * DEG);
  const c = Math.cos(lat * DEG);
  const n = A / Math.sqrt(1 - E2 * s * s);
  return [n * c * Math.cos(lon * DEG), n * c * Math.sin(lon * DEG), n * (1 - E2) * s];
}

/** The positions the built-in computation writes for points */
function written(
  points: ReadonlyArray<readonly [number, number]>,
  operation: TransformOperation,
  uniform: boolean,
): Array<[number, number]> {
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
  return points.map((_, i) => [output.coordinates[i * 2], output.coordinates[i * 2 + 1]]);
}

const CENTER: [number, number] = [139.7, 35.68];
/** Points over Japan */
const JAPAN: Array<[number, number]> = [
  [139.71, 35.69],
  [139.5, 35.9],
  [141.35, 43.06],
  [130.4, 33.6],
];
/** Those and points far from them: across the 180 degree meridian, near the pole */
const FAR: Array<[number, number]> = [...JAPAN, [-179.9, 50], [20, 84.9]];

/** The operations, and the points they move (a scaling of a quarter of the earth is not) */
const OPERATIONS: Array<[string, TransformOperation, Array<[number, number]>]> = [
  ['a move', { kind: 'translate', from: CENTER, to: [141.35, 43.06] }, FAR],
  ['a rotation', { kind: 'rotate', center: CENTER, counterclockwiseDegrees: 30 }, FAR],
  [
    'a scaling',
    { kind: 'scale', center: CENTER, eastFactor: 2, northFactor: 0.5, sizeFactor: 1.25 },
    JAPAN,
  ],
];

describe('the affine map of an operation of the built-in computation', () => {
  for (const [name, operation, points] of OPERATIONS) {
    for (const uniform of [false, true]) {
      it(`moves the positions where the built-in computation does: ${name}${uniform ? ', keeping the shape' : ''}`, () => {
        const affine = affineOf(operation, uniform);
        if (!affine) throw new Error('no map');
        const { L, t } = affine;
        const done = written(points, operation, uniform);
        points.forEach((p, i) => {
          const x = earthCentred(p[0], p[1]);
          const y = [0, 1, 2].map(
            (r) => L[r * 3] * x[0] + L[r * 3 + 1] * x[1] + L[r * 3 + 2] * x[2] + t[r],
          );
          const to = done[i] as [number, number];
          // The built-in computation drops the height: compare along the ellipsoid only, the
          // image is above or below the position written by its height
          const z = earthCentred(to[0], to[1]);
          const up = [
            Math.cos(to[1] * DEG) * Math.cos(to[0] * DEG),
            Math.cos(to[1] * DEG) * Math.sin(to[0] * DEG),
            Math.sin(to[1] * DEG),
          ];
          const d = [0, 1, 2].map((r) => (y[r] as number) - (z[r] as number));
          const along = (d[0] as number) * (up[0] as number);
          const h =
            along + (d[1] as number) * (up[1] as number) + (d[2] as number) * (up[2] as number);
          const across = Math.hypot(
            (d[0] as number) - h * (up[0] as number),
            (d[1] as number) - h * (up[1] as number),
            (d[2] as number) - h * (up[2] as number),
          );
          expect(across).toBeLessThan(1e-4);
        });
      });
    }
  }

  it('has no map for an operation that moves no position', () => {
    expect(affineOf({ kind: 'translate', from: CENTER, to: [...CENTER] }, false)).toBe(null);
    expect(affineOf({ kind: 'rotate', center: CENTER, counterclockwiseDegrees: 0 }, true)).toBe(
      null,
    );
    const still = { kind: 'scale', center: CENTER, eastFactor: 1, northFactor: 1, sizeFactor: 1 };
    expect(affineOf(still as TransformOperation, false)).toBe(null);
    const sides = { kind: 'scale', center: CENTER, eastFactor: 2, northFactor: 1, sizeFactor: 1 };
    expect(affineOf(sides as TransformOperation, false)).not.toBe(null);
    expect(affineOf(sides as TransformOperation, true)).toBe(null);
  });
});

describe('the positions an operation takes to a point', () => {
  for (const [name, operation] of OPERATIONS) {
    for (const uniform of [false, true]) {
      it(`land on it, the poles among them: ${name}${uniform ? ', keeping the shape' : ''}`, () => {
        for (const [lon, lat] of [
          [0, 90],
          [0, -90],
          [141.35, 43.06],
        ] as const) {
          const sources = sourcesOf(operation, uniform, lon, lat);
          expect(sources.length).toBeGreaterThan(0);
          for (let k = 0; k < sources.length; k += 2) {
            const [to] = written([[sources[k], sources[k + 1]]], operation, uniform);
            expect(Math.abs(to[1] - lat)).toBeLessThan(1e-9);
            if (Math.abs(lat) < 90) {
              const turns = (to[0] - lon) / 360;
              expect(Math.abs(turns - Math.round(turns))).toBeLessThan(1e-11);
            }
          }
        }
      });
    }
  }
});

describe('positions moved from their earth-centred coordinates', () => {
  for (const [name, operation, points] of OPERATIONS) {
    for (const uniform of [false, true]) {
      it(`land where the built-in computation moves them, bit for bit: ${name}${uniform ? ', keeping the shape' : ''}`, () => {
        const positions = Float64Array.from(points.flat());
        const earth = earthCentredOf(positions, points.length);
        const target = new Float64Array(positions.length + 2);
        movedFromEarthCentred(operation, uniform, positions, earth, points.length, target, 1);
        expect([...target.subarray(2)]).toEqual(written(points, operation, uniform).flat());
      });
    }
  }
});
