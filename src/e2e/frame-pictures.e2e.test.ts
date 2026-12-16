// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures of the frames of a selection a sketch turns, drawn by the program of the frames
 * from the set of motion of the sketch (the fast path, more than 1,024 features selected) and
 * drawn from the corners of the box of each feature moved on the CPU (1,024 features or fewer)
 *
 * The scene is a grid of 1,000 small squares on the flat map that the sketch of an extension
 * turns by 20 degrees about the middle of the grid, and points far out of the view that are
 * selected with them so that the box of all of them and its handles lie out of the view. The
 * squares are selected with 2 of the far points (1,002 features, the frames drawn on the CPU) and
 * with 25 of them (1,025 features, the frames drawn by the program of the frames). The frames of
 * the squares lie within a pixel of each other in the two pictures: every pixel of the color of
 * the frames in either has one at most 1 pixel away in the other. Both lean: the picture of 1,025
 * drawn when five extensions took the sets 3 to 7 first and the turn takes none (the frames are
 * then the level boxes around the corners moved) differs from them.
 *
 * A scaling along the east alone about a center far to the west does not turn the features, but
 * the axes of the center lean against the meridians where the squares lie: their corners moved
 * make a quad whose top and bottom slant by about 2 pixels at the zoom of the second scene. The
 * frames of a selection scaled so are the level boxes around the corners moved, drawn by the
 * program of the frames and on the CPU alike, and lie within a pixel of the frames of the squares
 * once the scaling is written (`features.scale`), whose boxes are level.
 *
 * With `DRAW_PICTURES_OUT` set to a folder, the pictures are written there
 * (`compare-pictures.ts`), as `frames/<name>`.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DrawDocument, Feature, Scaling, SketchInput } from '../index.js';
import { browserTimeout } from '../test-utils.js';
import { type Picture, writePicture } from './compare-pictures.js';
import {
  type Bundle,
  bundlePage,
  type Camera,
  type E2EWindow,
  launchBrowser,
  openMapPage,
} from './harness.js';
import { MAP_SETUPS } from './picture-scenes.js';

/** The frames the page draws at most before a picture, waiting for the drawing to finish */
const SETTLE_FRAMES = 300;

/** The size of the unit of the places, in CSS pixels of the map at the zoom of its camera */
const UNIT_PX = 14;

/** The squares of the grid, and its columns */
const SQUARES = 1_000;
const COLUMNS = 40;

/** The points far out of the view, and how many go with the squares for each path */
const FAR = 25;
const FAR_FEW = 2;

/** The sketches of extensions that take the sets 3 to 7 before the turn */
const FILLERS = 5;

/** The color of the frames (green), apart from the squares (blue) */
const FRAME_COLOR = '#00c800';

const OUT = process.env.DRAW_PICTURES_OUT;

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

/** The camera of the scene of the scaling: zoomed out, far north, where the meridians converge */
const SCALE_CAMERA: Camera = { center: [10, 50], zoom: 4 };

/** A position `dx`, `dy` units from the center of a camera (that of the flat map by default) */
function at(dx: number, dy: number, camera: Camera = MAP_SETUPS.flat.camera): [number, number] {
  const { center, zoom } = camera;
  const unit = (UNIT_PX * 360) / (512 * 2 ** zoom);
  return [center[0] + dx * unit, center[1] + dy * unit];
}

/** The IDs of the squares, of the far points and of the points the fillers name */
const SQUARE_IDS = Array.from({ length: SQUARES }, (_, i) => `s${i}`);
const FAR_IDS = Array.from({ length: FAR }, (_, i) => `far${i}`);

/** How the squares and the far points of a scene are placed */
interface Placing {
  /** The camera whose units they are placed in */
  readonly camera: Camera;
  /** Half a side of a square, in units */
  readonly half: number;
  /** The shift of the grid from the center of the camera, in degrees */
  readonly shift: readonly [number, number];
  /** How far the far points lie from it, in units */
  readonly far: readonly [number, number];
}

/** The squares of the scene of the turn, around the center of the flat map */
const TURN_PLACING: Placing = {
  camera: MAP_SETUPS.flat.camera,
  half: 0.15,
  shift: [0, 0],
  far: [200, 200],
};

