// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for what a frame shows as one range, the parts of it each copy of the world draws, and the
 * turns a box meets it on
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { LngLatBounds } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { RBushSpatialIndex } from '../store/spatial/spatial-index.js';
import type { BoundingBox } from '../store/types.js';
import {
  copyShares,
  frameRangeOf,
  getViewportCopies,
  getViewportRange,
  onceRangeOf,
  splitLongitudeCopies,
  turnRange,
  ViewportFilter,
  type ViewSpan,
} from './viewport.js';

/** A map whose view is the given unwrapped range */
function mapViewing(west: number, south: number, east: number, north: number): MapLibreMap {
  return {
    getBounds: () => new LngLatBounds([west, south], [east, north]),
  } as unknown as MapLibreMap;
}

function span(west: number, east: number): ViewSpan {
  return { west, east, south: -10, north: 10 };
}

describe('getViewportRange', () => {
  it('gives a view across the antimeridian expanded, on the turn of the camera', () => {
    const map = mapViewing(175, -5, 185, 5);
    expect(getViewportRange(map, 2)).toEqual({ west: 170, east: 190, south: -10, north: 10 });
  });

  it('gives the longitudes of the view itself when the expanded view is a whole turn or more', () => {
    const map = mapViewing(-170, -60, 170, 70);
    expect(getViewportRange(map, 2)).toEqual({ west: -170, east: 170, south: -90, north: 90 });
  });

  it('gives the longitudes of a view wider than the world as they are', () => {
    const map = mapViewing(-300, -80, 300, 80);
    expect(getViewportRange(map, 2)).toEqual({ west: -300, east: 300, south: -90, north: 90 });
  });

  it('is the range the copies of the view are split from', () => {
    for (const [west, east] of [
      [175, 185],
      [-190, -175],
      [10, 20],
      [-170, 170],
      [-300, 300],
    ]) {
      const map = mapViewing(west, -20, east, 30);
      const range = getViewportRange(map, 2);
      expect(
        splitLongitudeCopies(range.west, range.east).map(({ lngShift, minX, maxX }) => ({
          lngShift,
          bounds: { minX, minY: range.south, maxX, maxY: range.north },
        })),
      ).toEqual(getViewportCopies(map, 2));
    }
  });

  it('is what the filter of the view tells', () => {
    const filter = new ViewportFilter({
      map: mapViewing(175, -5, 185, 5),
      spatialIndex: new RBushSpatialIndex(),
    });
    expect(filter.getRange()).toEqual({ west: 170, east: 190, south: -10, north: 10 });
  });
});

describe('copyShares', () => {
  it('parts the view at the antimeridian when two copies are in view', () => {
    expect(copyShares(span(170, 195))).toEqual([
      { shift: 0, west: 170, east: 180, side: -1 },
      { shift: 360, west: 180, east: 195, side: 1 },
    ]);
    expect(copyShares(span(-190, -165))).toEqual([
      { shift: -360, west: -190, east: -180, side: -1 },
      { shift: 0, west: -180, east: -165, side: 1 },
    ]);
  });

  it('gives each of two copies the stored longitudes its own view shows', () => {
    for (const [west, east] of [
      [170, 190],
      [179.5, 180.5],
      [-181, -179],
      [0.05, 359.95],
      [535, 545],
    ]) {
      const shares = copyShares(span(west, east));
      const copies = splitLongitudeCopies(west, east);
      expect(shares).toHaveLength(2);
      // Together the parts are the view, and they do not overlap
      expect(shares[0].west).toBe(west);
      expect(shares[0].east).toBe(shares[1].west);
      expect(shares[1].east).toBe(east);
      shares.forEach((share, i) => {
        const { lngShift, minX, maxX } = copies[i];
        expect(share.shift).toBe(lngShift);
        expect(share.west).toBeCloseTo(Math.max(minX, -180) + lngShift, 9);
        expect(share.east).toBeCloseTo(Math.min(maxX, 180) + lngShift, 9);
      });
    }
  });

  it('gives a copy alone the whole view, on whichever turn it is', () => {
    expect(copyShares(span(130, 140))).toEqual([{ shift: 0, west: 130, east: 140, side: 0 }]);
    expect(copyShares(span(-190, -180.5))).toEqual([
      { shift: -360, west: -190, east: -180.5, side: 0 },
    ]);
    expect(copyShares(span(190, 200))).toEqual([{ shift: 360, west: 190, east: 200, side: 0 }]);
    expect(copyShares(span(-200, 200))).toEqual([{ shift: 0, west: -200, east: 200, side: 0 }]);
  });
});

