// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: on a tilted map, and on a globe with terrain, the handles of the selection are
 * grabbed in the middle of where they are drawn, told by the cursor
 */

import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SELECTION_CONFIG } from '../shared/config/selection.js';
import { applyMarginToBoundingBox } from '../shared/math/transform.js';
import type { Coordinate } from '../store/types.js';
import { browserTimeout } from '../test-utils.js';
import { computeRotateHandle } from '../view/ui/handles.js';
import {
  type Bundle,
  bundlePage,
  type E2EWindow,
  launchBrowser,
  openMapPage,
  pageOf,
  settle,
} from './harness.js';

const [LNG, LAT] = [139.7, 35.7];

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

/** What the page gives of the test terrain (`dem-fixture.ts`) */
interface TerrainWindow extends E2EWindow {
  e2e: {
    terrain: {
      addTestTerrain(
        map: import('maplibre-gl').Map,
        exaggeration: number,
        options: { flat: boolean },
      ): Promise<void>;
    };
  };
}

interface Scene {
  name: string;
  zoom: number;
  pitch: number;
  /** A globe with a flat terrain at 0 m, where the frame drawn is where `map.project` puts it */
  globe: boolean;
}

const SCENES: Scene[] = [
  { name: 'a map at a pitch of 45', zoom: 14, pitch: 45, globe: false },
  { name: 'a map at a pitch of 60', zoom: 14, pitch: 60, globe: false },
  { name: 'a globe with terrain', zoom: 7, pitch: 0, globe: true },
  { name: 'a globe with terrain at a pitch of 45', zoom: 7, pitch: 45, globe: true },
];

describe('the handles of an area', () => {
  for (const { name, zoom, pitch, globe } of SCENES) {
    it(`are grabbed where they are drawn on ${name}`, {
      timeout: browserTimeout(60_000),
    }, async () => {
      const camera = { center: [LNG, LAT] as [number, number], zoom, pitch };
      const page = await openMapPage(browser, bundle, camera);
      // About the same size on the screen at every zoom
      const unit = 0.002 * 2 ** (14 - zoom);
      const [west, east] = [LNG - 4 * unit, LNG + 4 * unit];
      const [south, north] = [LAT - 3 * unit, LAT + 2 * unit];
      if (globe) {
        await page.evaluate(async () => {
          const { map, e2e } = window as unknown as TerrainWindow;
          map.setProjection({ type: 'globe' });
          await e2e.terrain.addTestTerrain(map, 1, { flat: true });
        });
      }
      await page.evaluate(
        ([w, s, e, n]) => {
          const { draw } = window as unknown as E2EWindow;
          const geometry = {
            type: 'LineString' as const,
            coordinates: [
              [w, s],
              [e, s],
              [e, n],
            ] as [number, number][],
          };
          const line = draw.features.create({ type: 'LineString', geometry });
          if (line) draw.selection.set('feature', [line.id]);
        },
        [west, south, east, north],
      );
      await settle(page);

      const { boundingBox, rotateHandle } = DEFAULT_SELECTION_CONFIG;
      const center: Coordinate = [LNG, (north + south) / 2];
      const frame = {
        ...applyMarginToBoundingBox(
          {
            topLeft: [west, north],
            topRight: [east, north],
            bottomRight: [east, south],
            bottomLeft: [west, south],
          },
          boundingBox.margin,
          zoom,
        ),
        center,
      };
      const drawn: Record<string, Coordinate> = {
        grab: computeRotateHandle(frame, rotateHandle.distance, zoom).position,
        'nw-resize': frame.topLeft,
        'ne-resize': frame.topRight,
        'se-resize': frame.bottomRight,
        'sw-resize': frame.bottomLeft,
        // Inside the frame, away from the line
        move: [west + unit, north - unit],
      };
      const cursors: Record<string, string> = {};
      for (const [cursor, place] of Object.entries(drawn)) {
        const { x, y } = await pageOf(page, place);
        await page.mouse.move(x, y);
        cursors[cursor] = await page.evaluate(
          () => (window as unknown as E2EWindow).map.getCanvas().style.cursor,
        );
      }
      expect(cursors).toEqual(Object.fromEntries(Object.keys(drawn).map((c) => [c, c])));
      await page.close();
    });
  }
});
