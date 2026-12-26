// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the handles of a frame on a tilted map
 *
 * The frame is drawn widened on the map plane. A pixel there is not a pixel of the screen on a
 * tilted map, so the handles are tested where the map plane puts them, not at a distance on the
 * screen.
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_SELECTION_CONFIG } from '../../shared/config/selection.js';
import { applyMarginToBoundingBox, type CoordinateTransform } from '../../shared/math/index.js';
import type { Coordinate, Feature } from '../../store/types.js';
import { zoomOfPixelsPerDegree } from '../../test-utils.js';
import { hitTestHandles, hitTestManyHandles } from './handle-test.js';
import { computeRotateHandle } from './handles.js';
import { createSelectionScope } from './selection-scope.js';
import { computeBoundingBox } from './selection-ui/index.js';

const SCALE = 100;
const ZOOM = zoomOfPixelsPerDegree(SCALE);
/** The distance of the camera to the middle of the screen (CSS pixels), as maplibre has it */
const DISTANCE = 900;

/** A map seen from a pitch, in perspective: the plane of the map turned around the x axis */
function tilted(pitch: number): CoordinateTransform {
  const sin = Math.sin((pitch * Math.PI) / 180);
  const cos = Math.cos((pitch * Math.PI) / 180);
  return {
    project: ([lng, lat]) => {
      const north = lat * SCALE;
      const near = DISTANCE / (DISTANCE + north * sin);
      return { x: lng * SCALE * near, y: -north * cos * near };
    },
    unproject: ({ x, y }) => {
      const north = (-y * DISTANCE) / (DISTANCE * cos + y * sin);
      const near = DISTANCE / (DISTANCE + north * sin);
      return { lng: x / near / SCALE, lat: north / SCALE };
    },
  };
}

const AREA: Feature = {
  id: 'area',
  type: 'Polygon',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [-3, -2],
        [3, -2],
        [3, 2],
        [-3, 2],
        [-3, -2],
      ],
    ],
  },
  layerId: 'l1',
  groupId: undefined,
  properties: {},
  locked: false,
  visible: true,
  style: {},
};

describe('the frame of a feature a sketch turns', () => {
  it('is taken as it is drawn, leaning', () => {
    const transform = tilted(0);
    const leaning = {
      topLeft: [-3, 0] as Coordinate,
      topRight: [0, 3] as Coordinate,
      bottomRight: [3, 0] as Coordinate,
      bottomLeft: [0, -3] as Coordinate,
      center: [0, 0] as Coordinate,
    };
    const frames = { boxOf: () => leaning, wholeOf: () => leaning, wholeTurns: () => true };
    const hit = (lng: number, lat: number) =>
      hitTestHandles(
        transform.project([lng, lat]),
        [AREA],
        transform,
        DEFAULT_SELECTION_CONFIG,
        ZOOM,
        createSelectionScope(),
        undefined,
        undefined,
        true,
        frames,
      )?.type ?? null;
    expect(hit(1, 1)).toBe('move');
    // In the level box of the feature, out of the frame drawn
    expect(hit(2.5, 1.8)).toBeNull();
  });
});

describe('the frame of several features', () => {
  it('is taken everywhere inside, when they are more than half the world apart', () => {
    const areaOf = (west: number, south: number, east: number, north: number): Feature => ({
      ...AREA,
      id: `${west}`,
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
    const transform = tilted(0);
    const areas = [areaOf(-125, 25, -67, 49), areaOf(113, -39, 154, -11)];
    const hit = (lng: number) =>
      hitTestHandles(
        transform.project([lng, 0]),
        areas,
        transform,
        DEFAULT_SELECTION_CONFIG,
        ZOOM,
        createSelectionScope(),
      )?.type ?? null;
    for (const lng of [-124, -63, 0, 60, 109, 153]) expect(hit(lng), `${lng}`).toBe('move');
    expect(hit(-130)).toBeNull();
    expect(hit(160)).toBeNull();
  });
});

describe('the handles of a frame on a tilted map', () => {
  const bbox = computeBoundingBox(AREA);
  if (!bbox) throw new Error('no box');
  const { boundingBox, rotateHandle } = DEFAULT_SELECTION_CONFIG;
  const drawn = {
    ...applyMarginToBoundingBox(bbox, boundingBox.margin, ZOOM),
    center: bbox.center,
  };
  const places: Record<string, Coordinate> = {
    rotate: computeRotateHandle(drawn, rotateHandle.distance, ZOOM).position,
    'resize-nw': drawn.topLeft,
    'resize-ne': drawn.topRight,
    'resize-se': drawn.bottomRight,
    'resize-sw': drawn.bottomLeft,
  };

  for (const pitch of [0, 45, 60, 75]) {
    const transform = tilted(pitch);
    for (const [name, place] of Object.entries(places)) {
      it(`are hit in the middle of ${name}, at a pitch of ${pitch}`, () => {
        const at = transform.project(place);
        const one = hitTestHandles(
          at,
          [AREA],
          transform,
          DEFAULT_SELECTION_CONFIG,
          ZOOM,
          createSelectionScope(),
        );
        const many = hitTestManyHandles(
          at,
          { bbox, hasArea: true },
          transform,
          DEFAULT_SELECTION_CONFIG,
          ZOOM,
        );
        for (const hit of [one, many]) expect(hit?.handle ?? hit?.type).toBe(name);
      });
    }
  }
});
