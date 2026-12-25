// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rotate handle stands off the top side of the box by the distance of the configuration, in CSS
 * px on a flat map seen from above, at every latitude, zoom and turn of the box, and a press there
 * takes it
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_SELECTION_CONFIG } from '../../shared/config/selection.js';
import type { CoordinateTransform } from '../../shared/math/index.js';
import type { Coordinate, Feature } from '../../store/types.js';
import { boxSizesOf } from '../motion-extents/aggregate-box.js';
import { hitTestHandles } from './handle-test.js';
import { computeRotateHandle } from './handles.js';
import { createSelectionScope } from './selection-scope.js';
import type { BoundingBoxCoords } from './selection-ui/index.js';

const LATITUDES = [0, 35.68, 60, -60];
const ZOOMS = [4, 10, 18];
const TURNS = [0, 30, 90, 200];

/** The CSS px of a position on the map plane */
function project([lng, lat]: Coordinate, zoom: number): { x: number; y: number } {
  const world = 512 * 2 ** zoom;
  const y = Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  return { x: (lng / 360 + 0.5) * world, y: (0.5 - y / (2 * Math.PI)) * world };
}

/** The position of CSS px on the map plane */
function unproject(x: number, y: number, zoom: number): Coordinate {
  const world = 512 * 2 ** zoom;
  const lat = (360 / Math.PI) * Math.atan(Math.exp((0.5 - y / world) * 2 * Math.PI)) - 90;
  return [(x / world - 0.5) * 360, lat];
}

/** A box of a width and a height in CSS px around (139, `latitude`), turned clockwise */
function boxAt(
  latitude: number,
  zoom: number,
  turn: number,
  [width, height] = [60, 40],
): BoundingBoxCoords {
  const center = project([139, latitude], zoom);
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const at = (x: number, y: number) =>
    unproject(center.x + x * cos - y * sin, center.y + x * sin + y * cos, zoom);
  return {
    topLeft: at(-width / 2, -height / 2),
    topRight: at(width / 2, -height / 2),
    bottomRight: at(width / 2, height / 2),
    bottomLeft: at(-width / 2, height / 2),
    center: [139, latitude],
  };
}

/** The place of the rotate handle from the middle of the top side, in CSS px */
function offsetOf(box: BoundingBoxCoords, distance: number, zoom: number) {
  const [a, b] = [project(box.topLeft, zoom), project(box.topRight, zoom)];
  const handle = project(computeRotateHandle(box, distance, zoom).position, zoom);
  return { x: handle.x - (a.x + b.x) / 2, y: handle.y - (a.y + b.y) / 2 };
}

describe('the distance of the rotate handle', () => {
  it('is 10 px by default', () => {
    expect(DEFAULT_SELECTION_CONFIG.rotateHandle.distance).toBe(10);
  });

  for (const zoom of ZOOMS) {
    for (const latitude of LATITUDES) {
      it(`is as configured at the latitude ${latitude} and the zoom ${zoom}`, () => {
        for (const distance of [10, 24]) {
          for (const turn of TURNS) {
            const { x, y } = offsetOf(boxAt(latitude, zoom, turn), distance, zoom);
            const off = Math.hypot(x, y) - distance;
            expect(Math.abs(off), `${distance} px, turned ${turn}`).toBeLessThan(0.01 * distance);
            // Square to the top side, away from the box
            const angle = (turn * Math.PI) / 180;
            const along = x * Math.sin(angle) - y * Math.cos(angle);
            expect(along / distance, `turned ${turn}`).toBeGreaterThan(0.99);
          }
          // A box with no width: straight up
          const flat = offsetOf(boxAt(latitude, zoom, 0, [0, 0]), distance, zoom);
          expect(Math.abs(flat.x)).toBeLessThan(0.01 * distance);
          expect(Math.abs(flat.y + distance)).toBeLessThan(0.01 * distance);
        }
      });
    }
  }

  it('is where a press takes the handle', () => {
    const config = DEFAULT_SELECTION_CONFIG;
    const { margin } = config.boundingBox;
    const zoom = 14;
    const transform = {
      project: ([lng, lat]: [number, number]) => project([lng, lat], zoom),
      unproject: ({ x, y }: { x: number; y: number }) => {
        const [lng, lat] = unproject(x, y, zoom);
        return { lng, lat };
      },
    };
    for (const latitude of LATITUDES) {
      const box = boxAt(latitude, zoom, 0, [200, 100]);
      const ring = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft, box.topLeft];
      const feature = {
        id: 'a',
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [ring] },
        properties: {},
        layerId: 'l',
        style: {},
        visible: true,
        locked: false,
      } as unknown as Feature;
      const [from, to] = [project(box.topLeft, zoom), project(box.topRight, zoom)];
      const press = (above: number) =>
        hitTestHandles(
          { x: (from.x + to.x) / 2, y: from.y - margin - above },
          [feature],
          transform as CoordinateTransform,
          config,
          zoom,
          createSelectionScope(),
        )?.type;
      const { distance, point } = config.rotateHandle;
      expect(press(distance), `at the latitude ${latitude}`).toBe('rotate');
      expect(press(distance + point.size / 2 - 0.5)).toBe('rotate');
      expect(press(distance + point.size / 2 + 0.5)).not.toBe('rotate');
      expect(press(distance - point.size / 2 - 0.5)).not.toBe('rotate');
    }
  });

  it('is given to the shader as the degrees it takes at the equator', () => {
    for (const zoom of ZOOMS) {
      const { handleDegrees } = boxSizesOf(zoom, 10, 10);
      expect((handleDegrees * 512 * 2 ** zoom) / 360).toBeCloseTo(10, 6);
    }
  });
});
