// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the origin a chunk is built with again, chosen from what the whole frame shows
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import { describe, expect, it } from 'vitest';
import { turnOf } from '../../shared/math/longitude.js';
import { frameRangeOf, onceRangeOf, type ViewRange } from '../viewport.js';
import {
  type PackedExtent,
  RETAINED_ORIGIN_TOLERANCE_PX,
  rangeRebasedOrigin,
  retainedOriginErrorPx,
} from './retained-origin.js';

const GLOBE = { minX: -180, minY: -90, maxX: 180, maxY: 90 };

/** Half of the width of an expanded view of a screen of 1,280 px, in degrees */
const HALF_AT_14 = 0.05;
const HALF_AT_18 = 0.003;

/** The range of a flat map that shows the longitudes between two, about the equator */
function showing(west: number, east: number, center = (west + east) / 2): ViewRange {
  return frameRangeOf({ west, east, south: -1, north: 1 }, center, 0, GLOBE);
}

/** The range of a flat map about a longitude */
function about(center: number, half: number): ViewRange {
  return showing(center - half, center + half, center);
}

function packedIn(west: number, east: number, partHalfWidth: number): PackedExtent {
  return { packedBounds: Float64Array.of(west, -5, east, 5), partHalfWidth };
}

/** The parts of the rows of a chunk: the first and the last longitude of each */
type Parts = ReadonlyArray<readonly [number, number]>;

/** The extent of a chunk of those parts, in stored longitudes */
function extentOf(parts: Parts): BBox {
  return [Math.min(...parts.map((p) => p[0])), -5, Math.max(...parts.map((p) => p[1])), 5];
}

/** Where the parts are packed about an origin (rounded as a build rounds it) */
function pack(parts: Parts, origin: readonly [number, number]): PackedExtent {
  const rounded = Math.fround(origin[0]);
  const moved = parts.map(([west, east]) => {
    const shift = 360 * turnOf((west + east) / 2, rounded);
    return [west + shift, east + shift];
  });
  const halves = parts.map(([west, east]) => (east - west) / 2);
  return packedIn(
    Math.min(...moved.map((p) => p[0])),
    Math.max(...moved.map((p) => p[1])),
    Math.max(...halves),
  );
}

/** The origin chosen, which has to be a new one */
function moved(origin: [number, number] | null): [number, number] {
  expect(origin).not.toBeNull();
  return origin as [number, number];
}

describe('the part in view the origin is chosen for', () => {
  /** A chunk whose rows lie on both sides of the antimeridian, packed on their stored turn */
  const BOTH_SIDES: BBox = [-179.9999, -5, 179.9999, 5];

  it('is the part that holds the center of the camera', () => {
    const packed = packedIn(-179.9999, 179.9999, 0);
    // The center is east of the line, then west of it
    const east = moved(
      rangeRebasedOrigin([0, 0], packed, BOTH_SIDES, showing(179.998, 180.004, 180.001), 18),
    );
    expect(east[0]).toBeCloseTo((-179.9999 + -179.996) / 2, 9);
    const west = moved(
      rangeRebasedOrigin([0, 0], packed, BOTH_SIDES, showing(179.996, 180.002, 179.999), 18),
    );
    expect(west[0]).toBeCloseTo((179.996 + 179.9999) / 2, 9);
  });

  it('is the part nearest to the center when none holds it', () => {
    // The parts seen are 179.99 to 179.998 and 180.004 to 180.01
    const bounds: BBox = [-179.996, -5, 179.998, 5];
    const packed = packedIn(bounds[0], bounds[2], 0);
    const west = moved(
      rangeRebasedOrigin([0, 0], packed, bounds, showing(179.99, 180.01, 180), 18),
    );
    expect(west[0]).toBeCloseTo((179.99 + 179.998) / 2, 9);
    const east = moved(
      rangeRebasedOrigin([0, 0], packed, bounds, showing(179.99, 180.01, 180.002), 18),
    );
    expect(east[0]).toBeCloseTo((-179.996 + -179.99) / 2, 9);
  });

  it('is the part the origin leaves the smaller error in when two hold the center', () => {
    // Two parts that meet at the center: 179.997 to 180 and 180 to 180.003
    const world: BBox = [-180, -5, 180, 5];
    const packed = packedIn(-180, 180, 180);
    const view = about(180, HALF_AT_18);
    const west = moved(rangeRebasedOrigin([90, 0], packed, world, view, 18));
    expect(west[0]).toBeCloseTo(179.9985, 9);
    const east = moved(rangeRebasedOrigin([-90, 0], packed, world, view, 18));
    expect(east[0]).toBeCloseTo(-179.9985, 9);
  });

  it('is the turn nearest to the origin when a box wider than the world holds the center twice', () => {
    const wide: BBox = [-190, -5, 190, 5];
    // 175 is seen on the turns 0 and 1. The origin 175 is there on the turn 0
    expect(
      rangeRebasedOrigin([175, 0], packedIn(-190, 190, 190), wide, about(175, HALF_AT_18), 18),
    ).toBeNull();
    // The origin -185 is there on the turn 1
    expect(
      rangeRebasedOrigin([-185, 0], packedIn(-190, 190, 190), wide, about(175, HALF_AT_18), 18),
    ).toBeNull();
  });

  it('is the part nearer to the origin when two are as far from the center', () => {
    // The parts seen are 95 to 100 (turn 0) and 100.5 to 105.5 (turn 1), each 0.25 degrees away
    // from the center
    const bounds: BBox = [-259.5, -5, 100, 5];
    const packed = packedIn(-259.5, 100, 0);
    const view = showing(95, 105.5, 100.25);
    const west = moved(rangeRebasedOrigin([80, 0], packed, bounds, view, 18));
    expect(west[0]).toBeCloseTo(97.5, 9);
    const east = moved(rangeRebasedOrigin([-240, 0], packed, bounds, view, 18));
    expect(east[0]).toBeCloseTo(103 - 360, 9);
  });

  it('is the part on the first turn when the errors are the same as well', () => {
    const world: BBox = [-180, -5, 180, 5];
    const origin = moved(
      rangeRebasedOrigin([0, 0], packedIn(-180, 180, 180), world, about(180, 0.0078125), 18),
    );
    expect(origin[0]).toBeGreaterThan(179.9);
  });
});

