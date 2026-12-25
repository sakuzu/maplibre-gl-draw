// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: the box of a selection is as thick on a slope of the terrain as on level ground
 *
 * Two areas are selected beside the steep peak of the test terrain, one at the south-west and one
 * at the north-east of their box, so that long parts of its sides stand apart from the frames of the
 * areas. The thickness of the line is read from the canvas across the sides, on the normal of their
 * direction on the screen: at rest, where the box is stroked from points the CPU gives, and while a
 * sketch moves the areas, where it is stroked from the extents on the GPU. Both find the direction
 * of the line from the points before and after each one, which stand on ground of other elevations.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../test-utils.js';
import { type Bundle, bundlePage, launchBrowser, openMapPage, settle } from './harness.js';

/** A position in `[lng, lat]` */
type LngLat = [number, number];

interface TestWindow {
  map: import('maplibre-gl').Map;
  draw: import('../index.js').Draw;
  e2e: {
    terrain: {
      TEST_PEAK: LngLat;
      addTestTerrain(map: import('maplibre-gl').Map, exaggeration: number): Promise<void>;
    };
  };
}

/** The width of the line of the box, in CSS pixels (the page has one device pixel for each) */
const WIDTH = 10;

/** The points of a side the thickness is read at */
const POINTS = 24;

/** The box of the two areas, from the peak in degrees: west, south, east, north */
const BOX = [-0.03, -0.009, 0.03, 0.03] as const;

/** The side of an area, in degrees */
const AREA = 0.006;

/** How far the sketch moves the areas, in degrees */
const MOVED: LngLat = [0.002, -0.001];

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(90_000));

afterAll(async () => {
  await browser?.close();
});

/** What is read along the sides of the box */
interface Thicknesses {
  /** The thickness of the line at each point, in pixels */
  widths: number[];
  /** The largest rise of the ground between the two ends of a point's stretch, in meters */
  steepest: number;
  /** Whether both areas are selected */
  both: boolean;
}

/** Draws until nothing is left to do, then reads the thickness along the west and the south sides */
async function thicknesses(page: Page, by: LngLat): Promise<Thicknesses> {
  return page.evaluate(
    async ({ bounds, area, by, points }) => {
      const { map, draw, e2e } = window as unknown as TestWindow;
      let data = new Uint8Array();
      let width = 0;
      let height = 0;
      const frame = (): Promise<void> =>
        new Promise((resolve) => {
          map.once('render', () => {
            const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
            width = gl.drawingBufferWidth;
            height = gl.drawingBufferHeight;
            data = new Uint8Array(width * height * 4);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
            resolve();
          });
          map.triggerRepaint();
        });
      const pending = () => draw.hasPendingWork() || !map.loaded() || !map.areTilesLoaded();
      for (let i = 0; i < 12; i++) await frame();
      for (let i = 0; i < 100 && pending(); i++) await frame();
      await frame();

      const [lng, lat] = e2e.terrain.TEST_PEAK;
      const [west, south, east, north] = bounds;
      const at = (x: number, y: number): LngLat => [lng + x + by[0], lat + y + by[1]];
      /** How much of a pixel the line covers (blue on white) */
      const covered = (x: number, y: number): number => {
        const col = Math.floor(x);
        const row = height - 1 - Math.floor(y);
        if (col < 0 || row < 0 || col >= width || row >= height) return 0;
        return 1 - data[(row * width + col) * 4] / 255;
      };
      const widths: number[] = [];
      let steepest = 0;
      // The parts of the west and the south sides past the area at the south-west
      for (const side of ['west', 'south'] as const) {
        const [from, to] = side === 'west' ? [south, north] : [west, east];
        const start = from + area * 2.5;
        const step = (to - area * 0.5 - start) / (points - 1);
        const place = (along: number) =>
          map.project(side === 'west' ? at(west, along) : at(along, south));
        for (let i = 0; i < points; i++) {
          const center = place(start + step * i);
          const a = place(start + step * (i - 0.1));
          const b = place(start + step * (i + 0.1));
          const length = Math.hypot(b.x - a.x, b.y - a.y);
          const normal = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
          let total = 0;
          for (let t = -12; t < 12; t += 0.25) {
            total += covered(center.x + normal.x * t, center.y + normal.y * t) * 0.25;
          }
          widths.push(total);
          const rise = (along: number) =>
            map.queryTerrainElevation(side === 'west' ? at(west, along) : at(along, south)) ?? 0;
          steepest = Math.max(
            steepest,
            Math.abs(rise(start + step * (i + 0.1)) - rise(start + step * (i - 0.1))),
          );
        }
      }
      return { widths, steepest, both: draw.selection.listFeatures().length === 2 };
    },
    { bounds: [...BOX], area: AREA, by, points: POINTS },
  );
}

