// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests of the pictures of the points of the layers (`extensions.layerPictures`)
 *
 * The features of a layer are drawn as a dataset of the same rows with the same pictures is
 * (`dataset-order.e2e.test.ts` compares that one with its rows drawn one at a time): on a flat map,
 * on the globe, on the terrain with and without the drape. Then what a write of a feature shows: a
 * picture for the shape, another picture, the shape again. The pictures are read in the render event
 * of the real maplibre and WebGL of the browser.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FeatureStyle, PointPictureSource } from '../index.js';
import { testTimeout } from '../test-utils.js';
import {
  type Bundle,
  bundlePage,
  type Camera,
  type E2EWindow,
  launchBrowser,
  MAP_SIZE,
  openMapPage,
} from './harness.js';
import { TERRAIN_EXAGGERATION } from './picture-scenes.js';

const FLAT: Camera = { center: [139.7, 35.68], zoom: 14 };

/** A feature of a layer, and a row of the dataset it is compared with */
interface Row {
  readonly type: 'Point' | 'LineString' | 'Polygon';
  readonly geometry: { type: string; coordinates: unknown };
  readonly properties: { picture?: string };
  readonly style: Partial<FeatureStyle>;
}

interface PicturesWindow extends E2EWindow {
  /** Pictures of one color (`#rrggbb`), made when they are first asked for */
  squares: PointPictureSource;
  pictures: Record<string, Uint8Array>;
  ids: string[];
  /** Draws frames until everything is in and built, and keeps the picture */
  take(name: string): Promise<void>;
  e2e: {
    terrain: {
      addTestTerrain(map: import('maplibre-gl').Map, exaggeration: number): Promise<void>;
    };
  };
}

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, testTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

async function openPage(camera: Camera): Promise<Page> {
  const page = await openMapPage(browser, bundle, camera);
  await page.evaluate(() => {
    const w = window as unknown as PicturesWindow;
    w.pictures = {};
    // Cells of 8 texels in a grid, each read a texel inside its edge
    const side = 512;
    const cells = new Map<string, number>();
    let atlas: WebGLTexture | null = null;
    w.squares = {
      resolve({ gl, pictures }) {
        const flags = [gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, gl.UNPACK_FLIP_Y_WEBGL];
        const before = flags.map((flag) => gl.getParameter(flag));
        for (const flag of flags) gl.pixelStorei(flag, false);
        if (!atlas) {
          atlas = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, atlas);
          gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, side, side);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        }
        gl.bindTexture(gl.TEXTURE_2D, atlas);
        const places = pictures.flatMap((name) => {
          const known = cells.get(name);
          const cell = known ?? cells.size;
          const x = (cell % (side / 8)) * 8;
          const y = Math.floor(cell / (side / 8)) * 8;
          if (known === undefined) {
            cells.set(name, cell);
            const texel = [1, 3, 5].map((at) => Number.parseInt(name.slice(at, at + 2), 16));
            texel.push(255);
            const data = Uint8Array.from({ length: 256 }, (_, i) => texel[i % 4] as number);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, 8, 8, gl.RGBA, gl.UNSIGNED_BYTE, data);
          }
          return [(x + 1) / side, (y + 1) / side, (x + 7) / side, (y + 7) / side, 1];
        });
        flags.forEach((flag, i) => {
          gl.pixelStorei(flag, before[i]);
        });
        return { texture: atlas as WebGLTexture, places: Float32Array.from(places) };
      },
    };
    const readPicture = () =>
      new Promise<Uint8Array>((resolve) => {
        w.map.once('render', () => {
          const gl = w.map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const [width, height] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
          const pixels = new Uint8Array(width * height * 4);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          resolve(pixels);
        });
        w.map.triggerRepaint();
      });
    w.take = async (name) => {
      // Enough frames for the drape to decide, then until everything is in and built
      for (let i = 0; i < 12; i++) await readPicture();
      for (let i = 0; w.draw.hasPendingWork() || !w.map.areTilesLoaded(); i++) {
        if (i >= 600) throw new Error('the drawing did not finish');
        await readPicture();
      }
      w.pictures[name] = await readPicture();
    };
    w.draw.extensions.layerPictures.set({
      pickerOf: () => ({
        property: 'picture',
        getPicture: (_style, value) => (typeof value === 'string' ? value : null),
      }),
      source: w.squares,
    });
  });
  return page;
}

/** A place `dx`, `dy` CSS pixels east and north of the center of a camera */
function placeOf({ center, zoom }: Camera): (dx: number, dy: number) => [number, number] {
  const lng = 360 / (512 * 2 ** zoom);
  const lat = lng * Math.cos((center[1] * Math.PI) / 180);
  return (dx, dy) => [center[0] + dx * lng, center[1] + dy * lat];
}

