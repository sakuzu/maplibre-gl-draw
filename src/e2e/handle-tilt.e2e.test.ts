// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: on a tilted map the handles of the selection are grabbed in the middle of
 * where they are drawn, told by the cursor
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

const ZOOM = 14;
const [LNG, LAT] = [139.7, 35.7];
const WEST = LNG - 0.008;
const EAST = LNG + 0.008;
const SOUTH = LAT - 0.006;
const NORTH = LAT + 0.004;

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

describe('the handles of an area on a tilted map', () => {
  for (const pitch of [45, 60]) {
    it(`are grabbed where they are drawn, at a pitch of ${pitch}`, {
      timeout: browserTimeout(60_000),
    }, async () => {
      const camera = { center: [LNG, LAT] as [number, number], zoom: ZOOM, pitch };
      const page = await openMapPage(browser, bundle, camera);
      await page.evaluate(
        ([west, south, east, north]) => {
          const { draw } = window as unknown as E2EWindow;
          const ring = [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
          ] as [number, number][];
          const geometry = { type: 'Polygon' as const, coordinates: [ring] };
          const area = draw.features.create({ type: 'Polygon', geometry });
          if (area) draw.selection.set('feature', [area.id]);
        },
        [WEST, SOUTH, EAST, NORTH],
      );
      await settle(page);

      const { boundingBox, rotateHandle } = DEFAULT_SELECTION_CONFIG;
      const frame = {
        ...applyMarginToBoundingBox(
          {
            topLeft: [WEST, NORTH],
            topRight: [EAST, NORTH],
            bottomRight: [EAST, SOUTH],
            bottomLeft: [WEST, SOUTH],
          },
          boundingBox.margin,
          ZOOM,
        ),
        center: [LNG, (NORTH + SOUTH) / 2] as Coordinate,
      };
      const drawn: Record<string, Coordinate> = {
        grab: computeRotateHandle(frame, rotateHandle.distance, ZOOM).position,
        'nw-resize': frame.topLeft,
        'ne-resize': frame.topRight,
        'se-resize': frame.bottomRight,
        'sw-resize': frame.bottomLeft,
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
