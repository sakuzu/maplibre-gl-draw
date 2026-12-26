// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: an outline on the ground has two smooth edges at a high zoom
 *
 * The width of an outline is measured on the screen, so it needs the slope of the ground. On a
 * ground with fine relief (`rough` of `dem-fixture.ts`) the slope of one triangle of the terrain
 * mesh says little about the ground around it, and an outline that takes it is torn into bites
 * and leaves specks beside it (issue 5). The outline is read here across its front edge, column
 * by column.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../test-utils.js';
import type { TestTerrainOptions } from './dem-fixture.js';
import {
  type Bundle,
  bundlePage,
  type Camera,
  launchBrowser,
  openMapPage,
  settle,
} from './harness.js';

const CENTER: [number, number] = [138.75, 35.33];

/** A tilted camera, closer than the elevation tiles are fine */
const CAMERA: Camera = { center: CENTER, zoom: 17.5, pitch: 60, bearing: 20 };

/** The width of the outline in CSS pixels */
const WIDTH = 6;

interface TestWindow {
  map: import('maplibre-gl').Map;
  draw: import('../index.js').Draw;
  e2e: {
    terrain: {
      addTestTerrain(
        map: import('maplibre-gl').Map,
        exaggeration: number,
        options?: TestTerrainOptions,
      ): Promise<void>;
    };
  };
}

let browser: Browser;
let bundle: Bundle;
let page: Page;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
  page = await openMapPage(browser, bundle, CAMERA);
  await page.evaluate(
    async ({ center: [lng, lat], width }) => {
      const { map, draw, e2e } = window as unknown as TestWindow;
      map.addLayer(
        { id: 'ground', type: 'background', paint: { 'background-color': '#ffffff' } },
        map.getLayersOrder()[0],
      );
      await e2e.terrain.addTestTerrain(map, 1, { rough: true });
      const at = (east: number, north: number): [number, number] => [lng + east, lat + north];
      draw.features.create({
        type: 'Polygon',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              at(-0.0009, -0.0006),
              at(0.0008, -0.0004),
              at(0.0009, 0.0007),
              at(-0.0004, 0.0009),
              at(-0.0009, -0.0006),
            ],
          ],
        },
        style: { fillOpacity: 0, strokeColor: '#FF0000', strokeWidth: width, lineStyle: 'solid' },
      });
    },
    { center: CENTER, width: WIDTH },
  );
  await settle(page);
}, browserTimeout(90_000));

afterAll(async () => {
  await browser?.close();
});

/** The runs of the color of the outline in each column of pixels along its front edge */
function columnsOfFrontEdge(): Promise<{ used: boolean; ratio: number; runs: number[][] }> {
  return page.evaluate(
    async ({ from, to }) => {
      const { map, draw } = window as unknown as TestWindow;
      const pixels = await new Promise<{ data: Uint8Array; width: number; height: number }>(
        (resolve) => {
          map.once('render', () => {
            const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
            const width = gl.drawingBufferWidth;
            const height = gl.drawingBufferHeight;
            const data = new Uint8Array(width * height * 4);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
            resolve({ data, width, height });
          });
          map.triggerRepaint();
        },
      );
      const { data, width, height } = pixels;
      const ratio = width / map.getCanvas().clientWidth;
      const [a, b] = [from, to].map((point) => map.project(point as [number, number]));
      const runs: number[][] = [];
      // (away from the corners, where the next edge comes near)
      for (let x = Math.round((a.x + 60) * ratio); x < (b.x - 60) * ratio; x++) {
        const t = (x / ratio - a.x) / (b.x - a.x);
        const middle = (a.y + (b.y - a.y) * t) * ratio;
        const column: number[] = [];
        let run = 0;
        for (let y = Math.round(middle - 40 * ratio); y <= middle + 40 * ratio; y++) {
          const i = ((height - 1 - y) * width + x) * 4;
          // The ground is white, so the outline is where the green is gone
          if (y >= 0 && y < height && data[i + 1] < 128) run++;
          else if (run > 0) {
            column.push(run);
            run = 0;
          }
        }
        if (run > 0) column.push(run);
        runs.push(column);
      }
      return { used: draw.debug.terrain().drape.used, ratio, runs };
    },
    {
      from: [CENTER[0] - 0.0009, CENTER[1] - 0.0006],
      to: [CENTER[0] + 0.0008, CENTER[1] - 0.0004],
    },
  );
}

describe('the outline of a polygon on a ground with fine relief', () => {
  it('is one band as wide as its style says, with no bites and no specks', async () => {
    const { used, ratio, runs } = await columnsOfFrontEdge();
    expect(used).toBe(true);
    expect(runs.length).toBeGreaterThan(200);
    const torn = runs.filter((column) => column.length !== 1);
    expect(torn, `${torn.length} of ${runs.length} columns`).toEqual([]);
    const widths = runs.map(([run]) => run / ratio);
    const mean = widths.reduce((sum, width) => sum + width, 0) / widths.length;
    const spread = Math.sqrt(
      widths.reduce((sum, width) => sum + (width - mean) ** 2, 0) / widths.length,
    );
    const report = `mean ${mean}, spread ${spread}, ${Math.min(...widths)}-${Math.max(...widths)}`;
    expect(Math.abs(mean - WIDTH), report).toBeLessThan(1);
    expect(spread, report).toBeLessThan(1);
  });
});
