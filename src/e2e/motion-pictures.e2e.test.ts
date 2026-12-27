// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures of a layer of many features moved, turned and scaled by the sketch of an extension
 * on the flat map, by every kind of the rows: points, solid lines, areas and Circles, and dashed and
 * dotted lines and areas with a dashed outline
 *
 * The sketch takes a set of motion, and the program of the rows moves every row (the fast path):
 * a Circle by its center, its ring placed about it not turned and sized as the write sizes it, and
 * a dashed row with its pattern cut by the lengths it was packed with, times the factor of a
 * uniform scaling. With five extensions that name more features than are kept taking the sets 3
 * to 7 first, the same sketch takes none, and every row is drawn as the sketch draws it (the
 * current path). The picture of the current path is the picture of the same operation written
 * with `draw.features.translate`, `rotate` and `scale` once the sketches are removed, within the
 * same few levels as below, as before the sets of motion: the rows of a sketch of an extension
 * without a set draw as they did. The write goes in parts, and a frame between two of them may pack
 * the chunk from the center of a box around the rows before and after the move: float32 rounds the
 * positions from there otherwise, by a small part of a pixel, which the rasterizer can turn into up
 * to 11 levels at the edge of a line (measured). That is a few pixels only (at most 60 measured, of
 * 64 origins), so the pixels without the same color within a pixel are counted too
 * (`ROUNDED_PIXELS`): a write that places every row 0.02 of a pixel off leaves more than 30,000.
 *
 * The points, the solid lines, the areas and the Circles of the two paths are the same within a
 * pixel: every pixel of either within 16 levels of the colors the other takes at most 1 pixel away
 * (`offBetweenNeighbours`). The positions of the two paths differ by hundredths of a pixel (float32
 * on the GPU against float64 on the CPU), which an edge lying on the border of two pixels turns
 * into a few levels its neighbours do not take; an edge a pixel off is off by far more. The
 * pattern of a dashed row on the fast path slides along the row under a rotation, a scaling of
 * other factors along the east and the north, and a move far (the user's decision 9): its dashes
 * are compared with the rows drawn solid on the current path, every pixel the dashes draw within a
 * pixel of one the solid rows draw. Under a uniform scaling and a short move the pattern slides by
 * hundredths of a pixel at most: a dash that ends on the border of a pixel may end a pixel on, and
 * the two paths differ in a few pixels.
 *
 * The layer is not selected: the frames of its rows are not the same on the two paths. Those of
 * the rows of a set are moved by the program of the frames (a box turned is drawn turned), those
 * of the rows moved by a sketch without a set are the horizontal boxes around the corners of their
 * boxes moved (`bulk-frames-unset.test.ts`), and the whole box of the selection is made otherwise
 * on each.
 *
 * And the pictures of the whole world on the flat map (zoom 0: the map of 640 pixels shows more
 * than half a turn east and west of the center of the camera only below about zoom 0.3), a layer
 * of rows more than a quarter turn east and west of the center and of lines across the
 * antimeridian (their longitudes held past 180 degrees, as the write keeps them) moved east by a
 * set: the program of the rows draws a position moved more than a quarter turn from the center
 * by the arctangent of both values (`rowAngle`), and one moved more than half a turn from it at the
 * longitude written, not on the other side of the world. The two paths are the same within a
 * pixel, as above. So are they for the same rows turned a third of a turn about a point far from
 * the center of the camera (turned back first, so that no two rows meet once turned): the
 * longitude of each row is taken as the write takes it, nearest the one it had, not nearest that
 * plus how far the center of the camera is moved.
 *
 * And the pictures of the whole world after the antimeridian: a layer of rows on both sides of it is
 * opened on it at zoom 14, so that its chunk is built again about an origin just past 180 degrees and
 * the rows at 175 degrees west are packed a turn from their longitudes, then seen whole at zoom 0.
 * It draws the picture of the same document opened there, whose chunk is packed about
 * another origin, still and moved by a set. And the frames of its rows moved, drawn around the
 * extents the edge pass writes from that origin, hold the rows where the write puts them, on both
 * sides, those packed on another turn than the origin is read on included: past half a turn from the
 * center of the camera a position is written only on a view this far (`farPositionsHeld`).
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
  Translation,
} from '../index.js';
import { applyBuiltInTransform } from '../shared/math/enu-transform.js';
import { testTimeout } from '../test-utils.js';
import { type Picture, unmatchedBetweenNeighbours, writePicture } from './compare-pictures.js';
import { type Bundle, bundlePage, type E2EWindow, launchBrowser, openMapPage } from './harness.js';
import {
  type Box,
  boxOf,
  diamond,
  edgesApart,
  frameMask,
  type Position,
  pixelsApart,
} from './motion-scenes.js';
import { MAP_SETUPS } from './picture-scenes.js';
import { type RowsDraw, rowsDraws, watchRowsDraws } from './rows-draws.js';

