// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The inverse of the built-in computation: a position written back, moved by the operation, lands
 * where it was asked for, also for the scalings by large factors about a center far away, which
 * three corrections do not bring there (a scaling by ten about a center a hundred kilometers away
 * is off by some hundred meters after three)
 *
 * One table of the operations (scalings by 10, by 2 and by 0.5, the factors along the east and the
 * north differing too, and a translation and a rotation for the others), the latitudes, and the
 * positions: 100 km and 1,000 km from the center in eight bearings, as they are asked for and as
 * they are held (the positions moved from there written back).
 */

import { describe, expect, it } from 'vitest';
import type { TransformOperation } from '../../shared/types/model.js';
import {
  inversePositions,
  inverseRegion,
  movedPositions,
  undonePositions,
} from './drawn-inverse.js';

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

/** A difference of degrees, of longitudes within [-180, 180] */
function offOf(a: number, b: number): number {
  const d = a - b;
  return d - 360 * Math.round(d / 360);
}

describe('the inverse of the built-in computation', () => {
  for (const name of OPERATIONS) {
    for (const latitude of LATITUDES) {
      for (const distance of DISTANCES) {
        it(`lands where it was asked for: ${name}, latitude ${latitude}, ${distance} m`, () => {
          const center: [number, number] = [10, latitude];
          const operation = operationOf(name, center);
          for (const uniform of [false, true]) {
            // Positions at the distance from the center, and positions moved from there
            const near = BEARINGS.flatMap((bearing) => positionFrom(center, distance, bearing));
            // Those a move carries over a pole left out (a scaling by ten of a position 1,000 km
            // north of the center): they land a half turn of longitude from the center
            const moved = movedPositions(operation, Float64Array.from(near), uniform);
            const kept = BEARINGS.flatMap((_, k) =>
              Math.abs(offOf(moved[k * 2], center[0])) > 90 ? [] : [k],
            );
            const held = Float64Array.from(kept.flatMap((k) => [near[k * 2], near[k * 2 + 1]]));
            const asked = Float64Array.from([
              ...near,
              ...kept.flatMap((k) => [moved[k * 2], moved[k * 2 + 1]]),
            ]);
            expect(kept.length).toBeGreaterThanOrEqual(BEARINGS.length / 2);
            const back = inversePositions(operation, asked, uniform);
            const landed = movedPositions(operation, back, uniform);
            for (let i = 0; i < asked.length; i++) {
              expect(Math.abs(offOf(landed[i], asked[i])), `position ${i >> 1}`).toBeLessThan(1e-9);
            }
            // The positions moved from there are written back there
            for (let i = 0; i < held.length; i++) {
              expect(
                Math.abs(offOf(back[near.length + i], held[i])),
                `held ${i >> 1}`,
              ).toBeLessThan(1e-9);
            }
          }
        });
      }
    }
  }
});

describe('a box whose inverse does not land where it is asked for', () => {
  /**
   * Operations whose inverse does not land: a scaling by a factor so small that the corrections
   * stop at their most, by zero, and with a factor or a center that is not a number. Every feature
   * the sketch names is a candidate then, as near a pole (no region)
   */
  const NOT_LANDING: readonly { name: string; operation: TransformOperation }[] = [
    {
      name: 'a scaling by 1e-12',
      operation: {
        kind: 'scale',
        center: [10, 35],
        eastFactor: 1e-12,
        northFactor: 1e-12,
        sizeFactor: 1e-12,
      },
    },
    {
      name: 'a scaling by zero',
      operation: { kind: 'scale', center: [10, 35], eastFactor: 0, northFactor: 0, sizeFactor: 0 },
    },
    {
      name: 'a scaling by NaN',
      operation: {
        kind: 'scale',
        center: [10, 35],
        eastFactor: Number.NaN,
        northFactor: 2,
        sizeFactor: Number.NaN,
      },
    },
    {
      name: 'a translation to NaN',
      operation: { kind: 'translate', from: [10, 35], to: [Number.NaN, 35] },
    },
  ];
  const BOX = { minX: 10.1, minY: 35.1, maxX: 10.2, maxY: 35.2 };

  for (const { name, operation } of NOT_LANDING) {
    it(`has no region: ${name}`, () => {
      for (const uniform of [false, true])
        expect(inverseRegion(operation, BOX, uniform)).toBeNull();
    });
  }

  it('has a region for an operation whose inverse lands', () => {
    for (const name of OPERATIONS) {
      const region = inverseRegion(operationOf(name, [10, 35]), BOX, false);
      expect(region, name).not.toBeNull();
      expect(Number.isFinite(region?.margin), name).toBe(true);
    }
  });
});

describe('a move or a rotation undone by its opposite alone', () => {
  /** How far positions undone, moved again by the operation, land from those asked for, in degrees */
  const landing = (operation: TransformOperation, west: number, south: number, size: number) => {
    const asked: number[] = [];
    for (let i = 0; i <= 10; i++) {
      for (let j = 0; j <= 10; j++) asked.push(west + (size * i) / 10, south + (size * j) / 10);
    }
    const again = movedPositions(
      operation,
      undonePositions(operation, Float64Array.from(asked)),
      false,
    );
    return Math.max(...asked.map((value, k) => Math.abs(again[k] - value)));
  };

  it('lands within the bounds its note gives', () => {
    const rotation = (center: [number, number], degrees: number): TransformOperation => ({
      kind: 'rotate',
      center,
      counterclockwiseDegrees: degrees,
    });
    expect(landing(rotation([139.15, 35.15], 20), 139, 35, 0.32)).toBeLessThan(1e-11);
    expect(landing(rotation([1.5, 1.5], 90), 0, 0, 3)).toBeLessThan(3e-8);
    // The frames drawn lie about where the move goes to
    const north: TransformOperation = { kind: 'translate', from: [139, 10], to: [139, 35] };
    expect(landing(north, 134, 30, 10)).toBeLessThan(3e-7);
    expect(landing(north, 138.5, 34.5, 1)).toBeLessThan(1e-9);
  });

  it('writes a scaling back as the inverse does', () => {
    const scaling: TransformOperation = {
      kind: 'scale',
      center: [139, 35],
      eastFactor: 1.5,
      northFactor: 0.8,
      sizeFactor: 1.1,
    };
    const asked = Float64Array.of(139.2, 35.1, 138.7, 34.6);
    expect(undonePositions(scaling, asked)).toEqual(inversePositions(scaling, asked, false));
  });
});
