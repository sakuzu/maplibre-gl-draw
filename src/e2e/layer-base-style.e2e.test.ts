// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests of the base style of a layer (`Layer.baseStyle`), read in the pictures of the
 * real maplibre and WebGL of the browser
 *
 * - A layer draws the picture a dataset of the same rows draws with the same base style
 * - A layer already drawn, without a style rule, is drawn again with each base style given to it
 * - Features drawn on their own while they are dragged, and those draped over a terrain, take it too
 * - The color drawn is the one `features.getAppliedStyle` tells, for every mix of the style of the
 *   feature, the style rule and the base style
 * - A point the base style enlarges is selected with a click near the edge of its marker, and the
 *   frames of a selection of many points are the ones of points that large on their own
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FeatureInput, FeatureStyle, LayerBaseStyle, LayerInput } from '../index.js';
import { testTimeout } from '../test-utils.js';
import {
  type Bundle,
  bundlePage,
  type Camera,
  click,
  type E2EWindow,
  launchBrowser,
  MAP_SIZE,
  openMapPage,
  pageOf,
  selectedIds,
  settle,
} from './harness.js';
import { TERRAIN_EXAGGERATION } from './picture-scenes.js';

const CAMERA: Camera = { center: [139.7, 35.68], zoom: 14 };

/** The coordinate `dx`, `dy` CSS pixels east and north of the center */
function at(dx: number, dy: number): [number, number] {
  const lng = 360 / (512 * 2 ** CAMERA.zoom);
  const lat = lng * Math.cos((CAMERA.center[1] * Math.PI) / 180);
  return [CAMERA.center[0] + dx * lng, CAMERA.center[1] + dy * lat];
}

/** The square of half a side of `h` pixels around a place */
const square = (x: number, y: number, h: number): [number, number][] => [
  at(x - h, y - h),
  at(x + h, y - h),
  at(x + h, y + h),
  at(x - h, y + h),
  at(x - h, y - h),
];

type Shape = Pick<FeatureInput, 'type' | 'geometry'>;

const pointAt = (x: number, y: number): Shape => ({
  type: 'Point',
  geometry: { type: 'Point', coordinates: at(x, y) },
});
const lineAt = (x: number, y: number): Shape => ({
  type: 'LineString',
  geometry: { type: 'LineString', coordinates: [at(x - 30, y), at(x + 30, y)] },
});
const areaAt = (x: number, y: number): Shape => ({
  type: 'Polygon',
  geometry: { type: 'Polygon', coordinates: [square(x, y, 30)] },
});

/** Two features of each of three types, apart from one another */
const SHAPES: readonly Shape[] = [-100, 100].flatMap((y) => [
  pointAt(-150, y),
  lineAt(0, y),
  areaAt(150, y),
]);

const FIRST: LayerBaseStyle = {
  point: { pointColor: '#c02020', pointRadius: 18, pointStrokeColor: '#ffffff' },
  stroke: { strokeColor: '#20c020', strokeWidth: 12, lineStyle: 'dashed' },
  fill: { fillColor: '#2020c0', fillOpacity: 0.8, strokeColor: '#ffffff', strokeWidth: 6 },
};
const SECOND: LayerBaseStyle = {
  point: { pointColor: '#20c0c0', pointRadius: 9 },
  stroke: { strokeColor: '#c020c0', strokeWidth: 4 },
  fill: { fillColor: '#c0c020', fillOpacity: 1, strokeWidth: 0 },
};

interface PictureWindow extends E2EWindow {
  pictures: Record<string, Uint8Array>;
  e2e: {
    terrain: {
      addTestTerrain(map: import('maplibre-gl').Map, exaggeration: number): Promise<void>;
    };
  };
}

let browser: Browser;
let bundle: Bundle;
let page: Page;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
  page = await openMapPage(browser, bundle, CAMERA);
}, testTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

