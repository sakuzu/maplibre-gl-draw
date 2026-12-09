// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The inverse of the built-in computation: a position written back, moved by the operation, lands
 * where it was asked for, also for the scalings by large factors about a center far away, which
 * three corrections do not bring there (a scaling by ten about a center a hundred kilometers away
 * is off by some hundred meters after three)
 *
 * One table of the operations (scalings by 10, by 2 and by 0.5 about a center 100 km and 1,000 km
 * away, the factors along the east and the north differing too, and a translation and a rotation
 * for the others), the latitudes, and the bearings of the positions from the center.
 */

import { describe, expect, it } from 'vitest';
import type { TransformOperation } from '../../shared/types/model.js';
import { inversePositions, movedPositions } from './drawn-inverse.js';

/** Meters per degree of latitude, about */
const METERS_PER_DEGREE = 111_320;

/** The latitudes of the centers */
const LATITUDES = [0, 35, 60] as const;
/** How far the positions are from the center, in meters */
const DISTANCES = [100_000, 1_000_000] as const;
/** The bearings of the positions from the center, in degrees clockwise from the north */
const BEARINGS = [0, 45, 90, 135, 180, 225, 270, 315] as const;
/** The operations, about a center */
const OPERATIONS = [
  'scaling by 10',
  'scaling by 2',
  'scaling by 0.5',
  'scaling by 10 and 2',
  'translation',
  'rotation',
] as const;
type Operation = (typeof OPERATIONS)[number];

/** An operation about a center */
function operationOf(name: Operation, center: [number, number]): TransformOperation {
  const scale = (east: number, north: number, size: number): TransformOperation => ({
    kind: 'scale',
    center,
    eastFactor: east,
    northFactor: north,
    sizeFactor: size,
  });
  switch (name) {
    case 'scaling by 10':
      return scale(10, 10, 10);
    case 'scaling by 2':
      return scale(2, 2, 2);
    case 'scaling by 0.5':
      return scale(0.5, 0.5, 0.5);
    case 'scaling by 10 and 2':
      return scale(10, 2, 4);
    case 'translation':
      return { kind: 'translate', from: center, to: [center[0] + 7, center[1] + 9] };
    case 'rotation':
      return { kind: 'rotate', center, counterclockwiseDegrees: 135 };
  }
}

/** A position at a distance and a bearing from a center, near enough */
function positionFrom([x, y]: [number, number], meters: number, bearing: number): number[] {
  const radians = (bearing * Math.PI) / 180;
  const north = (meters * Math.cos(radians)) / METERS_PER_DEGREE;
  const east = (meters * Math.sin(radians)) / METERS_PER_DEGREE / Math.cos((y * Math.PI) / 180);
  return [x + east, y + north];
}

describe('the inverse of the built-in computation', () => {
  for (const name of OPERATIONS) {
    for (const latitude of LATITUDES) {
      for (const distance of DISTANCES) {
        it(`lands where it was asked for: ${name}, latitude ${latitude}, ${distance} m`, () => {
          const center: [number, number] = [10, latitude];
          const operation = operationOf(name, center);
          for (const uniform of [false, true]) {
            const asked = Float64Array.from(
              BEARINGS.flatMap((bearing) => positionFrom(center, distance, bearing)),
            );
            const landed = movedPositions(
              operation,
              inversePositions(operation, asked, uniform),
              uniform,
            );
            for (let i = 0; i < asked.length; i++) {
              expect(Math.abs(landed[i] - asked[i]), `position ${i >> 1}`).toBeLessThan(1e-9);
            }
          }
        });
      }
    }
  }
});
