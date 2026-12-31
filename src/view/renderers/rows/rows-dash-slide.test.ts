// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How far the pattern of a dashed line slides along it while a set of motion moves it on the GPU
 *
 * The chunk holds, for each position of a dashed line (and of the outline of a polygon or a
 * Circle), the length of the line before it as the CPU measured it when it packed the row
 * (`dashSegmentLength`); the program of the rows cuts the pattern by that length times the factor
 * of the lengths of the motion (`lengthFactorOf`, and for a Circle the ratio of the cosines of the
 * latitudes of its center). The write measures the line again where it moved it. The pattern of a
 * position slides by the difference of the two, in CSS pixels at the zoom. The pattern is let
 * slide (the user's decision 9): these numbers are what it slides by in each scene, for a line of
 * about 1,000 pixels at zoom 18 about Tokyo. A uniform scaling multiplies the lengths by its
 * factor, so the pattern does not slide; without the factor it would slide by a quarter of the
 * line.
 */

import { describe, expect, it } from 'vitest';
import { generateCirclePolygon } from '../../../geometry/coordinates.js';
import { applyBuiltInTransform } from '../../../shared/math/enu-transform.js';
import type { TransformOperation } from '../../../shared/types/model.js';
import { dashSegmentLength } from '../../layer/table-collect-circle.js';
import { lengthFactorOf } from '../row-motion.js';

const DEG = Math.PI / 180;
const ZOOM = 18;

type LngLat = [number, number];

/** The positions the built-in computation writes for the positions of one feature */
function written(
  points: readonly LngLat[],
  operation: TransformOperation,
  keepsShape: boolean,
): LngLat[] {
  const n = points.length;
  const output = {
    coordinates: new Float64Array(n * 2),
    rotationDegrees: null,
    bearingDegrees: null,
    size: null,
  };
  applyBuiltInTransform(
    operation,
    {
      operationId: 1,
      featureCount: 1,
      coordinates: new Float64Array(points.flat()),
      valuesPerPosition: 2,
      positionStarts: Int32Array.of(0, n),
      rotationDegrees: null,
      bearingDegrees: null,
      size: null,
      isScaledUniformly: Uint8Array.of(keepsShape ? 1 : 0),
    },
    output,
  );
  return points.map(
    (_, i): LngLat => [
      output.coordinates[i * 2] as number,
      output.coordinates[i * 2 + 1] as number,
    ],
  );
}

/** The length before each position, as the CPU measures it (CSS px at zoom 0) */
function lengthsBefore(line: readonly LngLat[]): number[] {
  const out = [0];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as LngLat;
    const b = line[i] as LngLat;
    out.push((out[i - 1] as number) + dashSegmentLength(a[0], a[1], b[0], b[1]));
  }
  return out;
}

/** The most the pattern of a position slides, in CSS px at the zoom */
function slide(held: readonly number[], factor: number, done: readonly number[]): number {
  let worst = 0;
  for (let i = 0; i < held.length; i++) {
    worst = Math.max(worst, Math.abs((held[i] as number) * factor - (done[i] as number)));
  }
  return worst * 2 ** ZOOM;
}

const TOKYO: LngLat = [139.7, 35.68];

/** A zigzag of 21 positions about Tokyo, about 1,000 pixels long at zoom 18 */
const LINE: LngLat[] = Array.from(
  { length: 21 },
  (_, i): LngLat => [TOKYO[0] + i * 0.000_125, TOKYO[1] + (i % 2) * 0.000_04],
);

/** The pivot of the rotations and the scalings: a screen west of the line */
const PIVOT: LngLat = [TOKYO[0] - 0.005, TOKYO[1] + 0.002];

/**
 * The scenes, with the most the pattern of the line may slide in each, in CSS px (the measured
 * slide with room): a move far changes the Mercator scale of the line by the ratio of the cosines
 * of the latitudes, and a scaling of other factors along the east and the north changes the length
 * of each segment by its direction, which no one factor follows
 */
const SCENES: Array<[string, TransformOperation, number]> = [
  ['a move of three screens north', { kind: 'translate', from: TOKYO, to: [139.7, 35.6866] }, 1],
  [
    'a move far, Tokyo to Sapporo',
    { kind: 'translate', from: TOKYO, to: [141.3544, 43.0621] },
    150,
  ],
  ['a rotation of 8 degrees', { kind: 'rotate', center: PIVOT, counterclockwiseDegrees: 8 }, 1],
  ['a rotation of 45 degrees', { kind: 'rotate', center: PIVOT, counterclockwiseDegrees: 45 }, 3],
  [
    'a uniform scaling of 1.25',
    { kind: 'scale', center: PIVOT, eastFactor: 1.25, northFactor: 1.25, sizeFactor: 1.25 },
    0.5,
  ],
  [
    'a non-uniform scaling of 1.25 by 0.85',
    { kind: 'scale', center: PIVOT, eastFactor: 1.25, northFactor: 0.85, sizeFactor: 1.1 },
    250,
  ],
];

/** The slides of the scenes, measured (CSS px at zoom 18, the line about 1,000 px long) */
const LINE_SLIDES: Record<string, number> = {};
const CIRCLE_SLIDES: Record<string, number> = {};

describe('the pattern of a dashed line a set of motion moves on the GPU', () => {
  const held = lengthsBefore(LINE);
  const length = (held[held.length - 1] as number) * 2 ** ZOOM;

  it('is cut along a line about 1,000 pixels long', () => {
    expect(length).toBeGreaterThan(900);
    expect(length).toBeLessThan(1500);
  });

  for (const [name, operation, most] of SCENES) {
    it(`slides along the line by a measured amount: ${name}`, () => {
      const done = lengthsBefore(written(LINE, operation, false));
      const px = slide(held, lengthFactorOf(operation, false), done);
      LINE_SLIDES[name] = px;
      expect(px).toBeLessThan(most);
    });
  }

  it('does not slide under a uniform scaling, the lengths multiplied by its factor', () => {
    const [, operation] = SCENES[4] as [string, TransformOperation, number];
    const done = lengthsBefore(written(LINE, operation, false));
    expect(slide(held, lengthFactorOf(operation, false), done)).toBeLessThan(0.5);
    // Without the factor the pattern would slide by a quarter of the line
    expect(slide(held, 1, done)).toBeGreaterThan(0.2 * length);
  });
});

describe('the pattern of the dashed outline of a Circle a set of motion moves on the GPU', () => {
  // A Circle of 40 m: its outline is about 1,000 pixels long at zoom 18
  const center: LngLat = [139.701, 35.681];
  const radius = 40;
  const ring = generateCirclePolygon(center, radius) as LngLat[];
  const held = lengthsBefore(ring);

  for (const [name, operation] of SCENES) {
    it(`slides along the outline by a measured amount: ${name}`, () => {
      const [moved] = written([center], operation, true) as [LngLat];
      const size = operation.kind === 'scale' ? operation.sizeFactor : 1;
      const done = lengthsBefore(generateCirclePolygon(moved, radius * size) as LngLat[]);
      const ratio = Math.cos(center[1] * DEG) / Math.cos(moved[1] * DEG);
      const px = slide(held, lengthFactorOf(operation, true) * ratio, done);
      CIRCLE_SLIDES[name] = px;
      // The ring is not turned and is sized as the write sizes it: the pattern stays
      expect(px).toBeLessThan(1);
    });
  }

  it('was measured for every scene', () => {
    expect(Object.keys(LINE_SLIDES).length + Object.keys(CIRCLE_SLIDES).length).toBe(
      2 * SCENES.length,
    );
  });
});
