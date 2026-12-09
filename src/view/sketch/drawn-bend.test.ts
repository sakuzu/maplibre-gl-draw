// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The bound of the bend of the long edges (`drawn-bend.ts`) against the bend measured: an edge
 * straight in longitudes and latitudes, its ends moved by the built-in computation and the edge
 * drawn straight between them, each point of the edge drawn written back by the inverse, comes no
 * farther from the box of the edge held, along the longitude and along the latitude, than the
 * bound for its size, wherever it has one
 *
 * One table of the operations (translations east, north, south and across of 1, 10, 100 and 1,000
 * km; rotations of 5, 30, 90, 135, 180 and -45 degrees; scalings by 0.5, 2 and 10, and by other
 * factors along the east and the north, the features that keep their shape and the others), the
 * latitudes (0, 35, 60 and 80 degrees), the lengths of the edges (100 m to 400 km), their bearings
 * (eight) and how far the center of the operation is from the middle of the edge (0, 100 km and
 * 1,000 km, to the north east). The moves that carry an edge over a pole are left out (its ends are
 * drawn a turn of longitude apart, which no widening covers).
 *
 * The circles likewise (`circleBendOf`): a circle is drawn about its center moved, its radius times
 * `sizeFactor` for a scaling, so each point of it drawn, written back, comes no farther from the
 * box of the circle held than the bound for its radius (1 km to 300 km), over the same operations
 * (those of the features that keep their shape), latitudes and centers.
 */

import { describe, expect, it } from 'vitest';
import { circleBoundingBox } from '../../geometry/circle.js';
import { destinationPoint } from '../../geometry/distance.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { bendOf, circleBendOf, lengthOf, sizeOf } from './drawn-bend.js';
import { inversePositions, movedPositions } from './drawn-inverse.js';

/** Meters per degree of latitude, about */
const METERS_PER_DEGREE = 111_320;

/** The latitudes of the middles of the edges */
const LATITUDES = [0, 35, 60, 80] as const;
/** The lengths of the edges, in meters */
const LENGTHS = [100, 1_000, 10_000, 50_000, 100_000, 200_000, 400_000] as const;
/** The bearings of the edges, in degrees clockwise from the north */
const BEARINGS = [0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5] as const;
/** How far the center of the operation is from the middle of the edge, in meters */
const CENTERS = [0, 100_000, 1_000_000] as const;
/** The operations, about a center */
const OPERATIONS: readonly {
  readonly name: string;
  readonly of: (center: [number, number]) => TransformOperation;
  readonly uniform: boolean;
}[] = [
  ...[1_000, 10_000, 100_000, 1_000_000].flatMap((meters) =>
    (
      [
        ['east', 90],
        ['north', 0],
        ['south', 180],
        ['across', 45],
      ] as const
    ).map(([way, bearing]) => ({
      name: `translation ${way} by ${meters} m`,
      of: (center: [number, number]): TransformOperation => ({
        kind: 'translate',
        from: center,
        to: positionFrom(center, meters, bearing) as [number, number],
      }),
      uniform: false,
    })),
  ),
  ...[5, 30, 90, 135, 180, -45].map((degrees) => ({
    name: `rotation by ${degrees} degrees`,
    of: (center: [number, number]): TransformOperation => ({
      kind: 'rotate',
      center,
      counterclockwiseDegrees: degrees,
    }),
    uniform: false,
  })),
  ...(
    [
      [0.5, 0.5, 0.5],
      [2, 2, 2],
      [10, 10, 10],
      [2, 0.5, 1.3],
      [3, 1, 2],
    ] as const
  ).flatMap(([east, north, size]) =>
    [false, true].map((uniform) => ({
      name: `scaling by ${east}, ${north} and ${size}${uniform ? ', keeping the shape' : ''}`,
      of: (center: [number, number]): TransformOperation => ({
        kind: 'scale',
        center,
        eastFactor: east,
        northFactor: north,
        sizeFactor: size,
      }),
      uniform,
    })),
  ),
];
/** The points of each edge drawn written back */
const STEPS = 64;