describe('an origin once moved', () => {
  it('is kept for a line wider than the world and a point near its end, over a small pan', () => {
    const parts: Parts = [
      [-200, 200],
      [-170, -170],
    ];
    const bounds = extentOf(parts);
    const first = moved(
      rangeRebasedOrigin([0, 0], pack(parts, [0, 0]), bounds, about(-170, HALF_AT_18), 18),
    );
    expect(first[0]).toBeCloseTo(-170, 9);
    for (const pan of [0, 0.001, -0.001, 0.003]) {
      expect(
        rangeRebasedOrigin(first, pack(parts, first), bounds, about(-170 + pan, HALF_AT_18), 18),
      ).toBeNull();
    }
  });

  it.each([
    [14, HALF_AT_14],
    [18, HALF_AT_18],
  ])('is kept across the antimeridian at zoom %i for a part around the world', (zoom, half) => {
    const parts: Parts = [
      [-180, 180],
      [-179.9998, -179.9998],
      [179.9999, 179.9999],
    ];
    const bounds = extentOf(parts);
    for (const center of [180, 180.0001, 179.9999, -180]) {
      const view = about(center, half);
      const first = moved(rangeRebasedOrigin([0, 0], pack(parts, [0, 0]), bounds, view, zoom));
      expect(rangeRebasedOrigin(first, pack(parts, first), bounds, view, zoom)).toBeNull();
    }
  });

  it.each([
    [14, HALF_AT_14],
    [18, HALF_AT_18],
  ])(
    'is kept across the antimeridian at zoom %i for a wide chunk packed as stored',
    (zoom, half) => {
      const bounds: BBox = [-180, -5, 180, 5];
      for (const center of [180, 180.0001, 179.9999, -180]) {
        const view = about(center, half);
        const first = moved(rangeRebasedOrigin([0, 0], null, bounds, view, zoom));
        expect(rangeRebasedOrigin(first, null, bounds, view, zoom)).toBeNull();
      }
    },
  );

  it('is kept across the antimeridian for rows on both sides of it', () => {
    const parts: Parts = [
      [-179.9998, -179.9998],
      [179.9999, 179.9999],
    ];
    const bounds = extentOf(parts);
    for (const zoom of [12, 14, 18]) {
      const view = about(180, zoom === 18 ? HALF_AT_18 : HALF_AT_14);
      let origin: [number, number] = [0, 0];
      const next = rangeRebasedOrigin(origin, pack(parts, origin), bounds, view, zoom);
      if (next) origin = next;
      expect(rangeRebasedOrigin(origin, pack(parts, origin), bounds, view, zoom)).toBeNull();
    }
  });
});

