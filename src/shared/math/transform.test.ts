// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import type { Map as MapLibreMap } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import type { Coordinate } from '../../store/types.js';
import {
  applyMarginToBoundingBox,
  clampCoordinate,
  clampLatitude,
  createCoordinateTransform,
  expandQuad,
  lngLatToMercator,
} from './transform.js';

describe('clampLatitude', () => {
  it('a value within the range is returned as is', () => {
    expect(clampLatitude(0)).toBe(0);
    expect(clampLatitude(45)).toBe(45);
    expect(clampLatitude(-45)).toBe(-45);
  });

  it('a value above 89.9 is clamped to 89.9', () => {
    expect(clampLatitude(90)).toBe(89.9);
    expect(clampLatitude(100)).toBe(89.9);
    expect(clampLatitude(89.95)).toBe(89.9);
  });

  it('a value below -89.9 is clamped to -89.9', () => {
    expect(clampLatitude(-90)).toBe(-89.9);
    expect(clampLatitude(-100)).toBe(-89.9);
    expect(clampLatitude(-89.95)).toBe(-89.9);
  });

  it('exactly +/-90 is clamped', () => {
    expect(clampLatitude(90)).toBe(89.9);
    expect(clampLatitude(-90)).toBe(-89.9);
  });

  it('exactly +/-89.9 is returned as is', () => {
    expect(clampLatitude(89.9)).toBe(89.9);
    expect(clampLatitude(-89.9)).toBe(-89.9);
  });
});

describe('clampCoordinate', () => {
  it('the longitude is kept as is', () => {
    const result = clampCoordinate([180, 0]);
    expect(result[0]).toBe(180);
  });

  it('the latitude is clamped', () => {
    const result = clampCoordinate([100, 95]);
    expect(result[0]).toBe(100);
    expect(result[1]).toBe(89.9);
  });

  it('a coordinate within the range is returned as is', () => {
    const coord: Coordinate = [139.7, 35.7];
    const result = clampCoordinate(coord);
    expect(result).toEqual([139.7, 35.7]);
  });
});

describe('lngLatToMercator', () => {
  it('lng=-180 becomes x=0', () => {
    const result = lngLatToMercator([-180, 0]);
    expect(result[0]).toBeCloseTo(0);
  });

  it('lng=0 becomes x=0.5', () => {
    const result = lngLatToMercator([0, 0]);
    expect(result[0]).toBeCloseTo(0.5);
  });

  it('lng=180 becomes x=1', () => {
    const result = lngLatToMercator([180, 0]);
    expect(result[0]).toBeCloseTo(1);
  });

  it('lat=0 becomes y=0.5', () => {
    const result = lngLatToMercator([0, 0]);
    expect(result[1]).toBeCloseTo(0.5);
  });

  it('a northern latitude becomes y<0.5', () => {
    const result = lngLatToMercator([0, 45]);
    expect(result[1]).toBeLessThan(0.5);
  });

  it('a southern latitude becomes y>0.5', () => {
    const result = lngLatToMercator([0, -45]);
    expect(result[1]).toBeGreaterThan(0.5);
  });
});

describe('applyMarginToBoundingBox', () => {
  const bbox = {
    topLeft: [139.0, 35.5] as [number, number],
    topRight: [139.4, 35.5] as [number, number],
    bottomRight: [139.4, 35.2] as [number, number],
    bottomLeft: [139.0, 35.2] as [number, number],
  };

  it('widens by a few pixels of the zoom', () => {
    const result = applyMarginToBoundingBox(bbox, 4, 11);

    expect(result.topLeft[1]).toBeGreaterThan(35.5);
    expect(result.topLeft[1]).toBeLessThan(35.51);
    expect(result.bottomLeft[1]).toBeLessThan(35.2);
    expect(result.bottomLeft[1]).toBeGreaterThan(35.19);
  });

  it('a margin of 0 gives the same coordinates as the original', () => {
    const result = applyMarginToBoundingBox(bbox, 0, 11);
    for (const corner of ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'] as const) {
      expect(result[corner][0]).toBeCloseTo(bbox[corner][0], 9);
      expect(result[corner][1]).toBeCloseTo(bbox[corner][1], 9);
    }
  });

  it('the 4 corners widen outward (the center does not move)', () => {
    const result = applyMarginToBoundingBox(bbox, 8, 11);

    expect(result.topLeft[0]).toBeLessThan(bbox.topLeft[0]);
    expect(result.topRight[0]).toBeGreaterThan(bbox.topRight[0]);
    expect(result.topLeft[1]).toBeGreaterThan(bbox.topLeft[1]);
    expect(result.bottomRight[1]).toBeLessThan(bbox.bottomRight[1]);

    const centerLng = (result.topLeft[0] + result.bottomRight[0]) / 2;
    const centerLat = (result.topLeft[1] + result.bottomRight[1]) / 2;
    expect(centerLng).toBeCloseTo(139.2, 6);
    expect(centerLat).toBeCloseTo(35.35, 6);
  });
});

