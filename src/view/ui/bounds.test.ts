// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests of computing the geographic bounding box
 *
 * The zero-area (single coordinate) path is taken not only by Point but also by a MultiPoint
 * with a single point. An implementation that treats coordinates as a Coordinate let NaN
 * flow into the projection and crashed all hit testing, so that is pinned down here.
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_SELECTION_CONFIG } from '../../shared/config/selection.js';
import type { CoordinateTransform } from '../../shared/math/index.js';
import { wrapLongitude } from '../../shared/math/longitude.js';
import type { Coordinate, Feature } from '../../store/types.js';
import { isInsideFrames, widenBox } from './bounds.js';
import { computeBoundingBox, computeCombinedBoundingBox } from './selection-ui/index.js';

/** A planar transform where 1 degree = 100px (for the tests) */
const transform: CoordinateTransform = {
  project: (lngLat) => ({ x: lngLat[0] * 100, y: -lngLat[1] * 100 }),
  unproject: (point) => ({ lng: point.x / 100, lat: -point.y / 100 }),
};

function makeFeature(partial: Pick<Feature, 'type' | 'geometry'>): Feature {
  return {
    id: 'feature-1',
    layerId: 'layer-1',
    groupId: undefined,
    properties: {},
    locked: false,
    visible: true,
    style: {},
    ...partial,
  };
}

/** Whether a place is inside a frame of the features, at a zoom */
function takesAt(
  lngLat: Coordinate,
  features: Feature[],
  on: CoordinateTransform,
  zoom: number,
): boolean {
  const { margin } = DEFAULT_SELECTION_CONFIG.boundingBox;
  const bbox = computeCombinedBoundingBox(features);
  if (!bbox) return false;
  const whole = widenBox(bbox, margin, { zoom, pointerLng: lngLat[0] });
  const press = { screenPoint: on.project(lngLat), lngLat, isOnMap: true, zoom, transform: on };
  return isInsideFrames(press, features, computeBoundingBox, whole, DEFAULT_SELECTION_CONFIG);
}

describe('the frame of a feature without an area', () => {
  const same: Record<string, Pick<Feature, 'type' | 'geometry'>> = {
    'a Point': { type: 'Point', geometry: { type: 'Point', coordinates: [139.7, 35.7] } },
    'a MultiPoint with a single point': {
      type: 'MultiPoint',
      geometry: { type: 'MultiPoint', coordinates: [[139.7, 35.7]] },
    },
    'a LineString whose vertices are all the same': {
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [139.7, 35.7],
          [139.7, 35.7],
        ],
      },
    },
  };
  for (const [name, partial] of Object.entries(same)) {
    it(`is around the coordinate of ${name}`, () => {
      const feature = makeFeature(partial);
      // 6 pixels and the margin of 10 on each side, at 100 pixels per degree
      for (const [dx, dy] of [
        [0, 0],
        [0.15, 0.15],
        [-0.15, -0.15],
      ]) {
        expect(takesAt([139.7 + dx, 35.7 + dy], [feature], transform, 7)).toBe(true);
      }
      expect(takesAt([139.7 + 0.17, 35.7], [feature], transform, 7)).toBe(false);
      expect(takesAt([139.7, 35.7 - 0.17], [feature], transform, 7)).toBe(false);
    });
  }
});