describe('where the new origin lies', () => {
  it('stays near the stored longitudes with the camera many turns away', () => {
    const bounds: BBox = [50, -5, 70, 5];
    // 1,500 degrees shows the longitude 60
    const view = about(1500, HALF_AT_18);
    for (const packed of [packedIn(50, 70, 0), null]) {
      const origin = moved(rangeRebasedOrigin([51, 0], packed, bounds, view, 18));
      expect(Math.abs(origin[0] - 60)).toBeLessThanOrEqual(180);
      expect(origin[0]).toBeCloseTo(60, 9);
    }
  });

  it('is not proposed when it is the origin already', () => {
    // The rows seen are packed a turn away from the origin, which is the center of the view
    const view = about(10, HALF_AT_18);
    expect(rangeRebasedOrigin([10, 0], packedIn(369, 371, 1), [9, -5, 11, 5], view, 18)).toBeNull();
  });

  it('is not proposed when it does not halve the error (the part is large on screen)', () => {
    // The part seen is 0 to 40: its center is 20 degrees from its ends
    const bounds: BBox = [0, -5, 40, 5];
    const view = showing(-10, 50, 20);
    const seen = { minX: 0, minY: -1, maxX: 40, maxY: 1 };
    for (const packed of [packedIn(0, 40, 20), null]) {
      // The farther end is 26 degrees from the origin 14, and 70 degrees from the origin -30
      expect(retainedOriginErrorPx([14, 0], seen, 18)).toBeGreaterThan(
        RETAINED_ORIGIN_TOLERANCE_PX,
      );
      expect(rangeRebasedOrigin([14, 0], packed, bounds, view, 18)).toBeNull();
      expect(rangeRebasedOrigin([-30, 0], packed, bounds, view, 18)).toEqual([20, 0]);
    }
  });

  it('is the center of the part in the box of the frame when the frame is drawn once', () => {
    // On the globe the box is wider than the view
    const box = { minX: 0, minY: -3, maxX: 30, maxY: 3 };
    const globe = frameRangeOf({ west: 5, east: 15, south: -1, north: 2 }, 10, 1, box);
    const bounds: BBox = [-20, -5, 40, 5];
    for (const packed of [packedIn(-20, 40, 0), null]) {
      expect(rangeRebasedOrigin([-100, 0], packed, bounds, globe, 18)).toEqual([15, 0]);
    }
  });

  it('is not proposed when no part of the chunk is in view', () => {
    const bounds: BBox = [10, -5, 20, 5];
    const packed = packedIn(10, 20, 0);
    for (const origin of [0, 100, -10_000]) {
      expect(rangeRebasedOrigin([origin, 0], packed, bounds, about(180, 1), 18)).toBeNull();
      expect(rangeRebasedOrigin([origin, 0], null, bounds, about(180, 1), 18)).toBeNull();
      // In the longitudes of the view, north of it
      expect(
        rangeRebasedOrigin([origin, 0], null, [10, 40, 20, 50], about(15, HALF_AT_18), 18),
      ).toBeNull();
    }
  });
});

