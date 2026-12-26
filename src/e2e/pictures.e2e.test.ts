// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures of what is drawn: every scene of `picture-scenes.ts` (every map, every kind of
 * feature and every state), drawn on the page of `harness.ts` and read back pixel by pixel
 * (`gl.readPixels`)
 *
 * A change to the drawing is held to the pictures taken before it, on the same machine:
 *
 *   DRAW_PICTURES_OUT=<folder> npm run pictures:take    writes the picture of every scene
 *   npm run pictures:compare -- <before> <after>        compares two folders of them
 *
 * (`compare-pictures.ts` tells how a scene that is allowed to change is named.) The pictures are
 * not kept in the repository. Every run takes every scene twice, one set after the other, and
 * fails unless the two sets are the same to the pixel: the same document drawn again gives the
 * same picture.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DrawDocument, Feature } from '../index.js';
import { DEFAULT_SELECTION_CONFIG } from '../shared/config/selection.js';
import { browserTimeout } from '../test-utils.js';
import { TERRAIN_GHOST_OPACITY } from '../view/terrain/occlusion.js';
import { rowFrameCorners } from '../view/ui/bulk-frames.js';
import {
  computeCircleRadiusHandle,
  computeResizeHandles,
  computeRotateHandle,
} from '../view/ui/handles.js';
import {
  computeBoundingBox,
  computeCombinedBoundingBox,
} from '../view/ui/selection-ui/bounding-box.js';
import {
  compareSets,
  describeComparison,
  difference,
  type Picture,
  unmatchedBetweenNeighbours,
  writePicture,
} from './compare-pictures.js';
import { type Bundle, bundlePage, type E2EWindow, launchBrowser, openMapPage } from './harness.js';
import {
  ACROSS_LINE_COLOR,
  ACROSS_NAMES,
  ACROSS_SCENES,
  ACROSS_TERRAIN_SCENE,
  type Call,
  CIRCLE_PART,
  CIRCLES_SCENES,
  CUSTOM_TYPE,
  DATELINE_CAMERA,
  DATELINE_SCENES,
  DRAG_MAP_SETUPS,
  DRAG_MAPS,
  DRAG_SCENES,
  type DragMapName,
  FRAME_COLOR,
  GHOST_CAMERA,
  GHOST_POINTS,
  GHOST_SCENES,
  GRIP_FIELDS,
  GRIP_TYPE,
  ghostPointId,
  HANDLE_DRAG_SCENES,
  imageWarmUp,
  KINDS,
  LEAD_PROPERTY,
  LOCK_SCENES,
  MANY_COUNTS,
  MANY_PARTS,
  MANY_SCENES,
  MAP_SETUPS,
  MAPS,
  type MapName,
  type PictureScene,
  ROWS_SCENES,
  SCENES,
  SIGN_FIELDS,
  SIGN_TYPE,
  STATES,
  TERRAIN_EXAGGERATION,
  TRANSFORM_SCENES,
  type TransformScene,
  VERTEX_DRAG_MAPS,
  VERTEX_DRAG_SCENES,
} from './picture-scenes.js';
import { rowsDraws, watchRowsDraws } from './rows-draws.js';

/** The frames the page draws at most before a picture, waiting for the drawing to finish */
const SETTLE_FRAMES = 300;