/** A position at a distance and a bearing from another, near enough */
function positionFrom([x, y]: readonly number[], meters: number, bearing: number): number[] {
  const radians = (bearing * Math.PI) / 180;
  const north = (meters * Math.cos(radians)) / METERS_PER_DEGREE;
  const east = (meters * Math.sin(radians)) / METERS_PER_DEGREE / Math.cos((y * Math.PI) / 180);
  return [x + east, y + north];
}

/** A difference of longitudes within [-180, 180] */
function lngDifference(a: number, b: number): number {
  const d = a - b;
  return d - 360 * Math.round(d / 360);
}

/**
 * The bend of an edge of an operation, measured, and the bound at each point: the most of the
 * distances of the points written back from the box held over their bounds (above one when the
 * bound is passed), and the most of the distances; null when the edge is carried over a pole, or
 * comes beyond 85 degrees (where a query written back has no region)
 */
function measure(
  operation: TransformOperation,
  uniform: boolean,
  ends: readonly number[],
): { ratio: number; most: number; bounded: number } | null {
  const held = {
    minX: Math.min(ends[0], ends[2]),
    minY: Math.min(ends[1], ends[3]),
    maxX: Math.max(ends[0], ends[2]),
    maxY: Math.max(ends[1], ends[3]),
  };
  const length = lengthOf(sizeOf([held.minX, held.minY, held.maxX, held.maxY]));
  const moved = movedPositions(operation, Float64Array.from(ends), uniform);
  if (Math.abs(moved[2] - moved[0]) > 180) return null;
  const drawn = new Float64Array((STEPS + 1) * 2);
  for (let k = 0; k <= STEPS; k++) {
    const t = k / STEPS;
    drawn[k * 2] = moved[0] + (moved[2] - moved[0]) * t;
    drawn[k * 2 + 1] = moved[1] + (moved[3] - moved[1]) * t;
    if (Math.abs(drawn[k * 2 + 1]) > 85) return null;
  }
  const back = inversePositions(operation, drawn, uniform);
  let ratio = 0;
  let most = 0;
  let bounded = 0;
  for (let k = 0; k <= STEPS; k++) {
    const x = back[k * 2];
    const y = back[k * 2 + 1];
    if (Math.abs(y) > 85) return null;
    const middle = (held.minX + held.maxX) / 2;
    const xNear = middle + lngDifference(x, middle);
    const off = Math.max(held.minX - xNear, xNear - held.maxX, held.minY - y, y - held.maxY, 0);
    most = Math.max(most, off);
    const at = {
      minX: drawn[k * 2],
      minY: drawn[k * 2 + 1],
      maxX: drawn[k * 2],
      maxY: drawn[k * 2 + 1],
    };
    const region = { minX: xNear, minY: y, maxX: xNear, maxY: y };
    const bound = bendOf(operation, at, region, uniform, length);
    if (bound === null) continue;
    bounded++;
    ratio = Math.max(ratio, off === 0 ? 0 : off / bound);
  }
  return { ratio, most, bounded };
}

describe('the bound of the bend of the long edges', () => {
  for (const latitude of LATITUDES) {
    for (const length of LENGTHS) {
      it(`is not below the bend measured: latitude ${latitude}, edges of ${length} m`, () => {
        let worst = 0;
        let worstCase = '';
        let compared = 0;
        let bent = 0;
        for (const bearing of BEARINGS) {
          const middle = [10, latitude];
          const ends = [
            ...positionFrom(middle, length / 2, bearing + 180),
            ...positionFrom(middle, length / 2, bearing),
          ];
          for (const distance of CENTERS) {
            const center = positionFrom(middle, distance, 45) as [number, number];
            for (const { name, of, uniform } of OPERATIONS) {
              const measured = measure(of(center), uniform, ends);
              if (!measured || measured.bounded === 0) continue;
              compared++;
              if (measured.most > 1e-9) bent++;
              if (measured.ratio > worst) {
                worst = measured.ratio;
                worstCase = `${name}, bearing ${bearing}, center ${distance} m away`;
              }
            }
          }
        }
        // Many of the cases have a bound, and where most have one, the edges of 10 km and more
        // leave the box they are held by
        expect(compared).toBeGreaterThan(100);
        if (length >= 10_000 && compared >= 300) expect(bent).toBeGreaterThan(compared / 10);
        expect(worst, worstCase).toBeLessThanOrEqual(1);
      });
    }
  }
});

