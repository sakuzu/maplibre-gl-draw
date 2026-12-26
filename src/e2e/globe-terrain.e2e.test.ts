// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: on a globe with terrain, what is drawn stands on the ground, and is hit there
 *
 * maplibre's globe takes the elevation in other units than its flat map
 * (`projectTileWithElevation`), and mixes the two between zoom 11 and 12. The marker of a point is
 * found by its pixels and held to the anchor projection, which the hits are tested with, and on the
 * globe alone to `map.project` as well.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PluginContext } from '../index.js';
import { browserTimeout } from '../test-utils.js';
import {
  type Bundle,
  bundlePage,
  type E2EWindow,
  launchBrowser,
  openMapPage,
  settle,
} from './harness.js';

/** Points on the slopes that face the camera, 1,000 to 4,000 m high (`dem-fixture.ts`) */
const POINTS: [number, number][] = [
  [138.73, 35.345],
  [138.71, 35.34],
  [138.75, 35.342],
];

interface TerrainWindow extends E2EWindow {
  e2e: {
    terrain: {
      addTestTerrain(map: import('maplibre-gl').Map, exaggeration: number): Promise<void>;
    };
  };
  probe: PluginContext;
}

/** Where a point is on the canvas (CSS pixels): drawn, and by each of the projections */
interface Places {
  drawn: [number, number];
  anchor: [number, number];
  maplibre: [number, number];
  elevation: number;
}

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

async function openGlobe(zoom: number, pitch: number): Promise<Page> {
  const page = await openMapPage(browser, bundle, { center: [138.73, 35.345], zoom, pitch });
  await page.evaluate(async () => {
    const w = window as unknown as TerrainWindow;
    w.draw.extensions.plugins.add({
      name: 'probe',
      onAdd(context) {
        w.probe = context;
      },
    });
    w.map.setProjection({ type: 'globe' });
    await w.e2e.terrain.addTestTerrain(w.map, 1);
  });
  await settle(page);
  return page;
}

/** Draws a point alone, and finds the middle of its marker by the pixels that change with it */
async function placesOf(page: Page, lngLat: [number, number]): Promise<Places> {
  return page.evaluate(async (coordinates) => {
    const { map, draw, probe } = window as unknown as TerrainWindow;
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
    const point = draw.features.create({
      type: 'Point',
      geometry: { type: 'Point', coordinates },
    });
    await read();
    const after = await read();
    let [count, sumX, sumY] = [0, 0, 0];
    for (let i = 0; i < after.length; i += 4) {
      const change =
        Math.abs(after[i] - before[i]) +
        Math.abs(after[i + 1] - before[i + 1]) +
        Math.abs(after[i + 2] - before[i + 2]) +
        Math.abs(after[i + 3] - before[i + 3]);
      if (change < 30) continue;
      count++;
      sumX += ((i / 4) % canvas.width) + 0.5;
      sumY += canvas.height - Math.floor(i / 4 / canvas.width) - 0.5;
    }
    const ratio = canvas.width / canvas.clientWidth;
    const { x, y } = map.project(coordinates);
    const anchor = probe.terrain.project(coordinates);
    const elevation = probe.terrain.getElevationMeters(coordinates);
    if (point) draw.features.delete(point.id);
    return {
      drawn: [sumX / count / ratio, sumY / count / ratio],
      anchor: [anchor?.[0] ?? Number.NaN, anchor?.[1] ?? Number.NaN],
      maplibre: [x, y],
      elevation,
    };
  }, lngLat);
}

const distance = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * How far (pixels) what is drawn may be from the ground. The globe is projected in the shader with
 * the functions of the GPU, which a software renderer computes coarsely: a circle of maplibre is off
 * as well without the terrain. The heights here move a point by tens of pixels.
 */
const TOLERANCE = 4;

describe('a point on a globe with terrain', () => {
  // The globe alone, then the mix with the flat map, from the side, where a height shows
  for (const zoom of [10, 11.5]) {
    it(`is drawn and hit on the ground at zoom ${zoom}`, {
      timeout: browserTimeout(90_000),
    }, async () => {
      const page = await openGlobe(zoom, 60);
      for (const lngLat of POINTS) {
        const { drawn, anchor, maplibre, elevation } = await placesOf(page, lngLat);
        expect(elevation).toBeGreaterThan(1_000);
        expect(distance(drawn, anchor), `drawn at ${drawn}, hit at ${anchor}`).toBeLessThan(
          TOLERANCE,
        );
        // During the mix map.project is not what is drawn
        if (zoom < 11) expect(distance(anchor, maplibre)).toBeLessThan(0.05);
      }
      await page.close();
    });
  }
});