/** What the test page carries besides the map and the draw instance */
interface PicturesWindow extends E2EWindow {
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

const OUT = process.env.DRAW_PICTURES_OUT;

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

/**
 * Opens the page of a map: its camera, its terrain or its globe, the custom type of the scenes,
 * and the image of the scenes decoded once
 */
async function openPage(map: MapName): Promise<Page> {
  const setup = MAP_SETUPS[map];
  const page = await openMapPage(browser, bundle, setup.camera);
  const warmUp = imageWarmUp(map);
  await page.evaluate(
    async ({
      terrain,
      globe,
      exaggeration,
      customType,
      leadProperty,
      warmUpDocument,
      warmUpAt,
      frames,
    }) => {
      const w = window as unknown as PicturesWindow;
      const { map, draw } = w;
      if (globe) map.setProjection({ type: 'globe' });
      if (terrain) await w.e2e.terrain.addTestTerrain(map, exaggeration);
      // A custom type drawn one feature at a time by its own renderer, with the shared fill,
      // line and point renderers
      draw.extensions.featureTypes.add({
        type: customType,
        geometry: 'Polygon',
        renderer: {
          onAdd() {},
          draw(feature, ctx) {
            const rings = (feature.geometry as { coordinates: number[][][] }).coordinates;
            const color = feature.style.fillColor ?? '#808080';
            ctx.fill.draw(rings, { color, opacity: 0.5 * ctx.opacity });
            ctx.line.draw(
              rings[0],
              { width: 3, color: '#202020', opacity: ctx.opacity, lineStyle: 'dashed' },
              { closed: true },
            );
            ctx.point.draw(rings[0][0], {
              shape: 'star',
              size: 10,
              fillColor: color,
              fillOpacity: ctx.opacity,
              strokeColor: '#ffffff',
              strokeWidth: 2,
              strokeOpacity: ctx.opacity,
            });
          },
          onRemove() {},
        },
      });
      // The companions of the features that say where theirs ends
      draw.extensions.companionProviders.add({
        name: 'pictures-lead',
        has: (feature) => feature.getProperty(leadProperty) !== undefined,
        draw(feature, ctx) {
          const to = feature.properties[leadProperty] as [number, number];
          let from: unknown = (feature.geometry as { coordinates: unknown }).coordinates;
          while (Array.isArray(from) && Array.isArray(from[0])) from = from[0];
          ctx.line.draw([from as [number, number], to], {
            width: 8,
            color: '#e63946',
            opacity: ctx.opacity,
            lineStyle: 'solid',
          });
          ctx.point.draw(to, {
            shape: 'square',
            size: 24,
            fillColor: '#ffffff',
            fillOpacity: ctx.opacity,
            strokeColor: '#e63946',
            strokeWidth: 3,
            strokeOpacity: ctx.opacity,
          });
        },
        hitTest: () => null,
      });
      // The image is decoded asynchronously once; every scene after it finds it decoded
      await draw.document.load(warmUpDocument as never);
      const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
      const p = map.project(warmUpAt as [number, number]);
      const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
      const read = (): Promise<number> =>
        new Promise((resolve) => {
          map.once('render', () => {
            const pixel = new Uint8Array(4);
            gl.readPixels(
              Math.round(p.x * ratio),
              gl.drawingBufferHeight - 1 - Math.round(p.y * ratio),
              1,
              1,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              pixel,
            );
            resolve(pixel[3]);
          });
          map.triggerRepaint();
        });
      for (let i = 0; i < frames; i++) {
        if ((await read()) > 0) return;
      }
      throw new Error('the image of the scenes was not drawn');
    },
    {
      terrain: setup.terrain,
      globe: setup.globe,
      exaggeration: TERRAIN_EXAGGERATION,
      customType: CUSTOM_TYPE,
      leadProperty: LEAD_PROPERTY,
      warmUpDocument: warmUp.document,
      warmUpAt: warmUp.at,
      frames: SETTLE_FRAMES,
    },
  );
  return page;
}

/** Writes the document of a scene, makes its calls, and reads the pixels once it is drawn */
async function take(page: Page, scene: Pick<PictureScene, 'document' | 'calls'>): Promise<Picture> {
  await page.evaluate(
    async ({ document, calls }) => {
      const { draw } = window as unknown as E2EWindow;
      draw.setReadOnly(false);
      draw.setMode('select');
      draw.selection.clear();
      draw.hidden.clear();
      if (!(await draw.document.load(document as DrawDocument))) {
        throw new Error('the document of the scene was not loaded');
      }
      for (const [path, ...args] of calls as Call[]) {
        const [resource, method] = path.split('.');
        const target = (draw as unknown as Record<string, Record<string, unknown>>)[resource];
        (target[method] as (...a: unknown[]) => unknown).apply(target, args);
      }
    },
    { document: scene.document, calls: scene.calls as Call[] },
  );
  return capture(page);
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

describe('the scenes', () => {
  it('hold every value of the three axes, and every combination of them once', () => {
    const required = {
      map: ['flat', 'pitched', 'terrain', 'globe'],
      kind: [
        'point-circle',
        'point-square',
        'point-triangle',
        'point-star',
        'line-solid',
        'line-dashed',
        'line-dotted',
        'area',
        'image',
        'circle',
        'freehand',
        'custom-type',
      ],
      state: [
        'plain',
        'selected',
        'hidden-here',
        'locked',
        'layer-opacity',
        'style-rule',
        'interleaved',
      ],
    };
    for (const axis of ['map', 'kind', 'state'] as const) {
      const values = new Set(SCENES.map((scene) => scene[axis]));
      for (const value of required[axis]) expect(values, `${axis} ${value}`).toContain(value);
    }
    const names = SCENES.map((scene) => scene.name);
    expect(new Set(names).size).toBe(names.length);
    expect(SCENES).toHaveLength(MAPS.length * KINDS.length * STATES.length);
    for (const map of MAPS) {
      for (const kind of KINDS) {
        for (const state of STATES) {
          expect(names, `${map}/${kind}/${state}`).toContain(`${map}/${kind}/${state}`);
        }
      }
    }
  });

  it('each hold the two features a and b of its kind', () => {
    for (const scene of SCENES) {
      const types = scene.document.features
        .filter((f) => f.id === 'a' || f.id === 'b')
        .map((f) => f.type);
      expect(types, scene.name).toHaveLength(2);
    }
  });
});

for (const map of MAPS) {
  describe(`the pictures on the ${map} map`, () => {
    const scenes = SCENES.filter((scene) => scene.map === map);
    const taken = new Map<string, Picture>();
    let page: Page;

    beforeAll(async () => {
      page = await openPage(map);
    }, browserTimeout(90_000));

    afterAll(async () => {
      await page?.close();
    });

    for (const scene of scenes) {
      it(scene.name, async () => {
        const picture = await take(page, scene);
        taken.set(scene.name, picture);
        if (OUT) await writePicture(OUT, scene.name, picture);
      });
    }

    it('every scene taken again, after the others, gives the same picture', {
      timeout: browserTimeout(300_000),
    }, async () => {
      const again = new Map<string, Picture>();
      for (const scene of scenes) again.set(scene.name, await take(page, scene));
      expect(taken.size).toBe(scenes.length);
      const failed = compareSets(taken, again)
        .filter((c) => c.failed)
        .map(describeComparison);
      expect(failed).toEqual([]);
    });

    it('a state changes what is drawn, but for the lock alone and the style rule of an image', () => {
      for (const scene of scenes) {
        if (scene.state === 'plain' || scene.state === 'locked') continue;
        // An image takes no color from the style rule of its layer
        if (scene.state === 'style-rule' && scene.kind === 'image') continue;
        const plain = taken.get(`${map}/${scene.kind}/plain`) as Picture;
        expect(
          difference(taken.get(scene.name) as Picture, plain).pixels,
          scene.name,
        ).toBeGreaterThan(0);
      }
    });
  });
}

// ============================================================================
// A selection of many features
// ============================================================================

/** A box of the drawing buffer, in device px from its top left (`x1` and `y1` excluded) */
interface PixelBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/**
 * The box of the drawing buffer the frame of a part of a scene of a selection of many features
 * lies in: the box of the feature on the screen, and the pixels of the part around it
 */
async function pixelBoxOf(
  page: Page,
  scene: (typeof MANY_SCENES)[number],
  part: keyof typeof MANY_PARTS,
): Promise<PixelBox> {
  const { id, padPx } = MANY_PARTS[part];
  const feature = scene.document.features.find((f) => f.id === id);
  const bbox = feature ? computeBoundingBox(feature as never) : null;
  if (!bbox) throw new Error(`no box of the part ${part}`);
  return page.evaluate(
    ({ corners, pad }) => {
      const { map } = window as unknown as E2EWindow;
      const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
      const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
      const points = corners.map((c) => map.project(c as [number, number]));
      const xs = points.map((p) => p.x * ratio);
      const ys = points.map((p) => p.y * ratio);
      return {
        x0: Math.max(0, Math.floor(Math.min(...xs) - pad * ratio)),
        y0: Math.max(0, Math.floor(Math.min(...ys) - pad * ratio)),
        x1: Math.min(gl.drawingBufferWidth, Math.ceil(Math.max(...xs) + pad * ratio)),
        y1: Math.min(gl.drawingBufferHeight, Math.ceil(Math.max(...ys) + pad * ratio)),
      };
    },
    { corners: [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft], pad: padPx },
  );
}

/** The pixels of a box of a picture, from its top row */
function pixelsIn(picture: Picture, box: PixelBox): Uint8Array {
  const width = box.x1 - box.x0;
  const out = new Uint8Array(width * (box.y1 - box.y0) * 4);
  for (let y = box.y0; y < box.y1; y++) {
    const row = picture.height - 1 - y;
    const from = (row * picture.width + box.x0) * 4;
    out.set(picture.pixels.subarray(from, from + width * 4), (y - box.y0) * width * 4);
  }
  return out;
}

/** Whether a pixel shows the color of the frames, whatever covers it */
function isFrame(pixels: Uint8Array, at: number): boolean {
  const [r, g, b] = FRAME_COLOR;
  const alpha = pixels[at + 3];
  if (alpha < 96) return false;
  // The color of a pixel the line covers in part comes in scaled by its coverage
  const scale = alpha / 255;
  return (
    Math.abs(pixels[at] - r * scale) < 48 &&
    Math.abs(pixels[at + 1] - g * scale) < 48 &&
    Math.abs(pixels[at + 2] - b * scale) < 48
  );
}

/** The extent of the pixels of the color of the frames in a box (null for none) */
function frameExtentIn(picture: Picture, box: PixelBox): PixelBox | null {
  const pixels = pixelsIn(picture, box);
  const width = box.x1 - box.x0;
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < pixels.length; i += 4) {
    if (!isFrame(pixels, i)) continue;
    const x = (i / 4) % width;
    const y = Math.floor(i / 4 / width);
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x + 1);
    y1 = Math.max(y1, y + 1);
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

for (const map of MAPS) {
  describe(`the pictures of a selection of many features on the ${map} map`, () => {
    const scenes = MANY_SCENES.filter((scene) => scene.map === map);
    const taken = new Map<number, Picture>();
    const boxes = new Map<keyof typeof MANY_PARTS, PixelBox>();
    let page: Page;

    beforeAll(async () => {
      page = await openPage(map);
    }, browserTimeout(90_000));

    afterAll(async () => {
      await page?.close();
    });

    for (const scene of scenes) {
      it(scene.name, async () => {
        const picture = await take(page, scene);
        taken.set(scene.count, picture);
        if (OUT) await writePicture(OUT, scene.name, picture);
        for (const part of Object.keys(MANY_PARTS) as (keyof typeof MANY_PARTS)[]) {
          boxes.set(part, await pixelBoxOf(page, scene, part));
        }
      });
    }

    /** The pictures of the two counts */
    const pictures = (): [Picture, Picture] => {
      const [few, many] = MANY_COUNTS.map((count) => taken.get(count));
      if (!few || !many) throw new Error('the pictures of the two counts were not taken');
      return [few, many];
    };

    it('frame the image turned with it the same way at both counts', () => {
      const [few, many] = pictures();
      const box = boxes.get('image') as PixelBox;
      expect(frameExtentIn(few, box)).not.toBeNull();
      expect(Buffer.from(pixelsIn(many, box)).equals(Buffer.from(pixelsIn(few, box)))).toBe(true);
    });

    it('frame no feature not selected at either count', () => {
      const [few, many] = pictures();
      const box = boxes.get('free') as PixelBox;
      // The frame of all of them may pass by it, the same at both counts
      expect(Buffer.from(pixelsIn(many, box)).equals(Buffer.from(pixelsIn(few, box)))).toBe(true);
    });

    it('frame an area and a point at the same size at both counts', () => {
      const [few, many] = pictures();
      for (const part of ['area', 'point'] as const) {
        const box = boxes.get(part) as PixelBox;
        const one = frameExtentIn(few, box);
        const other = frameExtentIn(many, box);
        expect(one, part).not.toBeNull();
        expect(other, part).not.toBeNull();
        for (const side of ['x0', 'y0', 'x1', 'y1'] as const) {
          expect(
            Math.abs((other as PixelBox)[side] - (one as PixelBox)[side]),
            `${part} ${side}`,
          ).toBeLessThanOrEqual(1);
        }
      }
    });
  });
}

/** The box of the drawing buffer around positions, with some pixels around them */
async function pixelBoxAround(
  page: Page,
  positions: readonly (readonly number[])[],
  padPx: number,
): Promise<PixelBox> {
  return page.evaluate(
    ({ at, pad }) => {
      const { map } = window as unknown as E2EWindow;
      const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
      const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
      const points = at.map((c) => map.project(c as [number, number]));
      const xs = points.map((p) => p.x * ratio);
      const ys = points.map((p) => p.y * ratio);
      return {
        x0: Math.max(0, Math.floor(Math.min(...xs) - pad * ratio)),
        y0: Math.max(0, Math.floor(Math.min(...ys) - pad * ratio)),
        x1: Math.min(gl.drawingBufferWidth, Math.ceil(Math.max(...xs) + pad * ratio)),
        y1: Math.min(gl.drawingBufferHeight, Math.ceil(Math.max(...ys) + pad * ratio)),
      };
    },
    { at: positions as number[][], pad: padPx },
  );
}

/** The pixels around a handle the box of it holds: the handle (10 px) and the ends of the lines */
const HANDLE_PAD_PX = 8;

/** The fewest pixels of the color of the frames in the box of a handle drawn there */
const HANDLE_PIXELS = 60;

for (const map of MAPS) {
  describe(`the pictures of a selection of many circles alone on the ${map} map`, () => {
    const scenes = CIRCLES_SCENES.filter((scene) => scene.map === map);
    const taken = new Map<number, Picture>();
    const boxes = new Map<string, PixelBox>();
    let page: Page;

    beforeAll(async () => {
      page = await openPage(map);
      const features = scenes[0].document.features as never[];
      const { margin } = DEFAULT_SELECTION_CONFIG.boundingBox;
      const { zoom } = MAP_SETUPS[map].camera;
      const part = computeBoundingBox(
        scenes[0].document.features.find((f) => f.id === CIRCLE_PART.id) as never,
      );
      const all = computeCombinedBoundingBox(features);
      if (!part || !all) throw new Error('no box of the circles');
      const [topLeft, topRight, bottomRight, bottomLeft] = rowFrameCorners(
        [all.bottomLeft[0], all.bottomLeft[1], all.topRight[0], all.topRight[1]],
        margin,
        zoom,
      );
      const frame = { topLeft, topRight, bottomRight, bottomLeft, center: all.center };
      const handles = [
        ...computeResizeHandles(frame),
        computeRotateHandle(frame, DEFAULT_SELECTION_CONFIG.rotateHandle.distance, zoom),
      ];
      boxes.set(
        'circle',
        await pixelBoxAround(
          page,
          [part.topLeft, part.topRight, part.bottomRight, part.bottomLeft],
          CIRCLE_PART.padPx,
        ),
      );
      for (const [i, handle] of handles.entries()) {
        const box = await pixelBoxAround(page, [handle.position], HANDLE_PAD_PX);
        boxes.set(`handle ${i}`, box);
      }
    }, browserTimeout(90_000));

    afterAll(async () => {
      await page?.close();
    });

    for (const scene of scenes) {
      it(scene.name, async () => {
        const picture = await take(page, scene);
        taken.set(scene.count, picture);
        if (OUT) await writePicture(OUT, scene.name, picture);
      });
    }

    it('frame a circle, frame all of them and draw the handles the same way at both counts', () => {
      const [few, many] = MANY_COUNTS.map((count) => taken.get(count));
      if (!few || !many) throw new Error('the pictures of the two counts were not taken');
      expect(boxes.size).toBe(6);
      const whole = { x0: 0, y0: 0, x1: few.width, y1: few.height };
      for (const [part, box] of [...boxes, ['all', whole] as const]) {
        const one = frameExtentIn(few, box);
        const other = frameExtentIn(many, box);
        expect(one, part).not.toBeNull();
        expect(other, part).not.toBeNull();
        for (const side of ['x0', 'y0', 'x1', 'y1'] as const) {
          expect(
            Math.abs((other as PixelBox)[side] - (one as PixelBox)[side]),
            `${part} ${side}`,
          ).toBeLessThanOrEqual(1);
        }
        if (!part.startsWith('handle')) continue;
        for (const picture of [few, many]) {
          const pixels = pixelsIn(picture, box);
          let drawn = 0;
          for (let i = 0; i < pixels.length; i += 4) if (isFrame(pixels, i)) drawn++;
          expect(drawn, part).toBeGreaterThan(HANDLE_PIXELS);
        }
      }
    });
  });
}

describe('the pictures of a selection of many features across the antimeridian', () => {
  const taken = new Map<number, Picture>();
  let page: Page;

  beforeAll(async () => {
    page = await openMapPage(browser, bundle, DATELINE_CAMERA);
  }, browserTimeout(90_000));

  afterAll(async () => {
    await page?.close();
  });

  for (const scene of DATELINE_SCENES) {
    it(scene.name, async () => {
      const picture = await take(page, scene);
      taken.set(scene.count, picture);
      if (OUT) await writePicture(OUT, scene.name, picture);
    });
  }

  it('frame the features of each copy of the world with their handles the same way at both counts', () => {
    const [few, many] = MANY_COUNTS.map((count) => taken.get(count));
    if (!few || !many) throw new Error('the pictures of the two counts were not taken');
    // Past a few, the frames are drawn from the rows: their lines may differ by a few levels at
    // their edges. Beyond that, the pictures differ by the point added and its frame only, in a
    // box of a few tens of pixels: the frames of all of them and their handles, one set on each
    // copy of the world, are where they are at both counts
    let x0 = Number.POSITIVE_INFINITY;
    let y0 = Number.POSITIVE_INFINITY;
    let x1 = Number.NEGATIVE_INFINITY;
    let y1 = Number.NEGATIVE_INFINITY;
    let changed = 0;
    for (let i = 0; i < few.pixels.length; i += 4) {
      let largest = 0;
      for (let c = 0; c < 4; c++) {
        largest = Math.max(largest, Math.abs(few.pixels[i + c] - many.pixels[i + c]));
      }
      if (largest <= 8) continue;
      changed++;
      const x = (i / 4) % few.width;
      const y = Math.floor(i / 4 / few.width);
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    expect(changed).toBeGreaterThan(0);
    expect(x1 - x0).toBeLessThanOrEqual(40);
    expect(y1 - y0).toBeLessThanOrEqual(40);
  });
});

// ============================================================================
// Shapes across the antimeridian
// ============================================================================

/** The sides of the antimeridian the draws of the rows of a picture keep, each once, in order */
async function sidesDrawn(page: Page): Promise<number[]> {
  return [...new Set((await rowsDraws(page)).map(({ side }) => side))].sort((a, b) => a - b);
}

/** Whether a pixel of a picture is drawn, `dx` pixels east of its middle and `dy` south of it */
function drawnAt(picture: Picture, dx: number, dy: number): boolean {
  const x = picture.width / 2 + dx;
  const y = picture.height / 2 - dy;
  return picture.pixels[(y * picture.width + x) * 4 + 3] > 0;
}

describe('the pictures of shapes across the antimeridian', () => {
  let page: Page;

  beforeAll(async () => {
    page = await openMapPage(browser, bundle, ACROSS_SCENES[0].camera);
  }, browserTimeout(90_000));

  afterAll(async () => {
    await page?.close();
  });

  for (const name of ACROSS_NAMES) {
    it(`across/${name}: are those of the same shapes at 0 degrees`, {
      timeout: browserTimeout(60_000),
    }, async () => {
      const taken = new Map<string, Picture>();
      for (const scene of ACROSS_SCENES.filter((each) => each.scene === name)) {
        await page.evaluate(
          (camera) => (window as unknown as E2EWindow).map.jumpTo(camera),
          scene.camera,
        );
        await watchRowsDraws(page);
        const picture = await take(page, { document: scene.document, calls: [] });
        if (OUT) await writePicture(OUT, scene.name, picture);
        taken.set(scene.place, picture);
        // The rows are drawn in a pass for each side of the antimeridian, in one pass at 0 degrees
        expect(await sidesDrawn(page), scene.name).toEqual(
          scene.place === 'antimeridian' ? [-1, 1] : [0],
        );
        // The shapes are drawn on both sides of the line, up to it
        for (const dx of [-100, -1, 0, 100]) {
          expect(drawnAt(picture, dx, 0), `${scene.name} ${dx}`).toBe(true);
        }
      }
      const [across, zero] = [taken.get('antimeridian'), taken.get('zero')];
      if (!across || !zero) throw new Error('the pictures of the two places were not taken');
      expect(unmatchedBetweenNeighbours(across, zero)).toBe(0);
    });
  }
});

describe('the picture of a line across the antimeridian on the terrain', () => {
  let page: Page;

  beforeAll(async () => {
    page = await openMapPage(browser, bundle, ACROSS_TERRAIN_SCENE.camera);
    await page.evaluate(async (exaggeration) => {
      const w = window as unknown as PicturesWindow;
      await w.e2e.terrain.addTestTerrain(w.map, exaggeration, { flat: true });
    }, TERRAIN_EXAGGERATION);
  }, browserTimeout(90_000));

  afterAll(async () => {
    await page?.close();
  });

  it(`${ACROSS_TERRAIN_SCENE.name}: has the line on the antimeridian and on both sides of it`, {
    timeout: browserTimeout(60_000),
  }, async () => {
    const { name, document } = ACROSS_TERRAIN_SCENE;
    await watchRowsDraws(page);
    const picture = await take(page, { document, calls: [] });
    if (OUT) await writePicture(OUT, name, picture);
    // The drape does not paint the line: the program of the rows draws it in a pass for
    // each side of the antimeridian
    const used = await page.evaluate(
      () => (window as unknown as E2EWindow).draw.debug.terrain().drape.used,
    );
    expect(used).toBe(false);
    expect(await sidesDrawn(page)).toEqual([-1, 1]);
    const { width, height, pixels } = picture;
    const [r, g, b] = ACROSS_LINE_COLOR;
    for (let x = width / 2 - 2; x <= width / 2 + 2; x++) {
      let drawn = 0;
      for (let y = 0; y < height; y++) {
        const at = (y * width + x) * 4;
        const alike =
          Math.abs(pixels[at] - r) <= 8 &&
          Math.abs(pixels[at + 1] - g) <= 8 &&
          Math.abs(pixels[at + 2] - b) <= 8;
        if (alike && pixels[at + 3] >= 247) drawn++;
      }
      expect(drawn, `column ${x}`).toBeGreaterThan(0);
    }
  });
});

// ============================================================================
// The points behind the peak
// ============================================================================

/** The alpha of the line of a frame drawn faint, where it covers its pixels whole */
const FAINT_ALPHA = Math.round(255 * TERRAIN_GHOST_OPACITY);

/**
 * The pixels of the color of the frames in a box of the drawing buffer that a line of a frame
 * covers whole: those of a faint frame, and those of a frame drawn in full (the frame of all the
 * features selected can pass by the box); and the sum of the alpha of the pixels of the color of
 * the frames (it stays when a line moves by a part of a pixel)
 */
function frameLinesIn(
  picture: Picture,
  box: PixelBox,
): { faint: number; full: number; ink: number } {
  const pixels = pixelsIn(picture, box);
  const [r, g, b] = FRAME_COLOR;
  let faint = 0;
  let full = 0;
  let ink = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    const scale = alpha / 255;
    if (
      Math.abs(pixels[i] - r * scale) >= 4 ||
      Math.abs(pixels[i + 1] - g * scale) >= 4 ||
      Math.abs(pixels[i + 2] - b * scale) >= 4
    ) {
      continue;
    }
    ink += alpha;
    if (Math.abs(alpha - FAINT_ALPHA) <= 4) faint++;
    else if (alpha >= 240) full++;
  }
  return { faint, full, ink };
}

describe('the pictures of the points behind the peak', () => {
  const taken = new Map<string, Picture>();
  let page: Page;

  beforeAll(async () => {
    page = await openMapPage(browser, bundle, GHOST_CAMERA);
    await page.evaluate(async (exaggeration) => {
      const w = window as unknown as PicturesWindow;
      await w.e2e.terrain.addTestTerrain(w.map, exaggeration);
    }, TERRAIN_EXAGGERATION);
  }, browserTimeout(90_000));

  afterAll(async () => {
    await page?.close();
  });

  for (const scene of GHOST_SCENES) {
    it(scene.name, async () => {
      const picture = await take(page, scene);
      taken.set(scene.name, picture);
      if (OUT) await writePicture(OUT, scene.name, picture);
    });
  }

  it('frame a point behind the peak as faint at both counts, and fainter than one in front', async () => {
    const few = taken.get('ghost/few');
    const many = taken.get('ghost/many');
    if (!few || !many) throw new Error('the pictures of the two counts were not taken');
    // The box of the frame of a point: its marker and the margin around it, and the line
    const boxes = await page.evaluate(
      (points) => {
        const { map } = window as unknown as E2EWindow;
        const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
        const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
        return points.map((at) => {
          const p = map.project(at as [number, number]);
          const reach = 24 * ratio;
          return {
            x0: Math.max(0, Math.floor(p.x * ratio - reach)),
            y0: Math.max(0, Math.floor(p.y * ratio - reach)),
            x1: Math.min(gl.drawingBufferWidth, Math.ceil(p.x * ratio + reach)),
            y1: Math.min(gl.drawingBufferHeight, Math.ceil(p.y * ratio + reach)),
          };
        });
      },
      [...GHOST_POINTS.hidden, ...GHOST_POINTS.seen] as unknown as number[][],
    );
    const hidden = GHOST_POINTS.hidden.length;
    for (const [i, box] of boxes.entries()) {
      const behind = i < hidden;
      const id = behind ? ghostPointId('hidden', i) : ghostPointId('seen', i - hidden);
      const [one, other] = [frameLinesIn(few, box), frameLinesIn(many, box)];
      for (const lines of [one, other]) {
        if (behind) expect(lines.faint, id).toBeGreaterThan(lines.full);
        else expect(lines.full, id).toBeGreaterThan(lines.faint);
      }
      // As faint at both counts
      expect(Math.abs(other.ink - one.ink), id).toBeLessThanOrEqual(one.ink * 0.15);
    }
  });
});

// ============================================================================
// The textures the rows are read from
// ============================================================================

for (const map of MAPS) {
  const scenes = ROWS_SCENES.filter((scene) => scene.map === map);
  describe(`the pictures of the textures of the rows on the ${map} map`, () => {
    const taken = new Map<string, Picture>();
    let page: Page;

    beforeAll(async () => {
      page = await openPage(map);
    }, browserTimeout(90_000));

    afterAll(async () => {
      await page?.close();
    });

    for (const scene of scenes) {
      it(scene.name, async () => {
        const picture = await take(page, scene);
        taken.set(scene.name, picture);
        if (OUT) await writePicture(OUT, scene.name, picture);
      });
    }

    it('every scene taken again, after the others, gives the same picture', {
      timeout: browserTimeout(300_000),
    }, async () => {
      const again = new Map<string, Picture>();
      for (const scene of scenes) again.set(scene.name, await take(page, scene));
      expect(taken.size).toBe(scenes.length);
      const failed = compareSets(taken, again)
        .filter((c) => c.failed)
        .map(describeComparison);
      expect(failed).toEqual([]);
    });
  });
}

// ============================================================================
// A drag of a feature
// ============================================================================

/**
 * The pixels of one picture that no pixel of the other matches within one pixel of them (the
 * same color, at the same place or at one of the eight around it): what is drawn at most one
 * pixel apart in the two counts as the same. A channel may differ by one level: a row drawn from
 * a chunk of another origin is drawn from offsets rounded otherwise, which moves the coverage of
 * the pixels of an edge by a part of a level
 */
function unmatchedWithinOnePixel(a: Picture, b: Picture): number {
  if (a.width !== b.width || a.height !== b.height) return a.width * a.height;
  const at = (x: number, y: number) => (y * a.width + x) * 4;
  const same = (p: Uint8Array, i: number, q: Uint8Array, j: number) =>
    Math.abs(p[i] - q[j]) <= 1 &&
    Math.abs(p[i + 1] - q[j + 1]) <= 1 &&
    Math.abs(p[i + 2] - q[j + 2]) <= 1 &&
    Math.abs(p[i + 3] - q[j + 3]) <= 1;
  let unmatched = 0;
  for (const [p, q] of [
    [a.pixels, b.pixels],
    [b.pixels, a.pixels],
  ]) {
    for (let y = 0; y < a.height; y++) {
      for (let x = 0; x < a.width; x++) {
        const i = at(x, y);
        let found = false;
        for (let dy = -1; dy <= 1 && !found; dy++) {
          for (let dx = -1; dx <= 1 && !found; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= a.width || ny >= a.height) continue;
            found = same(p, i, q, at(nx, ny));
          }
        }
        if (!found) unmatched++;
      }
    }
  }
  return unmatched;
}

/**
 * Opens a page of a map of the pictures of a drag: its camera, its terrain or its globe, and the
 * handles of the selection drawn with nothing (they are hidden while the pointer is pressed), so
 * that a picture taken while it is pressed and one taken after it is let go of show the features
 * and the frames of the selection alone
 */
async function openDragPage(map: DragMapName): Promise<Page> {
  const setup = DRAG_MAP_SETUPS[map];
  const page = await openMapPage(browser, bundle, setup.camera);
  await page.evaluate(
    async ({ terrain, globe, exaggeration, signType, fields, grip }) => {
      const w = window as unknown as PicturesWindow;
      const { map, draw } = w;
      if (globe) map.setProjection({ type: 'globe' });
      if (terrain) await w.e2e.terrain.addTestTerrain(map, exaggeration);
      // A type that declares its fields to the moves: a triangle about its point, turned by its
      // rotation and as large as its size, drawn by its own renderer
      draw.extensions.featureTypes.add({
        type: signType,
        geometry: 'Point',
        transformFields: {
          rotationDegreesKey: fields.rotation,
          sizeKey: fields.size,
          isScaledUniformly: true,
        },
        renderer: {
          onAdd() {},
          draw(feature, ctx) {
            const [lng, lat] = (feature.geometry as { coordinates: number[] }).coordinates;
            const p = feature.properties as Record<string, number>;
            const half = p[fields.base] * p[fields.size];
            const turn = (p[fields.rotation] * Math.PI) / 180;
            const cos = Math.cos((lat * Math.PI) / 180);
            const corner = (dx: number, dy: number): number[] => [
              lng + (dx * Math.cos(turn) - dy * Math.sin(turn)) / cos,
              lat + dx * Math.sin(turn) + dy * Math.cos(turn),
            ];
            const ring = [corner(-half, -half), corner(half, -half), corner(0, half)];
            ring.push(ring[0]);
            ctx.fill.draw([ring], { color: feature.style.fillColor ?? '#808080', opacity: 1 });
          },
          onRemove() {},
        },
      });
      // A type with a handle beside its point that moves the point with it: a square about it
      draw.extensions.featureTypes.add({
        type: grip.type,
        geometry: 'Point',
        renderer: {
          onAdd() {},
          draw(feature, ctx) {
            const [lng, lat] = (feature.geometry as { coordinates: number[] }).coordinates;
            const half = (feature.properties as Record<string, number>)[grip.fields.half];
            const ring = [
              [lng - half, lat - half],
              [lng + half, lat - half],
              [lng + half, lat + half],
              [lng - half, lat + half],
              [lng - half, lat - half],
            ];
            ctx.fill.draw([ring], { color: feature.style.fillColor ?? '#808080', opacity: 1 });
          },
          onRemove() {},
        },
        listHandles(feature) {
          const [lng, lat] = (feature.geometry as { coordinates: number[] }).coordinates;
          const reach = (feature.properties as Record<string, number>)[grip.fields.reach];
          return [{ id: 'grip', position: [lng + reach, lat], kind: 'grip' }];
        },
        onHandleDrag(feature, _handle, event) {
          const reach = (feature.properties as Record<string, number>)[grip.fields.reach];
          const [lng, lat] = event.lngLat;
          return { geometry: { type: 'Point', coordinates: [lng - reach, lat] } };
        },
      });
      const point = { fillOpacity: 0, strokeOpacity: 0 };
      const stroke = { opacity: 0 };
      draw.options.update({
        selectionStyle: {
          resizeHandle: { point },
          rotateHandle: { point, connector: stroke },
          vertexHandle: { point, selected: point, followed: point },
          midpointHandle: { point },
          radiusHandle: { point },
          centerMarker: { point },
          radiusLine: { stroke },
        } as never,
      });
    },
    {
      terrain: setup.terrain,
      globe: setup.globe,
      exaggeration: TERRAIN_EXAGGERATION,
      signType: SIGN_TYPE,
      fields: SIGN_FIELDS,
      grip: { type: GRIP_TYPE, fields: GRIP_FIELDS },
    },
  );
  return page;
}

/** Where a position of the map is on the page (the pointer of the page is given it) */
async function pagePointOf(page: Page, lngLat: [number, number]): Promise<[number, number]> {
  return page.evaluate((at) => {
    const { map } = window as unknown as E2EWindow;
    const p = map.project(at);
    const box = map.getCanvas().getBoundingClientRect();
    return [box.left + p.x, box.top + p.y] as [number, number];
  }, lngLat);
}

/**
 * The scenes of a drag and of a resize whose frames are compared apart from the features: off the
 * flat map the frames are drawn by the program of the frames, from the extents on the GPU, while
 * the features move, and land a fraction of a pixel from those of the features written, which the
 * CPU draws. The gesture is made again with the frames drawn with nothing: the features are
 * compared on its pictures, the frames by where their pixels lie (`expectFramesApart`)
 */
const FRAMES_APART = new Set([
  'drag/terrain/area',
  'drag/terrain/many',
  'drag/drape/area',
  'drag/drape/many',
  'drag/globe/area',
  'drag/globe/many',
  'transform/terrain/resize',
  'transform/drape/resize',
  'transform/globe/resize',
]);

/** The side of the squares of the drawing buffer the frames are compared in (px) */
const FRAME_TILE = 32;

/** The least weight of the pixels of the frames a square is compared with (a full pixel is 1020) */
const FRAME_TILE_WEIGHT = 20 * 1_020;

/**
 * Draws the frames of the selection with an opacity: 0 to take the pictures of the features alone
 * (the handles are drawn with nothing on every page of a drag, `openDragPage`). 1 puts the frames
 * back as they were: the options give back the values given alone, and not that of a default
 */
async function setFrameOpacity(page: Page, opacity: number): Promise<void> {
  await page.evaluate((value) => {
    const { draw } = window as unknown as E2EWindow;
    const stroke = { width: 2, color: '#ff2d55', opacity: value, lineStyle: 'solid' } as const;
    draw.options.update({ selectionStyle: { boundingBox: { stroke, margin: 10 } } });
  }, opacity);
}

/** The sums of the weights of the pixels, and of the weights times x and y, by square */
function squareSums(width: number, height: number, weightAt: (i: number) => number): Float64Array {
  const columns = Math.ceil(width / FRAME_TILE);
  const sums = new Float64Array(Math.ceil(height / FRAME_TILE) * columns * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const weight = weightAt((y * width + x) * 4);
      const at = (Math.floor(y / FRAME_TILE) * columns + Math.floor(x / FRAME_TILE)) * 3;
      sums[at] += weight;
      sums[at + 1] += weight * x;
      sums[at + 2] += weight * y;
    }
  }
  return sums;
}