/** The radii of the circles, in meters */
const RADII = [1_000, 20_000, 300_000] as const;

/**
 * The circle of an operation, measured, and its bound: a circle is drawn about its center moved,
 * its radius times `sizeFactor` for a scaling, on a sphere; each point of it drawn, written back,
 * comes no farther from the box of the circle held than the bound; null as `measure` gives it
 */
function measureCircle(
  operation: TransformOperation,
  center: [number, number],
  radius: number,
): { ratio: number; most: number; bounded: number } | null {
  const box = circleBoundingBox(center, radius);
  if (!box) return null;
  const [minX, minY, maxX, maxY] = box;
  const moved = movedPositions(operation, Float64Array.of(...center), true);
  const drawnRadius = operation.kind === 'scale' ? operation.sizeFactor * radius : radius;
  const drawn = new Float64Array(STEPS * 2);
  for (let k = 0; k < STEPS; k++) {
    const [x, y] = destinationPoint([moved[0], moved[1]], drawnRadius, (360 * k) / STEPS);
    drawn.set([x, y], k * 2);
    if (Math.abs(y) > 85) return null;
  }
  const back = inversePositions(operation, drawn, true);
  let ratio = 0;
  let most = 0;
  let bounded = 0;
  for (let k = 0; k < STEPS; k++) {
    const middle = (minX + maxX) / 2;
    const x = middle + lngDifference(back[k * 2], middle);
    const y = back[k * 2 + 1];
    if (Math.abs(y) > 85) return null;
    const off = Math.max(minX - x, x - maxX, minY - y, y - maxY, 0);
    most = Math.max(most, off);
    const at = {
      minX: drawn[k * 2],
      minY: drawn[k * 2 + 1],
      maxX: drawn[k * 2],
      maxY: drawn[k * 2 + 1],
    };
    const bound = circleBendOf(operation, at, { minX: x, minY: y, maxX: x, maxY: y }, true, radius);
    if (bound === null) continue;
    bounded++;
    ratio = Math.max(ratio, off === 0 ? 0 : off / bound);
  }
  return { ratio, most, bounded };
}

describe('the bound of the circles drawn', () => {
  for (const latitude of LATITUDES) {
    for (const radius of RADII) {
      it(`is not below how far they come out: latitude ${latitude}, radius ${radius} m`, () => {
        let worst = 0;
        let worstCase = '';
        let compared = 0;
        let out = 0;
        const middle: [number, number] = [10, latitude];
        for (const distance of CENTERS) {
          const center = positionFrom(middle, distance, 45) as [number, number];
          for (const { name, of, uniform } of OPERATIONS) {
            if (!uniform && of(center).kind === 'scale') continue;
            const measured = measureCircle(of(center), middle, radius);
            if (!measured || measured.bounded === 0) continue;
            compared++;
            if (measured.most > 1e-9) out++;
            if (measured.ratio > worst) {
              worst = measured.ratio;
              worstCase = `${name}, center ${distance} m away`;
            }
          }
        }
        // Many of the cases have a bound, and many circles come out of their box
        expect(compared).toBeGreaterThan(20);
        expect(out).toBeGreaterThan(compared / 10);
        expect(worst, worstCase).toBeLessThanOrEqual(1);
      });
    }
  }
});