/** The frames the page draws at most before a picture, waiting for the drawing to finish */
const SETTLE_FRAMES = 300;

/** The size of the unit of the places, in CSS pixels of the map at the zoom of its camera */
const UNIT_PX = 28;

/** The features of the layer moved, of each document: more than an extension moves without a set */
const MANY = 1_100;

/** The levels a channel of the fast path may lie off the colors of the current path about it */
const LEVELS = 16;

/**
 * The pixels the rounding of another origin may leave without the same color within a pixel (at most
 * 60 measured)
 */
const ROUNDED_PIXELS = 200;

/** The pixels of dashes the fast path may draw otherwise than the current path, the pattern kept */
const DASH_ENDS = 10;

/** The sketches of extensions that take the sets 3 to 7 before the move of the current path */
const FILLERS = 5;

const OUT = process.env.DRAW_PICTURES_OUT;

const CAMERA = MAP_SETUPS.flat.camera;

/** A position `dx`, `dy` units from the center of the camera */
function at(dx: number, dy: number): [number, number] {
  const unit = (UNIT_PX * 360) / (512 * 2 ** CAMERA.zoom);
  return [CAMERA.center[0] + dx * unit, CAMERA.center[1] + dy * unit];
}

/** The kinds of the features of the layer moved */
type Kind = 'point' | 'line' | 'area' | 'circle' | 'dashed' | 'dotted' | 'dashedArea';

/** The kinds a set moves as the sketch draws them, in turn */
const SOLID_KINDS: readonly Kind[] = ['point', 'line', 'area', 'circle'];

/** The dashed and dotted kinds, whose pattern may slide, in turn */
const DASHED_KINDS: readonly Kind[] = ['dashed', 'dotted', 'dashedArea'];

/**
 * The document of the layer of many small features of the kinds given, in turn, and of a layer of
 * more points out of the view that the fillers name
 *
 * @param solid Draws the dashed and dotted kinds solid (the line where their dashes lie)
 */
function motionDocument(kinds: readonly Kind[], solid = false): DrawDocument {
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
  for (let i = 0; i < (kinds.length > 0 ? MANY : 0); i++) {
    const kind = kinds[i % kinds.length] as Kind;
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
    switch (kind) {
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
            lineStyle: solid ? 'solid' : (kind as 'dashed' | 'dotted'),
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
            lineStyle: solid ? 'solid' : 'dashed',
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

/**
 * The operations of the scenes: a move, a turn, a scaling of other factors along the east and the
 * north, and a uniform scaling; whether the pattern of a dashed row may slide under it
 */
const OPERATIONS: ReadonlyArray<readonly [string, TransformOperation, boolean]> = [
  ['translate', { kind: 'translate', from: at(0, 0), to: at(3, -2) }, false],
  ['rotate', { kind: 'rotate', center: at(0, 0), counterclockwiseDegrees: 8 }, true],
  [
    'scale',
    { kind: 'scale', center: at(0, 0), eastFactor: 1.25, northFactor: 0.85, sizeFactor: 1.1 },
    true,
  ],
  [
    'scale-uniformly',
    { kind: 'scale', center: at(0, 0), eastFactor: 1.25, northFactor: 1.25, sizeFactor: 1.25 },
    false,
  ],
];

let browser: Browser;
let bundle: Bundle;
let page: Page;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
  page = await openMapPage(browser, bundle, CAMERA);
}, testTimeout(90_000));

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

/**
 * The pixels of either picture with a channel more than `levels` off the range the other takes in
 * the 3 by 3 pixels around: `unmatchedBetweenNeighbours` with room for a few levels
 */
function offBetweenNeighbours(a: Picture, b: Picture, levels: number): number {
  if (a.width !== b.width || a.height !== b.height) return a.width * a.height;
  const { width, height } = a;
  let off = 0;
  for (const [p, q] of [
    [a.pixels, b.pixels],
    [b.pixels, a.pixels],
  ] as const) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        let out = false;
        for (let c = 0; c < 4 && !out; c++) {
          let low = 255;
          let high = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const nx = x + dx;
              const ny = y + dy;
              if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
              const v = q[(ny * width + nx) * 4 + c] as number;
              low = Math.min(low, v);
              high = Math.max(high, v);
            }
          }
          const v = p[i + c] as number;
          out = v < low - levels || v > high + levels;
        }
        if (out) off++;
      }
    }
  }
  return off;
}

