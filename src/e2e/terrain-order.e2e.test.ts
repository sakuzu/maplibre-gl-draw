// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: what is seen in front over the terrain
 *
 * The scenes lie on a flat terrain (0 m), on frames the drape paints, and the color of a pixel
 * tells which shape is in front there.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatasetOptions } from '../index.js';
import { browserTimeout } from '../test-utils.js';
import {
  type Bundle,
  bundlePage,
  type Camera,
  type E2EWindow,
  launchBrowser,
  openMapPage,
} from './harness.js';

const CAMERA: Camera = { center: [138.73, 35.36], zoom: 14, pitch: 45 };

const RED = '#ff0000';
const BLUE = '#0000ff';

interface OrderWindow extends E2EWindow {
  e2e: {
    terrain: {
      addTestTerrain(
        map: import('maplibre-gl').Map,
        exaggeration: number,
        options?: { flat?: boolean },
      ): Promise<void>;
    };
  };
}

type Rgb = [number, number, number];

let browser: Browser;
let bundle: Bundle;
let page: Page;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
  page = await openMapPage(browser, bundle, CAMERA);
  await page.evaluate(async () => {
    const w = window as unknown as OrderWindow;
    w.map.addLayer(
      { id: 'ground', type: 'background', paint: { 'background-color': '#ffffff' } },
      w.map.getLayersOrder()[0],
    );
    await w.e2e.terrain.addTestTerrain(w.map, 1, { flat: true });
  });
}, browserTimeout(90_000));

afterAll(async () => {
  await browser?.close();
});

/**
 * Draws until the drape is settled and nothing is left to do, and reads the color of the last
 * frame at the center of the map (the frame must be one the drape painted)
 */
async function centerColor(): Promise<Rgb> {
  const { color, used } = await page.evaluate(async () => {
    const { map, draw } = window as unknown as OrderWindow;
    const read = { color: [0, 0, 0] as [number, number, number] };
    const frame = (): Promise<void> =>
      new Promise((resolve) => {
        map.once('render', () => {
          const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const pixel = new Uint8Array(4);
          const x = Math.floor(gl.drawingBufferWidth / 2);
          const y = Math.floor(gl.drawingBufferHeight / 2);
          gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          read.color = [pixel[0], pixel[1], pixel[2]];
          resolve();
        });
        map.triggerRepaint();
      });
    for (let i = 0; i < 12; i++) await frame();
    for (let i = 0; i < 200; i++) {
      if (map.loaded() && map.areTilesLoaded() && !draw.hasPendingWork()) break;
      await frame();
    }
    await frame();
    return { color: read.color, used: draw.debug.terrain().drape.used };
  });
  expect(used).toBe(true);
  return color;
}

/** A dataset with one opaque square over the center of the map */
function squareDataset(id: string, color: string): DatasetOptions {
  const [lng, lat] = CAMERA.center;
  const half = 0.004;
  return {
    id,
    rows: [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [lng - half, lat - half],
              [lng + half, lat - half],
              [lng + half, lat + half],
              [lng - half, lat + half],
              [lng - half, lat - half],
            ],
          ],
        },
        properties: {},
        style: { fillColor: color, fillOpacity: 1, strokeWidth: 0 },
      },
    ],
  };
}

describe('a dataset added again with the same id', () => {
  it('is seen with its new contents', async () => {
    await page.evaluate(
      (options) => {
        (window as unknown as OrderWindow).draw.datasets.add(options);
      },
      squareDataset('again', RED),
    );
    expect(await centerColor()).toEqual([255, 0, 0]);

    await page.evaluate(
      (options) => {
        const { draw } = window as unknown as OrderWindow;
        draw.datasets.remove(options.id);
        draw.datasets.add(options);
      },
      squareDataset('again', BLUE),
    );
    expect(await centerColor()).toEqual([0, 0, 255]);

    await page.evaluate(() => {
      (window as unknown as OrderWindow).draw.datasets.remove('again');
    });
  });
});