/** Deletes every layer, with nothing selected */
async function clearLayers(): Promise<void> {
  await page.evaluate(async () => {
    const { draw } = window as unknown as PictureWindow;
    draw.selection.clear();
    const deleted = await draw.layers.deleteMany(draw.layers.list().map(({ id }) => id));
    if (!deleted) throw new Error('the layers were not deleted');
  });
}

beforeEach(async () => {
  await clearLayers();
  await page.evaluate(() => {
    const w = window as unknown as PictureWindow;
    w.pictures = {};
    w.draw.datasets.removeMany(w.draw.datasets.list().map(({ id }) => id));
  });
});

/** Makes a layer with features of it */
async function addLayer(layer: LayerInput, features: readonly FeatureInput[]): Promise<void> {
  await page.evaluate(
    ({ layer, features }) => {
      const { draw } = window as unknown as PictureWindow;
      draw.layers.create(layer);
      draw.features.createMany(features.map((f) => ({ ...f, layerId: layer.id as string })));
    },
    { layer, features: features as FeatureInput[] },
  );
}

/** Replaces the base style of a layer */
async function restyle(id: string, baseStyle: LayerBaseStyle | undefined): Promise<void> {
  await page.evaluate(
    ({ id, baseStyle }) => {
      (window as unknown as PictureWindow).draw.layers.update(id, { baseStyle });
    },
    { id, baseStyle },
  );
}

/** Keeps the picture of the map under a name once everything is built */
async function take(name: string): Promise<void> {
  await page.evaluate(async (name) => {
    const w = window as unknown as PictureWindow;
    const read = () =>
      new Promise<Uint8Array>((resolve) => {
        w.map.once('render', () => {
          const gl = w.map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
          const pixels = new Uint8Array(width * height * 4);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          resolve(pixels);
        });
        w.map.triggerRepaint();
      });
    for (let i = 0; i < 4; i++) await read();
    for (let i = 0; w.draw.hasPendingWork(); i++) {
      if (i >= 600) throw new Error('the drawing did not finish');
      await read();
    }
    w.pictures[name] = await read();
  }, name);
}

/** The pixels drawn in a picture, and those that differ from another by more than 2 levels */
async function compare(a: string, b: string): Promise<{ drawn: number; off: number }> {
  return page.evaluate(
    ({ a, b }) => {
      const { pictures } = window as unknown as PictureWindow;
      const [pa, pb] = [pictures[a] as Uint8Array, pictures[b] as Uint8Array];
      let drawn = 0;
      let off = 0;
      for (let i = 0; i < pa.length; i += 4) {
        if (pa[i + 3]) drawn += 1;
        const differs = [0, 1, 2, 3].some(
          (c) => Math.abs((pa[i + c] as number) - (pb[i + c] as number)) > 2,
        );
        if (differs) off += 1;
      }
      return { drawn, off };
    },
    { a, b },
  );
}

/** The color of a picture `dx`, `dy` CSS pixels east and north of the center */
async function colorAt(name: string, dx: number, dy: number): Promise<number[]> {
  return page.evaluate(
    ({ name, at }) => [
      ...((window as unknown as PictureWindow).pictures[name] as Uint8Array).subarray(at, at + 3),
    ],
    // The rows of the pixels are read from the bottom
    {
      name,
      at: ((MAP_SIZE.height / 2 + dy) * MAP_SIZE.width + MAP_SIZE.width / 2 + dx) * 4,
    },
  );
}

