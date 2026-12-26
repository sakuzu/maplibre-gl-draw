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
 * frame at places on the ground (the frame must be one the drape painted, or without the terrain)
 */
async function colorsAt(
  places: ReadonlyArray<readonly [number, number]>,
  terrain = true,
): Promise<Rgb[]> {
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
  expect(used).toBe(terrain);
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

/** The kinds of the rows. The last four are of layers alone (`flagged`: a point with a companion) */
type Kind = 'point' | 'line' | 'area' | 'circle' | 'stamp' | 'image' | 'flagged';
/** A row: its kind, its color and its opacity (1 when omitted; of a point, a line or an area) */
type Row = readonly [Kind, string, number?];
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
/** The page once a stack is shown */
interface ShownWindow extends OrderWindow {
  /** The feature of a row, over the place the stack is shown at */
  featureOf(row: Row): object;
}

/** The color of the companion of a point */
const FLAG = '#808000';
const OUTSIDE: Entry = { as: 'outside', rows: [] };
const COLORS: readonly string[] = ['#ff0000', '#0000ff', '#00ff00', '#ff00ff', '#00ffff'];
const rgbOf = (color: string): Rgb =>
  [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16)) as Rgb;

/** Shows a stack whose rows all cover the center of the map (or another place), and nothing else */
async function show(stack: readonly Entry[], center = CAMERA.center): Promise<void> {
  await page.evaluate(
    async ({ stack, center: [lng, lat], zoom, flag }) => {
      const w = window as unknown as ShownWindow & { ordered?: boolean };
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
        const stamp = (at: [number, number], color: string, side = 20): void => {
          const { x, y } = map.project(at);
          const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16) / 255);
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(
            Math.round(x) - side / 2,
            gl.drawingBufferHeight - Math.round(y) - side / 2,
            side,
            side,
          );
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
        w.draw.extensions.companionProviders.add({
          name: 'flag',
          has: (feature) => feature.getProperty('flagged') === true,
          draw: ({ geometry }) =>
            stamp((geometry as unknown as { coordinates: [number, number] }).coordinates, flag, 60),
          hitTest: () => null,
        });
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
      const featureOf = ([kind, color, opacity = 1]: Row): object => {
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
            style: { strokeColor: color, strokeWidth: 24, strokeOpacity: opacity },
          };
        }
        if (kind === 'area') {
          return {
            type: 'Polygon',
            geometry: { type: 'Polygon', coordinates: [square(half)] },
            properties: {},
            style: { fillColor: color, fillOpacity: opacity, strokeWidth: 0 },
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
          properties: kind === 'flagged' ? { flagged: true } : {},
          style: { pointColor: color, pointRadius: 16, pointStrokeWidth: 0, pointOpacity: opacity },
        };
      };
      w.featureOf = featureOf;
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
    { stack, center, zoom: CAMERA.zoom, flag: FLAG },
  );
}

/** Creates a feature over the center in a layer, in front of what the layer has */
async function create(layerId: string, id: string, row: Row): Promise<void> {
  await page.evaluate(
    ({ layerId, id, row }) => {
      const { draw, featureOf } = window as unknown as ShownWindow;
      draw.features.createMany([{ ...featureOf(row), id, layerId } as never]);
    },
    { layerId, id, row },
  );
}

/** Puts a feature at a place in its layer */
async function move(id: string, layerId: string, index: number): Promise<void> {
  await page.evaluate(
    ({ id, layerId, index }) => {
      (window as unknown as OrderWindow).draw.features.move(id, { layerId, index });
    },
    { id, layerId, index },
  );
}