/**
 * The pixels of `part` that differ from `blank` with no pixel that differs from `blank` at most 1
 * pixel away in `whole`: what `part` draws off what `whole` draws
 */
function drawnOff(part: Picture, whole: Picture, blank: Picture): number {
  if (part.width !== whole.width || part.height !== whole.height) return part.width * part.height;
  const { width, height } = part;
  const drawn = (p: Picture, i: number) =>
    Math.abs((p.pixels[i] as number) - (blank.pixels[i] as number)) > 1 ||
    Math.abs((p.pixels[i + 1] as number) - (blank.pixels[i + 1] as number)) > 1 ||
    Math.abs((p.pixels[i + 2] as number) - (blank.pixels[i + 2] as number)) > 1 ||
    Math.abs((p.pixels[i + 3] as number) - (blank.pixels[i + 3] as number)) > 1;
  let off = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!drawn(part, (y * width + x) * 4)) continue;
      let found = false;
      for (let dy = -1; dy <= 1 && !found; dy++) {
        for (let dx = -1; dx <= 1 && !found; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          found = drawn(whole, (ny * width + nx) * 4);
        }
      }
      if (!found) off++;
    }
  }
  return off;
}

/** Loads a document again and adds sketches */
async function take(document: DrawDocument, sketches: SketchInput[]): Promise<Picture> {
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
    { document, sketches },
  );
  return capture();
}

/** Loads a document again and writes the operation to the layer moved */
async function written(document: DrawDocument, operation: TransformOperation): Promise<Picture> {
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
        kind === 'translate'
          ? await draw.features.translate(target, values as Translation)
          : kind === 'rotate'
            ? await draw.features.rotate(target, values as Rotation)
            : await draw.features.scale(target, values as Scaling);
      if (!counts) throw new Error('the operation was refused');
      await draw.waitForWrites();
    },
    { document, operation },
  );
  return capture();
}

/** The sketch of the move of the layer, and the fillers that take the sets 3 to 7 before it */
function sketchesOf(operation: TransformOperation): { move: SketchInput; fillers: SketchInput[] } {
  return {
    move: { id: 'move', edit: { kind: 'transform', target: { layerIds: ['many'] }, operation } },
    fillers: Array.from({ length: FILLERS }, (_, k) => ({
      id: `filler-${k}`,
      edit: {
        kind: 'transform',
        target: { layerIds: ['filler'] },
        operation: { kind: 'translate', from: at(0, 0), to: at(0, 0) },
      },
    })),
  };
}

