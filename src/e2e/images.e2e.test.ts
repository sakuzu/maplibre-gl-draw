// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: the images are drawn from what the browser decodes at the size they are shown
 *
 * Here a real browser decodes, scales and turns the images, which the unit tests stand in for:
 * large images side by side are all drawn, a photo turned by its EXIF orientation lies as it is
 * turned, and an image that cannot be drawn is a gray box.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../test-utils.js';
import { type Bundle, bundlePage, type E2EWindow, launchBrowser, openMapPage } from './harness.js';

const CAMERA = { center: [0, 0] as [number, number], zoom: 4 };

/** An image of the document: its place in CSS px from the middle of the map, and its size there */
interface Placed {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The file, or null for one the document does not hold */
  dataURL: string | null;
  /** Whether a file provider gives the file, and not the document */
  isProvided?: boolean;
}

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

/** The colors read of an image */
type Colors = Record<'left' | 'upper' | 'lower', number[]>;

/**
 * Loads images, and draws until the drawing has no work left
 *
 * @returns The features whose image failed, and the colors of each image: in the middle of its left
 *   half, and in the middle of its upper half and of its lower half
 */
async function drawImages(page: Page, images: Placed[]) {
  return page.evaluate(async (placed) => {
    const { map, draw } = window as unknown as E2EWindow;
    const failed: string[] = [];
    draw.on('image.failed', ({ featureId }) => failed.push(String(featureId)));
    const middle = map.project([0, 0]);
    const held = placed.filter((image) => image.dataURL !== null && !image.isProvided);
    const provided = placed.filter((image) => image.isProvided);
    if (provided.length > 0) {
      draw.extensions.fileProviders.add({
        name: 'storage',
        async getFile(id) {
          const image = provided.find((one) => `file-${one.id}` === id);
          return image?.dataURL ? (await fetch(image.dataURL)).blob() : undefined;
        },
      });
    }
    await draw.document.load({
      version: '3.0.0',
      metadata: { title: 'images' },
      layerOrder: ['images'],
      layers: [
        {
          id: 'images',
          name: 'Images',
          visible: true,
          locked: false,
          opacity: 1,
          items: placed.map((image) => image.id),
        },
      ],
      features: placed.map((image) => {
        const at = map.unproject([middle.x + image.x, middle.y + image.y]);
        return {
          id: image.id,
          type: 'Image',
          geometry: { type: 'Point', coordinates: [at.lng, at.lat] },
          layerId: 'images',
          visible: true,
          locked: false,
          properties: {
            'maplibre-gl-draw:createdZoom': map.getZoom(),
            'maplibre-gl-draw:imageFileId': `file-${image.id}`,
            'maplibre-gl-draw:imageWidth': image.width,
            'maplibre-gl-draw:imageHeight': image.height,
          },
          style: { imageOpacity: 1 },
        };
      }),
      files: Object.fromEntries(
        held.map(({ id, dataURL }) => [
          `file-${id}`,
          { id: `file-${id}`, mimeType: /^data:([^;]+)/.exec(dataURL ?? '')?.[1], dataURL },
        ]),
      ),
    } as never);

    const nextRender = () =>
      new Promise((resolve) => {
        map.once('render', resolve);
        map.triggerRepaint();
      });
    await nextRender();
    for (let frame = 0; draw.hasPendingWork(); frame++) {
      if (frame === 1000) throw new Error('the drawing still has work');
      await nextRender();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    return new Promise<{ failed: string[]; colors: Record<string, Colors> }>((resolve) => {
      map.once('render', () => {
        const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
        const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
        const colorAt = (x: number, y: number) => {
          const pixel = new Uint8Array(4);
          const py = gl.drawingBufferHeight - 1 - Math.round((middle.y + y) * ratio);
          const px = Math.round((middle.x + x) * ratio);
          gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          return Array.from(pixel.subarray(0, 3));
        };
        const colors = Object.fromEntries(
          placed.map(({ id, x, y, width, height }) => [
            id,
            {
              left: colorAt(x - width / 4, y),
              upper: colorAt(x, y - height / 4),
              lower: colorAt(x, y + height / 4),
            },
          ]),
        );
        resolve({ failed, colors });
      });
      map.triggerRepaint();
    });
  }, images);
}

/** An image of two colors, one on each half, as a data URL */
async function twoColors(
  page: Page,
  options: { width: number; height: number; left: string; right: string; type: string },
): Promise<string> {
  return page.evaluate(({ width, height, left, right, type }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No 2D canvas');
    context.fillStyle = left;
    context.fillRect(0, 0, width / 2, height);
    context.fillStyle = right;
    context.fillRect(width / 2, 0, width / 2, height);
    return canvas.toDataURL(type, 1);
  }, options);
}

/** A JPEG with an EXIF orientation of 6: to be turned a quarter clockwise */
function turned(dataURL: string): string {
  const jpeg = Buffer.from(dataURL.slice(dataURL.indexOf(',') + 1), 'base64');
  const exif = Buffer.from(
    'ffe100224578696600004d4d002a00000008000101120003000000010006000000000000',
    'hex',
  );
  const bytes = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
  return `data:image/jpeg;base64,${bytes.toString('base64')}`;
}

/** Whether two colors are the same, but for the loss of a JPEG */
const near = (color: number[], other: number[]) =>
  color.every((value, i) => Math.abs(value - other[i]) <= 6);

describe('the images, decoded by the browser', () => {
  it('are all drawn, several large ones side by side', async () => {
    const page = await openMapPage(browser, bundle, CAMERA);
    // Whole, the eight of them take ten times the memory the images may
    const images: Placed[] = [];
    for (let i = 0; i < 8; i++) {
      images.push({
        id: `photo-${i}`,
        x: -225 + 150 * (i % 4),
        y: i < 4 ? -100 : 100,
        width: 140,
        height: 105,
        dataURL: await twoColors(page, {
          width: 4000,
          height: 3000,
          left: `rgb(${40 + i * 20}, 0, 200)`,
          right: '#00FF00',
          type: 'image/jpeg',
        }),
      });
    }
    const { failed, colors } = await drawImages(page, images);
    expect(failed).toEqual([]);
    images.forEach(({ id }, i) => {
      expect(near(colors[id].left, [40 + i * 20, 0, 200]), `${id}: ${colors[id].left}`).toBe(true);
    });
    await page.close();
  });

  it('lie as their EXIF orientation turns them, at any level', async () => {
    const page = await openMapPage(browser, bundle, CAMERA);
    const plain = { left: '#FF0000', right: '#0000FF', type: 'image/jpeg' };
    const source = turned(await twoColors(page, { width: 800, height: 400, ...plain }));
    // Turned, the red half is above the blue one
    const { colors } = await drawImages(page, [
      { id: 'small', x: -100, y: 0, width: 50, height: 100, dataURL: source },
      { id: 'large', x: 100, y: 0, width: 200, height: 400, dataURL: source },
    ]);
    await page.close();
    for (const { upper, lower } of [colors.small, colors.large]) {
      expect(near(upper, [255, 0, 0]), `upper: ${upper}`).toBe(true);
      expect(near(lower, [0, 0, 255]), `lower: ${lower}`).toBe(true);
    }
  });

  it.each([
    ['in a Worker', null, 0],
    [
      'on the thread of the page, where its policy allows no Worker of a blob: URL',
      "worker-src 'none'",
      1,
    ],
  ] as const)('are decoded %s', async (_name, policy, decodedHere) => {
    const page = await openMapPage(browser, bundle, CAMERA);
    const colorsOf = { left: '#FF0000', right: '#0000FF', type: 'image/webp' };
    const dataURL = await twoColors(page, { width: 1600, height: 1200, ...colorsOf });
    await page.evaluate((content) => {
      const decode = window.createImageBitmap;
      const counted = window as unknown as { decoded: number };
      counted.decoded = 0;
      window.createImageBitmap = ((...args: Parameters<typeof decode>) => {
        counted.decoded++;
        return decode(...args);
      }) as typeof decode;
      if (content === null) return;
      const meta = document.createElement('meta');
      meta.httpEquiv = 'Content-Security-Policy';
      meta.content = content;
      document.head.append(meta);
    }, policy);
    const place = { x: 0, y: 0, width: 160, height: 120 };
    const { failed, colors } = await drawImages(page, [{ id: 'image', dataURL, ...place }]);
    const decoded = await page.evaluate(() => (window as unknown as { decoded: number }).decoded);
    await page.close();
    expect(failed).toEqual([]);
    expect(near(colors.image.left, [255, 0, 0]), `${colors.image.left}`).toBe(true);
    expect(decoded).toBe(decodedHere);
  });

  it('come from a file provider when the document does not hold them', async () => {
    const page = await openMapPage(browser, bundle, CAMERA);
    const colorsOf = { left: '#FF0000', right: '#0000FF', type: 'image/webp' };
    const dataURL = await twoColors(page, { width: 1600, height: 1200, ...colorsOf });
    const place = { y: 0, width: 160, height: 120, isProvided: true };
    const { failed, colors } = await drawImages(page, [
      { id: 'given', x: -100, dataURL, ...place },
      { id: 'nowhere', x: 100, dataURL: null, ...place },
    ]);
    await page.close();
    expect(failed).toEqual(['nowhere']);
    expect(near(colors.given.left, [255, 0, 0]), `${colors.given.left}`).toBe(true);
    expect(colors.nowhere.left).toEqual([204, 204, 204]);
  });

  it('are gray boxes when the document has no file for them, and when they cannot be decoded', async () => {
    const page = await openMapPage(browser, bundle, CAMERA);
    // A header, and nothing of the picture
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000006400000064', 'hex');
    const { failed, colors } = await drawImages(page, [
      { id: 'missing', x: -100, y: 0, width: 100, height: 60, dataURL: null },
      {
        id: 'broken',
        x: 100,
        y: 0,
        width: 100,
        height: 60,
        dataURL: `data:image/png;base64,${png.toString('base64')}`,
      },
    ]);
    await page.close();
    expect(failed).toEqual(['broken']);
    for (const { left, upper } of [colors.missing, colors.broken]) {
      expect(left).toEqual([204, 204, 204]);
      expect(upper).toEqual([204, 204, 204]);
    }
  });
});