/** Clicks the center of the map, and gives what was hit: the ID of the feature, or of the dataset */
async function hitAtCenter(): Promise<string | undefined> {
  const hit = page.evaluate(
    () =>
      new Promise<string | undefined>((resolve) => {
        const { draw } = window as unknown as OrderWindow;
        const off = draw.on('map.clicked', ({ hit }) => {
          off();
          const of = hit as { featureId?: string; datasetId?: string } | null;
          resolve(of?.featureId ?? of?.datasetId);
        });
      }),
  );
  const at = await page.evaluate(() => {
    const { map } = window as unknown as OrderWindow;
    const { left, top } = map.getCanvas().getBoundingClientRect();
    const { x, y } = map.project(map.getCenter());
    return { x: left + x, y: top + y };
  });
  await page.mouse.click(at.x, at.y);
  const id = await hit;
  // Its handles are not drawn over what is shown next
  await page.evaluate(() => (window as unknown as OrderWindow).draw.selection.clear());
  return id;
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

/** The degrees of longitude a pixel is at the center of the map */
const PIXEL = 360 / (512 * 2 ** CAMERA.zoom);
/** A place on the ground beside the center, in pixels to the east and to the north */
const beside = (east: number, north = 0): [number, number] => [
  CAMERA.center[0] + east * PIXEL,
  CAMERA.center[1] + north * PIXEL * Math.cos((CAMERA.center[1] * Math.PI) / 180),
];

describe('the rows of an entry', () => {
  it.each(ordersOf<Kind>(['point', 'line', 'area']))(
    'are seen, and hit, in their order: %s, %s, %s',
    async (...kinds) => {
      const rows = colored(kinds);
      await show([dataset('layerOrder', ...rows)]);
      expect(await centerColor()).toEqual(rgbOf(COLORS[2]));
      await show([layer(...rows)]);
      expect(await centerColor()).toEqual(rgbOf(COLORS[2]));
      expect(await hitAtCenter()).toBe('layer0-2');
    },
  );

  it.each(['circle', 'stamp', 'image'] as const)('are seen in their order: a %s', async (kind) => {
    const [mine, under, over] = COLORS;
    await show([layer(['point', under], [kind, mine], ['area', over])]);
    expect(await centerColor()).toEqual(rgbOf(over));
    await show([layer(['point', under], ['area', over], [kind, mine])]);
    expect(await centerColor()).toEqual(rgbOf(mine));
  });

  it('are seen in their order with the companions of the points', async () => {
    const [point, area] = COLORS;
    const places = [CAMERA.center, beside(23)];
    await show([layer(['area', area], ['flagged', point])]);
    expect(await colorsAt(places)).toEqual([rgbOf(point), rgbOf(FLAG)]);
    await show([layer(['flagged', point], ['area', area])]);
    expect(await colorsAt(places)).toEqual([rgbOf(area), rgbOf(area)]);
    await show([layer(['flagged', point]), layer(['area', area])]);
    expect(await colorsAt(places)).toEqual([rgbOf(area), rgbOf(area)]);
  });

  it.each(['layer', 'layerOrder'] as const)(
    'keep their order up to 8 places of an entry the painting is cut at (%s)',
    async (as) => {
      const [point, area, over] = COLORS;
      const pairs = (count: number): Entry => ({
        as,
        rows: Array.from({ length: count }, () => [
          ['point', point] as const,
          ['area', area] as const,
        ]).flat(),
      });
      await show([pairs(8)]);
      expect(await centerColor()).toEqual(rgbOf(area));
      // Past them the points are in front, in the entry alone
      await show([pairs(9)]);
      expect(await centerColor()).toEqual(rgbOf(point));
      await show([layer(['point', over]), pairs(9), layer(['area', over])]);
      expect(await centerColor()).toEqual(rgbOf(over));
      await show([layer(['area', over]), pairs(9)]);
      expect(await centerColor()).toEqual(rgbOf(point));
    },
  );

  it('are seen in their order after rows are added, moved and written', async () => {
    const [a, b, c, d] = COLORS;
    await show([layer(['point', a], ['area', b])]);
    expect(await centerColor()).toEqual(rgbOf(b));
    await create('layer0', 'new-point', ['point', c]);
    expect(await centerColor()).toEqual(rgbOf(c));
    await create('layer0', 'new-area', ['area', d]);
    expect(await centerColor()).toEqual(rgbOf(d));
    await move('layer0-0', 'layer0', 3);
    expect(await centerColor()).toEqual(rgbOf(a));
    await move('layer0-1', 'layer0', 3);
    expect(await centerColor()).toEqual(rgbOf(b));
    await page.evaluate(() => {
      const { features } = (window as unknown as OrderWindow).draw;
      features.update('new-point', { style: { pointRadius: 18 } } as never);
      features.delete('layer0-1');
    });
    expect(await centerColor()).toEqual(rgbOf(a));
    // Areas alone, and a point after them
    await show([layer(['area', a], ['area', b])]);
    expect(await centerColor()).toEqual(rgbOf(b));
    await create('layer0', 'last', ['point', c]);
    expect(await centerColor()).toEqual(rgbOf(c));
  });

  it('are seen in their order when a filter hides the points and shows them again', async () => {
    const [under, area, over] = COLORS;
    await show([layer(['point', under], ['area', area], ['flagged', over])]);
    expect(await centerColor()).toEqual(rgbOf(over));
    const filter = (key: string | null) =>
      page.evaluate((hidden) => {
        const { rowFilters } = (window as unknown as OrderWindow).draw;
        if (hidden === null) rowFilters.remove('layer0');
        else rowFilters.set('layer0', { propertyKeys: [hidden], isShown: ([value]) => !value });
      }, key);
    await filter('flagged');
    expect(await centerColor()).toEqual(rgbOf(area));
    await filter(null);
    expect(await centerColor()).toEqual(rgbOf(over));
    await move('layer0-2', 'layer0', 0);
    expect(await centerColor()).toEqual(rgbOf(area));
  });
});

describe('what lies over each other half transparent', () => {
  it('looks as it does without the terrain', async () => {
    const kinds: Kind[] = ['area', 'point', 'line', 'point', 'area'];
    const rows = kinds.map((kind, i): Row => [kind, COLORS[i], 0.5]);
    // The middle of the points, the line beside them, and the area alone
    const places = [CAMERA.center, beside(5, 5), beside(35), beside(0, 40)];
    for (const stack of [
      [layer(...rows)],
      [dataset('layerOrder', ...rows)],
      rows.map((row) => layer(row)),
    ]) {
      await show(stack);
      const onTerrain = await colorsAt(places);
      const terrain = await page.evaluate(() => {
        const { map } = window as unknown as OrderWindow;
        const before = map.getTerrain();
        map.setTerrain(null);
        return before;
      });
      const flat = await colorsAt(places, false);
      await page.evaluate((before) => {
        (window as unknown as OrderWindow).map.setTerrain(before);
      }, terrain);
      onTerrain.forEach((color, i) => {
        const gap = Math.max(...color.map((value, k) => Math.abs(value - flat[i][k])));
        expect(gap, `${i}: ${color} for ${flat[i]}`).toBeLessThanOrEqual(10);
      });
    }
  });
});

describe('the frames while the document is edited', () => {
  it('never lose an area', async () => {
    const [under, area, point] = COLORS;
    await show([layer(['area', under]), OUTSIDE, layer(['point', point], ['area', area])]);
    expect(await centerColor()).toEqual(rgbOf(area));
    const seen = await page.evaluate(
      async (row) => {
        const { map, draw, featureOf } = window as unknown as ShownWindow;
        const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
        const colors: number[][] = [];
        const frame = (): Promise<void> =>
          new Promise((resolve) => {
            map.once('render', () => {
              const pixel = new Uint8Array(4);
              const { x, y } = map.project(map.getCenter());
              const line = gl.drawingBufferHeight - 1 - Math.round(y);
              gl.readPixels(Math.round(x), line, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
              colors.push([pixel[0], pixel[1], pixel[2]]);
              resolve();
            });
            map.triggerRepaint();
          });
        const order = draw.layers.list().map(({ id }) => id);
        const at = order.indexOf('layer2');
        for (let i = 0; i < 6; i++) {
          // A layer right above what is not ours, with a point in it, and gone again
          const id = `added${i}`;
          draw.layers.create({ id, name: id } as never);
          draw.layers.reorder([...order.slice(0, at), id, ...order.slice(at)]);
          await frame();
          draw.features.createMany([{ ...featureOf(row), layerId: id } as never]);
          await frame();
          await frame();
          draw.layers.delete(id);
          await frame();
        }
        return colors;
      },
      ['point', point] as Row,
    );
    expect(new Set(seen.map(String))).toEqual(new Set([String(rgbOf(area))]));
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
        await show([layer(['point', points], ['area', over])], [lng, 0]);
        expect(await colorsAt([seen])).toEqual([rgbOf(over)]);
        // Half transparent, so drawn twice it would be seen
        await show([layer(['point', over], ['area', over], ['point', points, 0.5])], [lng, 0]);
        const [[red, , blue]] = await colorsAt([seen]);
        expect(Math.abs(red - 127.5)).toBeLessThan(3);
        expect(Math.abs(blue - 127.5)).toBeLessThan(3);
      }
    } finally {
      await move(CAMERA.center);
    }
  });
});