/**
 * The largest shifts in x and in y of the centroids of the weights of the squares both sums hold
 * enough of, and the squares compared
 */
function largestShifts(
  a: Float64Array,
  b: Float64Array,
): { x: number; y: number; squares: number } {
  let x = 0;
  let y = 0;
  let squares = 0;
  for (let at = 0; at < a.length; at += 3) {
    if (a[at] < FRAME_TILE_WEIGHT || b[at] < FRAME_TILE_WEIGHT) continue;
    squares++;
    x = Math.max(x, Math.abs(a[at + 1] / a[at] - b[at + 1] / b[at]));
    y = Math.max(y, Math.abs(a[at + 2] / a[at] - b[at + 2] / b[at]));
  }
  return { x, y, squares };
}

/**
 * How far the frames of one picture lie from those of another, square by square of the drawing
 * buffer: the pixels of the frames are weighted by how much the frames change them (the picture
 * with the frames against the one without), and the centroids of the weights of each square both
 * pictures hold enough of are compared. Gives the largest shift in x and in y, and the squares
 * compared
 */
function frameShifts(
  framedA: Picture,
  plainA: Picture,
  framedB: Picture,
  plainB: Picture,
): { x: number; y: number; squares: number } {
  const { width, height } = framedA;
  const weightOf = (framed: Picture, plain: Picture) => (i: number) => {
    let weight = 0;
    for (let c = 0; c < 4; c++) weight += Math.abs(framed.pixels[i + c] - plain.pixels[i + c]);
    return weight;
  };
  return largestShifts(
    squareSums(width, height, weightOf(framedA, plainA)),
    squareSums(width, height, weightOf(framedB, plainB)),
  );
}