/** The document of the scene */
function frameDocument(placing: Placing = TURN_PLACING): DrawDocument {
  const { camera, half, shift, far } = placing;
  const zoom = MAP_SETUPS.flat.camera.zoom;
  const features: Feature[] = [];
  const feature = (
    id: string,
    layerId: string,
    geometry: Feature['geometry'],
    style: Feature['style'],
  ) =>
    features.push({
      id,
      type: geometry.type,
      geometry,
      layerId,
      groupId: undefined,
      visible: true,
      locked: false,
      properties: { 'maplibre-gl-draw:createdZoom': zoom },
      style,
    });
  const rows = SQUARES / COLUMNS;
  for (let i = 0; i < SQUARES; i++) {
    const x = (i % COLUMNS) - (COLUMNS - 1) / 2;
    const y = Math.floor(i / COLUMNS) - (rows - 1) / 2;
    const d = half;
    const corners = [
      at(x - d, y - d, camera),
      at(x + d, y - d, camera),
      at(x + d, y + d, camera),
      at(x - d, y + d, camera),
    ];
    const ring = corners.map(([lng, lat]): [number, number] => [lng + shift[0], lat + shift[1]]);
    feature(
      SQUARE_IDS[i],
      'grid',
      { type: 'Polygon', coordinates: [[...ring, ring[0]]] },
      { fillColor: '#2050ff', fillOpacity: 0.5, strokeColor: '#2050ff', strokeWidth: 1 },
    );
  }
  // Half far to the south west, half far to the north east, so that the box of all of them
  // holds the view
  for (let i = 0; i < FAR; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    feature(
      FAR_IDS[i],
      'far',
      { type: 'Point', coordinates: at(side * (far[0] + i), side * far[1], camera) },
      {
        pointRadius: 2,
      },
    );
  }
  for (let i = 0; i < 100; i++) {
    feature(
      `f${i}`,
      'filler',
      { type: 'Point', coordinates: at(4_000 + (i % 10), 4_000 + Math.floor(i / 10)) },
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
    metadata: { title: 'frames' },
    layerOrder: ['grid', 'far', 'filler'],
    layers: [layer('grid'), layer('far'), layer('filler')],
    features,
  };
}

/** Reads the pixels of the page once the drawing has finished */
async function capture(page: Page): Promise<Picture> {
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

/** Which pixels show the color of the frames (green over the blue of the squares) */
function frameMask(picture: Picture): Uint8Array {
  const { pixels } = picture;
  const mask = new Uint8Array(picture.width * picture.height);
  for (let i = 0; i < mask.length; i++) {
    const r = pixels[i * 4];
    const g = pixels[i * 4 + 1];
    const b = pixels[i * 4 + 2];
    mask[i] = g >= 64 && g > r * 2 && g > b ? 1 : 0;
  }
  return mask;
}

/**
 * The pixels of the color of the frames in either picture with none at most 1 pixel away in the
 * other
 */
function framePixelsApart(a: Picture, b: Picture): { apart: number; drawn: number } {
  const { width, height } = a;
  const [ma, mb] = [frameMask(a), frameMask(b)];
  let apart = 0;
  let drawn = 0;
  for (const [p, q] of [
    [ma, mb],
    [mb, ma],
  ]) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!p[y * width + x]) continue;
        drawn++;
        let found = false;
        for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1) && !found; ny++) {
          for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1) && !found; nx++) {
            found = q[ny * width + nx] === 1;
          }
        }
        if (!found) apart++;
      }
    }
  }
  return { apart, drawn };
}

/**
 * The picture of the frames of a document loaded, with features selected and sketches added, its
 * squares scaled by `write` first when it is given; and whether the selection is one of many
 */
async function take(
  page: Page,
  document: DrawDocument,
  sketches: SketchInput[],
  selected: string[],
  write?: Scaling,
): Promise<{ picture: Picture; many: boolean }> {
  const many = await page.evaluate(
    async ({ document, sketches, selected, color, write }) => {
      const { draw } = window as unknown as E2EWindow;
      for (const sketch of draw.sketches.list()) {
        if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
      }
      draw.setMode('select');
      draw.selection.clear();
      draw.options.update({
        selectionStyle: {
          ...draw.options.get().selectionStyle,
          boundingBox: {
            stroke: { width: 2, color, opacity: 1, lineStyle: 'solid' },
            margin: 2,
          },
        },
      });
      if (!(await draw.document.load(document as DrawDocument))) {
        throw new Error('the document of the scene was not loaded');
      }
      if (write && !(await draw.features.scale({ layerIds: ['grid'] }, write))) {
        throw new Error('the scaling of the scene was not written');
      }
      draw.selection.set('feature', selected);
      for (const sketch of sketches) draw.sketches.add(sketch as SketchInput);
      return selected.length > 1_024;
    },
    { document, sketches, selected, color: FRAME_COLOR, write: write ?? null },
  );
  return { picture: await capture(page), many };
}