describe('the picture of a layer with a base style', () => {
  it('is that of a dataset of the same rows with the same base style', async () => {
    const own: FeatureStyle = { pointColor: '#808080', strokeColor: '#808080' };
    // The second three have a style of their own over the base style
    const inputs = SHAPES.map((shape, i) => ({ id: `f${i}`, ...shape, style: i < 3 ? {} : own }));
    for (const [name, baseStyle] of Object.entries({ first: FIRST, second: SECOND })) {
      await addLayer({ id: name, baseStyle }, inputs);
      await take(`layer ${name}`);
      await clearLayers();
      await take(`none ${name}`);
      await page.evaluate(
        ({ baseStyle, inputs }) => {
          (window as unknown as PictureWindow).draw.datasets.add({
            id: 'data',
            baseStyle,
            rows: inputs.map(({ id, geometry, style }) => ({
              type: 'Feature',
              id,
              geometry: geometry as GeoJSON.Geometry,
              properties: {},
              style,
            })),
          });
        },
        { baseStyle, inputs },
      );
      await take(`dataset ${name}`);
      await page.evaluate(() => {
        (window as unknown as PictureWindow).draw.datasets.remove('data');
      });
      expect((await compare(`none ${name}`, `layer ${name}`)).drawn).toBe(0);
      const { drawn, off } = await compare(`layer ${name}`, `dataset ${name}`);
      expect(drawn).toBeGreaterThan(2_000);
      expect(off).toBe(0);
    }
    expect((await compare('layer first', 'layer second')).off).toBeGreaterThan(1_000);
  });

  it('follows each base style given to a layer already drawn, without a style rule', async () => {
    const inputs = SHAPES.map((shape) => ({ ...shape }));
    await addLayer({ id: 'a' }, inputs);
    await take('plain');
    await restyle('a', FIRST);
    await take('first');
    await restyle('a', SECOND);
    await take('second');
    await restyle('a', undefined);
    await take('plain again');
    expect((await compare('plain', 'first')).off).toBeGreaterThan(1_000);
    expect((await compare('first', 'second')).off).toBeGreaterThan(1_000);
    expect((await compare('plain', 'plain again')).off).toBe(0);

    // Each is the picture of a layer made with it
    for (const [name, baseStyle] of Object.entries({ first: FIRST, second: SECOND })) {
      await clearLayers();
      await addLayer({ id: name, baseStyle }, inputs);
      await take(`made ${name}`);
      expect(await compare(name, `made ${name}`)).toMatchObject({ off: 0 });
    }
  });

  it('is that of features of that look of their own while they are dragged, and over a terrain', async () => {
    const parts = { Point: 'point', LineString: 'stroke', Polygon: 'fill' } as const;
    const inputs = SHAPES.map((shape, i) => ({ id: `f${i}`, ...shape }));
    const styled = inputs.map((input) => ({
      ...input,
      style: FIRST[parts[input.type as keyof typeof parts]] as FeatureStyle,
    }));
    /** Takes the pictures of a layer: while three of its features are dragged, and let go of */
    const takeBoth = async (name: string) => {
      await page.evaluate(() => {
        (window as unknown as PictureWindow).draw.selection.set('feature', ['f3', 'f4', 'f5']);
      });
      await take(`${name}, selected`);
      const from = await pageOf(page, at(150, 100));
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x - 20, from.y + 60, { steps: 4 });
      await take(`${name}, dragged`);
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await settle(page);
      await clearLayers();
    };
    const compareBoth = async (where: string) => {
      await addLayer({ id: 'base', baseStyle: FIRST }, inputs);
      await takeBoth(`${where} base`);
      await addLayer({ id: 'own' }, styled);
      await takeBoth(`${where} own`);
      expect(
        (await compare(`${where} base, selected`, `${where} base, dragged`)).off,
      ).toBeGreaterThan(1_000);
      for (const state of ['selected', 'dragged']) {
        const { drawn, off } = await compare(`${where} base, ${state}`, `${where} own, ${state}`);
        expect(drawn).toBeGreaterThan(2_000);
        expect({ where, state, off }).toEqual({ where, state, off: 0 });
      }
    };
    await compareBoth('flat');
    await page.evaluate(async (exaggeration) => {
      const w = window as unknown as PictureWindow;
      await w.e2e.terrain.addTestTerrain(w.map, exaggeration);
      w.map.jumpTo({ pitch: 40 });
    }, TERRAIN_EXAGGERATION);
    try {
      await compareBoth('terrain');
    } finally {
      await page.evaluate(() => {
        const { map } = window as unknown as PictureWindow;
        map.setTerrain(null);
        map.jumpTo({ pitch: 0 });
      });
    }
  });

  it('has the colors getAppliedStyle tells, for every mix of the three', async () => {
    const shapes = [
      { of: pointAt, key: 'pointColor', part: 'point', rest: { pointRadius: 14 } },
      { of: lineAt, key: 'strokeColor', part: 'stroke', rest: { strokeWidth: 14 } },
      { of: areaAt, key: 'fillColor', part: 'fill', rest: { fillOpacity: 1 } },
    ] as const;
    const seen: Record<string, unknown> = {};
    const told: Record<string, unknown> = {};
    for (const base of [false, true]) {
      for (const rule of [false, true]) {
        const id = `${base ? 'base' : 'no base'}, ${rule ? 'rule' : 'no rule'}`;
        const inputs = shapes.flatMap(({ of, key, rest }, i) =>
          [false, true].map((own) => ({
            id: `${id}, ${key}, ${own ? 'own' : 'not own'}`,
            ...of(i * 150 - 150, own ? 80 : -80),
            style: { ...rest, ...(own && { [key]: '#10a0f0' }) } as FeatureStyle,
          })),
        );
        await addLayer(
          {
            id,
            ...(rule && { styleRule: { kind: 'single', color: '#f0a010' } }),
            ...(base && {
              baseStyle: Object.fromEntries(
                shapes.map(({ key, part }) => [part, { [key]: '#a010f0' }]),
              ),
            }),
          },
          inputs,
        );
        await take(id);
        for (const [i, { key }] of shapes.entries()) {
          for (const own of [false, true]) {
            const name = `${id}, ${key}, ${own ? 'own' : 'not own'}`;
            seen[name] = await colorAt(id, i * 150 - 150, own ? 80 : -80);
            const color = await page.evaluate(
              ({ name, key }) =>
                (window as unknown as PictureWindow).draw.features.getAppliedStyle(name)?.[key],
              { name, key },
            );
            const hex = String(color);
            told[name] = [1, 3, 5].map((c) => Number.parseInt(hex.slice(c, c + 2), 16));
            const expected = own ? '#10a0f0' : rule ? '#f0a010' : base ? '#a010f0' : hex;
            expect(hex, name).toBe(expected);
          }
        }
        await clearLayers();
      }
    }
    expect(seen).toEqual(told);
  });
});

