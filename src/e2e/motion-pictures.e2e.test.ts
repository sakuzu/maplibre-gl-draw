// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures of a layer of many features turned and scaled by the sketch of an extension on the
 * flat map, by every kind of the rows: points, solid lines, areas, dashed and dotted lines, areas
 * with a dashed outline and Circles
 *
 * The sketch takes a set of motion: the program of the rows moves the points, the solid lines and
 * the areas, and the drawing packs the dashed and dotted rows and the Circles as the sketch draws
 * them (the fast path). With five extensions that name more features than are kept taking the
 * sets 3 to 7 first, the same sketch takes none, and every row is drawn as the sketch draws it
 * (the current path). The two pictures are the same within a pixel
 * (`unmatchedBetweenNeighbours`). The picture of the current path is the picture of the same
 * operation written with
 * `draw.features.rotate` and `scale` once the sketches are removed (every pixel of either has one
 * of the same color at most 1 pixel away in the other), as before the sets of motion: the rows of
 * a sketch of an extension without a set draw as they did.
 *
 * The layer is not selected: the frames of its rows are not the same on the two paths. Those of
 * the rows of a set are moved by the program of the frames (a box turned is drawn turned), those
 * of the rows moved by a sketch without a set are the horizontal boxes around the corners of their
 * boxes moved (`bulk-frames-unset.test.ts`), and the whole box of the selection is made otherwise
 * on each.
 *
 * With `DRAW_PICTURES_OUT` set to a folder, the pictures are written there
 * (`compare-pictures.ts`), as `motion/<operation>/<path>`.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  DrawDocument,
  Feature,
  Rotation,
  Scaling,
  SketchInput,
  TransformOperation,
} from '../index.js';
import { browserTimeout } from '../test-utils.js';
import { type Picture, unmatchedBetweenNeighbours, writePicture } from './compare-pictures.js';
import { type Bundle, bundlePage, type E2EWindow, launchBrowser, openMapPage } from './harness.js';
import { MAP_SETUPS } from './picture-scenes.js';

/** The frames the page draws at most before a picture, waiting for the drawing to finish */
const SETTLE_FRAMES = 300;

/** The size of the unit of the places, in CSS pixels of the map at the zoom of its camera */
const UNIT_PX = 28;

/** The features of the layer moved: more than an extension moves without a set */
const MANY = 1_100;

/** The sketches of extensions that take the sets 3 to 7 before the move of the current path */
const FILLERS = 5;

const OUT = process.env.DRAW_PICTURES_OUT;

const CAMERA = MAP_SETUPS.flat.camera;

/** A position `dx`, `dy` units from the center of the camera */
function at(dx: number, dy: number): [number, number] {
  const unit = (UNIT_PX * 360) / (512 * 2 ** CAMERA.zoom);
  return [CAMERA.center[0] + dx * unit, CAMERA.center[1] + dy * unit];
}

/** The kinds of the features of the layer moved, in turn */
const KINDS = ['point', 'line', 'area', 'dashed', 'dotted', 'dashedArea', 'circle'] as const;

/**
 * The document of the layer of many small features of every kind, and of a layer of more points
 * out of the view that the fillers name
 */
