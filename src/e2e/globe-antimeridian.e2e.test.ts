// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: a globe draws what is stored on the other side of the antimeridian
 *
 * Between zoom 11 and 12 maplibre mixes the globe with the flat map. The flat map has copies of the
 * world, and a feature stored at -179.99 seen from 179.99 is on the next one.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../test-utils.js';
import {
  type Bundle,
  bundlePage,
  type E2EWindow,
  launchBrowser,
  openMapPage,
  settle,
} from './harness.js';

type Geometry = Parameters<E2EWindow['draw']['features']['create']>[0]['geometry'];

/** Around [-179.99, 0] */
const SHAPES: Geometry[] = [
  { type: 'Point', coordinates: [-179.99, 0] },
  {
    type: 'LineString',
    coordinates: [
      [-179.995, 0],
      [-179.985, 0],
    ],
  },
  {
    type: 'Polygon',
    coordinates: [
      [
        [-179.995, -0.005],
        [-179.985, -0.005],
        [-179.985, 0.005],
        [-179.995, 0.005],
        [-179.995, -0.005],
      ],
    ],
  },
];

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

/**
 * Draws a shape, and tells how many pixels it changes and how far (CSS pixels) their middle is from
 * where the map has it
 */
async function drawnOf(
  page: Page,
  geometry: Geometry,
  selected: boolean,
): Promise<{ count: number; off: number }> {
  return page.evaluate(
    async ([shape, select]) => {
      const { map, draw } = window as unknown as E2EWindow;
      const canvas = map.getCanvas();
      const read = (): Promise<Uint8Array> =>
        new Promise((resolve) => {
          map.once('render', () => {
            const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
            const pixels = new Uint8Array(canvas.width * canvas.height * 4);
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            resolve(pixels);
          });
          map.triggerRepaint();
        });
      await read();
      const before = await read();
      const feature = draw.features.create({ type: shape.type, geometry: shape });
      if (select && feature) draw.selection.set('feature', [feature.id]);
      await read();
      const after = await read();
      if (feature) draw.features.delete(feature.id);
      let [count, sumX] = [0, 0];
      for (let i = 0; i < after.length; i += 4) {
        const change =
          Math.abs(after[i] - before[i]) +
          Math.abs(after[i + 1] - before[i + 1]) +
          Math.abs(after[i + 2] - before[i + 2]);
        if (change < 30) continue;
        count++;
        sumX += ((i / 4) % canvas.width) + 0.5;
      }
      const ratio = canvas.width / canvas.clientWidth;
      return { count, off: Math.abs(sumX / count / ratio - map.project([-179.99, 0]).x) };
    },
    [geometry, selected] as const,
  );
}

describe('across the antimeridian of a globe', () => {
  for (const zoom of [10, 11.5]) {
    it(`draws a point, a line and an area where they are at zoom ${zoom}`, {
      timeout: browserTimeout(90_000),
    }, async () => {
      const page = await openMapPage(browser, bundle, { center: [179.99, 0], zoom });
      await page.evaluate(() => {
        (window as unknown as E2EWindow).map.setProjection({ type: 'globe' });
      });
      await settle(page);
      for (const shape of SHAPES) {
        const alone = await drawnOf(page, shape, false);
        const selected = await drawnOf(page, shape, true);
        expect(alone.count, shape.type).toBeGreaterThan(0);
        expect(alone.off, shape.type).toBeLessThan(3);
        // The frame and the handles around it
        expect(selected.count, shape.type).toBeGreaterThan(alone.count + 100);
        expect(selected.off, shape.type).toBeLessThan(3);
      }
      await page.close();
    });
  }
});
