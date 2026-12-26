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
 *
 * A width taken from the slope of the ground around the pixel goes wrong elsewhere: on flat
 * terraces with banks between them (`stepped`) the slope around a place is not that of the
 * ground there. The outline must not spread over the ground beside a bank for it: the pixels it
 * paints away from its middle line are counted.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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

/** The corners of the polygon, from the center in degrees */
const CORNERS: readonly [number, number][] = [
  [-0.0009, -0.0006],
  [0.0008, -0.0004],
  [0.0009, 0.0007],
  [-0.0004, 0.0009],
  [-0.0009, -0.0006],
];

const RING = CORNERS.map(([east, north]): [number, number] => [
  CENTER[0] + east,
  CENTER[1] + north,
]);

let browser: Browser;
let bundle: Bundle;
let page: Page;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(90_000));

afterEach(async () => {
  await page.close();
});

afterAll(async () => {
  await browser?.close();
});

/** Opens a page with the polygon on a terrain */
async function open(terrain: TestTerrainOptions, camera: Camera = CAMERA): Promise<void> {
  page = await openMapPage(browser, bundle, camera);
  await page.evaluate(
    async ({ ring, width, options }) => {
      const { map, draw, e2e } = window as unknown as TestWindow;
      map.addLayer(
        { id: 'ground', type: 'background', paint: { 'background-color': '#ffffff' } },
        map.getLayersOrder()[0],
      );
      await e2e.terrain.addTestTerrain(map, 1, options);
      draw.features.create({
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [ring] },
        style: { fillOpacity: 0, strokeColor: '#FF0000', strokeWidth: width, lineStyle: 'solid' },
      });
    },
    { ring: RING, width: WIDTH, options: terrain },
  );
  await settle(page);
}

/**
 * The pixels of the outline farther from its middle line than its width, and all of its pixels
 *
 * The middle line is where the map projects it on the terrain, at a hundred places of an edge.
 */
function strayPixels(): Promise<{ used: boolean; stray: number; all: number }> {
  return page.evaluate(
    async ({ ring, reach }) => {
      const { map, draw } = window as unknown as TestWindow;
      const middle = ring.slice(1).flatMap(([lng, lat], i) =>
        Array.from({ length: 100 }, (_, step) => {
          const [fromLng, fromLat] = ring[i];
          const t = step / 100;
          return map.project([fromLng + (lng - fromLng) * t, fromLat + (lat - fromLat) * t]);
        }),
      );
      const counts = await new Promise<{ stray: number; all: number }>((resolve) => {
        map.once('render', () => {
          const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const width = gl.drawingBufferWidth;
          const height = gl.drawingBufferHeight;
          const ratio = width / map.getCanvas().clientWidth;
          const data = new Uint8Array(width * height * 4);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
          let stray = 0;
          let all = 0;
          for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
              if (data[(row * width + col) * 4 + 1] >= 128) continue;
              all++;
              const x = col / ratio;
              const y = (height - 1 - row) / ratio;
              if (!middle.some((at) => Math.hypot(at.x - x, at.y - y) <= reach)) stray++;
            }
          }
          resolve({ stray, all });
        });
        map.triggerRepaint();
      });
      return { used: draw.debug.terrain().drape.used, ...counts };
    },
    { ring: RING, reach: WIDTH },
  );
}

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
      from: RING[0],
      to: RING[1],
    },
  );
}

describe('the outline of a polygon on a ground with fine relief', () => {
  // (the lower the camera, the more of the ground, and of the outline on it, hides behind its bumps)
  it.each([
    { pitch: 60, tornMost: 0, spreadMost: 0.8 },
    { pitch: 70, tornMost: 30, spreadMost: 1.4 },
    { pitch: 75, tornMost: 60, spreadMost: 2.4 },
  ])('is one band as wide as its style says, at a pitch of $pitch', async (scene) => {
    const { pitch, tornMost, spreadMost } = scene;
    await open({ rough: true }, { ...CAMERA, pitch });
    const { used, ratio, runs } = await columnsOfFrontEdge();
    expect(used).toBe(true);
    expect(runs.length).toBeGreaterThan(200);
    const torn = runs.filter((column) => column.length !== 1);
    const widths = runs.map((column) => column.reduce((sum, run) => sum + run, 0) / ratio);
    const mean = widths.reduce((sum, width) => sum + width, 0) / widths.length;
    const spread = Math.sqrt(
      widths.reduce((sum, width) => sum + (width - mean) ** 2, 0) / widths.length,
    );
    const report = `${torn.length} of ${runs.length} columns torn, mean ${mean}, spread ${spread}`;
    expect(torn.length, report).toBeLessThanOrEqual(tornMost);
    expect(Math.abs(mean - WIDTH), report).toBeLessThan(1);
    expect(spread, report).toBeLessThan(spreadMost);
  });
});