describe('a point the base style of its layer enlarges', () => {
  it('is selected with a click near the edge of its marker', async () => {
    await addLayer({ id: 'a' }, [{ id: 'p', ...pointAt(0, 0) }]);
    await take('small');
    const center = await pageOf(page, at(0, 0));
    const edge = { x: center.x + 36, y: center.y };
    await click(page, edge);
    expect(await selectedIds(page)).toEqual([]);
    await restyle('a', { point: { pointRadius: 40 } });
    await take('large');
    await click(page, edge);
    expect(await selectedIds(page)).toEqual(['p']);
  });

  it('has the frames of a point that large of its own, in a selection of many', async () => {
    const points = Array.from({ length: 300 }, (_, i) => ({
      id: `p${i}`,
      ...pointAt((i % 20) * 30 - 285, Math.floor(i / 20) * 30 - 210),
    }));
    const radius = { pointRadius: 13 };
    const select = async (name: string) => {
      await page.evaluate(
        (ids) => (window as unknown as PictureWindow).draw.selection.set('feature', ids),
        points.map(({ id }) => id),
      );
      await take(name);
      await clearLayers();
    };
    await addLayer({ id: 'base', baseStyle: { point: radius } }, points);
    await take('not selected');
    await select('base');
    await addLayer(
      { id: 'own' },
      points.map((point) => ({ ...point, style: radius })),
    );
    await select('own');
    await addLayer({ id: 'none' }, points);
    await select('none');
    expect((await compare('not selected', 'base')).off).toBeGreaterThan(1_000);
    expect((await compare('base', 'none')).off).toBeGreaterThan(1_000);
    expect(await compare('base', 'own')).toMatchObject({ off: 0 });
  });
});