function motionDocument(): DrawDocument {
  const columns = 44;
  const cell = 0.45;
  const features: Feature[] = [];
  const feature = (
    id: string,
    layerId: string,
    type: string,
    geometry: Feature['geometry'],
    style: Feature['style'],
    properties: Record<string, unknown> = {},
  ) =>
    features.push({
      id,
      type,
      geometry,
      layerId,
      groupId: undefined,
      visible: true,
      locked: false,
      properties: { 'maplibre-gl-draw:createdZoom': CAMERA.zoom, ...properties },
      style,
    });
  for (let i = 0; i < MANY; i++) {
    const x = -10 + (i % columns) * cell;
    const y = -6 + Math.floor(i / columns) * cell;
    const id = `m${i}`;
    const d = 0.15;
    const ring = [
      at(x - d, y - d),
      at(x + d, y - d),
      at(x + d, y + d),
      at(x - d, y + d),
      at(x - d, y - d),
    ];
    const bent = [at(x - 0.18, y - 0.1), at(x, y + 0.12), at(x + 0.18, y - 0.1)];
    switch (KINDS[i % KINDS.length]) {
      case 'point':
        feature(
          id,
          'many',
          'Point',
          { type: 'Point', coordinates: at(x, y) },
          {
            pointColor: '#fb5607',
            pointRadius: 3,
          },
        );
        break;
      case 'line':
        feature(
          id,
          'many',
          'LineString',
          { type: 'LineString', coordinates: bent },
          {
            strokeColor: '#ff006e',
            strokeWidth: 2,
          },
        );
        break;
      case 'area':
        feature(
          id,
          'many',
          'Polygon',
          { type: 'Polygon', coordinates: [ring] },
          {
            fillColor: '#3a86ff',
            fillOpacity: 0.6,
            strokeColor: '#1b1b3a',
            strokeWidth: 1,
          },
        );
        break;
      case 'dashed':
      case 'dotted':
        feature(
          id,
          'many',
          'LineString',
          { type: 'LineString', coordinates: bent },
          {
            strokeColor: '#e11d48',
            strokeWidth: 2,
            lineStyle: KINDS[i % KINDS.length] as 'dashed' | 'dotted',
          },
        );
        break;
      case 'dashedArea':
        feature(
          id,
          'many',
          'Polygon',
          { type: 'Polygon', coordinates: [ring] },
          {
            fillColor: '#8338ec',
            fillOpacity: 0.4,
            strokeColor: '#1b1b3a',
            strokeWidth: 2,
            lineStyle: 'dashed',
          },
        );
        break;
      case 'circle':
        feature(
          id,
          'many',
          'Circle',
          { type: 'Point', coordinates: at(x, y) },
          {
            fillColor: '#06d6a0',
            fillOpacity: 0.6,
            strokeColor: '#1b1b3a',
            strokeWidth: 1,
          },
          { 'maplibre-gl-draw:radiusMeters': 25 },
        );
        break;
    }
  }
  for (let i = 0; i < 1_025; i++) {
    feature(
      `f${i}`,
      'filler',
      'Point',
      { type: 'Point', coordinates: at(2_000 + (i % 40), 2_000 + Math.floor(i / 40)) },
      {
        pointRadius: 2,
      },
    );
  }
  const layer = (id: string) => ({
    id,
    name: id,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
    items: features.filter((f) => f.layerId === id).map((f) => f.id),
  });
  return {
    version: '3.0.0',
    metadata: { title: 'motion' },
    layerOrder: ['many', 'filler'],
    layers: [layer('many'), layer('filler')],
    features,
  };
}

/** The operations of the scenes: a turn, and a scaling of other factors along the east and north */
const OPERATIONS: ReadonlyArray<readonly [string, TransformOperation]> = [
  ['rotate', { kind: 'rotate', center: at(0, 0), counterclockwiseDegrees: 8 }],
  [
    'scale',
    { kind: 'scale', center: at(0, 0), eastFactor: 1.25, northFactor: 0.85, sizeFactor: 1.1 },
  ],
];

let browser: Browser;
let bundle: Bundle;
let page: Page;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
  page = await openMapPage(browser, bundle, CAMERA);
}, browserTimeout(90_000));

afterAll(async () => {
  await page?.close();
  await browser?.close();
});

/** Reads the pixels of the page once the drawing has finished */
async function capture(): Promise<Picture> {
  const { width, height, base64 } = await page.evaluate(
    async ({ frames }) => {
      const { draw, map } = window as unknown as E2EWindow;
      const frame = (): Promise<void> =>
        new Promise((resolve) => requestAnimationFrame(() => resolve()));
      for (let i = 0; ; i++) {
        if (i >= 2 && !draw.hasPendingWork() && map.loaded()) break;
        if (i >= frames) throw new Error('the drawing did not finish');
        map.triggerRepaint();
        await frame();
      }
      return new Promise<{ width: number; height: number; base64: string }>((resolve) => {
        map.once('render', () => {
          const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const w = gl.drawingBufferWidth;
          const h = gl.drawingBufferHeight;
          const pixels = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          let text = '';
          for (let i = 0; i < pixels.length; i += 0x8000) {
            text += String.fromCharCode(...pixels.subarray(i, i + 0x8000));
          }
          resolve({ width: w, height: h, base64: btoa(text) });
        });
        map.triggerRepaint();
      });
    },
    { frames: SETTLE_FRAMES },
  );
  return { width, height, pixels: Buffer.from(base64, 'base64') };
}

