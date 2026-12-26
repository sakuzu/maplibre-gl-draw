// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the frames and the handles tested on a globe
 *
 * maplibre projects what is on the far side on the disc of the near side, and gives back the near
 * side for it, so what is there is told by `CoordinateTransform.isBeyondHorizon`.
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_SELECTION_CONFIG } from '../../shared/config/selection.js';
import type { CoordinateTransform } from '../../shared/math/index.js';
import type { Coordinate, Feature } from '../../store/types.js';
import { hitTestHandles } from './handle-test.js';
import { createSelectionScope } from './selection-scope.js';

/** Pixels per degree, and the zoom of that scale */
const SCALE = 100;
const ZOOM = Math.log2((SCALE * 360) / 512);

/** A globe seen from [0, 0], flat for the test: the far side is projected on its mirror image */
const transform: CoordinateTransform = {
  project: ([lng, lat]: Coordinate) => {
    const seen = Math.abs(lng) > 90 ? Math.sign(lng) * 180 - lng : lng;
    return { x: seen * SCALE, y: -lat * SCALE };
  },
  unproject: ({ x, y }) => ({ lng: x / SCALE, lat: -y / SCALE }),
  isBeyondHorizon: ([lng]) => Math.abs(lng) > 90,
};

function featureOf(type: Feature['type'], geometry: Feature['geometry']): Feature {
  return {
    id: JSON.stringify(geometry),
    type,
    geometry,
    layerId: 'l1',
    groupId: undefined,
    properties: {},
    locked: false,
    visible: true,
    style: {},
  };
}

const point = (coordinates: Coordinate) => featureOf('Point', { type: 'Point', coordinates });

const hit = (features: Feature[], x: number, y: number, on = transform) =>
  hitTestHandles({ x, y }, features, on, DEFAULT_SELECTION_CONFIG, ZOOM, createSelectionScope())
    ?.type ?? null;

describe('hitTestHandles on a globe', () => {
  it('takes a vertex of the near side, and not the one of the far side projected there', () => {
    const line = (lngs: number[]) =>
      featureOf('LineString', {
        type: 'LineString',
        coordinates: lngs.map((lng) => [lng, lng / 9]),
      });
    expect(hit([line([45, 63])], 6300, -700)).toBe('vertex');
    // 117 is projected where 63 is
    expect(hit([line([117, 135])], 6300, -1300)).toBeNull();
  });

  it('takes several points by the whole frame drawn around an outer one', () => {
    const points = [point([0, 0]), point([20, 0])];
    // The frame of the point is wider than the margin of the box of the coordinates
    const { margin } = DEFAULT_SELECTION_CONFIG.boundingBox;
    expect(hit(points, -(margin + 3), 0)).toBe('move');
    expect(hit(points, 1000, 0)).toBe('move');
    expect(hit(points, -100, 0)).toBeNull();
  });

  it('takes beside the globe the frames of points alone, not the nearest place of its edge', () => {
    const edged: CoordinateTransform = {
      ...transform,
      unproject: ({ x, y }) => ({ lng: Math.min(x / SCALE, 90), lat: -y / SCALE }),
      isBesideGlobe: ({ x }) => x > 90 * SCALE,
    };
    const atEdge = [point([89.98, 0])];
    expect(hit(atEdge, 8_999, 0, edged)).toBe('move');
    expect(hit(atEdge, 9_050, 0, edged)).toBeNull();
    // The frame of the marker is drawn past the edge
    expect(hit(atEdge, 9_010, 0, edged)).toBe('move');
    const line = featureOf('LineString', {
      type: 'LineString',
      coordinates: [
        [80, -5],
        [90, 5],
      ],
    });
    expect(hit([line], 8_990, 0, edged)).toBe('move');
    expect(hit([line], 9_005, 0, edged)).toBeNull();
    expect(hit([line, point([80, 0])], 9_005, 0, edged)).toBeNull();
  });

  it('takes no auxiliary handle of a point of the far side', () => {
    // Placed beside where the map projects the point, on the near side
    const handle = () => [
      { providerId: 'p', handle: { id: 'h', position: [10.3, 0] as Coordinate } },
    ];
    const at = (lng: number) =>
      hitTestHandles(
        { x: 1_030, y: 0 },
        [point([lng, 0])],
        transform,
        DEFAULT_SELECTION_CONFIG,
        ZOOM,
        createSelectionScope(),
        undefined,
        handle,
      )?.type ?? null;
    expect(at(10)).toBe('auxiliary');
    expect(at(170)).toBeNull();
  });
});