describe('the pictures of many features moved, turned and scaled on the flat map', () => {
  for (const [name, operation] of OPERATIONS) {
    it(`are the same moved by a set of motion as drawn by the sketch, and as written: ${name}`, {
      timeout: testTimeout(180_000),
    }, async () => {
      const document = motionDocument(SOLID_KINDS);
      const { move, fillers } = sketchesOf(operation);
      const still = await take(document, []);
      const fast = await take(document, [move]);
      const current = await take(document, [...fillers, move]);
      const done = await written(document, operation);
      if (OUT) {
        await writePicture(OUT, `motion/${name}/fast`, fast);
        await writePicture(OUT, `motion/${name}/current`, current);
        await writePicture(OUT, `motion/${name}/written`, done);
      }
      // The comparison tells the operation apart
      expect(unmatchedBetweenNeighbours(fast, still)).toBeGreaterThan(1_000);
      expect(offBetweenNeighbours(fast, still, LEVELS)).toBeGreaterThan(1_000);
      expect(offBetweenNeighbours(fast, current, LEVELS)).toBe(0);
      expect(offBetweenNeighbours(current, done, LEVELS)).toBe(0);
      expect(unmatchedWithinOnePixel(current, done)).toBeLessThan(ROUNDED_PIXELS);
    });
  }

  for (const [name, operation, slides] of OPERATIONS) {
    it(`draw the dashes moved by a set of motion on the rows drawn by the sketch: ${name}`, {
      timeout: testTimeout(180_000),
    }, async () => {
      const document = motionDocument(DASHED_KINDS);
      const { move, fillers } = sketchesOf(operation);
      const blank = await take(motionDocument([]), []);
      const still = await take(document, []);
      const fast = await take(document, [move]);
      const current = await take(document, [...fillers, move]);
      const solid = await take(motionDocument(DASHED_KINDS, true), [...fillers, move]);
      const done = await written(document, operation);
      if (OUT) {
        await writePicture(OUT, `motion/${name}/dashed-fast`, fast);
        await writePicture(OUT, `motion/${name}/dashed-current`, current);
        await writePicture(OUT, `motion/${name}/dashed-solid`, solid);
        await writePicture(OUT, `motion/${name}/dashed-written`, done);
      }
      expect(unmatchedBetweenNeighbours(fast, still)).toBeGreaterThan(1_000);
      // The dashes lie on the rows: within a pixel of the rows drawn solid
      expect(drawnOff(fast, solid, blank)).toBe(0);
      expect(drawnOff(current, solid, blank)).toBe(0);
      // Where the pattern does not slide, the two paths draw the same but for the ends of a few
      // dashes
      if (!slides) expect(unmatchedBetweenNeighbours(fast, current)).toBeLessThanOrEqual(DASH_ENDS);
      expect(offBetweenNeighbours(current, done, LEVELS)).toBe(0);
      expect(unmatchedWithinOnePixel(current, done)).toBeLessThan(ROUNDED_PIXELS);
    });
  }
});

/** The camera of the whole world */
const WORLD = { center: [0, 0] as [number, number], zoom: 0 };

/** The latitude `y` pixels north of the equator, at zoom 0 */
function latitudeAt(y: number): number {
  return (Math.atan(Math.sinh((y * 2 * Math.PI) / 512)) * 180) / Math.PI;
}

/** Positions moved by an operation as the write moves them (`applyBuiltInTransform`) */
function movedBy(positions: readonly number[][], operation: TransformOperation): number[][] {
  const n = positions.length;
  const coordinates = new Float64Array(n * 2);
  positions.forEach((position, i) => {
    coordinates.set(position.slice(0, 2), i * 2);
  });
  const output = {
    coordinates: new Float64Array(n * 2),
    rotationDegrees: null,
    bearingDegrees: null,
    size: null,
  };
  applyBuiltInTransform(
    operation,
    {
      operationId: 1,
      featureCount: n,
      coordinates,
      valuesPerPosition: 2,
      positionStarts: Int32Array.from({ length: n + 1 }, (_, i) => i),
      rotationDegrees: null,
      bearingDegrees: null,
      size: null,
      isScaledUniformly: null,
    },
    output,
  );
  return positions.map((_, i) => [output.coordinates[i * 2], output.coordinates[i * 2 + 1]]);
}

/**
 * The document of a layer of rows more than a quarter turn east and west of the center of the
 * camera of the whole world, and of lines across the antimeridian held past 180 degrees, and of
 * the layer of points the fillers name
 *
 * @param back An operation the rows of the layer are moved by first (each position on its own):
 *   the inverse of the one a scene moves them by, so that they are moved to the rows above, which
 *   no two meet
 */
