// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures of the sketches an extension adds with the public `draw.sketches.add`, compared
 * with the pictures of the same changes written to the document
 *
 * Each scene loads the document of three features (an area, a line and a point), adds its
 * sketches and takes a picture (`gl.readPixels`), removes them, writes the same changes with
 * `draw.features` and takes a picture again. A sketch draws the features themselves as the write
 * would leave them, so the two pictures hold the same pixels: every pixel of either picture has
 * a pixel of the same color (within 1 level a channel) at most 1 pixel away in the other, both
 * ways. The scenes are the three kinds of sketch (`transform`, `placeVertices`, `update`), the
 * three kinds stacked on one feature in the order they are drawn whatever the order they were
 * added in, and the `style` of the sketches put over the look of the features. Each runs on the
 * flat map, on the test terrain and on the globe. A last scene moves a layer of many features on
 * the flat map by a sketch that holds a set of motion, and compares its picture with that of the
 * same move drawn without a set.
 *
 * With `DRAW_PICTURES_OUT` set to a folder, the pictures are written there
 * (`compare-pictures.ts`), as `sketch/<map>/<scene>/sketched` and `.../written`.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DrawDocument, Feature, FeaturePatch, SketchInput } from '../index.js';
import { browserTimeout } from '../test-utils.js';
import { difference, type Picture, writePicture } from './compare-pictures.js';
import { type Bundle, bundlePage, type E2EWindow, launchBrowser, openMapPage } from './harness.js';
import { MAP_SETUPS, TERRAIN_EXAGGERATION } from './picture-scenes.js';

/** The maps the scenes run on: the flat map (mercator), the test terrain and the globe */
const MAPS = ['flat', 'terrain', 'globe'] as const;
type SketchMap = (typeof MAPS)[number];

/** The frames the page draws at most before a picture, waiting for the drawing to finish */
const SETTLE_FRAMES = 300;

/** The size of the unit of the places, in CSS pixels of the map at the zoom of its camera */
const UNIT_PX = 28;

/** The ID of the layer of the scenes */
const LAYER = 'sketches';

const OUT = process.env.DRAW_PICTURES_OUT;

/** What the test page carries besides the map and the draw instance */
interface PicturesWindow extends E2EWindow {
  e2e: {
    terrain: {
      addTestTerrain(map: import('maplibre-gl').Map, exaggeration: number): Promise<void>;
    };
  };
}

/**
 * A change written to the document after the sketches are removed: a patch of a feature, or a
 * move of features (written with `features.translate`)
 */
type Write =
  | { kind: 'update'; id: string; patch: FeaturePatch }
  | { kind: 'translate'; ids: string[]; from: [number, number]; to: [number, number] };

/** A scene: the sketches, in the order they are added, and the same changes as writes */
interface SketchScene {
  readonly name: string;
  readonly document: DrawDocument;
  readonly sketches: readonly SketchInput[];
  readonly writes: readonly Write[];
}

/** A position `dx`, `dy` units from the center of the camera of a map */
function placesOf(map: SketchMap): (dx: number, dy: number) => [number, number] {
  const { center, zoom } = MAP_SETUPS[map].camera;
  const unit = (UNIT_PX * 360) / (512 * 2 ** zoom);
  return (dx, dy) => [center[0] + dx * unit, center[1] + dy * unit];
}