/** A color told apart from that of the other rows */
function colorOf(row: number, blue = 80): string {
  const hex = (value: number) => value.toString(16).padStart(2, '0');
  return `#${hex(40 + (row % 20) * 10)}${hex(40 + (Math.floor(row / 20) % 20) * 10)}${hex(blue)}`;
}

const POINT_STYLE = { pointRadius: 14, pointStrokeWidth: 0, pointOpacity: 1 } as const;

/** Rows of the three kinds, scattered so that they overlap; every other point has a picture */
function mixedRows(camera: Camera): Row[] {
  const at = placeOf(camera);
  let seed = 7;
  const next = (below: number): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  return Array.from({ length: 300 }, (_, i): Row => {
    const [x, y] = [next(480) - 240, next(340) - 170];
    const color = colorOf(i);
    const h = 20;
    switch (next(3)) {
      case 0:
        return {
          type: 'LineString',
          geometry: { type: 'LineString', coordinates: [at(x - h, y - h), at(x + h, y + h)] },
          properties: {},
          style: { strokeColor: color, strokeWidth: 10, strokeOpacity: 1 },
        };
      case 1:
        return {
          type: 'Polygon',
          geometry: {
            type: 'Polygon',
            coordinates: [[at(x - h, y - h), at(x + h, y - h), at(x + h, y + h), at(x - h, y - h)]],
          },
          properties: {},
          style: { fillColor: color, fillOpacity: 1, strokeWidth: 0 },
        };
      default:
        return {
          type: 'Point',
          geometry: { type: 'Point', coordinates: at(x, y) },
          properties: next(2) === 0 ? { picture: colorOf(i, 220) } : {},
          style: { ...POINT_STYLE, pointColor: color },
        };
    }
  });
}

async function createFeatures(page: Page, rows: readonly Row[]): Promise<void> {
  await page.evaluate((rows) => {
    const w = window as unknown as PicturesWindow;
    const made = w.draw.features.createMany(
      rows as unknown as Parameters<typeof w.draw.features.createMany>[0],
    );
    w.ids = (made as unknown as Array<{ id: string }>).map(({ id }) => id);
  }, rows);
}

