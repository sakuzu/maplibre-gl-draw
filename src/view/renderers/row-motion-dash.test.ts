// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The bound of the slide of the pattern of the dashed rows of a set of motion (`row-motion-dash.ts`,
 * user decision 11) against the slide the CPU measures as `rows-dash-slide.test.ts` does: the
 * length of the line before each position as the chunk holds it, times the factor of the lengths of
 * the motion, against the length before it of the line written.
 *
 * The bound is above the slide for the scenes of part C1 (a line of about 1,000 pixels at zoom 18
 * about Tokyo) and for random lines and motions over the world, alone and two stacked, wherever
 * the slide is under 100 pixels (past it the bound is past 100 pixels too); for the scenes of C1 it falls under
 * half the shortest dash or gap of a dashed line 2 pixels wide (2 pixels) under a move of three
 * screens, a rotation of 8 degrees and a uniform scaling, and above it under a scaling of 1.25 by
 * 0.85 and a move from Tokyo to Sapporo, where the drawing packs the line as drawn.
 */

import { describe, expect, it } from 'vitest';
import { applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { dashSegmentLength } from '../layer/table-collect-circle.js';
import { lengthFactorOf } from './row-motion.js';
import { DASH_SLIDE_SHARE, dashSlidePixels, shortestDashPiece } from './row-motion-dash.js';

type LngLat = [number, number];

const ZOOM = 18;

/** The positions the built-in computation writes for the positions of one line */
function written(points: readonly LngLat[], operations: readonly TransformOperation[]): LngLat[] {
  let coordinates = new Float64Array(points.flat());
  const n = points.length;
  for (const operation of operations) {
    const out = new Float64Array(n * 2);
    applyBuiltInTransform(
      operation,
      {
        operationId: 1,
        featureCount: 1,
        coordinates,
        valuesPerPosition: 2,
        positionStarts: Int32Array.of(0, n),
        rotationDegrees: null,
        bearingDegrees: null,
        size: null,
        isScaledUniformly: Uint8Array.of(0),
      },
      { coordinates: out, rotationDegrees: null, bearingDegrees: null, size: null },
    );
    coordinates = out;
  }
  return points.map(
    (_, i): LngLat => [coordinates[i * 2] as number, coordinates[i * 2 + 1] as number],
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

/** The most the pattern of a position slides, in CSS px at a zoom */
function slideOf(
  line: readonly LngLat[],
  operations: readonly TransformOperation[],
  zoom: number,
): number {
  const held = lengthsBefore(line);
  const done = lengthsBefore(written(line, operations));
  let factor = 1;
  for (const operation of operations) factor *= lengthFactorOf(operation, false);
  let worst = 0;
  for (let i = 0; i < held.length; i++) {
    worst = Math.max(worst, Math.abs((held[i] as number) * factor - (done[i] as number)));
  }
  return worst * 2 ** zoom;
}

/** The bound for a line alone: its box and its length */
function boundOf(
  line: readonly LngLat[],
  operations: readonly TransformOperation[],
  zoom: number,
): number {
  const xs = line.map((p) => p[0]);
  const ys = line.map((p) => p[1]);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
  const length = lengthsBefore(line).at(-1) as number;
  return dashSlidePixels(operations, box, length, zoom);
}

const TOKYO: LngLat = [139.7, 35.68];

/** The zigzag of `rows-dash-slide.test.ts`: 21 positions about Tokyo, about 1,000 px at zoom 18 */
const LINE: LngLat[] = Array.from(
  { length: 21 },
  (_, i): LngLat => [TOKYO[0] + i * 0.000_125, TOKYO[1] + (i % 2) * 0.000_04],
);

const PIVOT: LngLat = [TOKYO[0] - 0.005, TOKYO[1] + 0.002];

/** The scenes of part C1, and whether a dashed line 2 px wide falls back under each */
const SCENES: Array<[string, TransformOperation, boolean]> = [
  [
    'a move of three screens north',
    { kind: 'translate', from: TOKYO, to: [139.7, 35.6866] },
    false,
  ],
  [
    'a move far, Tokyo to Sapporo',
    { kind: 'translate', from: TOKYO, to: [141.3544, 43.0621] },
    true,
  ],
  ['a rotation of 8 degrees', { kind: 'rotate', center: PIVOT, counterclockwiseDegrees: 8 }, false],
  [
    'a uniform scaling of 1.25',
    { kind: 'scale', center: PIVOT, eastFactor: 1.25, northFactor: 1.25, sizeFactor: 1.25 },
    false,
  ],
  [
    'a scaling of 1.25 by 0.85',
    { kind: 'scale', center: PIVOT, eastFactor: 1.25, northFactor: 0.85, sizeFactor: 1.1 },
    true,
  ],
];

/**
 * The slide past which the bound need only be past it too: half the shortest gap of a dashed line
 * 100 px wide. Past it (a line of thousands of pixels moved tens of degrees at a low zoom, its
 * Jacobian far from that of the places sampled) the bound may be under the slide, and is thousands
 * of pixels still
 */
const MATTERS = 100;

/** The widths noted of a dashed line 2 px wide, its width fixed */
const DASHED_2 = { length: 0, widths: Float64Array.of(2, Infinity, Infinity, Infinity) };

describe('the bound of the slide of the pattern of the dashed rows of a set', () => {
  for (const [name, operation, falls] of SCENES) {
    it(`is above the slide, and ${falls ? 'above' : 'under'} half a gap of 4 px: ${name}`, () => {
      const slide = slideOf(LINE, [operation], ZOOM);
      const bound = boundOf(LINE, [operation], ZOOM);
      expect(bound).toBeGreaterThanOrEqual(slide);
      // Not looser than three times the slide and a pixel
      expect(bound).toBeLessThan(3 * slide + 1);
      const half = DASH_SLIDE_SHARE * shortestDashPiece(DASHED_2, ZOOM);
      expect(half).toBe(2);
      expect(bound > half).toBe(falls);
    });
  }

  it('is above the slide of random lines moved, turned and scaled over the world, up to 100 px', () => {
    let seed = 11;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let k = 0; k < 200; k++) {
      const lat = -70 + 140 * random();
      const lng = -180 + 360 * random();
      const zoom = 4 + 18 * random();
      // A zigzag of about 300 to 3,000 px at the zoom
      const step = ((50 + 500 * random()) * 360) / (512 * 2 ** zoom);
      const line = Array.from(
        { length: 7 },
        (_, i): LngLat => [lng + i * step, lat + (i % 2) * step * (random() - 0.5)],
      );
      const center: LngLat = [
        lng + step * 10 * (random() - 0.5),
        lat + step * 10 * (random() - 0.5),
      ];
      const reach = step * 60 * random();
      const operations: TransformOperation[] = [
        {
          kind: 'translate',
          from: center,
          to: [center[0] + reach, center[1] + reach * (random() - 0.5)],
        },
        { kind: 'rotate', center, counterclockwiseDegrees: 360 * random() - 180 },
        {
          kind: 'scale',
          center,
          eastFactor: 0.5 + random(),
          northFactor: 0.5 + random(),
          sizeFactor: 1,
        },
      ];
      for (const operation of operations) {
        const slide = slideOf(line, [operation], zoom);
        expect(boundOf(line, [operation], zoom)).toBeGreaterThanOrEqual(Math.min(slide, MATTERS));
      }
      // Two operations stacked (a sketch over one being written)
      const stacked = [operations[1] as TransformOperation, operations[0] as TransformOperation];
      const slide = slideOf(line, stacked, zoom);
      expect(boundOf(line, stacked, zoom)).toBeGreaterThanOrEqual(Math.min(slide, MATTERS));
    }
  });

  it('takes the shortest piece of the narrowest row of each pattern at the zoom', () => {
    const none = Float64Array.of(Infinity, Infinity, Infinity, Infinity);
    expect(shortestDashPiece({ length: 0, widths: none }, 10)).toBe(Infinity);
    // Dashed 2 px wide: the gap of 4 px; 0.5 px wide: the gap of 1.5 px
    expect(shortestDashPiece(DASHED_2, 10)).toBe(4);
    expect(
      shortestDashPiece({ length: 0, widths: Float64Array.of(0.5, 3, Infinity, Infinity) }, 0),
    ).toBe(1.5);
    // Dotted 3 px wide: the dot of 1.5 px
    expect(
      shortestDashPiece({ length: 0, widths: Float64Array.of(Infinity, Infinity, 3, Infinity) }, 0),
    ).toBe(1.5);
    // A width following the zoom: 4 px at zoom 12 is 2 px at zoom 11
    const following = Float64Array.of(Infinity, 4 * 2 ** -12, Infinity, Infinity);
    expect(shortestDashPiece({ length: 0, widths: following }, 12)).toBe(8);
    expect(shortestDashPiece({ length: 0, widths: following }, 11)).toBe(4);
  });
});
