// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The mapping of the extents into the values of a depth target (`extent-targets.ts`)
 *
 * - An offset from A held in float32 comes back within the step of the mapping (about 8e-6 × the
 *   distance from A), for 0.001, 1, 30, 179 and 720 degrees and their negatives
 * - The step of float32 at those offsets, read back, is within the step of the mapping
 * - Every offset within ±720 degrees, and an offset past them clamped, is held as a value above 0
 *   (a texel left at 0 is one not written)
 * - The mapping increases with the offset, so the largest value is the largest offset
 */

import { describe, expect, it } from 'vitest';
import {
  EXTENT_LIMIT_DEGREES,
  extentDegreesOf,
  extentDepthOf,
  extentStepDegrees,
} from './extent-targets.js';

/** The offsets from A the design names, and their negatives */
const OFFSETS = [0.001, 1, 30, 179, 720].flatMap((d) => [d, -d]);

/** The float32 after a float32 (toward +infinity) */
function nextFloat32(value: number): number {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, value);
  view.setUint32(0, view.getUint32(0) + (value >= 0 ? 1 : -1));
  return view.getFloat32(0);
}

describe('the mapping of the extents', () => {
  it('gives back an offset held in float32 within the step', () => {
    for (const d of OFFSETS) {
      const held = Math.fround(extentDepthOf(d));
      expect(Math.abs(extentDegreesOf(held) - d), String(d)).toBeLessThanOrEqual(
        extentStepDegrees(d),
      );
    }
  });

  it('has a float32 step within the step of the mapping', () => {
    for (const d of OFFSETS) {
      const held = Math.fround(extentDepthOf(d));
      const apart = Math.abs(extentDegreesOf(nextFloat32(held)) - extentDegreesOf(held));
      expect(apart, String(d)).toBeGreaterThan(0);
      expect(apart, String(d)).toBeLessThanOrEqual(extentStepDegrees(d));
    }
  });

  it('has a step of about 8e-6 × the distance from A', () => {
    expect(extentStepDegrees(1)).toBeCloseTo(8e-6, 12);
    expect(extentStepDegrees(-30)).toBeCloseTo(2.4e-4, 10);
    expect(extentStepDegrees(0.001)).toBeCloseTo(8e-9, 14);
  });

  it('holds every offset within ±720 degrees as a value above 0', () => {
    for (let i = 0; i <= 14_400; i++) {
      const d = -EXTENT_LIMIT_DEGREES + i * 0.1;
      expect(Math.fround(extentDepthOf(d)), String(d)).toBeGreaterThan(0);
    }
    expect(Math.fround(extentDepthOf(-EXTENT_LIMIT_DEGREES))).toBeGreaterThan(0.008);
    expect(Math.fround(extentDepthOf(EXTENT_LIMIT_DEGREES))).toBeLessThan(1);
  });

  it('clamps an offset past ±720 degrees, held above 0', () => {
    for (const d of [-720.5, -1_000, -36_000, -1e9, -Number.MAX_VALUE]) {
      expect(extentDepthOf(d), String(d)).toBe(extentDepthOf(-EXTENT_LIMIT_DEGREES));
      expect(Math.fround(extentDepthOf(d)), String(d)).toBeGreaterThan(0);
    }
    for (const d of [720.5, 36_000, Number.MAX_VALUE]) {
      expect(extentDepthOf(d), String(d)).toBe(extentDepthOf(EXTENT_LIMIT_DEGREES));
    }
    expect(extentDegreesOf(extentDepthOf(-1_000))).toBeCloseTo(-EXTENT_LIMIT_DEGREES, 6);
  });

  it('increases with the offset', () => {
    let last = -1;
    for (let i = 0; i <= 2_000; i++) {
      const d = -EXTENT_LIMIT_DEGREES * Math.cos((Math.PI * i) / 2_000);
      const depth = extentDepthOf(d);
      expect(depth, String(d)).toBeGreaterThanOrEqual(last);
      last = depth;
    }
    expect(extentDepthOf(0)).toBe(0.5);
  });
});