/**
 * Expects the line to keep its width at every point
 *
 * A bend of the line on a ridge is read as up to 1.5 px thicker, as the line is crossed at a slant
 * there. Nothing makes it thinner: with the point before and the point after put on the elevation of
 * the point between them, the thinnest place is read as 6.4 px at rest and 7.8 px while moving.
 */
function expectThickness({ widths, steepest, both }: Thicknesses): void {
  expect(both).toBe(true);
  expect(steepest, 'the sides must climb').toBeGreaterThan(20);
  expect(Math.min(...widths)).toBeGreaterThan(WIDTH - 0.6);
  expect(Math.max(...widths)).toBeLessThan(WIDTH + 2);
}

describe('the box of a selection on a slope of the terrain', () => {
  let page: Page;

  beforeAll(async () => {
    page = await openMapPage(
      browser,
      bundle,
      { center: [139.7, 35.68], zoom: 12, pitch: 50, bearing: 0 },
      { deviceScaleFactor: 1 },
    );
    await page.evaluate(
      async ({ bounds, area, width }) => {
        const { map, draw, e2e } = window as unknown as TestWindow;
        map.addLayer(
          { id: 'ground', type: 'background', paint: { 'background-color': '#ffffff' } },
          map.getLayersOrder()[0],
        );
        map.setCenter(e2e.terrain.TEST_PEAK);
        await e2e.terrain.addTestTerrain(map, 1);
        const [lng, lat] = e2e.terrain.TEST_PEAK;
        const [west, south, east, north] = bounds;
        const areaAt = (x: number, y: number) =>
          draw.features.create({
            type: 'Polygon',
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [lng + x, lat + y],
                  [lng + x + area, lat + y],
                  [lng + x + area, lat + y + area],
                  [lng + x, lat + y + area],
                  [lng + x, lat + y],
                ],
              ],
            },
            style: { fillOpacity: 0, strokeOpacity: 0 },
          });
        const ids = [areaAt(west, south), areaAt(east - area, north - area)].map(
          (f) => f?.id ?? '',
        );
        const hidden = { fillOpacity: 0, strokeOpacity: 0 };
        draw.options.update({
          selectionStyle: {
            boundingBox: {
              stroke: { width, color: '#0000ff', opacity: 1, lineStyle: 'solid' },
              margin: 0,
            },
            resizeHandle: { point: hidden },
            rotateHandle: { point: hidden, connector: { opacity: 0 } },
          } as never,
        });
        draw.setMode('select');
        draw.selection.set('feature', ids);
      },
      { bounds: [...BOX], area: AREA, width: WIDTH },
    );
    await settle(page);
  }, browserTimeout(90_000));

  afterAll(async () => {
    await page?.close();
  });

  it('is as thick as on level ground at rest', { timeout: browserTimeout(60_000) }, async () => {
    expectThickness(await thicknesses(page, [0, 0]));
  });

  it('is as thick while a sketch moves the features', {
    timeout: browserTimeout(60_000),
  }, async () => {
    await page.evaluate((by) => {
      const { draw, e2e } = window as unknown as TestWindow;
      const [lng, lat] = e2e.terrain.TEST_PEAK;
      draw.sketches.add({
        id: 'moved',
        edit: {
          kind: 'transform',
          target: draw.selection.listFeatures().map((f) => f.id),
          operation: { kind: 'translate', from: [lng, lat], to: [lng + by[0], lat + by[1]] },
        },
      });
    }, MOVED);
    expectThickness(await thicknesses(page, MOVED));
  });
});