/** The color of a picture at a place `dx`, `dy` CSS pixels east and north of the center */
async function colorAt(page: Page, name: string, dx: number, dy: number): Promise<string> {
  return page.evaluate(
    ({ name, x, y, width }) => {
      const pixels = (window as unknown as PicturesWindow).pictures[name] as Uint8Array;
      const at = (y * width + x) * 4;
      return `#${[...pixels.subarray(at, at + 3)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    },
    // The rows of the pixels are read from the bottom
    { name, x: MAP_SIZE.width / 2 + dx, y: MAP_SIZE.height / 2 + dy, width: MAP_SIZE.width },
  );
}

describe('the pictures of the points of a layer', () => {
  interface Surface {
    readonly name: string;
    readonly camera: Camera;
    readonly globe?: boolean;
    /** Whether the frames of the terrain are painted by the drape */
    readonly drape?: boolean;
  }
  const TERRAIN: Camera = { center: [138.738, 35.355], zoom: 10, pitch: 50, bearing: 20 };
  const surfaces: readonly Surface[] = [
    { name: 'a flat map', camera: FLAT },
    { name: 'the globe', camera: { center: [0, 20], zoom: 1.5 }, globe: true },
    { name: 'the terrain with the drape', camera: TERRAIN, drape: true },
    { name: 'the terrain without the drape', camera: TERRAIN, drape: false },
  ];
  for (const { name, camera, globe, drape } of surfaces) {
    it(`are drawn in the order of the features, as those of a dataset: ${name}`, {
      timeout: testTimeout(300_000),
    }, async () => {
      const page = await openPage(camera);
      const seen = await page.evaluate(
        async ({ globe, drape, exaggeration, center, rows }) => {
          const w = window as unknown as PicturesWindow;
          const { draw, map } = w;
          if (globe) map.setProjection({ type: 'globe' });
          if (drape !== undefined) await w.e2e.terrain.addTestTerrain(map, exaggeration);
          if (drape === false) {
            // A ring of more edges than the drape takes, out of the view, keeps the drape off
            const ring = Array.from({ length: 24_001 }, (_, i) => {
              const angle = (2 * Math.PI * (i % 24_000)) / 24_000;
              return [
                (center[0] as number) + 3 + 0.5 * Math.cos(angle),
                (center[1] as number) + 3 + 0.5 * Math.sin(angle),
              ];
            });
            draw.features.create({
              type: 'Polygon',
              geometry: { type: 'Polygon', coordinates: [ring] },
            } as Parameters<typeof draw.features.create>[0]);
          }
          draw.datasets.add({
            id: 'data',
            rows: rows.map((row, i) => ({ ...row, type: 'Feature', id: `r${i}` })),
            pointPictures: {
              getPicture: (row: { properties?: { picture?: string } }) =>
                row.properties?.picture ?? null,
              source: w.squares,
            },
          } as unknown as Parameters<typeof draw.datasets.add>[0]);
          await w.take('dataset');
          draw.datasets.remove('data');
          draw.datasets.add({
            id: 'data',
            rows: rows.map((row, i) => ({ ...row, type: 'Feature', id: `r${i}` })),
          } as unknown as Parameters<typeof draw.datasets.add>[0]);
          await w.take('dataset-shapes');
          draw.datasets.remove('data');
          await w.take('empty');
          draw.features.createMany(
            rows as unknown as Parameters<typeof draw.features.createMany>[0],
          );
          await w.take('layer');
          const used = drape === undefined ? undefined : draw.debug.terrain().drape.used;
          // The same features without their pictures
          draw.features.updateAll(
            draw.features
              .list()
              .filter(({ type }) => type === 'Point')
              .map(({ id }) => id),
            { properties: { picture: 0 } },
          );
          await w.take('shapes');
          const offOf = (a: string, b: string) => {
            const [pa, pb] = [w.pictures[a], w.pictures[b]] as [Uint8Array, Uint8Array];
            let off = 0;
            for (let i = 0; i < pa.length; i += 4) {
              let far = false;
              for (let c = i; c < i + 4; c++) {
                far ||= Math.abs((pa[c] as number) - (pb[c] as number)) > 8;
              }
              if (far) off++;
            }
            return off;
          };
          return {
            used,
            drawn: offOf('empty', 'layer'),
            off: offOf('dataset', 'layer'),
            /** What a layer and a dataset differ by without a picture (the fills on the terrain) */
            offShapes: offOf('dataset-shapes', 'shapes'),
            shapes: offOf('layer', 'shapes'),
          };
        },
        {
          globe,
          drape,
          exaggeration: TERRAIN_EXAGGERATION,
          center: camera.center,
          rows: mixedRows(camera),
        },
      );
      console.log(name, seen);
      expect(seen.used).toBe(drape);
      expect(seen.drawn).toBeGreaterThan((MAP_SIZE.width * MAP_SIZE.height) / 20);
      expect((seen.off - seen.offShapes) / seen.drawn).toBeLessThan(0.002);
      expect(seen.off / seen.drawn).toBeLessThan(0.02);
      expect(seen.shapes / seen.drawn).toBeGreaterThan(0.05);
      await page.close();
    });
  }

  it('follow the attribute and the style of a feature written, and of one added', {
    timeout: testTimeout(120_000),
  }, async () => {
    const page = await openPage(FLAT);
    const at = placeOf(FLAT);
    const xs = [-150, -100, -50, 0, 50, 100];
    const pointAt = (x: number, picture?: string): Row => ({
      type: 'Point',
      geometry: { type: 'Point', coordinates: at(x, 0) },
      properties: picture ? { picture } : {},
      style: { ...POINT_STYLE, pointColor: '#c00000' },
    });
    // In a chunk without a picture
    await createFeatures(
      page,
      xs.map((x) => pointAt(x)),
    );
    /** The color of the center of each point, and of the corner of the square of its picture */
    const seen = async (name: string) => {
      await page.evaluate((name) => (window as unknown as PicturesWindow).take(name), name);
      return Promise.all(
        xs.map(async (x) => [
          await colorAt(page, name, x, 0),
          (await colorAt(page, name, x + 12, 12)) !== '#000000',
        ]),
      );
    };
    const circle = ['#c00000', false];
    expect(await seen('shapes')).toEqual(xs.map(() => circle));

    const update = (index: number, patch: object) =>
      page.evaluate(
        ({ index, patch }) => {
          const w = window as unknown as PicturesWindow;
          w.draw.features.update(w.ids[index] as string, patch);
        },
        { index, patch },
      );
    await update(1, { properties: { picture: '#0000c0' } });
    await update(2, { properties: { picture: '#00c000' } });
    expect(await seen('written')).toEqual([
      circle,
      ['#0000c0', true],
      ['#00c000', true],
      circle,
      circle,
      circle,
    ]);

    // Another picture, the shape again, and a point drawn larger
    await update(1, { properties: { picture: '#c0c000' } });
    await update(2, { properties: { picture: null } });
    await update(3, { properties: { picture: '#0000c0' }, style: { pointRadius: 18 } });
    await update(4, { style: { pointColor: '#00c0c0' } });
    expect(await seen('again')).toEqual([
      circle,
      ['#c0c000', true],
      circle,
      ['#0000c0', true],
      ['#00c0c0', false],
      circle,
    ]);
    expect(await colorAt(page, 'again', 16, 16)).toBe('#0000c0');

    // A feature added over another, which stays below it
    await page.evaluate(
      (row) => {
        const w = window as unknown as PicturesWindow;
        w.draw.features.create(row as unknown as Parameters<typeof w.draw.features.create>[0]);
      },
      pointAt(-150, '#c000c0'),
    );
    expect((await seen('added'))[0]).toEqual(['#c000c0', true]);
    await page.close();
  });
});
