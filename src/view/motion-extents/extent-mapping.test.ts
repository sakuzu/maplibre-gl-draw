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
 *   the middle of the box of the rows moved, or the camera's own for a box wider than 180 degrees;
 *   the far mark is above every value mapped, and is read as no extents, as 0 is
 * - A chunk whose origin is more than 180 degrees from A along the longitude is far (not drawn), and
 *   so is one whose range is more than 180 degrees wide, whichever copy A is on; one exactly 180
 *   degrees wide is told by its origin
 * - A view that shows the world holds the positions far from A within a quarter of a device pixel,
 *   and one from nearer does not
 */

import { describe, expect, it } from 'vitest';
import {
  chunkFar,
  chunkWide,
  EXTENT_FAR_DEPTH,
  EXTENT_LIMIT_DEGREES,
  extentDegreesOf,
  extentDepthOf,
  extentMissing,
  extentStepDegrees,
  farPositionsHeld,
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
  /** A box around the rows moved, from its middle and its width */
  const box = (middle: number, width = 0.01): [number, number] => [
    middle - width / 2,
    middle + width / 2,
  ];

  it('is the center of the camera when the rows moved are on its copy, or there are none', () => {
    expect(nearestCopyLongitude(139.7, box(139.8))).toBe(139.7);
    expect(nearestCopyLongitude(139.7, box(-40))).toBe(139.7);
    expect(nearestCopyLongitude(139.7, null)).toBe(139.7);
    expect(nearestCopyLongitude(139.7, [Number.NaN, 139.8])).toBe(139.7);
  });

  it('turns the center by 360 degrees to the rows across the antimeridian', () => {
    // The camera just east of the antimeridian, the rows just west of it
    expect(nearestCopyLongitude(-179.9999, box(179.9999, 1e-4))).toBeCloseTo(180.0001, 9);
    // The camera just west of it, the rows just east of it
    expect(nearestCopyLongitude(179.9999, box(-179.9999, 1e-4))).toBeCloseTo(-180.0001, 9);
    // Rows moved by whole worlds
    expect(nearestCopyLongitude(10, box(10 + 720.4))).toBe(730);
    expect(nearestCopyLongitude(10, box(10 - 1_080 + 100))).toBe(-1_070);
  });

  it('keeps the rule of the middle for a box of 180 degrees or less', () => {
    // A shape written from 170 to 190 degrees, seen from just east of the antimeridian
    expect(nearestCopyLongitude(-179.99995, [170, 190])).toBeCloseTo(180.00005, 9);
    // A box of 180 degrees whose middle is past the antipode of the camera
    expect(nearestCopyLongitude(-179.99995, [-89.5, 90.5])).toBeCloseTo(180.00005, 9);
    expect(nearestCopyLongitude(-179.99995, [90, 180 + 89.99])).toBeCloseTo(180.00005, 9);
  });

  it('stays on the copy of the camera when the box is wider than 180 degrees', () => {
    // Rows on both sides of the antimeridian, held from -179.9998 to 179.9999: the middle is near
    // 0, the antipode of the camera, a little to one side or the other
    for (const camera of [-179.99995, 179.99995]) {
      for (const middle of [0, 6e-5, -6e-5, 1e-3, -1e-3]) {
        const width = 359.9997;
        expect(nearestCopyLongitude(camera, box(middle, width)), `${camera}, ${middle}`).toBe(
          camera,
        );
      }
    }
    expect(nearestCopyLongitude(10, [-170, 10.01])).toBe(10);
    expect(nearestCopyLongitude(10, [-170.01, 10])).toBe(10);
  });
});

describe('a chunk far from A', () => {
  it('is one whose origin is more than 180 degrees from A along the longitude', () => {
    expect(chunkFar([0, 0], [180, 0])).toBe(false);
    expect(chunkFar([0, 0], [-180, 10])).toBe(false);
    expect(chunkFar([0, 0], [180.0001, 0])).toBe(true);
    // The origin of a chunk built for the copy east of the antimeridian, A on the copy west of it
    expect(chunkFar([-179.997894, 0], [179.99995, 0])).toBe(true);
    expect(chunkFar([-179.997894, 0], [-179.99995, 0])).toBe(false);
    // The latitude does not count
    expect(chunkFar([10, 80], [10, -80])).toBe(false);
  });

  it('is one whose range is more than 180 degrees wide along the longitude', () => {
    // Rows on both sides of the antimeridian
    expect(chunkWide([-179.9998, 0, 179.99990749, 1e-5])).toBe(true);
    expect(chunkWide([-90, 0, 90.0001, 0])).toBe(true);
    // Exactly 180 degrees wide: told by its origin (`chunkFar`)
    expect(chunkWide([-90, 0, 90, 0])).toBe(false);
    expect(chunkWide([179.9999, 0, 179.999919, 1e-5])).toBe(false);
    // The latitude does not count, nor does an empty range
    expect(chunkWide([0, -90, 10, 90])).toBe(false);
    expect(chunkWide([Infinity, Infinity, -Infinity, -Infinity])).toBe(false);
  });
});

describe('the positions far from A', () => {
  it('are held at the zooms that show the world, a level less at twice the device pixels', () => {
    expect(farPositionsHeld(0, 1)).toBe(true);
    expect(farPositionsHeld(4.9, 1)).toBe(true);
    expect(farPositionsHeld(5, 1)).toBe(false);
    expect(farPositionsHeld(3.9, 2)).toBe(true);
    expect(farPositionsHeld(4, 2)).toBe(false);
    expect(farPositionsHeld(18, 1)).toBe(false);
    // Fewer device pixels than CSS pixels count as one
    expect(farPositionsHeld(4.9, 0.5)).toBe(true);
    expect(farPositionsHeld(5, 0.5)).toBe(false);
  });

  it('come back within a quarter of a pixel, held in float32, where they are held', () => {
    const quarter = 360 / (512 * 2 ** 4.9) / 4;
    for (const d of [180.5, 359.99, 540, 720].flatMap((at) => [at, -at])) {
      const apart = Math.abs(extentDegreesOf(Math.fround(extentDepthOf(d))) - d);
      expect(apart, String(d)).toBeLessThanOrEqual(quarter);
    }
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