/**
 * The pixels of either picture that have no pixel of the same color (within 1 level a channel)
 * at most 1 pixel away in the other: each picture widened by 1 pixel holds every pixel of the
 * other
 */
function unmatchedWithinOnePixel(a: Picture, b: Picture): number {
  if (a.width !== b.width || a.height !== b.height) return a.width * a.height;
  const offset = (x: number, y: number) => (y * a.width + x) * 4;
  const same = (p: Uint8Array, i: number, q: Uint8Array, j: number) =>
    Math.abs((p[i] as number) - (q[j] as number)) <= 1 &&
    Math.abs((p[i + 1] as number) - (q[j + 1] as number)) <= 1 &&
    Math.abs((p[i + 2] as number) - (q[j + 2] as number)) <= 1 &&
    Math.abs((p[i + 3] as number) - (q[j + 3] as number)) <= 1;
  let unmatched = 0;
  for (const [p, q] of [
    [a.pixels, b.pixels],
    [b.pixels, a.pixels],
  ] as const) {
    for (let y = 0; y < a.height; y++) {
      for (let x = 0; x < a.width; x++) {
        const i = offset(x, y);
        let found = false;
        for (let dy = -1; dy <= 1 && !found; dy++) {
          for (let dx = -1; dx <= 1 && !found; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= a.width || ny >= a.height) continue;
            found = same(p, i, q, offset(nx, ny));
          }
        }
        if (!found) unmatched++;
      }
    }
  }
  return unmatched;
}

/** Loads the document again and adds sketches */
async function take(sketches: SketchInput[]): Promise<Picture> {
  await page.evaluate(
    async ({ document, sketches }) => {
      const { draw } = window as unknown as E2EWindow;
      for (const sketch of draw.sketches.list()) {
        if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
      }
      draw.setMode('select');
      draw.selection.clear();
      if (!(await draw.document.load(document as DrawDocument))) {
        throw new Error('the document of the scene was not loaded');
      }
      for (const sketch of sketches) draw.sketches.add(sketch as SketchInput);
    },
    { document: motionDocument(), sketches },
  );
  return capture();
}

/** Loads the document again and writes the operation to the layer moved */
async function written(operation: TransformOperation): Promise<Picture> {
  await page.evaluate(
    async ({ document, operation }) => {
      const { draw } = window as unknown as E2EWindow;
      for (const sketch of draw.sketches.list()) {
        if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
      }
      draw.setMode('select');
      draw.selection.clear();
      if (!(await draw.document.load(document as DrawDocument))) {
        throw new Error('the document of the scene was not loaded');
      }
      const target = { layerIds: ['many'] };
      const { kind, ...values } = operation;
      const counts =
        kind === 'rotate'
          ? await draw.features.rotate(target, values as Rotation)
          : await draw.features.scale(target, values as Scaling);
      if (!counts) throw new Error('the operation was refused');
      await draw.waitForWrites();
    },
    { document: motionDocument(), operation },
  );
  return capture();
}

describe('the pictures of many features of every kind turned and scaled on the flat map', () => {
  for (const [name, operation] of OPERATIONS) {
    it(`are the same moved by a set of motion as drawn by the sketch, and as written: ${name}`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const move: SketchInput = {
        id: 'move',
        edit: { kind: 'transform', target: { layerIds: ['many'] }, operation },
      };
      const fillers: SketchInput[] = Array.from({ length: FILLERS }, (_, k) => ({
        id: `filler-${k}`,
        edit: {
          kind: 'transform',
          target: { layerIds: ['filler'] },
          operation: { kind: 'translate', from: at(0, 0), to: at(0, 0) },
        },
      }));
      const still = await take([]);
      const fast = await take([move]);
      const current = await take([...fillers, move]);
      const done = await written(operation);
      if (OUT) {
        await writePicture(OUT, `motion/${name}/fast`, fast);
        await writePicture(OUT, `motion/${name}/current`, current);
        await writePicture(OUT, `motion/${name}/written`, done);
      }
      // The comparison tells the operation apart
      expect(unmatchedBetweenNeighbours(fast, still)).toBeGreaterThan(1_000);
      expect(unmatchedBetweenNeighbours(fast, current)).toBe(0);
      expect(unmatchedWithinOnePixel(current, done)).toBe(0);
    });
  }
});