describe('the outline of a polygon on terraces with banks between them', () => {
  it.each([0, 60, 180, 200])(
    'does not spread beside a bank, seen from %d degrees',
    async (bearing) => {
      await open({ stepped: true }, { ...CAMERA, zoom: 17, bearing });
      const { used, stray, all } = await strayPixels();
      expect(used).toBe(true);
      expect(all).toBeGreaterThan(1000);
      expect(stray, `${stray} of ${all} pixels`).toBeLessThanOrEqual(15);
    },
  );
});

describe('a line hidden behind a bank', () => {
  /** The side of the world in pixels of the deepest elevation tiles, which place the banks */
  const WORLD = 256 * 2 ** 16;

  /** The place of a pixel of the deepest elevation tiles */
  const toLngLat = (x: number, y: number): [number, number] => [
    (x / WORLD) * 360 - 180,
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) * 180) / Math.PI,
  ];

  /**
   * The line in the lower terrace, just north of a bank that rises towards the camera
   *
   * The bank is where `x + 2 * y` is an odd multiple of 80.
   */
  const lineBehindBank = (): { center: [number, number]; line: [number, number][] } => {
    const x = Math.floor(((CENTER[0] + 180) / 360) * WORLD);
    const north = Math.asinh(Math.tan((CENTER[1] * Math.PI) / 180)) / Math.PI;
    const bank = Math.floor((x + (1 - north) * WORLD) / 160) * 160 + 80;
    const at = (along: number, behind: number) =>
      toLngLat(x + along, (bank - behind - x - along) / 2);
    return { center: at(0, 0), line: [at(-80, 6), at(80, 6)] };
  };

  // (of a wide line, one row of pixels along the edge of the bank is let pass)
  it.each([
    { width: 1, showsMost: 10 },
    { width: 3, showsMost: 150 },
  ])('does not show through the bank with a width of $width', async ({ width, showsMost }) => {
    const { center, line } = lineBehindBank();
    page = await openMapPage(browser, bundle, { center, zoom: 17, pitch: 60, bearing: 0 });
    const painted = await page.evaluate(
      async ({ line, width }) => {
        const { map, draw, e2e } = window as unknown as TestWindow;
        map.addLayer(
          { id: 'ground', type: 'background', paint: { 'background-color': '#ffffff' } },
          map.getLayersOrder()[0],
        );
        await e2e.terrain.addTestTerrain(map, 1, { stepped: true });
        draw.features.create({
          type: 'LineString',
          geometry: { type: 'LineString', coordinates: line },
          style: { strokeColor: '#FF0000', strokeWidth: width, lineStyle: 'solid' },
        });
        const count = () =>
          new Promise<number>((resolve) => {
            map.once('render', () => {
              const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
              const [w, h] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
              const data = new Uint8Array(w * h * 4);
              gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
              let pixels = 0;
              for (let i = 1; i < data.length; i += 4) if (data[i] < 128) pixels++;
              resolve(pixels);
            });
            map.triggerRepaint();
          });
        await map.once('idle');
        const hidden = await count();
        // (from the other side the line stands in front of the bank)
        map.jumpTo({ bearing: 180 });
        await map.once('idle');
        return { used: draw.debug.terrain().drape.used, hidden, inView: await count() };
      },
      { line, width },
    );
    expect(painted.used).toBe(true);
    expect(painted.inView).toBeGreaterThan(200);
    expect(painted.hidden, `${painted.hidden} pixels`).toBeLessThanOrEqual(showsMost);
  });
});