/** The scenes of a map */
function scenesOf(map: SketchMap): SketchScene[] {
  const at = placesOf(map);
  const zoom = MAP_SETUPS[map].camera.zoom;
  const ring = [at(-4, -2), at(-1, -2), at(-1, 1), at(-4, 1), at(-4, -2)];
  const line = [at(1, -2), at(2.5, 0), at(4, -1)];
  const feature = (
    id: string,
    geometry: Feature['geometry'],
    style: Feature['style'],
  ): Feature => ({
    id,
    type: geometry.type,
    geometry,
    layerId: LAYER,
    groupId: undefined,
    visible: true,
    locked: false,
    properties: { 'maplibre-gl-draw:createdZoom': zoom },
    style,
  });
  const document: DrawDocument = {
    version: '3.0.0',
    metadata: { title: 'sketches' },
    layerOrder: [LAYER],
    layers: [
      {
        id: LAYER,
        name: 'Sketches',
        visible: true,
        locked: false,
        opacity: 1,
        styleRule: undefined,
        metadata: undefined,
        items: ['a', 'b', 'c'],
      },
    ],
    features: [
      feature(
        'a',
        { type: 'Polygon', coordinates: [ring] },
        { fillColor: '#3a86ff', fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 3 },
      ),
      feature(
        'b',
        { type: 'LineString', coordinates: line },
        { strokeColor: '#ff006e', strokeWidth: 4 },
      ),
      feature(
        'c',
        { type: 'Point', coordinates: at(0, 2.5) },
        { pointColor: '#fb5607', pointRadius: 10, pointShape: 'circle', pointStrokeWidth: 2 },
      ),
    ],
  };
  const from = at(0, 0);
  const to = at(1.2, -0.8);
  const translate = (ids: string[]): SketchInput['edit'] => ({
    kind: 'transform',
    target: ids,
    operation: { kind: 'translate', from, to },
  });
  // The vertex 2 of the ring of the area put elsewhere, and a vertex added to the line before its
  // vertex 2
  const placed = at(-0.2, 1.6);
  const added = at(3.6, 0.8);
  const ringPlaced = ring.map((p, i) => (i === 2 ? placed : p));
  const linePlaced = [line[0], line[1], added, line[2]];
  const placements: SketchInput['edit'] = {
    kind: 'placeVertices',
    vertices: [
      { featureId: 'a', vertex: { ring: 0, index: 2 }, position: placed },
      { featureId: 'b', vertex: { ring: 0, index: 2 }, position: added, added: true },
    ],
  };
  const placedWrites: Write[] = [
    {
      kind: 'update',
      id: 'a',
      patch: { geometry: { type: 'Polygon', coordinates: [ringPlaced] } },
    },
    {
      kind: 'update',
      id: 'b',
      patch: { geometry: { type: 'LineString', coordinates: linePlaced } },
    },
  ];
  const reshaped: FeaturePatch = {
    geometry: {
      type: 'Polygon',
      coordinates: [[at(-5, -1), at(-2, -3), at(0, 0), at(-3, 2), at(-5, -1)]],
    },
    style: { fillColor: '#8338ec' },
  };
  const tint: FeaturePatch = {
    style: { fillColor: '#ffbe0b', strokeColor: '#00a000', strokeWidth: 5 },
  };
  // The look of the move and that of the sketch of the patch: both give `strokeColor`, and the
  // look of the sketch of the patch gives `strokeWidth` as its patch does
  const dashed = { strokeColor: '#e11d48', lineStyle: 'dashed' } as const;
  const thick = { strokeColor: '#7a00ff', strokeWidth: 8 } as const;
  return [
    {
      name: 'transform',
      document,
      sketches: [{ id: 'move', edit: translate(['a', 'b', 'c']) }],
      writes: [{ kind: 'translate', ids: ['a', 'b', 'c'], from, to }],
    },
    {
      name: 'place-vertices',
      document,
      sketches: [{ id: 'vertices', edit: placements }],
      writes: placedWrites,
    },
    {
      name: 'update',
      document,
      sketches: [{ id: 'patch', edit: { kind: 'update', featureId: 'a', patch: reshaped } }],
      writes: [{ kind: 'update', id: 'a', patch: reshaped }],
    },
    {
      // Added in the order move, patch, vertices; drawn in the order patch, vertices, move
      name: 'stacked',
      document,
      sketches: [
        { id: 'move', edit: translate(['a', 'b']) },
        { id: 'patch', edit: { kind: 'update', featureId: 'a', patch: tint } },
        { id: 'vertices', edit: placements },
      ],
      writes: [
        { kind: 'update', id: 'a', patch: tint },
        ...placedWrites,
        { kind: 'translate', ids: ['a', 'b'], from, to },
      ],
    },
    {
      // The look: that of the document, the `style` of the patch of `update` over it, then the
      // `style` of the sketches in the order of their kinds, whatever the order they were added
      // in: the sketch of the patch, added after the move, gives its `strokeWidth` over that of
      // its patch, and the move gives its `strokeColor` over both
      name: 'style',
      document,
      sketches: [
        { id: 'move', edit: translate(['a', 'b']), style: dashed },
        { id: 'patch', edit: { kind: 'update', featureId: 'a', patch: tint }, style: thick },
      ],
      writes: [
        { kind: 'update', id: 'a', patch: { style: { ...tint.style, ...thick, ...dashed } } },
        { kind: 'update', id: 'b', patch: { style: dashed } },
        { kind: 'translate', ids: ['a', 'b'], from, to },
      ],
    },
  ];
}