describe('expandQuad', () => {
  const round = (points: { x: number; y: number }[]) =>
    points.map(({ x, y }) => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6]);

  it('keeps the margin on every side of a wide box, not only at its ends', () => {
    const box = [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 20 },
      { x: 0, y: 20 },
    ];
    expect(round(expandQuad(box, 10))).toEqual([
      [-10, -10],
      [210, -10],
      [210, 30],
      [-10, 30],
    ]);
  });

  it('moves the edges of a turned box along its own directions', () => {
    // A 20 by 10 box turned by 90 degrees clockwise: its top edge points down the screen
    const turned = [
      { x: 10, y: 0 },
      { x: 10, y: 20 },
      { x: 0, y: 20 },
      { x: 0, y: 0 },
    ];
    expect(round(expandQuad(turned, 2))).toEqual([
      [12, -2],
      [12, 22],
      [-2, 22],
      [-2, -2],
    ]);
  });

  it('gives a straight line a frame on both of its sides', () => {
    const line = [
      { x: 0, y: 5 },
      { x: 40, y: 5 },
      { x: 40, y: 5 },
      { x: 0, y: 5 },
    ];
    expect(round(expandQuad(line, 3))).toEqual([
      [-3, 2],
      [43, 2],
      [43, 8],
      [-3, 8],
    ]);
  });
});

describe('isBeyondHorizon of createCoordinateTransform', () => {
  /** A map whose projection puts every coordinate where `seen` is */
  function mapSeeing(type: 'globe' | 'mercator', seen: Coordinate) {
    const unproject = vi.fn(() => ({ lng: seen[0], lat: seen[1] }));
    const map = { getProjection: () => ({ type }), project: () => ({ x: 0, y: 0 }), unproject };
    return { transform: createCoordinateTransform(map as unknown as MapLibreMap, null), unproject };
  }

  it('is false on a flat map, without asking what is seen', () => {
    const { transform, unproject } = mapSeeing('mercator', [0, 0]);
    expect(transform.isBeyondHorizon?.([170, 10])).toBe(false);
    expect(unproject).not.toHaveBeenCalled();
  });

  it('is true on a globe where another place is seen', () => {
    expect(mapSeeing('globe', [10, 10]).transform.isBeyondHorizon?.([170, 10])).toBe(true);
  });

  it('is false for the place seen, on any copy of the world and with a ridge in front', () => {
    const { transform } = mapSeeing('globe', [170, 10]);
    expect(transform.isBeyondHorizon?.([170, 10])).toBe(false);
    expect(transform.isBeyondHorizon?.([-190, 10])).toBe(false);
    expect(transform.isBeyondHorizon?.([171, 10])).toBe(false);
  });

  it('is what the anchor projection tells, when it can tell', () => {
    const { transform, unproject } = mapSeeing('globe', [10, 10]);
    expect(transform.isBeyondHorizon?.([170, 10])).toBe(true);
    unproject.mockClear();
    const map = { getProjection: () => ({ type: 'globe' }), unproject };
    const anchors = { project: () => ({ x: 0, y: 0 }), isBeyondHorizon: () => false };
    const told = createCoordinateTransform(map as unknown as MapLibreMap, anchors);
    expect(told.isBeyondHorizon?.([170, 10])).toBe(false);
    expect(unproject).not.toHaveBeenCalled();
  });

  it('is true for a pole with no place on the screen (a globe zoomed in until it is flat)', () => {
    const unproject = vi.fn(() => {
      throw new Error('Invalid LngLat object: (NaN, NaN)');
    });
    const map = {
      getProjection: () => ({ type: 'globe' }),
      project: () => ({ x: Number.NaN, y: Number.NaN }),
      unproject,
    };
    // With terrain the anchor projection has no place for it either, and tells of no horizon
    const anchors = { project: () => null, isBeyondHorizon: () => false };
    for (const projector of [null, anchors]) {
      const transform = createCoordinateTransform(map as unknown as MapLibreMap, projector);
      expect(transform.isBeyondHorizon?.([0, -90])).toBe(true);
    }
  });
});

describe('isBesideGlobe of createCoordinateTransform', () => {
  /** A map that projects every coordinate to (100, 0), and an anchor projection that does not */
  function mapWithEdge(type: 'globe' | 'mercator') {
    const map = { getProjection: () => ({ type }), project: () => ({ x: 100, y: 0 }) };
    const anchors = { project: () => ({ x: 500, y: 500 }) };
    return createCoordinateTransform(map as unknown as MapLibreMap, anchors);
  }

  it('is true where the coordinate given for a point is projected elsewhere', () => {
    const transform = mapWithEdge('globe');
    expect(transform.isBesideGlobe?.({ x: 110, y: 0 }, { lng: 0, lat: 0 })).toBe(true);
    expect(transform.isBesideGlobe?.({ x: 101, y: 0 }, { lng: 0, lat: 0 })).toBe(false);
  });

  it('is false on a flat map', () => {
    const transform = mapWithEdge('mercator');
    expect(transform.isBesideGlobe?.({ x: 110, y: 0 }, { lng: 0, lat: 0 })).toBe(false);
  });
});
