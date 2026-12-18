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
 * - A's longitude is the copy of the center of the camera, by whole turns of 360 degrees, nearest
 *   the rows moved; the far mark is above every value mapped, and is read as no extents, as 0 is
 */

import { describe, expect, it } from 'vitest';
import {
  EXTENT_FAR_DEPTH,
  EXTENT_LIMIT_DEGREES,
  extentDegreesOf,
  extentDepthOf,
  extentMissing,
  extentStepDegrees,
  nearestCopyLongitude,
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

describe('the copy of the world A is put on', () => {
  it('is the center of the camera when the rows moved are on its copy, or there are none', () => {
    expect(nearestCopyLongitude(139.7, 139.8)).toBe(139.7);
    expect(nearestCopyLongitude(139.7, -40)).toBe(139.7);
    expect(nearestCopyLongitude(139.7, null)).toBe(139.7);
    expect(nearestCopyLongitude(139.7, Number.NaN)).toBe(139.7);
  });

  it('turns the center by 360 degrees to the rows across the antimeridian', () => {
    // The camera just east of the antimeridian, the rows just west of it
    expect(nearestCopyLongitude(-179.9999, 179.9999)).toBeCloseTo(180.0001, 9);
    // The camera just west of it, the rows just east of it
    expect(nearestCopyLongitude(179.9999, -179.9999)).toBeCloseTo(-180.0001, 9);
    // Rows moved by whole worlds
    expect(nearestCopyLongitude(10, 10 + 720.4)).toBe(730);
    expect(nearestCopyLongitude(10, 10 - 1_080 + 100)).toBe(-1_070);
  });

  it('stays when the rows are on both sides of the antimeridian (their middle near 0)', () => {
    expect(nearestCopyLongitude(-179.99995, 0)).toBe(-179.99995);
    expect(nearestCopyLongitude(179.99995, 0)).toBe(179.99995);
  });
});

describe('the far mark', () => {
  it('is above every value mapped, and is read as no extents, as a texel of 0 is', () => {
    expect(EXTENT_FAR_DEPTH).toBeGreaterThan(extentDepthOf(EXTENT_LIMIT_DEGREES));
    expect(Math.fround(extentDepthOf(EXTENT_LIMIT_DEGREES))).toBeLessThan(EXTENT_FAR_DEPTH);
    expect(extentMissing(EXTENT_FAR_DEPTH)).toBe(true);
    expect(extentMissing(0)).toBe(true);
    expect(extentMissing(Math.fround(extentDepthOf(EXTENT_LIMIT_DEGREES)))).toBe(false);
    expect(extentMissing(Math.fround(extentDepthOf(-EXTENT_LIMIT_DEGREES)))).toBe(false);
  });
});
