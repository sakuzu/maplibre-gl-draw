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
import {
  computeFeatureGeoBoundingBox,
  isInsideFrames,
  isPointInGeoBoundingBox,
  widenBox,
} from './bounds.js';
import { computeCombinedBoundingBox } from './selection-ui/index.js';

/** A planar transform where 1 degree = 100px (for the tests) */
const transform: CoordinateTransform = {
  project: (lngLat) => ({ x: lngLat[0] * 100, y: -lngLat[1] * 100 }),
  unproject: (point) => ({ lng: point.x / 100, lat: -point.y / 100 }),
};

/** The zoom of the transform, and a pointer on the copy of the world the coordinates are on */
const PLACE = { zoom: 7, pointerLng: 100 };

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

function expectFiniteBbox(bbox: ReturnType<typeof computeFeatureGeoBoundingBox>): void {
  expect(bbox).not.toBeNull();
  if (!bbox) return;
  for (const corner of [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft]) {
    expect(Number.isFinite(corner[0])).toBe(true);
    expect(Number.isFinite(corner[1])).toBe(true);
  }
  expect(Number.isFinite(bbox.center[0])).toBe(true);
  expect(Number.isFinite(bbox.center[1])).toBe(true);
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
  return isInsideFrames({ lngLat, zoom }, features, whole, on, DEFAULT_SELECTION_CONFIG);
}

describe('computeFeatureGeoBoundingBox the zero-area path', () => {
  it('returns a finite bbox centered on the coordinate for a Point', () => {
    const feature = makeFeature({
      type: 'Point',
      geometry: { type: 'Point', coordinates: [139.7, 35.7] },
    });
    const bbox = computeFeatureGeoBoundingBox(feature, transform, DEFAULT_SELECTION_CONFIG, PLACE);
    expectFiniteBbox(bbox);
    expect(bbox?.center).toEqual([139.7, 35.7]);
  });

  it('emits no NaN for a MultiPoint with a single point and centers on that point', () => {
    const feature = makeFeature({
      type: 'MultiPoint',
      geometry: { type: 'MultiPoint', coordinates: [[139.74, 35.73]] },
    });
    const bbox = computeFeatureGeoBoundingBox(feature, transform, DEFAULT_SELECTION_CONFIG, PLACE);
    expectFiniteBbox(bbox);
    expect(bbox?.center).toEqual([139.74, 35.73]);
  });

  it('emits no NaN for a LineString whose vertices are all the same coordinate', () => {
    const feature = makeFeature({
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [10, 20],
          [10, 20],
        ],
      },
    });
    const bbox = computeFeatureGeoBoundingBox(feature, transform, DEFAULT_SELECTION_CONFIG, PLACE);
    expectFiniteBbox(bbox);
    expect(bbox?.center).toEqual([10, 20]);
  });
});

describe('isInsideFrames', () => {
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
    isGlobe: () => true,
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
    for (const pointerLng of [179.999, -179.999]) {
      const place = { zoom: 2, pointerLng };
      const box = computeFeatureGeoBoundingBox(
        pointAt(180, 0),
        near,
        DEFAULT_SELECTION_CONFIG,
        place,
      );
      expect(box && isPointInGeoBoundingBox([pointerLng, 0], box)).toBe(true);
      expect(box && isPointInGeoBoundingBox([0, 0], box)).toBe(false);
    }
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
    const place = { zoom: 2, pointerLng: 0 };
    const area = areaOf(-180, -90, 180, -63);
    const box = computeFeatureGeoBoundingBox(area, globe, DEFAULT_SELECTION_CONFIG, place);
    expect(
      box && [box.bottomLeft, box.bottomRight].map((corner) => globe.project(corner)),
    ).toHaveLength(2);
  });
});