/** How far a pixel of the frames of one picture may lie from those of the other (px) */
const FRAME_REACH = 3;

/**
 * The pixels of the frames of either picture with no pixel of the frames of the other within
 * `FRAME_REACH` pixels: a frame, or a side of one, that one picture alone holds (`frameShifts`
 * compares only the squares both hold). A pixel counts when the frames change it by about
 * 40 percent of one they cover, and one changed at all stands for it in the other picture
 */
function framesAlone(framedA: Picture, plainA: Picture, framedB: Picture, plainB: Picture): number {
  const { width, height } = framedA;
  const changeOf = (framed: Picture, plain: Picture) =>
    Uint16Array.from({ length: width * height }, (_, at) => {
      let change = 0;
      for (let c = 0; c < 4; c++) {
        change += Math.abs(framed.pixels[at * 4 + c] - plain.pixels[at * 4 + c]);
      }
      return change;
    });
  const a = changeOf(framedA, plainA);
  const b = changeOf(framedB, plainB);
  const near = (of: Uint16Array, x: number, y: number): boolean => {
    for (let ny = Math.max(0, y - FRAME_REACH); ny <= Math.min(height - 1, y + FRAME_REACH); ny++) {
      for (
        let nx = Math.max(0, x - FRAME_REACH);
        nx <= Math.min(width - 1, x + FRAME_REACH);
        nx++
      ) {
        if (of[ny * width + nx] > 0) return true;
      }
    }
    return false;
  };
  let alone = 0;
  for (const [p, q] of [
    [a, b],
    [b, a],
  ]) {
    for (let at = 0; at < p.length; at++) {
      if (p[at] >= 255 && !near(q, at % width, Math.floor(at / width))) alone++;
    }
  }
  return alone;
}