function worldDocument(back?: TransformOperation): DrawDocument {
  const features: Feature[] = [];
  const feature = (
    id: string,
    layerId: string,
    type: string,
    geometry: Feature['geometry'],
    style: Feature['style'],
  ) =>
    features.push({
      id,
      type,
      geometry:
        back && layerId === 'many'
          ? geometry.type === 'Point'
            ? { type: 'Point', coordinates: movedBy([geometry.coordinates], back)[0] as number[] }
            : geometry.type === 'LineString'
              ? { type: 'LineString', coordinates: movedBy(geometry.coordinates, back) }
              : geometry
          : geometry,
      layerId,
      groupId: undefined,
      visible: true,
      locked: false,
      properties: { 'maplibre-gl-draw:createdZoom': WORLD.zoom },
      style,
    });
  for (let k = 0; k < 6; k++) {
    const lat = -45 + k * 16;
    feature(
      `a${k}`,
      'many',
      'LineString',
      {
        type: 'LineString',
        coordinates: [
          [150, lat],
          [168, lat + 6],
          [186, lat],
          [196, lat + 5],
        ],
      },
      { strokeColor: '#ff006e', strokeWidth: 2 },
    );
  }
  // A grid of rows 13 pixels apart west of the lines, from 175 degrees west to 135 east, so that
  // no two rows meet: those more than 90 degrees east and west of the center among them
  for (let i = 0; features.length < MANY; i++) {
    const lng = -175 + (i % 34) * 9.4;
    const lat = latitudeAt((Math.floor(i / 34) - 16) * 12);
    if (i % 4 === 0) {
      feature(
        `m${i}`,
        'many',
        'LineString',
        {
          type: 'LineString',
          coordinates: [
            [lng, lat],
            [lng + 3, lat],
          ],
        },
        { strokeColor: '#3a86ff', strokeWidth: 2 },
      );
    } else {
      feature(
        `m${i}`,
        'many',
        'Point',
        { type: 'Point', coordinates: [lng, lat] },
        { pointColor: '#fb5607', pointRadius: 2 },
      );
    }
  }
  for (let i = 0; i < 1_025; i++) {
    feature(
      `f${i}`,
      'filler',
      'Point',
      { type: 'Point', coordinates: [-20 + (i % 40) * 0.05, -83 + Math.floor(i / 40) * 0.02] },
      { pointRadius: 2 },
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
    metadata: { title: 'motion of the whole world' },
    layerOrder: ['many', 'filler'],
    layers: [layer('many'), layer('filler')],
    features,
  };
}

describe('the pictures of rows moved far from the center of the camera on the flat map', () => {
  beforeAll(async () => {
    await page.evaluate((camera) => (window as unknown as E2EWindow).map.jumpTo(camera), WORLD);
  });

  afterAll(async () => {
    await page.evaluate((camera) => (window as unknown as E2EWindow).map.jumpTo(camera), CAMERA);
  });

  it('are the same moved by a set of motion as drawn by the sketch, and as written', {
    timeout: testTimeout(180_000),
  }, async () => {
    const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [3, -2] };
    const document = worldDocument();
    const { move, fillers } = sketchesOf(operation);
    const still = await take(document, []);
    const fast = await take(document, [move]);
    const current = await take(document, [...fillers, move]);
    const done = await written(document, operation);
    if (OUT) {
      await writePicture(OUT, 'motion/world/fast', fast);
      await writePicture(OUT, 'motion/world/current', current);
      await writePicture(OUT, 'motion/world/written', done);
    }
    // The comparison tells the move apart
    expect(unmatchedBetweenNeighbours(fast, still)).toBeGreaterThan(1_000);
    expect(offBetweenNeighbours(fast, current, LEVELS)).toBe(0);
    expect(offBetweenNeighbours(current, done, LEVELS)).toBe(0);
    expect(unmatchedWithinOnePixel(current, done)).toBeLessThan(ROUNDED_PIXELS);
  });

  it('are the same turned about a center far from the center of the camera, and as written', {
    timeout: testTimeout(180_000),
  }, async () => {
    // A third of a turn about a point 40 degrees west of the center of the camera: the center of
    // the camera is moved from 63 degrees west and 34 south, and the write takes the longitude of
    // each row nearest the one it had (not nearest that plus the 63 degrees the center moves).
    // The rows are turned back first, so that they are turned to the rows of the whole world
    const center: [number, number] = [-40, 0];
    const operation: TransformOperation = { kind: 'rotate', center, counterclockwiseDegrees: 120 };
    const document = worldDocument({ kind: 'rotate', center, counterclockwiseDegrees: -120 });
    const { move, fillers } = sketchesOf(operation);
    const still = await take(document, []);
    const fast = await take(document, [move]);
    const current = await take(document, [...fillers, move]);
    const done = await written(document, operation);
    if (OUT) {
      await writePicture(OUT, 'motion/world-turn/fast', fast);
      await writePicture(OUT, 'motion/world-turn/current', current);
      await writePicture(OUT, 'motion/world-turn/written', done);
    }
    expect(unmatchedBetweenNeighbours(fast, still)).toBeGreaterThan(1_000);
    expect(offBetweenNeighbours(fast, current, LEVELS)).toBe(0);
    expect(offBetweenNeighbours(current, done, LEVELS)).toBe(0);
    expect(unmatchedWithinOnePixel(current, done)).toBeLessThan(ROUNDED_PIXELS);
  });
});