/** The scene names every map runs, as the test lists them */
const SCENE_NAMES = ['transform', 'place-vertices', 'update', 'stacked', 'style'];

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

/** Opens the page of a map: its camera, and its terrain or its globe */
async function openPage(map: SketchMap): Promise<Page> {
  const setup = MAP_SETUPS[map];
  const page = await openMapPage(browser, bundle, setup.camera);
  await page.evaluate(
    async ({ terrain, globe, exaggeration }) => {
      const w = window as unknown as PicturesWindow;
      if (globe) w.map.setProjection({ type: 'globe' });
      if (terrain) await w.e2e.terrain.addTestTerrain(w.map, exaggeration);
    },
    { terrain: setup.terrain, globe: setup.globe, exaggeration: TERRAIN_EXAGGERATION },
  );
  return page;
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

/**
 * The pixels of either picture that have no pixel of the same color (within 1 level a channel)
 * at most 1 pixel away in the other: each picture widened by 1 pixel holds every pixel of the
 * other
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

describe('the scenes of the sketches', () => {
  it('are the same on every map, with every kind of sketch, stacked and with a style', () => {
    for (const map of MAPS) {
      const scenes = scenesOf(map);
      expect(scenes.map((s) => s.name)).toEqual(SCENE_NAMES);
      const kinds = new Set(scenes.flatMap((s) => s.sketches.map((k) => k.edit.kind)));
      expect([...kinds].sort()).toEqual(['placeVertices', 'transform', 'update']);
      const stacked = scenes.find((s) => s.name === 'stacked');
      expect(new Set(stacked?.sketches.map((k) => k.edit.kind)).size).toBe(3);
      expect(scenes.find((s) => s.name === 'style')?.sketches.some((k) => k.style)).toBe(true);
    }
  });
});

for (const map of MAPS) {
  describe(`the pictures of the sketches on the ${map} map`, () => {
    let page: Page;

    beforeAll(async () => {
      page = await openPage(map);
    }, browserTimeout(90_000));

    afterAll(async () => {
      await page?.close();
    });

    for (const scene of scenesOf(map)) {
      it(`${scene.name}: the sketches draw the features as the writes leave them`, {
        timeout: browserTimeout(60_000),
      }, async () => {
        await page.evaluate(async (document) => {
          const { draw } = window as unknown as E2EWindow;
          for (const sketch of draw.sketches.list()) {
            if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
          }
          draw.setMode('select');
          draw.selection.clear();
          if (!(await draw.document.load(document as DrawDocument))) {
            throw new Error('the document of the scene was not loaded');
          }
        }, scene.document);
        const still = await capture(page);

        await page.evaluate((sketches) => {
          const { draw } = window as unknown as E2EWindow;
          for (const sketch of sketches) draw.sketches.add(sketch as SketchInput);
        }, scene.sketches as SketchInput[]);
        const sketched = await capture(page);
        const unwritten = await page.evaluate(() =>
          (window as unknown as E2EWindow).draw.features
            .list()
            .map((f) => ({ id: f.id, geometry: f.geometry, style: f.style })),
        );

        await page.evaluate(async (writes) => {
          const { draw } = window as unknown as E2EWindow;
          for (const sketch of draw.sketches.list()) {
            if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
          }
          for (const write of writes as Write[]) {
            if (write.kind === 'update') {
              if (!draw.features.update(write.id, write.patch)) {
                throw new Error(`the update of ${write.id} was refused`);
              }
            } else if (
              !(await draw.features.translate(write.ids, { from: write.from, to: write.to }))
            ) {
              throw new Error('the move was refused');
            }
          }
          await draw.waitForWrites();
        }, scene.writes as Write[]);
        const written = await capture(page);
        if (OUT) {
          await writePicture(OUT, `sketch/${map}/${scene.name}/sketched`, sketched);
          await writePicture(OUT, `sketch/${map}/${scene.name}/written`, written);
        }

        // The sketches wrote nothing, and changed what is drawn
        expect(unwritten).toEqual(
          scene.document.features.map((f) => ({ id: f.id, geometry: f.geometry, style: f.style })),
        );
        expect(difference(sketched, still).pixels).toBeGreaterThan(0);
        // What they draw is what the writes leave
        expect(unmatchedWithinOnePixel(sketched, written)).toBe(0);
      });
    }
  });
}

/**
 * The pixels of either picture whose color is not within the colors the other takes at most 1
 * pixel away (each channel between the least and the most of the 3 by 3 pixels around, within 1
 * level): a picture whose shapes lie less than a pixel from those of the other. The program of the
 * rows moves a position in Float32 from the center of the camera, the current path writes it
 * moved in Float64, so an edge may lie a few thousandths of a pixel apart, which changes the
 * coverage of the pixels of an edge smoothed by more than a level but keeps it between those of
 * its neighbours
 */
function unmatchedBetweenNeighbours(a: Picture, b: Picture): number {
  if (a.width !== b.width || a.height !== b.height) return a.width * a.height;
  const { width, height } = a;
  let unmatched = 0;
  for (const [p, q] of [
    [a.pixels, b.pixels],
    [b.pixels, a.pixels],
  ]) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        let within = true;
        for (let c = 0; c < 4 && within; c++) {
          let least = 255;
          let most = 0;
          for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
            for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
              const value = q[(ny * width + nx) * 4 + c];
              least = Math.min(least, value);
              most = Math.max(most, value);
            }
          }
          within = p[i + c] >= least - 1 && p[i + c] <= most + 1;
        }
        if (!within) unmatched++;
      }
    }
  }
  return unmatched;
}