/**
 * How far what is drawn in one picture lies from what is drawn in another, square by square, as
 * `frameShifts` compares the frames: the pixels weighted by how dark they are against white (the
 * map under them is the same in both)
 */
function drawnShifts(a: Picture, b: Picture): { x: number; y: number; squares: number } {
  const weightOf = (picture: Picture) => (i: number) =>
    765 - picture.pixels[i] - picture.pixels[i + 1] - picture.pixels[i + 2];
  return largestShifts(
    squareSums(a.width, a.height, weightOf(a)),
    squareSums(b.width, b.height, weightOf(b)),
  );
}

/** The pictures of a gesture: the last one while the pointer is pressed, and the one written */
interface GesturePictures {
  readonly dragged: Picture;
  readonly written: Picture;
}

/**
 * Compares the pictures of a gesture of `FRAMES_APART` (`framed`): makes the gesture again with the
 * frames drawn with nothing (`again`, from the document of the scene), and expects the features
 * alone to lie where they are written, the frames within a pixel of where they are once written, and
 * no pixel of the frames in one picture alone (`framesAlone`)
 */
async function expectFramesApart(
  page: Page,
  scene: { readonly name: string; readonly document: DrawDocument },
  framed: GesturePictures,
  again: () => Promise<GesturePictures>,
): Promise<void> {
  await setFrameOpacity(page, 0);
  try {
    await take(page, { document: scene.document, calls: [] });
    const plain = await again();
    if (OUT) {
      await writePicture(OUT, `${scene.name}/plain-dragged`, plain.dragged);
      await writePicture(OUT, `${scene.name}/plain-written`, plain.written);
    }
    if (scene.name === 'drag/drape/many') {
      // The draped features differ by a fraction of a pixel between the drag and the write
      // already before the sets of motion (c1d8eab9): 26 pixels where the small points
      // overlap, up to 13 levels, the centroids of the squares at most 0.002 px apart
      const features = drawnShifts(plain.dragged, plain.written);
      expect(features.squares).toBeGreaterThan(10);
      expect(features.x, JSON.stringify(features)).toBeLessThan(1);
      expect(features.y, JSON.stringify(features)).toBeLessThan(1);
    } else {
      expect(unmatchedWithinOnePixel(plain.dragged, plain.written)).toBe(0);
    }
    expect(framesAlone(framed.dragged, plain.dragged, framed.written, plain.written)).toBe(0);
    const shifts = frameShifts(framed.dragged, plain.dragged, framed.written, plain.written);
    expect(shifts.squares).toBeGreaterThan(10);
    expect(shifts.x, JSON.stringify(shifts)).toBeLessThan(1);
    expect(shifts.y, JSON.stringify(shifts)).toBeLessThan(1);
  } finally {
    await setFrameOpacity(page, 1);
  }
}