/** The camera on the antimeridian the layer is opened from: just east of it */
const ACROSS = { center: [-179.995, 0] as [number, number], zoom: 14 };

/** The points of the layer out of the view: with them more than 1,024 features are selected */
const ACROSS_PADS = 1_080;

/**
 * The color of the frames of the rows moved (green), and their width and margin (CSS pixels): of a
 * width of 1, a line that lies half on each of two pixels is at the least color `frameMask` takes
 */
const FRAME = { width: 2, margin: 2, color: '#00c800' } as const;

/**
 * The document of a layer of rows on both sides of the antimeridian: lines held from 172 to 188
 * degrees, areas and points at 175 degrees east (`e...`) and west (`w...`), and points at 179 degrees
 * west. These put the middle of the layer, which its chunk is packed about when it is built first,
 * within half a turn of the rows at 175 degrees west: they are packed on their longitudes then, and
 * a turn on once the chunk is built about the antimeridian. And points out of the view of the
 * whole world, to the south
 */
function acrossDocument(): DrawDocument {
  const features: Feature[] = [];
  const add = (id: string, geometry: Feature['geometry'], style: Feature['style']) =>
    features.push({
      id,
      type: geometry.type,
      geometry,
      layerId: 'many',
      groupId: undefined,
      visible: true,
      locked: false,
      properties: { 'maplibre-gl-draw:createdZoom': WORLD.zoom },
      style,
    });
  const area = { fillColor: '#3a86ff', fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 1 };
  const point = { pointColor: '#fb5607', pointRadius: 3 };
  for (let i = 0; i < 6; i++) {
    const lat = -60 + i * 22;
    for (const [side, lng] of [
      ['e', 175],
      ['w', -175],
    ] as const) {
      add(`${side}a${i}`, diamond([lng, lat], 3), area);
      add(`${side}p${i}`, { type: 'Point', coordinates: [lng, lat + 8] }, point);
    }
    const line: Position[] = [
      [172, lat + 13],
      [180, lat + 16],
      [188, lat + 13],
    ];
    add(
      `l${i}`,
      { type: 'LineString', coordinates: line },
      { strokeColor: '#ff006e', strokeWidth: 2 },
    );
    add(`x${i}`, { type: 'Point', coordinates: [-179, lat + 8] }, point);
  }
  for (let i = 0; i < ACROSS_PADS; i++) {
    const at: Position = [-20 + (i % 40), -84.9 + Math.floor(i / 40) * 0.01];
    add(`q${i}`, { type: 'Point', coordinates: at }, { pointRadius: 2 });
  }
  return {
    version: '3.0.0',
    metadata: { title: 'both sides of the antimeridian' },
    layerOrder: ['many'],
    layers: [
      {
        id: 'many',
        name: 'many',
        visible: true,
        locked: false,
        opacity: 1,
        styleRule: undefined,
        metadata: undefined,
        items: features.map((f) => f.id),
      },
    ],
    features,
  };
}