describe('the seam of a chunk in view', () => {
  /** A view 60 degrees wide about the meridian 0 */
  const WIDE = showing(-30, 30, 0);
  const WORLD: BBox = [-180, -5, 180, 5];

  it('is taken out of the view with the center of the extent', () => {
    const origin = rangeRebasedOrigin([179, 0], packedIn(-1, 359, 1), WORLD, WIDE, 5);
    expect(origin).toEqual([0, 0]);
    expect(rangeRebasedOrigin([0, 0], packedIn(-180, 180, 1), WORLD, WIDE, 5)).toBeNull();
  });

  it('is taken out of the view with the center of the part seen when the extent is too wide', () => {
    const origin = moved(
      rangeRebasedOrigin([179, 0], packedIn(-1, 359, 1), [-191, -5, 191, 5], WIDE, 5),
    );
    expect(origin[0]).toBeCloseTo(14.5, 9);
  });

  it('is not moved to the center of an extent that would be seen on two turns as well', () => {
    // An extent 360 degrees wide, whose ends (170 and -190) both lie in the view of one copy
    const bounds: BBox = [-190, -5, 170, 5];
    const view = showing(160, 175);
    expect(rangeRebasedOrigin([100, 0], packedIn(-190, 170, 180), bounds, view, 7)).toBeNull();
  });

  it('measures the center of the extent on the part seen after the chunk is built about it', () => {
    // The part seen is -10 to 40 as the chunk is packed now, and -170 to 40 about the origin 0
    const view = showing(-170, 40, 0);
    const packed = packedIn(-10, 340, 1);
    const cut = { minX: -10, minY: -1, maxX: 40, maxY: 1 };
    const seen = { ...cut, minX: -170 };
    // At this zoom 165 degrees are within the tolerance, and 170 are not
    const zoom = 11.8;
    expect(retainedOriginErrorPx([150, 0], cut, zoom)).toBeLessThan(RETAINED_ORIGIN_TOLERANCE_PX);
    expect(retainedOriginErrorPx([0, 0], cut, zoom)).toBeLessThan(RETAINED_ORIGIN_TOLERANCE_PX);
    expect(retainedOriginErrorPx([0, 0], seen, zoom)).toBeGreaterThan(RETAINED_ORIGIN_TOLERANCE_PX);
    // The part cut now would let the origin 0 through (the center of the part has a seam in view)
    expect(rangeRebasedOrigin([150, 0], packed, WORLD, view, zoom)).toBeNull();
    // Where the part seen afterwards is within the tolerance, the origin 0 is chosen, and kept
    expect(rangeRebasedOrigin([150, 0], packed, WORLD, view, 11)).toEqual([0, 0]);
    expect(rangeRebasedOrigin([0, 0], packedIn(-180, 180, 1), WORLD, view, 11)).toBeNull();
  });

  it('does not hold back the rule of the error', () => {
    // A part around the world, and rows in Tokyo and in New York
    const parts: Parts = [
      [-180, 180],
      [140, 140],
      [-74, -74],
    ];
    const start: [number, number] = [-100, 0];
    expect([...pack(parts, start).packedBounds]).toEqual([-220, -5, 180, 5]);

    const tokyo = about(140, HALF_AT_18);
    const first = moved(rangeRebasedOrigin(start, pack(parts, start), WORLD, tokyo, 18));
    expect(Math.abs(first[0] - 140)).toBeLessThan(HALF_AT_18);
    expect(rangeRebasedOrigin(first, pack(parts, first), WORLD, tokyo, 18)).toBeNull();

    const newYork = about(-74, HALF_AT_18);
    const second = moved(
      rangeRebasedOrigin([140, 0], packedIn(-180, 180, 180), WORLD, newYork, 18),
    );
    expect(Math.abs(second[0] + 74)).toBeLessThan(HALF_AT_18);
    expect(rangeRebasedOrigin(second, pack(parts, second), WORLD, newYork, 18)).toBeNull();
  });

  it('is not one where the box only touches the antimeridian', () => {
    // An extent parted at the antimeridian: each copy sees it on one turn, and touches another
    const view = showing(150, 210, 180);
    expect(rangeRebasedOrigin([0, 0], packedIn(-180, 180, 4), WORLD, view, 5)).toBeNull();
  });

  it('is left where it is when the frame is drawn once', () => {
    const packed = packedIn(-1, 359, 1);
    const box = { minX: -30, minY: -1, maxX: 30, maxY: 1 };
    expect(rangeRebasedOrigin([179, 0], packed, WORLD, onceRangeOf(box, 0), 5)).toBeNull();
    const globe = frameRangeOf({ west: -30, east: 30, south: -1, north: 1 }, 0, 1, box);
    expect(rangeRebasedOrigin([179, 0], packed, WORLD, globe, 5)).toBeNull();
  });
});

describe('a chunk packed at its stored longitudes', () => {
  it('has no seam: its origin stays where one packed on turns is built again for its seam', () => {
    const world: BBox = [-180, -5, 180, 5];
    const view = showing(-30, 30, 0);
    expect(rangeRebasedOrigin([179, 0], packedIn(-1, 359, 1), world, view, 5)).toEqual([0, 0]);
    expect(rangeRebasedOrigin([179, 0], null, world, view, 5)).toBeNull();
  });

  it('is measured where its extent is seen on the copies, on either side of the antimeridian', () => {
    const bounds: BBox = [-179.9998, -5, 179.9999, 5];
    // The center is east of the line, then west of it: the origin is on the stored turn of each
    const east = moved(rangeRebasedOrigin([0, 0], null, bounds, showing(179.997, 180.005), 18));
    expect(east[0]).toBeCloseTo((-179.9998 - 179.995) / 2, 9);
    const west = moved(rangeRebasedOrigin([0, 0], null, bounds, showing(179.995, 180.003), 18));
    expect(west[0]).toBeCloseTo((179.995 + 179.9999) / 2, 9);
    // In the gap of its extent alone, nothing of it is seen
    expect(rangeRebasedOrigin([0, 0], null, bounds, showing(179.99995, 180.0001), 18)).toBeNull();
  });

  it('moves its origin on the turn its rows are drawn on, with an extent wider than the world', () => {
    const bounds: BBox = [-178, -5, 190, 5];
    const view = showing(-175.1, -174.9);
    const origin = moved(rangeRebasedOrigin([6, 0], null, bounds, view, 18));
    expect(origin[0]).toBeCloseTo(-175, 9);
    expect(rangeRebasedOrigin(origin, null, bounds, view, 18)).toBeNull();
  });

  it('keeps the origin over a small pan near the end of an extent wider than the world', () => {
    const bounds: BBox = [-190, -5, 179.99, 5];
    const first = moved(rangeRebasedOrigin([-5, 0], null, bounds, showing(179.98, 179.99), 18));
    expect(first[0]).toBeCloseTo(179.985, 9);
    for (const pan of [0.001, -0.001, 0.004]) {
      const view = showing(179.98 + pan, 179.99 + pan);
      expect(rangeRebasedOrigin(first, null, bounds, view, 18)).toBeNull();
    }
  });
});