for (const map of DRAG_MAPS) {
  describe(`the pictures of a drag of a feature on the ${map} map`, () => {
    let page: Page;

    beforeAll(async () => {
      page = await openDragPage(map);
    }, browserTimeout(90_000));

    afterAll(async () => {
      await page?.close();
    });

    for (const scene of DRAG_SCENES.filter((s) => s.map === map)) {
      it(`${scene.name}: the feature is drawn where its write lands it, while it is dragged`, {
        timeout: browserTimeout(60_000),
      }, async () => {
        /** Selects, drags and lets go: the pictures and the changes during and after */
        const dragOnce = async () => {
          await page.evaluate((selected) => {
            const w = window as unknown as E2EWindow & { e2eChanges?: number };
            w.draw.selection.set('feature', selected);
            // The changes of the document from here on (counted once per page)
            if (w.e2eChanges === undefined) {
              w.draw.on('document.changed', () => {
                w.e2eChanges = (w.e2eChanges ?? 0) + 1;
              });
            }
            w.e2eChanges = 0;
          }, scene.selected as string[]);
          const [x0, y0] = await pagePointOf(page, scene.from);
          const [x1, y1] = await pagePointOf(page, scene.to);
          await page.mouse.move(x0, y0);
          await page.mouse.down();
          for (let i = 1; i <= 8; i++) {
            await page.mouse.move(x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8);
          }
          const dragged = await capture(page);
          const during = await page.evaluate(
            () => (window as unknown as { e2eChanges: number }).e2eChanges,
          );
          await page.mouse.up();
          await page.evaluate(() => (window as unknown as E2EWindow).draw.waitForWrites());
          const written = await capture(page);
          const after = await page.evaluate(() => {
            const { draw } = window as unknown as E2EWindow;
            return {
              changes: (window as unknown as { e2eChanges: number }).e2eChanges,
              geometry: draw.features.get('a')?.geometry,
            };
          });
          return { dragged, written, during, after };
        };
        const still = await take(page, { document: scene.document, calls: [] });
        const { dragged, written, during, after } = await dragOnce();
        if (OUT) {
          await writePicture(OUT, `${scene.name}/dragged`, dragged);
          await writePicture(OUT, `${scene.name}/written`, written);
        }

        // Nothing is written while it is dragged, and the move once it is let go of
        expect(during).toBe(0);
        expect(after.changes).toBeGreaterThan(0);
        expect(after.geometry).not.toEqual(scene.document.features[0].geometry);
        // It moved while it was dragged, and stays where it was drawn once written
        expect(difference(dragged, still).pixels).toBeGreaterThan(0);
        if (FRAMES_APART.has(scene.name)) {
          await expectFramesApart(page, scene, { dragged, written }, dragOnce);
        } else {
          expect(unmatchedWithinOnePixel(dragged, written)).toBe(0);
        }
      });
    }
  });
}

// ============================================================================
// A drag of a vertex and of a midpoint
// ============================================================================

for (const map of VERTEX_DRAG_MAPS) {
  describe(`the pictures of a drag of vertices on the ${map} map`, () => {
    let page: Page;

    beforeAll(async () => {
      page = await openDragPage(map);
    }, browserTimeout(90_000));

    afterAll(async () => {
      await page?.close();
    });

    for (const scene of VERTEX_DRAG_SCENES.filter((s) => s.map === map)) {
      it(`${scene.name}: the vertices are drawn where their write lands them, while dragged`, {
        timeout: browserTimeout(60_000),
      }, async () => {
        const still = await take(page, { document: scene.document, calls: [] });
        await page.evaluate((selected) => {
          const w = window as unknown as E2EWindow & { e2eChanges?: number };
          w.draw.selection.set('feature', selected);
          // The changes of the document from here on (counted once per page)
          if (w.e2eChanges === undefined) {
            w.draw.on('document.changed', () => {
              w.e2eChanges = (w.e2eChanges ?? 0) + 1;
            });
          }
          w.e2eChanges = 0;
        }, scene.selected as string[]);
        const [x0, y0] = await pagePointOf(page, scene.from);
        const [x1, y1] = await pagePointOf(page, scene.to);
        await page.mouse.move(x0, y0);
        await page.mouse.down();
        for (let i = 1; i <= 8; i++) {
          await page.mouse.move(x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8);
        }
        const dragged = await capture(page);
        const during = await page.evaluate(
          () => (window as unknown as { e2eChanges: number }).e2eChanges,
        );
        await page.mouse.up();
        await page.evaluate(() => (window as unknown as E2EWindow).draw.waitForWrites());
        const written = await capture(page);
        const after = await page.evaluate(() => {
          const { draw } = window as unknown as E2EWindow;
          return {
            changes: (window as unknown as { e2eChanges: number }).e2eChanges,
            geometry: draw.features.get('a')?.geometry as { coordinates: number[][][] },
          };
        });
        if (OUT) {
          await writePicture(OUT, `${scene.name}/dragged`, dragged);
          await writePicture(OUT, `${scene.name}/written`, written);
        }

        const before = scene.document.features[0].geometry as { coordinates: number[][][] };
        // Nothing is written while it is dragged, and the vertices once it is let go of: a vertex
        // moved, or one vertex added
        expect(during).toBe(0);
        expect(after.changes).toBe(1);
        expect(after.geometry.coordinates[0].length).toBe(
          before.coordinates[0].length + (scene.kind === 'midpoint' ? 1 : 0),
        );
        if (scene.kind === 'vertex') {
          // Only the vertex grabbed moved (not the whole area)
          const moved = before.coordinates[0].filter(
            (position, i) =>
              JSON.stringify(position) !== JSON.stringify(after.geometry.coordinates[0][i]),
          );
          expect(moved).toHaveLength(1);
        }
        expect(after.geometry).not.toEqual(before);
        // It moved while it was dragged, and stays where it was drawn once written
        expect(difference(dragged, still).pixels).toBeGreaterThan(0);
        expect(unmatchedWithinOnePixel(dragged, written)).toBe(0);
      });
    }
  });
}