/** The features of the scene of many features: more than an extension moves without a set */
const MANY = 1_100;

/** The sketches of extensions that take the sets 3 to 7 before the move of the current path */
const FILLERS = 5;

/**
 * The document of many small features on the flat map, a point, a solid line, an area and a
 * dashed line in turn, and of a layer of more points out of the view that the fillers name
 */
function manyDocument(): DrawDocument {
  const at = placesOf('flat');
  const zoom = MAP_SETUPS.flat.camera.zoom;
  const columns = 44;
  const cell = 0.45;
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
  for (let i = 0; i < MANY; i++) {
    const x = -10 + (i % columns) * cell;
    const y = -6 + Math.floor(i / columns) * cell;
    const id = `m${i}`;
    switch (i % 4) {
      case 0:
        feature(
          id,
          'many',
          { type: 'Point', coordinates: at(x, y) },
          {
            pointColor: '#fb5607',
            pointRadius: 3,
          },
        );
        break;
      case 1:
        feature(
          id,
          'many',
          { type: 'LineString', coordinates: [at(x - 0.15, y), at(x + 0.15, y + 0.1)] },
          {
            strokeColor: '#ff006e',
            strokeWidth: 2,
          },
        );
        break;
      case 2: {
        const d = 0.15;
        const ring = [
          at(x - d, y - d),
          at(x + d, y - d),
          at(x + d, y + d),
          at(x - d, y + d),
          at(x - d, y - d),
        ];
        feature(
          id,
          'many',
          { type: 'Polygon', coordinates: [ring] },
          {
            fillColor: '#3a86ff',
            fillOpacity: 0.6,
            strokeColor: '#1b1b3a',
            strokeWidth: 1,
          },
        );
        break;
      }
      default:
        feature(
          id,
          'many',
          { type: 'LineString', coordinates: [at(x - 0.18, y - 0.1), at(x + 0.18, y + 0.1)] },
          {
            strokeColor: '#e11d48',
            strokeWidth: 2,
            lineStyle: 'dashed',
          },
        );
    }
  }
  for (let i = 0; i < 1_025; i++) {
    feature(
      `f${i}`,
      'filler',
      { type: 'Point', coordinates: at(2_000 + (i % 40), 2_000 + Math.floor(i / 40)) },
      {
        pointRadius: 2,
      },
    );
  }
  const layer = (id: string, items: string[]) => ({
    id,
    name: id,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
    items,
  });
  return {
    version: '3.0.0',
    metadata: { title: 'many' },
    layerOrder: ['many', 'filler'],
    layers: [
      layer(
        'many',
        features.filter((f) => f.layerId === 'many').map((f) => f.id),
      ),
      layer(
        'filler',
        features.filter((f) => f.layerId === 'filler').map((f) => f.id),
      ),
    ],
    features,
  };
}