describe('the pictures of the frames of a selection moved by a sketch on the flat map', () => {
  let page: Page;

  beforeAll(async () => {
    page = await openMapPage(browser, bundle, MAP_SETUPS.flat.camera);
  }, browserTimeout(90_000));

  afterAll(async () => {
    await page?.close();
  });

  it('are the same within a pixel drawn by the program of the frames and on the CPU, and lean', {
    timeout: browserTimeout(120_000),
  }, async () => {
    const turn: SketchInput = {
      id: 'turn',
      edit: {
        kind: 'transform',
        target: SQUARE_IDS,
        operation: { kind: 'rotate', center: at(0, 0), counterclockwiseDegrees: 20 },
      },
    };
    const fillers: SketchInput[] = Array.from({ length: FILLERS }, (_, k) => ({
      id: `filler-${k}`,
      edit: {
        kind: 'transform',
        target: { layerIds: ['filler'] },
        operation: { kind: 'translate', from: at(0, 0), to: at(0, 0) },
      },
    }));
    const few = await take(
      page,
      frameDocument(),
      [turn],
      [...SQUARE_IDS, ...FAR_IDS.slice(0, FAR_FEW)],
    );
    const fast = await take(page, frameDocument(), [turn], [...SQUARE_IDS, ...FAR_IDS]);
    const level = await take(
      page,
      frameDocument(),
      [...fillers, turn],
      [...SQUARE_IDS, ...FAR_IDS],
    );
    const unturned = await take(page, frameDocument(), [], [...SQUARE_IDS, ...FAR_IDS]);
    if (OUT) {
      await writePicture(OUT, 'frames/cpu', few.picture);
      await writePicture(OUT, 'frames/fast', fast.picture);
      await writePicture(OUT, 'frames/level', level.picture);
      await writePicture(OUT, 'frames/unturned', unturned.picture);
    }
    expect(few.many).toBe(false);
    expect(fast.many).toBe(true);

    // The frames drawn by the program of the frames and those drawn on the CPU lie within a pixel
    const compared = framePixelsApart(fast.picture, few.picture);
    expect(compared.drawn).toBeGreaterThan(10_000);
    expect(compared.apart).toBe(0);
    // The comparison tells the frames turned from the level boxes and from the frames not turned
    expect(framePixelsApart(fast.picture, level.picture).apart).toBeGreaterThan(1_000);
    expect(framePixelsApart(fast.picture, unturned.picture).apart).toBeGreaterThan(1_000);
  });
});

describe('the pictures of the frames of a selection scaled by a sketch without a turn', () => {
  let page: Page;

  beforeAll(async () => {
    page = await openMapPage(browser, bundle, SCALE_CAMERA);
  }, browserTimeout(90_000));

  afterAll(async () => {
    await page?.close();
  });

  it('are the level boxes of the squares written, on the CPU and by the program of the frames', {
    timeout: browserTimeout(120_000),
  }, async () => {
    // Scaled by 1.3 along the east about a center 30 degrees west of the view, the grid placed so
    // that it lands in the middle of the view
    const factor = 1.3;
    const center = SCALE_CAMERA.center;
    const scaling: Scaling = {
      center: [center[0] - 30, center[1]],
      eastFactor: factor,
      northFactor: 1,
      sizeFactor: 1,
    };
    const document = frameDocument({
      camera: SCALE_CAMERA,
      half: 0.3,
      shift: [30 / factor - 30, 0],
      far: [40, 30],
    });
    const scale: SketchInput = {
      id: 'scale',
      edit: { kind: 'transform', target: SQUARE_IDS, operation: { kind: 'scale', ...scaling } },
    };
    const fewIds = [...SQUARE_IDS, ...FAR_IDS.slice(0, FAR_FEW)];
    const manyIds = [...SQUARE_IDS, ...FAR_IDS];
    const few = await take(page, document, [scale], fewIds);
    const fewWritten = await take(page, document, [], fewIds, scaling);
    const fast = await take(page, document, [scale], manyIds);
    const fastWritten = await take(page, document, [], manyIds, scaling);
    if (OUT) {
      await writePicture(OUT, 'frames/scaled-cpu', few.picture);
      await writePicture(OUT, 'frames/scaled-cpu-written', fewWritten.picture);
      await writePicture(OUT, 'frames/scaled-fast', fast.picture);
      await writePicture(OUT, 'frames/scaled-fast-written', fastWritten.picture);
    }
    expect(few.many).toBe(false);
    expect(fast.many).toBe(true);

    // On the CPU (the boxes of the frames) and by the program of the frames (a set that does not
    // turn), the frames while the sketch scales them lie within a pixel of those of the squares
    // written
    const cpu = framePixelsApart(few.picture, fewWritten.picture);
    expect(cpu.drawn).toBeGreaterThan(10_000);
    expect(cpu.apart).toBe(0);
    const gpu = framePixelsApart(fast.picture, fastWritten.picture);
    expect(gpu.drawn).toBeGreaterThan(10_000);
    expect(gpu.apart).toBe(0);
  });
});