// ============================================================================
// A drag of a handle
// ============================================================================

for (const map of VERTEX_DRAG_MAPS) {
  describe(`the pictures of a drag of a handle on the ${map} map`, () => {
    let page: Page;

    beforeAll(async () => {
      page = await openDragPage(map);
    }, browserTimeout(90_000));

    afterAll(async () => {
      await page?.close();
    });

    for (const scene of HANDLE_DRAG_SCENES.filter((s) => s.map === map)) {
      it(`${scene.name}: the feature is drawn as its write lands it, while the handle is dragged`, {
        timeout: browserTimeout(60_000),
      }, async () => {
        const still = await take(page, { document: scene.document, calls: [] });
        await page.evaluate((selected) => {
          const w = window as unknown as E2EWindow & { e2eChanges?: number };
          w.draw.selection.set('feature', selected);
          // The changes of the document from here on (counted once per page)
          if (w.e2eChanges === undefined) {
            w.draw.on('document.changed', () => {
              w.e2eChanges = (w.e2eChanges ?? 0) + 1;
            });
          }
          w.e2eChanges = 0;
        }, scene.selected as string[]);
        const before = scene.document.features[0] as Feature;
        const handle =
          scene.handle ?? (computeCircleRadiusHandle(before)?.position as [number, number]);
        const [x0, y0] = await pagePointOf(page, handle);
        const [x1, y1] = await pagePointOf(page, [
          handle[0] + scene.by[0],
          handle[1] + scene.by[1],
        ]);
        await page.mouse.move(x0, y0);
        await page.mouse.down();
        for (let i = 1; i <= 8; i++) {
          await page.mouse.move(x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8);
        }
        const dragged = await capture(page);
        const during = await page.evaluate(
          () => (window as unknown as { e2eChanges: number }).e2eChanges,
        );
        await page.mouse.up();
        await page.evaluate(() => (window as unknown as E2EWindow).draw.waitForWrites());
        const written = await capture(page);
        const after = await page.evaluate(() => {
          const { draw } = window as unknown as E2EWindow;
          const a = draw.features.get('a');
          return {
            changes: (window as unknown as { e2eChanges: number }).e2eChanges,
            geometry: a?.geometry,
            radius: a?.properties['maplibre-gl-draw:radiusMeters'],
          };
        });
        if (OUT) {
          await writePicture(OUT, `${scene.name}/dragged`, dragged);
          await writePicture(OUT, `${scene.name}/written`, written);
        }

        // Nothing is written while it is dragged, and the change once it is let go of: the radius
        // of the circle, or the point the handle of the type moves
        expect(during).toBe(0);
        expect(after.changes).toBe(1);
        if (scene.kind === 'radius') {
          expect(after.radius).toBeGreaterThan(
            before.properties['maplibre-gl-draw:radiusMeters'] as number,
          );
          expect(after.geometry).toEqual(before.geometry);
        } else {
          expect(after.geometry).not.toEqual(before.geometry);
        }
        // It changed while it was dragged, and stays as it was drawn once written
        expect(difference(dragged, still).pixels).toBeGreaterThan(0);
        expect(unmatchedWithinOnePixel(dragged, written)).toBe(0);
      });
    }
  });
}

// ============================================================================
// A rotation and a resize of the selection
// ============================================================================

/** The cursor of the page at a point of it */
async function cursorAt(page: Page, [x, y]: [number, number]): Promise<string> {
  await page.mouse.move(x, y);
  return page.evaluate(() => (window as unknown as E2EWindow).map.getCanvas().style.cursor);
}

/**
 * Where the handle of a scene is on the page: found from the corners of the top of its frame,
 * along the line it is drawn on (above the middle of the top for the rotation handle, outward
 * from the corner at the north-east for the resize), by the cursor the page shows over it
 */
async function handleOf(
  page: Page,
  scene: Pick<TransformScene, 'name' | 'top' | 'center'> & { kind: 'rotate' | 'resize' },
): Promise<[number, number]> {
  const [left, right] = scene.top;
  // Outward from the center of the frame, through the middle of its top or its corner: the places
  // are taken on the map, since the ground between them can be higher than both
  const onFrame: [number, number] =
    scene.kind === 'rotate' ? [(left[0] + right[0]) / 2, left[1]] : [right[0], right[1]];
  const beyond = (axis: 0 | 1) => onFrame[axis] + (onFrame[axis] - scene.center[axis]) / 10;
  const from = await pagePointOf(page, onFrame);
  const outside = await pagePointOf(page, [beyond(0), beyond(1)]);
  const cursor = scene.kind === 'rotate' ? 'grab' : 'ne-resize';
  const length = Math.hypot(outside[0] - from[0], outside[1] - from[1]);
  const step: [number, number] = [(outside[0] - from[0]) / length, (outside[1] - from[1]) / length];
  // Along the line, then beside it (on the terrain the line on the page bends from that of the
  // handle a little)
  const side: [number, number] = [-step[1], step[0]];
  const pointAt = (i: number, offset: number): [number, number] => [
    from[0] + step[0] * i + side[0] * offset,
    from[1] + step[1] * i + side[1] * offset,
  ];
  for (const offset of [0, -5, 5, -10, 10, -15, 15]) {
    for (let i = 0; i <= 80; i += 2) {
      if ((await cursorAt(page, pointAt(i, offset))) !== cursor) continue;
      // The middle of the run of points over the handle
      let end = i;
      while (end < i + 12 && (await cursorAt(page, pointAt(end + 1, offset))) === cursor) end++;
      return pointAt((i + end) / 2, offset);
    }
  }
  throw new Error(`no ${cursor} handle found for ${scene.name}`);
}

/** Captures the page until two pictures in a row are the same (the image decoded) */
async function captureSettled(page: Page): Promise<Picture> {
  let last = await capture(page);
  for (let i = 0; i < 10; i++) {
    const next = await capture(page);
    if (difference(last, next).pixels === 0) return next;
    last = next;
  }
  throw new Error('the drawing did not settle');
}

/**
 * The corners on the drawing buffer of a box of the map (south-west and north-east corners), in
 * order around it: pixels of the buffer, from its top
 */
async function bufferCornersOf(
  page: Page,
  [sw, ne]: readonly [[number, number], [number, number]],
): Promise<[number, number][]> {
  return page.evaluate(
    (corners) => {
      const { map } = window as unknown as E2EWindow;
      const canvas = map.getCanvas();
      const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
      const ratio = gl.drawingBufferWidth / canvas.clientWidth;
      return corners.map((corner) => {
        const p = map.project(corner);
        return [p.x * ratio, p.y * ratio] as [number, number];
      });
    },
    [sw, [sw[0], ne[1]], ne, [ne[0], sw[1]]] as [number, number][],
  );
}

/**
 * The pixels of two pictures that differ inside a quadrilateral of the buffer (its corners in
 * order around it, from the top of the buffer), widened by `margin` pixels
 */
function differingIn(
  a: Picture,
  b: Picture,
  corners: readonly [number, number][],
  margin: number,
): number {
  // Whether a pixel is at most `margin` outside each side of the quadrilateral
  const sides = corners.map(([x0, y0], i) => {
    const [x1, y1] = corners[(i + 1) % corners.length];
    const length = Math.hypot(x1 - x0, y1 - y0);
    return { x0, y0, nx: (y1 - y0) / length, ny: -(x1 - x0) / length };
  });
  const center = corners.reduce(([sx, sy], [x, y]) => [sx + x / 4, sy + y / 4], [0, 0]);
  const sign = Math.sign(
    sides[0].nx * (center[0] - sides[0].x0) + sides[0].ny * (center[1] - sides[0].y0),
  );
  const inside = (x: number, y: number) =>
    sides.every(({ x0, y0, nx, ny }) => sign * (nx * (x - x0) + ny * (y - y0)) >= -margin);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  let differing = 0;
  for (let y = Math.max(0, Math.floor(Math.min(...ys) - margin)); y < a.height; y++) {
    if (y > Math.max(...ys) + margin) break;
    // The rows of the pictures are read from the bottom of the buffer
    const row = a.height - 1 - y;
    for (let x = Math.max(0, Math.floor(Math.min(...xs) - margin)); x < a.width; x++) {
      if (x > Math.max(...xs) + margin) break;
      if (!inside(x + 0.5, y + 0.5)) continue;
      const i = (row * a.width + x) * 4;
      for (let c = 0; c < 4; c++) {
        if (a.pixels[i + c] !== b.pixels[i + c]) {
          differing += 1;
          break;
        }
      }
    }
  }
  return differing;
}

