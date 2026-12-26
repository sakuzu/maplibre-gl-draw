// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: what is seen in front over the terrain
 *
 * The scenes lie on a flat terrain (0 m), on frames the drape paints, and the color of a pixel
 * tells which shape is in front there.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

// A test shows several stacks, each drawn until its index is settled
vi.setConfig({ testTimeout: browserTimeout(120_000) });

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
 * Draws until the drape is settled and nothing is left to do, and reads the colors of the last
 * frame at places on the ground (the frame must be one the drape painted)
 */
async function colorsAt(places: ReadonlyArray<readonly [number, number]>): Promise<Rgb[]> {
  const { colors, used } = await page.evaluate(async (at) => {
    const { map, draw } = window as unknown as OrderWindow;
    const read = { colors: [] as Array<[number, number, number]> };
    const frame = (): Promise<void> =>
      new Promise((resolve) => {
        map.once('render', () => {
          const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const pixel = new Uint8Array(4);
          read.colors = at.map((place) => {
            const { x, y } = map.project(place as [number, number]);
            const row = gl.drawingBufferHeight - 1 - Math.round(y);
            gl.readPixels(Math.round(x), row, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
            return [pixel[0], pixel[1], pixel[2]];
          });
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
    return { colors: read.colors, used: draw.debug.terrain().drape.used };
  }, places);
  expect(used).toBe(true);
  return colors;
}

/** The color at the center of the map */
async function centerColor(): Promise<Rgb> {
  return (await colorsAt([CAMERA.center]))[0];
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

/** The kinds of the rows. The last three are of layers alone */
type Kind = 'point' | 'line' | 'area' | 'circle' | 'stamp' | 'image';
type Row = readonly [Kind, string];
/** An entry of the stack: a layer, a dataset placed somewhere, or one that is not ours */
interface Entry {
  readonly as: 'layer' | 'outside' | 'belowLayers' | 'layerOrder' | 'aboveLayers';
  readonly rows: readonly Row[];
}

const layer = (...rows: Row[]): Entry => ({ as: 'layer', rows });
const dataset = (as: Exclude<Entry['as'], 'layer' | 'outside'>, ...rows: Row[]): Entry => ({
  as,
  rows,
});
const OUTSIDE: Entry = { as: 'outside', rows: [] };
const COLORS: readonly string[] = ['#ff0000', '#0000ff', '#00ff00', '#ff00ff', '#00ffff'];
const rgbOf = (color: string): Rgb =>
  [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16)) as Rgb;

/** Shows a stack whose rows all cover the center of the map (or another place), and nothing else */
async function show(stack: readonly Entry[], center = CAMERA.center): Promise<void> {
  await page.evaluate(
    async ({ stack, center: [lng, lat], zoom }) => {
      const w = window as unknown as OrderWindow & { ordered?: boolean };
      const { map } = w;
      if (!w.ordered) {
        // An instance that knows the entries that are not ours, and a type of an extension
        w.ordered = true;
        w.draw.destroy();
        w.draw = (
          w.e2e as unknown as { createDraw: typeof import('../index.js').createDraw }
        ).createDraw(map, { isExternalEntry: (id) => id.startsWith('outside') });
        const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
        // A square filled at once in the middle of the feature, as an extension may draw
        const stamp = (at: [number, number], color: string): void => {
          const { x, y } = map.project(at);
          const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16) / 255);
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(Math.round(x) - 10, gl.drawingBufferHeight - Math.round(y) - 10, 20, 20);
          gl.clearColor(r, g, b, 1);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.disable(gl.SCISSOR_TEST);
        };
        w.draw.extensions.featureTypes.add({
          type: 'Stamp',
          geometry: 'Point',
          renderer: {
            onAdd() {},
            draw: (feature: { geometry: unknown; properties: Record<string, unknown> }) =>
              stamp(
                (feature.geometry as { coordinates: [number, number] }).coordinates,
                String(feature.properties.color),
              ),
            onRemove() {},
          },
        } as never);
      }
      const { draw } = w;
      for (const { id } of draw.datasets.list()) draw.datasets.remove(id);
      const degrees = 360 / (512 * 2 ** zoom);
      const half = 60 * degrees;
      const square = (h: number): number[][] => [
        [lng - h, lat - h],
        [lng + h, lat - h],
        [lng + h, lat + h],
        [lng - h, lat + h],
        [lng - h, lat - h],
      ];
      const picture = (color: string): string => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        const context = canvas.getContext('2d') as CanvasRenderingContext2D;
        context.fillStyle = color;
        context.fillRect(0, 0, 8, 8);
        return canvas.toDataURL();
      };
      const files: Record<string, object> = {};
      const featureOf = ([kind, color]: readonly [string, string]) => {
        const at = { type: 'Point', coordinates: [lng, lat] };
        if (kind === 'line') {
          return {
            type: 'LineString',
            geometry: {
              type: 'LineString',
              coordinates: [
                [lng - half, lat],
                [lng + half, lat],
              ],
            },
            properties: {},
            style: { strokeColor: color, strokeWidth: 24, strokeOpacity: 1 },
          };
        }
        if (kind === 'area') {
          return {
            type: 'Polygon',
            geometry: { type: 'Polygon', coordinates: [square(half)] },
            properties: {},
            style: { fillColor: color, fillOpacity: 1, strokeWidth: 0 },
          };
        }
        if (kind === 'circle') {
          return {
            type: 'Circle',
            geometry: at,
            properties: { 'maplibre-gl-draw:radiusMeters': half * 100_000 },
            style: { fillColor: color, fillOpacity: 1, strokeWidth: 0 },
          };
        }
        if (kind === 'stamp') return { type: 'Stamp', geometry: at, properties: { color } };
        if (kind === 'image') {
          files[color] = { id: color, mimeType: 'image/png', dataURL: picture(color) };
          return {
            type: 'Image',
            geometry: at,
            properties: {
              'maplibre-gl-draw:createdZoom': zoom,
              'maplibre-gl-draw:imageFileId': color,
              'maplibre-gl-draw:imageWidth': 100,
              'maplibre-gl-draw:imageHeight': 100,
            },
            style: { imageOpacity: 1 },
          };
        }
        return {
          type: 'Point',
          geometry: at,
          properties: {},
          style: { pointColor: color, pointRadius: 16, pointStrokeWidth: 0, pointOpacity: 1 },
        };
      };
      const layers: object[] = [];
      const features: object[] = [];
      const order: string[] = [];
      const datasets: DatasetOptions[] = [];
      stack.forEach(({ as, rows }, e) => {
        const id = `${as}${e}`;
        if (as === 'layer' || as === 'layerOrder' || as === 'outside') order.push(id);
        const made = rows.map((row, i) => ({ id: `${id}-${i}`, ...featureOf(row) }));
        if (as === 'layer') {
          const items = made.map((feature) => feature.id);
          layers.push({ id, name: id, visible: true, locked: false, opacity: 1, items });
          for (const feature of made) {
            features.push({ ...feature, layerId: id, visible: true, locked: false });
          }
        } else if (as !== 'outside') {
          datasets.push({
            id,
            order: as,
            rows: made.map((feature) => ({ ...feature, type: 'Feature' })) as never,
          });
        }
      });
      await draw.document.load({
        version: '3.0.0',
        metadata: { title: 'order' },
        layerOrder: layers.map((each) => (each as { id: string }).id),
        layers,
        features,
        files,
      } as never);
      for (const options of datasets) draw.datasets.add(options);
      // (the layer of a new document stays, empty)
      const others = draw.layers.list().filter(({ id }) => !order.includes(id));
      draw.layers.reorder([...others.map(({ id }) => id), ...order]);
    },
    { stack, center, zoom: CAMERA.zoom },
  );
}

/** Puts the layers in an order, from the back */
async function reorder(ids: readonly string[]): Promise<void> {
  await page.evaluate((order) => {
    const { layers } = (window as unknown as OrderWindow).draw;
    const others = layers.list().filter(({ id }) => !order.includes(id));
    layers.reorder([...others.map(({ id }) => id), ...order]);
  }, ids);
}

/** Every order of three things */
function ordersOf<T>([a, b, c]: readonly [T, T, T]): T[][] {
  return [
    [a, b, c],
    [a, c, b],
    [b, a, c],
    [b, c, a],
    [c, a, b],
    [c, b, a],
  ];
}

const colored = (kinds: readonly Kind[]): Row[] => kinds.map((kind, i) => [kind, COLORS[i]]);

describe('the entries of the stack', () => {
  it.each(ordersOf<Kind>(['point', 'line', 'area']))(
    'are seen in their order: %s, %s, %s',
    async (...kinds) => {
      const rows = colored(kinds);
      const top = rgbOf(COLORS[2]);
      await show(rows.map((row) => layer(row)));
      expect(await centerColor()).toEqual(top);
      await show(rows.map((row) => dataset('layerOrder', row)));
      expect(await centerColor()).toEqual(top);
      await show([
        dataset('belowLayers', rows[0]),
        layer(rows[1]),
        dataset('aboveLayers', rows[2]),
      ]);
      expect(await centerColor()).toEqual(top);
      // In three slots
      await show([layer(rows[0]), OUTSIDE, layer(rows[1]), OUTSIDE, layer(rows[2])]);
      expect(await centerColor()).toEqual(top);
    },
  );

  it.each(['circle', 'stamp', 'image'] as const)('are seen in their order: a %s', async (kind) => {
    const [mine, under, over] = [COLORS[0], COLORS[1], COLORS[2]];
    await show([layer(['area', under]), layer([kind, mine]), layer(['area', over])]);
    expect(await centerColor()).toEqual(rgbOf(over));
    await show([layer(['point', under]), layer(['area', over]), layer([kind, mine])]);
    expect(await centerColor()).toEqual(rgbOf(mine));
    await show([layer(['area', over]), layer(['point', under]), layer([kind, mine])]);
    expect(await centerColor()).toEqual(rgbOf(mine));
  });

  it('are seen in their order while layers are added, removed and reordered', async () => {
    const [area, points, over] = COLORS;
    await show([layer(['area', area]), layer(['point', points]), layer(['area', over])]);
    expect(await centerColor()).toEqual(rgbOf(over));
    await reorder(['layer2', 'layer0', 'layer1']);
    expect(await centerColor()).toEqual(rgbOf(points));
    await reorder(['layer1', 'layer2', 'layer0']);
    expect(await centerColor()).toEqual(rgbOf(area));
    await page.evaluate(() => (window as unknown as OrderWindow).draw.layers.delete('layer0'));
    expect(await centerColor()).toEqual(rgbOf(over));
  });
});

describe('a view across the antimeridian', () => {
  it('shows the entries in their order on both sides of it', async () => {
    const move = (center: readonly [number, number]) =>
      page.evaluate((to) => {
        (window as unknown as OrderWindow).map.jumpTo({ center: to as [number, number] });
      }, center);
    await move([180, 0]);
    try {
      const [points, over] = COLORS;
      const degrees = 360 / (512 * 2 ** CAMERA.zoom);
      for (const lng of [180 - 100 * degrees, -180 + 100 * degrees]) {
        await show([layer(['point', points]), layer(['area', over])], [lng, 0]);
        const seen: [number, number] = [lng < 0 ? lng + 360 : lng, 0];
        expect(await colorsAt([seen])).toEqual([rgbOf(over)]);
        await show([layer(['area', over]), layer(['point', points])], [lng, 0]);
        expect(await colorsAt([seen])).toEqual([rgbOf(points)]);
      }
    } finally {
      await move(CAMERA.center);
    }
  });
});