/**
 * A layer of many features moved by the sketch of an extension, selected so that the frames of
 * its rows are drawn: drawn by the program of the rows from the set the sketch takes (the fast
 * path), and drawn as the sketch draws the rows when five extensions that name more features than
 * are kept took the sets 3 to 7 first and the same move takes none (the current path). The two
 * pictures are the same within a pixel (`unmatchedBetweenNeighbours`), without the selection and
 * with it.
 */
describe('the pictures of a move of many features on the flat map', () => {
  let page: Page;

  beforeAll(async () => {
    page = await openPage('flat');
  }, browserTimeout(90_000));

  afterAll(async () => {
    await page?.close();
  });

  it('are the same moved by a set of motion as drawn by the sketch, with the frames of the rows', {
    timeout: browserTimeout(120_000),
  }, async () => {
    const at = placesOf('flat');
    const move: SketchInput = {
      id: 'move',
      edit: {
        kind: 'transform',
        target: { layerIds: ['many'] },
        operation: { kind: 'translate', from: at(0, 0), to: at(1.2, -0.8) },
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
    const take = async (sketches: SketchInput[], selected: boolean): Promise<Picture> => {
      await page.evaluate(
        async ({ document, sketches, selected }) => {
          const { draw } = window as unknown as E2EWindow;
          for (const sketch of draw.sketches.list()) {
            if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
          }
          draw.setMode('select');
          draw.selection.clear();
          if (!(await draw.document.load(document as DrawDocument))) {
            throw new Error('the document of the scene was not loaded');
          }
          if (selected) draw.selection.set('layer', ['many']);
          for (const sketch of sketches) draw.sketches.add(sketch as SketchInput);
        },
        { document: manyDocument(), sketches, selected },
      );
      return capture(page);
    };
    for (const selected of [false, true]) {
      const name = selected ? 'many-selected' : 'many';
      const still = await take([], selected);
      const fast = await take([move], selected);
      const current = await take([...fillers, move], selected);
      if (OUT) {
        await writePicture(OUT, `sketch/flat/${name}/fast`, fast);
        await writePicture(OUT, `sketch/flat/${name}/current`, current);
      }
      // The comparison tells a move of the features apart
      expect(unmatchedBetweenNeighbours(fast, still), name).toBeGreaterThan(1_000);
      expect(unmatchedBetweenNeighbours(fast, current), name).toBe(0);
    }
  });
});