for (const map of DRAG_MAPS) {
  describe(`the pictures of a rotation and a resize of the selection on the ${map} map`, () => {
    let page: Page;

    beforeAll(async () => {
      page = await openDragPage(map);
    }, browserTimeout(90_000));

    afterAll(async () => {
      await page?.close();
    });

    for (const scene of TRANSFORM_SCENES.filter((s) => s.map === map)) {
      it(`${scene.name}: the features are drawn where the write lands them, while it is dragged`, {
        timeout: browserTimeout(60_000),
      }, async () => {
        // While it turns, the frames of the selection are the boxes of the document with their
        // corners turned, and once written the boxes of the features turned, which differ: the
        // frames of a rotation are drawn with nothing, and compared by the tests of the frames
        // (frame-pictures.e2e.test.ts). Those of a resize are level boxes, as the boxes written,
        // and are compared (off the flat map apart from the features, `FRAMES_APART`)
        await setFrameOpacity(page, scene.kind === 'rotate' ? 0 : 1);
        await take(page, { document: scene.document, calls: [] });
        /** Selects, drags the handle and lets go: the pictures and the changes during and after */
        const dragOnce = async () => {
          await page.evaluate((selected) => {
            const w = window as unknown as E2EWindow & { e2eChanges?: number };
            w.draw.selection.set('feature', selected);
            if (w.e2eChanges === undefined) {
              w.draw.on('document.changed', () => {
                w.e2eChanges = (w.e2eChanges ?? 0) + 1;
              });
            }
            w.e2eChanges = 0;
          }, scene.selected as string[]);
          const still = await captureSettled(page);
          const [x0, y0] = await handleOf(page, scene);
          const [dx, dy] = scene.kind === 'rotate' ? [90, 50] : [40, -30];
          await page.mouse.move(x0, y0);
          await page.mouse.down();
          for (let i = 1; i <= 8; i++) {
            await page.mouse.move(x0 + (dx * i) / 8, y0 + (dy * i) / 8);
          }
          const dragged = await capture(page);
          const during = await page.evaluate(
            () => (window as unknown as { e2eChanges: number }).e2eChanges,
          );
          await page.mouse.up();
          await page.evaluate(() => (window as unknown as E2EWindow).draw.waitForWrites());
          const written = await capture(page);
          const after = await page.evaluate(() => {
            const { draw } = window as unknown as E2EWindow;
            return {
              changes: (window as unknown as { e2eChanges: number }).e2eChanges,
              sign: draw.features.get('sign')?.properties,
              circle: draw.features.get('cir')?.properties,
              image: draw.features.get('img')?.properties,
            };
          });
          return { still, dragged, written, during, after };
        };
        const { still, dragged, written, during, after } = await dragOnce();
        if (OUT) {
          await writePicture(OUT, `${scene.name}/dragged`, dragged);
          await writePicture(OUT, `${scene.name}/written`, written);
        }

        // Nothing is written while it is dragged, and the operation once it is let go of
        expect(during).toBe(0);
        expect(after.changes).toBeGreaterThan(0);
        // The fields the types declare are written: the rotations, or the sizes
        if (scene.kind === 'rotate') {
          expect(after.sign?.[SIGN_FIELDS.rotation]).not.toBe(20);
          expect(after.image?.['maplibre-gl-draw:rotation']).not.toBe(15);
        } else {
          expect(after.sign?.[SIGN_FIELDS.size]).not.toBe(1);
          expect(after.circle?.['maplibre-gl-draw:radiusMeters']).not.toBe(
            (scene.document.features[2].properties as Record<string, unknown>)[
              'maplibre-gl-draw:radiusMeters'
            ],
          );
        }
        // It moved while it was dragged, and stays where it was drawn once written
        expect(difference(dragged, still).pixels).toBeGreaterThan(0);
        if (FRAMES_APART.has(scene.name)) {
          await expectFramesApart(page, scene, { dragged, written }, dragOnce);
        } else {
          expect(unmatchedWithinOnePixel(dragged, written)).toBe(0);
        }
      });
    }

    for (const scene of LOCK_SCENES.filter((s) => s.map === map)) {
      it(`${scene.name}: the locked feature stays where it is, and the others are drawn where the write lands them`, {
        timeout: browserTimeout(60_000),
      }, async () => {
        // The frame and the handles are drawn with nothing: the frame holds the locked feature,
        // and only the features are compared
        const style = await page.evaluate(() => {
          const { draw } = window as unknown as E2EWindow;
          const before = draw.options.get().selectionStyle;
          const color = '#ff2d55';
          const none = { size: 10, fillColor: color, fillOpacity: 0, strokeColor: color } as const;
          draw.options.update({
            selectionStyle: {
              ...before,
              boundingBox: {
                stroke: { width: 2, color, opacity: 0, lineStyle: 'solid' },
                margin: 10,
              },
              resizeHandle: {
                point: { ...none, shape: 'square', strokeWidth: 0, strokeOpacity: 0 },
              },
              rotateHandle: {
                point: { ...none, shape: 'circle', strokeWidth: 0, strokeOpacity: 0 },
                distance: 10,
                connector: { width: 2, color, opacity: 0, lineStyle: 'solid' },
              },
            },
          });
          return before;
        });
        try {
          await take(page, { document: scene.document, calls: [] });
          await page.evaluate((selected) => {
            const w = window as unknown as E2EWindow & { e2eChanges?: number };
            w.draw.selection.set('feature', selected);
            if (w.e2eChanges === undefined) {
              w.draw.on('document.changed', () => {
                w.e2eChanges = (w.e2eChanges ?? 0) + 1;
              });
            }
            w.e2eChanges = 0;
          }, scene.selected as string[]);
          const still = await captureSettled(page);
          // The locked feature
          const box = await bufferCornersOf(page, scene.lockedBox);
          const [x0, y0] =
            scene.kind === 'rotate'
              ? await handleOf(page, { ...scene, kind: 'rotate' })
              : await pagePointOf(page, [scene.from[0], scene.from[1]]);
          const [x1, y1] =
            scene.kind === 'rotate'
              ? [x0 + 40, y0 + 10]
              : await pagePointOf(page, [scene.to[0], scene.to[1]]);
          await page.mouse.move(x0, y0);
          await page.mouse.down();
          for (let i = 1; i <= 8; i++) {
            await page.mouse.move(x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8);
          }
          const dragged = await capture(page);
          const during = await page.evaluate(
            () => (window as unknown as { e2eChanges: number }).e2eChanges,
          );
          await page.mouse.up();
          await page.evaluate(() => (window as unknown as E2EWindow).draw.waitForWrites());
          const written = await capture(page);
          const after = await page.evaluate((locked) => {
            const { draw } = window as unknown as E2EWindow;
            return {
              changes: (window as unknown as { e2eChanges: number }).e2eChanges,
              a: draw.features.get('a')?.geometry,
              locked: draw.features.get(locked)?.geometry,
            };
          }, scene.locked);
          if (OUT) {
            await writePicture(OUT, `${scene.name}/dragged`, dragged);
            await writePicture(OUT, `${scene.name}/written`, written);
          }

          // Nothing is written while it is dragged; once let go of, the others are written and
          // the locked feature is not
          expect(during).toBe(0);
          expect(after.changes).toBeGreaterThan(0);
          expect(after.a).not.toEqual(scene.document.features[0].geometry);
          expect(after.locked).toEqual(
            scene.document.features.find((f) => f.id === scene.locked)?.geometry,
          );
          // The others moved while it was dragged, and stay where they were drawn once written
          expect(difference(dragged, still).pixels).toBeGreaterThan(0);
          expect(unmatchedWithinOnePixel(dragged, written)).toBe(0);
          // The pixels of the locked feature do not change from the start to the end
          // (with its outline, 3 pixels wide)
          expect(differingIn(still, dragged, box, 3)).toBe(0);
          expect(differingIn(still, written, box, 3)).toBe(0);
        } finally {
          await page.evaluate((before) => {
            (window as unknown as E2EWindow).draw.options.update({ selectionStyle: before });
          }, style);
        }
      });
    }
  });
}