/** The positions of a feature of the layer on both sides of the antimeridian */
function positionsOf({ geometry }: Feature): number[][] {
  if (geometry.type === 'Point') return [geometry.coordinates];
  if (geometry.type === 'LineString') return geometry.coordinates;
  return (geometry as GeoJSON.Polygon).coordinates.flat();
}

describe('the pictures of the whole world after the antimeridian', () => {
  const document = acrossDocument();
  /** The rows in view, by their IDs: the first rows of the layer */
  const shapes = document.features.filter(({ id }) => !id.startsWith('q'));
  const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [6, -2] };
  const { move } = sketchesOf(operation);

  /** Moves the camera, as in one step */
  const jump = (camera: { center: [number, number]; zoom: number }) =>
    page.evaluate((to) => (window as unknown as E2EWindow).map.jumpTo(to), camera);

  /** Adds the sketch that moves the layer */
  const add = () =>
    page.evaluate((sketch) => {
      (window as unknown as E2EWindow).draw.sketches.add(sketch as SketchInput);
    }, move);

  /** Selects the features of the layer (none), the frames of each in a color of their own */
  const select = (ids: readonly string[]) =>
    page.evaluate(
      ({ ids, style: { width, margin, color } }) => {
        const { draw } = window as unknown as E2EWindow;
        draw.options.update({
          selectionStyle: {
            ...draw.options.get().selectionStyle,
            boundingBox: { stroke: { width, color, opacity: 1, lineStyle: 'solid' }, margin },
          },
        });
        draw.selection.set('feature', [...ids]);
      },
      { ids, style: FRAME },
    );

  /** The picture of the page, and the draws of the rows of its last frames */
  const drawn = async (): Promise<{ picture: Picture; draws: RowsDraw[] }> => {
    await capture();
    await watchRowsDraws(page);
    const picture = await capture();
    return { picture, draws: await rowsDraws(page) };
  };

  /** The turn each row in view is packed on, by its ID */
  const turnsOf = ({ turns }: RowsDraw): Map<string, number> =>
    new Map(shapes.map(({ id }, i) => [id, turns[i] as number]));

  /**
   * Checks the draws of a picture: one chunk of every row, drawn once for the whole world, about an
   * origin and with the turns of the areas and the points at 175 degrees given
   */
  function expectPacked(
    draws: readonly RowsDraw[],
    moved: boolean,
    origin: readonly [number, number],
    turns: { readonly e: number; readonly w: number },
  ): void {
    expect(draws.length).toBeGreaterThan(0);
    for (const draw of draws) {
      expect(draw).toMatchObject({ rows: document.features.length, mode: 'once', side: 0, moved });
      expect(draw.origin).toBeGreaterThan(origin[0]);
      expect(draw.origin).toBeLessThan(origin[1]);
      for (const [id, turn] of turnsOf(draw)) {
        const side = id[0];
        if (side === 'e' || side === 'w') expect(turn, id).toBe(turns[side]);
      }
    }
  }

  /** Just past 180 degrees: an origin at 180 or west of it is read on the turn of the camera at 0 */
  const PAST: [number, number] = [180, 180.02];

  /**
   * Opens the document on the antimeridian, with features selected, until its chunk is built about
   * an origin there and drawn on both sides. The camera moved before that would leave the chunk
   * about the middle of the layer, where it is packed first
   */
  async function open(ids: readonly string[] = []): Promise<void> {
    await jump(ACROSS);
    await take(document, []);
    await select(ids);
    const { draws } = await drawn();
    expect(new Set(draws.map(({ side }) => side))).toEqual(new Set([-1, 1]));
    for (const { mode, origin } of draws) {
      expect(mode).toBe('copies');
      expect(origin).toBeGreaterThan(PAST[0]);
      expect(origin).toBeLessThan(PAST[1]);
    }
  }

  beforeAll(async () => {
    // The instance of the page is made again with the engine kept, to read the extents from
    await page.evaluate(() => {
      const w = window as unknown as {
        draw: { destroy(): void };
        map: unknown;
        e2e: {
          internals: {
            createDrawWithEngine: (map: unknown) => {
              draw: { destroy(): void };
              readMotionExtents: unknown;
            };
          };
        };
        readMotionExtents: unknown;
      };
      w.draw.destroy();
      const made = w.e2e.internals.createDrawWithEngine(w.map);
      w.draw = made.draw;
      w.readMotionExtents = made.readMotionExtents;
    });
  });

  it('are those of the document opened on the whole world, still and moved by a set', {
    timeout: testTimeout(180_000),
  }, async () => {
    await jump(WORLD);
    await take(document, []);
    const world = await drawn();
    await add();
    const worldMoved = await drawn();

    await open();
    await jump(WORLD);
    const out = await drawn();
    await add();
    const outMoved = await drawn();
    if (OUT) {
      await writePicture(OUT, 'motion/across-out/still', out.picture);
      await writePicture(OUT, 'motion/across-out/moved', outMoved.picture);
      await writePicture(OUT, 'motion/across-world/still', world.picture);
      await writePicture(OUT, 'motion/across-world/moved', worldMoved.picture);
    }
    // Opened on the whole world, the rows at 175 degrees are packed on their longitudes, about the
    // middle of the layer. Opened on the antimeridian, those west of it are packed a turn on
    expectPacked(world.draws, false, [0, 10], { e: 0, w: 0 });
    expectPacked(worldMoved.draws, true, [0, 10], { e: 0, w: 0 });
    expectPacked(out.draws, false, PAST, { e: 0, w: 1 });
    expectPacked(outMoved.draws, true, PAST, { e: 0, w: 1 });
    // The comparison tells the move apart
    expect(unmatchedBetweenNeighbours(world.picture, worldMoved.picture)).toBeGreaterThan(1_000);
    expect(unmatchedBetweenNeighbours(out.picture, world.picture)).toBe(0);
    expect(unmatchedBetweenNeighbours(outMoved.picture, worldMoved.picture)).toBe(0);
  });

  it('frame the rows moved where the write puts them, on both sides of it', {
    timeout: testTimeout(180_000),
  }, async () => {
    const ids = document.features.map((f) => f.id);
    await jump(WORLD);
    await written(document, operation);
    await select(ids);
    const framed = await drawn();

    await open(ids);
    await jump(WORLD);
    await capture();
    await add();
    const { picture, draws } = await drawn();
    const extents = await page.evaluate(() =>
      (
        window as unknown as {
          readMotionExtents: (layerId: string) => {
            anchor: [number, number] | null;
            rows: Record<string, Box | null>;
            far: string[];
          } | null;
        }
      ).readMotionExtents('many'),
    );
    await select([]);
    if (OUT) {
      await writePicture(OUT, 'motion/across-frames/moved', picture);
      await writePicture(OUT, 'motion/across-frames/written', framed.picture);
    }
    expectPacked(draws, true, PAST, { e: 0, w: 1 });
    if (!extents?.anchor) throw new Error('the instance has no extents');
    // The origin is read a turn back, near A at 0 degrees: the turn (j) of the rows at 175 degrees
    // west, and not that of those at 175 degrees east nor that of the lines
    const read = Math.round(((draws[0] as RowsDraw).origin - extents.anchor[0]) / 360);
    expect(extents.anchor[0]).toBeCloseTo(0, 9);
    expect(read).toBe(1);
    const others = [...turnsOf(draws[0] as RowsDraw)].filter(([, turn]) => turn !== read);
    expect(others.map(([id]) => id[0]).sort()).toEqual([
      ...Array.from({ length: 12 }, () => 'e'),
      ...Array.from({ length: 6 }, () => 'l'),
    ]);
    // Every row in view has the extents of its positions moved, on its stored longitudes
    const off = shapes.flatMap((feature) => {
      const box = extents.rows[feature.id];
      if (!box) return [`${feature.id}: no extents`];
      const expected = boxOf(movedBy(positionsOf(feature as Feature), operation) as Position[]);
      const apart = edgesApart(box, expected, WORLD.zoom);
      return apart <= 1 ? [] : [`${feature.id}: ${apart} pixels`];
    });
    expect(off).toEqual([]);
    expect(extents.far).toEqual([]);
    // And its frame is drawn around them
    const compared = pixelsApart(frameMask(picture), frameMask(framed.picture));
    expect(compared.drawn).toBeGreaterThan(1_000);
    expect(compared.apart).toBe(0);
  });
});