describe('isInsideFrames', () => {
  it('takes nowhere a point without a place on the screen (the pole of a flat map)', () => {
    const pole = makeFeature({ type: 'Point', geometry: { type: 'Point', coordinates: [0, -90] } });
    const flat: CoordinateTransform = {
      ...transform,
      project: ([lng, lat]) =>
        lat === -90 ? { x: Number.NaN, y: Number.NaN } : transform.project([lng, lat]),
    };
    expect(takesAt([10, 10], [pole], flat, 7)).toBe(false);
  });

  it('takes a selection of several with a single-point MultiPoint', () => {
    const multiPoint = makeFeature({
      type: 'MultiPoint',
      geometry: { type: 'MultiPoint', coordinates: [[139.74, 35.73]] },
    });
    const line = makeFeature({
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [139.7, 35.7],
          [139.72, 35.72],
        ],
      },
    });
    // Inside the frame of both, and beside the marker, out of that frame
    expect(takesAt([139.71, 35.725], [multiPoint, line], transform, 7)).toBe(true);
    expect(takesAt([139.74 + 0.11, 35.73], [multiPoint, line], transform, 7)).toBe(true);
    expect(takesAt([141, 35.73], [multiPoint, line], transform, 7)).toBe(false);
  });
});

describe('on a globe', () => {
  /**
   * A globe that puts everything on its near side around [0, 20], where the pointer is, and what is
   * within 90 degrees of it where it is; `map.project` throws beyond the poles
   */
  const globe: CoordinateTransform = {
    project: ([lng, lat]) => {
      if (Math.abs(lat) > 90) throw new Error('Invalid LngLat latitude value');
      return { x: lng * 100, y: -lat * 100 };
    },
    unproject: ({ x, y }) => ({ lng: wrapLongitude(x / 100), lat: -y / 100 }),
    isBeyondHorizon: ([lng]) => Math.abs(wrapLongitude(lng)) > 90,
  };
  const pointAt = (lng: number, lat: number) =>
    makeFeature({ type: 'Point', geometry: { type: 'Point', coordinates: [lng, lat] } });
  const areaOf = (west: number, south: number, east: number, north: number) =>
    makeFeature({
      type: 'Polygon',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
          ],
        ],
      },
    });
  /** Whether a press at a place is inside the frame of features */
  const takes = (features: Feature[], lng: number, lat: number): boolean =>
    takesAt([lng, lat], features, globe, 2);

  it('a point of the far side has no box, and one of the near side has', () => {
    expect(takes([pointAt(170, 10)], 170, 10)).toBe(false);
    expect(takes([pointAt(80, 10)], 80, 10)).toBe(true);
  });

  it('a point at the antimeridian is taken from both sides of it', () => {
    const near: CoordinateTransform = { ...globe, isBeyondHorizon: () => false };
    const point = [pointAt(180, 0)];
    expect(takesAt([179.999, 0], point, near, 2)).toBe(true);
    expect(takesAt([-179.999, 0], point, near, 2)).toBe(true);
    expect(takesAt([0, 0], point, near, 2)).toBe(false);
  });

  it('the box of an area stays around it, on the copy of the world of the pointer', () => {
    const area = areaOf(160, 0, 200, 20);
    expect(takes([area], 0, 10)).toBe(false);
    expect(takes([area], 170, 10)).toBe(true);
    expect(takes([area], -170, 10)).toBe(true);
  });

  it('the box of several features does not go round the world', () => {
    // The longitude opposite the pointer is between the two
    const areas = [areaOf(-25, 0, -15, 20), areaOf(20, 0, 30, 20)];
    expect(takes(areas, 175, 10)).toBe(false);
    expect(takes(areas, 0, 10)).toBe(true);
    const points = [pointAt(-20, 0), pointAt(30, 20)];
    expect(takes(points, 175, 10)).toBe(false);
    expect(takes(points, 0, 10)).toBe(true);
    // One near and one far
    expect(takes([areaOf(95, 0, 105, 20), areaOf(5, 0, 15, 20)], -175, 10)).toBe(false);
  });

  it('the box of an area that reaches a pole can be projected', () => {
    const bbox = computeBoundingBox(areaOf(-180, -90, 180, -63));
    const box = bbox && widenBox(bbox, 10, { zoom: 2, pointerLng: 0 });
    expect(
      box && [box.bottomLeft, box.bottomRight].map((corner) => globe.project(corner)),
    ).toHaveLength(2);
  });
});