describe('turnRange', () => {
  const box = (west: number, east: number): number[] => [west, -5, east, 5];

  it('gives the turn a box meets the range on', () => {
    expect(turnRange(box(10, 20), 0, 30, 'both')).toEqual([0, 0]);
    expect(turnRange(box(-179, -170), 170, 190, 'both')).toEqual([1, 1]);
    expect(turnRange(box(170, 179), -190, -170, 'both')).toEqual([-1, -1]);
  });

  it('gives null for a box west or east of the range on every turn', () => {
    for (const touch of ['both', 'west', 'none'] as const) {
      expect(turnRange(box(-20, -10), 0, 30, touch)).toBeNull();
      expect(turnRange(box(40, 50), 0, 30, touch)).toBeNull();
    }
  });

  it('gives every turn of a box wider than the world', () => {
    expect(turnRange(box(-200, 200), -10, 10, 'both')).toEqual([0, 0]);
    expect(turnRange(box(-200, 200), 170, 190, 'both')).toEqual([0, 1]);
    expect(turnRange(box(-400, 400), -10, 10, 'both')).toEqual([-1, 1]);
  });

  it('counts a box that only touches the range as it is told to', () => {
    // At the west edge of the range
    expect(turnRange(box(-10, 0), 0, 30, 'both')).toEqual([0, 0]);
    expect(turnRange(box(-10, 0), 0, 30, 'west')).toEqual([0, 0]);
    expect(turnRange(box(-10, 0), 0, 30, 'none')).toBeNull();
    // At the east edge
    expect(turnRange(box(30, 40), 0, 30, 'both')).toEqual([0, 0]);
    expect(turnRange(box(30, 40), 0, 30, 'west')).toBeNull();
    expect(turnRange(box(30, 40), 0, 30, 'none')).toBeNull();
    // On two turns, of which one touches
    expect(turnRange(box(-180, 180), 150, 180, 'both')).toEqual([0, 1]);
    expect(turnRange(box(-180, 180), 150, 180, 'west')).toEqual([0, 0]);
    expect(turnRange(box(-180, 180), 180, 210, 'west')).toEqual([0, 1]);
    expect(turnRange(box(-180, 180), 180, 210, 'none')).toEqual([1, 1]);
  });

  it('gives null for the box of nothing', () => {
    const empty = [Infinity, Infinity, -Infinity, -Infinity];
    for (const touch of ['both', 'west', 'none'] as const) {
      expect(turnRange(empty, 0, 30, touch)).toBeNull();
    }
  });

  it('never gives -0', () => {
    for (const touch of ['both', 'west', 'none'] as const) {
      for (const turns of [
        turnRange(box(10, 20), 0, 30, touch),
        turnRange(box(10, 20), 15, 16, touch),
        turnRange(box(-20, 200), -10, 10, touch),
      ]) {
        expect(turns?.[0]).toBe(0);
        expect(turns?.[1]).toBe(0);
      }
    }
  });
});

describe('frameRangeOf', () => {
  const GLOBE: BoundingBox = { minX: -180, minY: -40, maxX: 180, maxY: 50 };
  /** The center of the camera as the projection rounds it */
  const CENTER = Math.fround(139.7671);

  it('is the whole world, drawn once, when the drawing is not narrowed down to the view', () => {
    const world: BoundingBox = { minX: -180, minY: -90, maxX: 180, maxY: 90 };
    const whole = {
      west: -180,
      east: 180,
      south: -90,
      north: 90,
      center: CENTER,
      mode: 'once',
      box: world,
    };
    expect(frameRangeOf(null, CENTER, 0, GLOBE)).toEqual(whole);
    expect(frameRangeOf(null, CENTER, 1, GLOBE)).toEqual(whole);
  });

  it('is drawn once over the box of the globe', () => {
    expect(frameRangeOf(span(170, 190), CENTER, 1, GLOBE)).toEqual({
      ...span(170, 190),
      center: CENTER,
      mode: 'once',
      box: GLOBE,
    });
  });

  it('has the copies of the flat map while the globe is mixed with it', () => {
    const flat = frameRangeOf(span(170, 190), CENTER, 0, GLOBE);
    expect(flat.mode).toBe('copies');
    for (const transition of [0.01, 0.5, 0.999]) {
      expect(frameRangeOf(span(170, 190), CENTER, transition, GLOBE)).toEqual(flat);
    }
  });

  it('is drawn once over every stored longitude when the view is a whole turn wide or more', () => {
    for (const [west, east] of [
      [-180, 180],
      [-300, 300],
    ]) {
      expect(frameRangeOf(span(west, east), CENTER, 0, GLOBE)).toEqual({
        ...span(west, east),
        center: CENTER,
        mode: 'once',
        box: { minX: -180, minY: -10, maxX: 180, maxY: 10 },
      });
    }
  });

  it.each([
    ['one copy, the stored one', 130, 140, [0]],
    ['one copy west of the stored one', -190, -180.5, [-360]],
    ['one copy east of the stored one', 190, 200, [360]],
    ['two copies', 170, 190, [0, 360]],
  ])('is drawn once a copy on the flat map: %s', (_name, west, east, shifts) => {
    const range = frameRangeOf(span(west, east), CENTER, 0, GLOBE);
    expect(range).toMatchObject({ ...span(west, east), mode: 'copies' });
    expect(range.center).toBe(CENTER);
    expect(copyShares(range).map(({ shift }) => shift)).toEqual(shifts);
  });
});

describe('onceRangeOf', () => {
  it('is drawn once over the box it is given', () => {
    const box: BoundingBox = { minX: -20, minY: -5, maxX: 30, maxY: 15 };
    expect(onceRangeOf(box, 5)).toEqual({
      west: -20,
      east: 30,
      south: -5,
      north: 15,
      center: 5,
      mode: 'once',
      box,
    });
  });
});
