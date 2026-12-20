// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of the rows of a selection of more than 1,024 features moved by sketches, against the
 * frames their shapes as drawn have: worked out in float64 with the computation the writes move the
 * positions by (`applyBuiltInTransform`), or drawn once the move is written
 *
 * On the flat map at zoom 9, a grid of diamonds (no position at the corners of their boxes) moved by
 * the sketches of an extension, selected with points far out of the view:
 *
 * - Turned; scaled, then turned (two sketches, the first being written); turned, then scaled. The
 *   frame of a stack that turns after its last scaling is the box of the positions moved by the
 *   operations up to that scaling, its corners moved by the operations after it; the frame of one
 *   that ends with a scaling is the level box of the positions moved
 * - The rows the CPU moves (diamonds with a dashed outline, large Circles): their extents and their
 *   frames under a scaling; and scaled, then turned, where the edge pass does not write them, their
 *   frames made from the corners of the boxes the document holds, moved by the scaling
 * - Diamonds turned by a sketch without a set of motion: the level boxes of their shapes as drawn
 * - A polygon as large as a continent made ten times narrower
 *
 * On the terrain seen from far, on the terrain the drape paints and on the globe, diamonds, lines
 * and points moved and scaled. On the drape only the points are in chunks of rows, and the case of
 * their chunk refused for the share of the parts of the GPU memory that give way is drawn too.
 *
 * The extents of the aggregates (`extent-gather.ts`), read from their target, against the boxes
 * worked out in float64 of what they hold: the whole selection and its features with an area, of
 * many features and of a few, with rows not in view, parts of the features moved or written, sets
 * framed in a color with and without frames, turning sets the aggregate leans with or not, a
 * selection on both sides of the antimeridian and one over the world carried to a pole.
 *
 * The outlines of the quads worked out are drawn as lines, and the pictures are compared as
 * `frame-pictures.e2e.test.ts` compares them (no pixel of the color of the frames more than 1 pixel
 * away from one of the other picture). With `DRAW_PICTURES_OUT` set to a folder, the pictures are
 * written there (`compare-pictures.ts`), as `motion-frames/<name>`; with `RECORD_EXTENTS` set, the
 * pixels compared and the counts of the passes are printed.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DrawDocument, Feature, SketchInput, TransformOperation } from '../index.js';
import { applyMarginToBoundingBox, type CoordinateTransform } from '../shared/math/transform.js';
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
import {
  AREA,
  type Box,
  boxOf,
  capes,
  cornersOf,
  country,
  diamond,
  documentOf,
  drawnPositions,
  edgesApart,
  featureOf,
  fillingZoom,
  frameMask,
  islands,
  type Mask,
  movedBy,
  nineParts,
  type Position,
  partsOf,
  pentagon,
  pixelsApart,
  pixelsWithout,
  type Quad,
  randomOf,
  roundRing,
  squareRing,
} from './motion-scenes.js';
import { MAP_SETUPS, TERRAIN_EXAGGERATION } from './picture-scenes.js';

/** The frames the page draws at most, waiting for the drawing to finish */
const SETTLE_FRAMES = 300;

/** The frame of a feature: its width and its margin (CSS pixels), and its color (green) */
const FRAME = { width: 2, margin: 2, color: '#00c800' } as const;

/** The points selected with the features moved, out of the view: more than 1,024 are selected */
const FAR_POINTS = 1_100;
const FAR_IDS = Array.from({ length: FAR_POINTS }, (_, i) => `q${i}`);

const PICTURES_OUT = process.env.DRAW_PICTURES_OUT;

/** The extents of the aggregates, and what they are drawn with besides (`readMotionExtents`) */
interface Aggregates {
  anchor: Position;
  selection: {
    all: Box | null;
    areas: Box | null;
    tilts: [number, number];
    few: {
      moved: number;
      still: Box | null;
      stillAreas: Box | null;
      hasArea: boolean;
    } | null;
  } | null;
  sets: Array<{
    id: string;
    line: number;
    tilt: number;
    others: Box | null;
    box: Box | null;
  }>;
}

/** What `readMotionExtents` gives */
interface MotionExtents {
  anchor: Position | null;
  rows: Record<string, Box | null>;
  far: string[];
  aggregates: Aggregates | null;
  passRuns: { edge: number; gather: number; compact: number };
  passDraws: { edge: number; gather: number; compact: number };
}

/** The points selected with the features moved, half of them about each of two corners */
function farPoints(corners: readonly [Position, Position], zoom: number): Feature[] {
  return FAR_IDS.map((id, i) => {
    const [x, y] = corners[i % 2] as Position;
    const at: Position = [x + (i % 40) * 0.01, y + Math.floor(i / 40) * 0.01];
    return featureOf(id, 'far', { type: 'Point', coordinates: at }, { pointRadius: 2 }, zoom);
  });
}

let browser: Browser;
let bundle: Bundle;

/** The page of a kind of map, and its draw instance made again with the engine kept */
async function openPage(camera: Camera, terrain = false, globe = false): Promise<Page> {
  const page = await openMapPage(browser, bundle, camera);
  await page.evaluate(
    async ({ terrain, globe, exaggeration }) => {
      const w = window as unknown as {
        map: import('maplibre-gl').Map;
        draw: { destroy(): void };
        e2e: {
          terrain: {
            addTestTerrain(map: import('maplibre-gl').Map, exaggeration: number): Promise<void>;
          };
          internals: {
            createDrawWithEngine: (map: unknown) => {
              draw: { destroy(): void };
              readMotionExtents: unknown;
              gpuLedger: unknown;
            };
          };
        };
        readMotionExtents: unknown;
        gpuLedger: unknown;
      };
      w.draw.destroy();
      if (globe) w.map.setProjection({ type: 'globe' });
      if (terrain) await w.e2e.terrain.addTestTerrain(w.map, exaggeration);
      const made = w.e2e.internals.createDrawWithEngine(w.map);
      w.draw = made.draw;
      w.readMotionExtents = made.readMotionExtents;
      w.gpuLedger = made.gpuLedger;
    },
    { terrain, globe, exaggeration: TERRAIN_EXAGGERATION },
  );
  return page;
}

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(90_000));

afterAll(async () => {
  await browser?.close();
});

/** A scene: its document, its camera, the features selected, and what moves which of them */
interface Scene {
  readonly document: DrawDocument;
  readonly camera: Camera;
  /** The features selected (more than 1,024) */
  readonly ids: readonly string[];
  readonly target: { readonly layerIds: readonly string[] } | readonly string[];
  /** The operations, one after the other */
  readonly operations: readonly TransformOperation[];
}

/** What was drawn of a scene */
interface Taken {
  readonly picture: Picture;
  /** Whether the drape painted the areas and the lines */
  readonly draped: boolean;
}

/**
 * The picture of a scene moved by the sketches of an extension (each operation but the last one
 * being written, so that the next is stacked on it), or by the writes
 */
async function take(page: Page, scene: Scene, how: 'sketch' | 'written'): Promise<Taken> {
  if (scene.ids.length <= 1_024 && how === 'sketch')
    throw new Error('the scene selects too few features');
  const { width, height, base64, draped } = await page.evaluate(
    async ({ document, camera, ids, target, operations, how, style, frames }) => {
      const { draw, map } = window as unknown as E2EWindow;
      map.jumpTo(camera);
      for (const sketch of draw.sketches.list()) {
        if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
      }
      draw.setMode('select');
      draw.selection.clear();
      const { width, color, margin } = style;
      draw.options.update({
        selectionStyle: {
          ...draw.options.get().selectionStyle,
          boundingBox: { stroke: { width, color, opacity: 1, lineStyle: 'solid' }, margin },
        },
      });
      if (!(await draw.document.load(document as DrawDocument))) {
        throw new Error('the document of the scene was not loaded');
      }
      if (how === 'written') {
        for (const { kind, ...values } of operations) {
          const edit = draw.features[kind] as (t: unknown, v: unknown) => Promise<unknown>;
          if (!(await edit.call(draw.features, target, values))) {
            throw new Error('an operation of the scene was not written');
          }
        }
      }
      draw.selection.set('feature', ids);
      const frame = (): Promise<void> =>
        new Promise((resolve) => requestAnimationFrame(() => resolve()));
      // Enough frames for the drape to settle, then until everything is in and built
      const settled = async (): Promise<void> => {
        for (let i = 0; i < 12; i++) {
          map.triggerRepaint();
          await frame();
        }
        for (let i = 0; ; i++) {
          if (!draw.hasPendingWork() && map.loaded() && map.areTilesLoaded()) break;
          if (i >= frames) throw new Error('the drawing did not finish');
          map.triggerRepaint();
          await frame();
        }
      };
      if (how === 'sketch') {
        // The frames of the selection are drawn before the sketch comes, as before a drag: those of
        // a selection and a sketch put in the task the document is loaded in are not drawn
        await settled();
        operations.forEach((operation, i) => {
          draw.sketches.add({
            id: `move-${i}`,
            edit: { kind: 'transform', target, operation },
            isBeingWritten: i < operations.length - 1,
          } as SketchInput);
        });
      }
      await settled();
      return new Promise<{ width: number; height: number; base64: string; draped: boolean }>(
        (resolve) => {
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
            const draped = draw.debug.terrain().drape.used;
            resolve({ width: w, height: h, base64: btoa(text), draped });
          });
          map.triggerRepaint();
        },
      );
    },
    { ...scene, how, style: FRAME, frames: SETTLE_FRAMES },
  );
  return { picture: { width, height, pixels: Buffer.from(base64, 'base64') }, draped };
}

/** The extents of a layer as the GPU holds them now */
async function extentsOf(page: Page, layerId: string): Promise<MotionExtents> {
  const read = await page.evaluate(
    (id) =>
      (window as unknown as { readMotionExtents: (id: string) => unknown }).readMotionExtents(id),
    layerId,
  );
  if (!read) throw new Error('the instance has no extents');
  return read as MotionExtents;
}

/**
 * The document of the outlines of quads widened by the margin of the frames, as lines of the width
 * and the color of the frames: drawn by the same GPU from the same formula of the projection, which
 * the software GPU of the tests works out up to two pixels from `map.project` at zoom 9
 */
function outlinesDocument(quads: readonly Quad[], zoom: number): DrawDocument {
  return documentOf(
    quads.map(([topLeft, topRight, bottomRight, bottomLeft], i) => {
      const wide = applyMarginToBoundingBox(
        { topLeft, topRight, bottomRight, bottomLeft },
        FRAME.margin,
        null as unknown as CoordinateTransform,
        zoom,
      );
      const ring = [wide.topLeft, wide.topRight, wide.bottomRight, wide.bottomLeft, wide.topLeft];
      return featureOf(
        `o${i}`,
        'outlines',
        { type: 'Polygon', coordinates: [ring as Position[]] },
        { fillOpacity: 0, strokeColor: FRAME.color, strokeWidth: FRAME.width },
        zoom,
      );
    }),
  );
}

/** How far the sides of two boxes are apart at most, in the pixels of a zoom */
function boxApart(a: Box, b: Box, zoom: number): number {
  const pixel = 360 / (512 * 2 ** zoom);
  const pixelLat = pixel * Math.cos((((b[1] + b[3]) / 2) * Math.PI) / 180);
  return Math.max(
    ...a.map((side, k) => Math.abs(side - (b[k] as number)) / (k % 2 ? pixelLat : pixel)),
  );
}

/** The features without extents, or whose extents are more than a pixel from their boxes */
function extentsOff(
  extents: MotionExtents,
  boxes: ReadonlyMap<string, Box>,
  zoom: number,
): string[] {
  const off: string[] = [];
  for (const [id, box] of boxes) {
    const read = extents.rows[id];
    const apart = read ? boxApart(read, box, zoom) : Number.NaN;
    if (!(apart <= 1)) off.push(`${id}: ${read ? `${apart.toFixed(3)} pixels` : 'no extents'}`);
  }
  return off;
}

/** Writes a picture to the folder of the pictures, when one is given */
async function keep(name: string, picture: Picture): Promise<void> {
  if (PICTURES_OUT) await writePicture(PICTURES_OUT, `motion-frames/${name}`, picture);
}

/** Prints what was compared, when it is asked for */
function record(name: string, compared: { apart: number; drawn: number }, read: MotionExtents) {
  if (!process.env.RECORD_EXTENTS) return;
  const { passRuns, passDraws } = read;
  process.stdout.write(
    `${name}: ${compared.drawn} pixels drawn, ${compared.apart} apart, runs ${JSON.stringify(passRuns)}, draws ${JSON.stringify(passDraws)}\n`,
  );
}

/** The zoom of the scenes of the grid on the flat map */
const ZOOM = 9;

/** The grid: a side, the spacing, half the size of a diamond, the center of the first one */
const SIDE = 10;
const SPACING = 0.35;
const HALF = 0.15;
const FIRST: Position = [142.15, 37.15];

/**
 * The radius of the Circles of the grid (metres), and of a Circle out of the view that makes the CPU
 * move every Circle of the set (its ring moved by the program of the rows would lie more than half a
 * pixel from the ring drawn again)
 */
const CIRCLE_RADIUS = 12_000;
const WIDE_RADIUS = 150_000;
const WIDE_CENTER: Position = [135, 33];

/** A scaling of the grid about a point to the south-west of it */
const SCALING: TransformOperation = {
  kind: 'scale',
  center: [139, 35],
  eastFactor: 1.5,
  northFactor: 1.5,
  sizeFactor: 1.5,
};

/** The middle of the grid, between four features */
const MIDDLE: Position = [FIRST[0] + 4.5 * SPACING, FIRST[1] + 4.5 * SPACING];

/** A turn of 30 degrees about a point */
function turnAbout(center: Position): TransformOperation {
  return { kind: 'rotate', center, counterclockwiseDegrees: 30 };
}

/**
 * The features of the grid: diamonds, or with `cpu` diamonds, dashed diamonds and Circles in turn,
 * and the wide Circle
 */
function gridFeatures(cpu = false): Feature[] {
  const grid = Array.from({ length: SIDE * SIDE }, (_, i) => {
    const center: Position = [
      FIRST[0] + (i % SIDE) * SPACING,
      FIRST[1] + Math.floor(i / SIDE) * SPACING,
    ];
    const kind = cpu ? i % 3 : 0;
    if (kind === 2) {
      const point: Feature['geometry'] = { type: 'Point', coordinates: center };
      return featureOf(`d${i}`, 'grid', point, AREA, ZOOM, CIRCLE_RADIUS);
    }
    const style: Feature['style'] =
      kind === 1 ? { ...AREA, strokeWidth: 2, lineStyle: 'dashed' } : AREA;
    return featureOf(`d${i}`, 'grid', diamond(center, HALF), style, ZOOM);
  });
  if (cpu) {
    const point: Feature['geometry'] = { type: 'Point', coordinates: WIDE_CENTER };
    grid.push(featureOf('wide', 'grid', point, AREA, ZOOM, WIDE_RADIUS));
  }
  return grid;
}

/** A scene of the grid, the camera about where the operations take its middle */
function gridScene(
  grid: readonly Feature[],
  operations: readonly TransformOperation[],
  target: Scene['target'] = { layerIds: ['grid'] },
): Scene {
  const far = farPoints(
    [
      [110, 5],
      [170, 65],
    ],
    ZOOM,
  );
  return {
    document: documentOf([...grid, ...far]),
    camera: { center: movedBy([MIDDLE], operations)[0] as Position, zoom: ZOOM },
    ids: [...grid.map((f) => f.id), ...FAR_IDS],
    target,
    operations,
  };
}

/** The middle of the grid scaled, which the turn of a grid scaled goes about */
const scaledMiddle = (): Position => movedBy([MIDDLE], [SCALING])[0] as Position;

/** The features of the grid about its middle, which the camera of a scene looks at */
const SEEN = ['d44', 'd45', 'd54', 'd55'];

/**
 * How far the frame of a row without extents may lie from that of its shape while it is scaled and
 * turned in the scene of the rows written (pixels)
 */
const WAITING_REACH = 10;

describe('the frames of the rows moved on the flat map', () => {
  let page: Page;

  beforeAll(async () => {
    page = await openPage({ center: MIDDLE, zoom: ZOOM });
  }, browserTimeout(180_000));

  afterAll(async () => {
    await page?.close();
  });

  /** Compares the frames of the picture of a scene with the outlines of quads */
  async function compareQuads(
    name: string,
    picture: Picture,
    quads: readonly Quad[],
    camera: Camera,
  ) {
    const outlines = { document: outlinesDocument(quads, ZOOM), camera, ids: [], target: [] };
    const expected = await take(page, { ...outlines, operations: [] }, 'written');
    await keep(name, picture);
    await keep(`${name}-expected`, expected.picture);
    return pixelsApart(frameMask(picture), frameMask(expected.picture));
  }

  /** The scenes of the diamonds: the operations up to the last scaling, and those after it */
  const stacks: ReadonlyArray<
    readonly [string, readonly TransformOperation[], readonly TransformOperation[]]
  > = [
    ['turned', [], [turnAbout(MIDDLE)]],
    ['scaled-turned', [SCALING], [turnAbout(scaledMiddle())]],
    ['turned-scaled', [turnAbout(MIDDLE), SCALING], []],
  ];

  for (const [name, before, after] of stacks) {
    it(`are the boxes of the positions moved up to the last scaling, turned by the rest: ${name}`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const grid = gridFeatures();
      const scene = gridScene(grid, [...before, ...after]);
      const { picture } = await take(page, scene, 'sketch');
      const extents = await extentsOf(page, 'grid');
      const boxes = new Map(grid.map((f) => [f.id, boxOf(drawnPositions(f, before))]));
      const quads = [...boxes.values()].map((box) => movedBy(cornersOf(box), after) as Quad);
      const compared = await compareQuads(name, picture, quads, scene.camera);
      record(name, compared, extents);
      expect(compared.drawn).toBeGreaterThan(2_000);
      expect(compared.apart).toBe(0);
      if (before.length === 0) {
        // Nothing to write: the box of the positions is the one the document holds
        expect(Object.values(extents.rows).every((box) => box === null)).toBe(true);
        return;
      }
      expect(extentsOff(extents, boxes, ZOOM)).toEqual([]);
      // The boxes of the corners of the boxes held, moved, lie apart from those drawn
      for (const id of SEEN) {
        const box = boxes.get(id) as Box;
        const held = boxOf(drawnPositions(grid.find((f) => f.id === id) as Feature, []));
        const estimate = boxOf(movedBy(cornersOf(held), before));
        expect(boxApart(estimate, box, ZOOM), id).toBeGreaterThan(2);
      }
    });
  }

  it('that the CPU moves have the extents of their positions as drawn, and are framed by them', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const grid = gridFeatures(true);
    const scene = gridScene(grid, [SCALING]);
    const { picture } = await take(page, scene, 'sketch');
    const extents = await extentsOf(page, 'grid');
    const boxes = new Map(grid.map((f) => [f.id, boxOf(drawnPositions(f, [SCALING]))]));
    expect(extentsOff(extents, boxes, ZOOM)).toEqual([]);
    const quads = [...boxes.values()].map(cornersOf);
    const compared = await compareQuads('cpu-scaled', picture, quads, scene.camera);
    record('cpu-scaled', compared, extents);
    expect(compared.drawn).toBeGreaterThan(2_000);
    expect(compared.apart).toBe(0);
  });

  it('that the CPU moves, scaled, then turned, are framed by the corners of their boxes scaled', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const grid = gridFeatures(true);
    const turn = turnAbout(scaledMiddle());
    const scene = gridScene(grid, [SCALING, turn]);
    const { picture } = await take(page, scene, 'sketch');
    const extents = await extentsOf(page, 'grid');
    const quads = grid.map((feature, i) => {
      // The diamonds drawn solid are moved by the program of the rows, and have their extents
      if (feature.id !== 'wide' && i % 3 === 0)
        return movedBy(cornersOf(boxOf(drawnPositions(feature, [SCALING]))), [turn]);
      expect(extents.rows[feature.id] ?? null, feature.id).toBeNull();
      const held = cornersOf(boxOf(drawnPositions(feature, [])));
      const scaled = boxOf(movedBy(held, [SCALING], feature.type === 'Circle'));
      return movedBy(cornersOf(scaled), [turn]);
    }) as Quad[];
    expect(extents.rows.d45 ?? null).not.toBeNull();
    const compared = await compareQuads('cpu-scaled-turned', picture, quads, scene.camera);
    record('cpu-scaled-turned', compared, extents);
    expect(compared.drawn).toBeGreaterThan(2_000);
    expect(compared.apart).toBe(0);
  });

  it('that a sketch without a set turns are the level boxes of their shapes as drawn', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const grid = gridFeatures();
    const turn = turnAbout(MIDDLE);
    // Few enough features and positions for an extension to move them without a set
    const moved = new Set(grid.slice(20, 80).map((f) => f.id));
    const scene = gridScene(grid, [turn], [...moved]);
    const { picture } = await take(page, scene, 'sketch');
    const extents = await extentsOf(page, 'grid');
    const boxes = new Map(
      grid.map((f) => [f.id, boxOf(drawnPositions(f, moved.has(f.id) ? [turn] : []))]),
    );
    // (those that do not move are in the same chunk, and have their extents too)
    expect(extentsOff(extents, boxes, ZOOM)).toEqual([]);
    const quads = [...boxes.values()].map(cornersOf);
    const compared = await compareQuads('without-set-turned', picture, quads, scene.camera);
    record('without-set-turned', compared, extents);
    expect(compared.drawn).toBeGreaterThan(2_000);
    expect(compared.apart).toBe(0);
  });

  it('lie where the row is in each frame while a row written lands with the chunks cut again', {
    timeout: browserTimeout(180_000),
  }, async () => {
    // The layer is cut again into two chunks (an image between them is drawn one at a time), built
    // a frame apart. A row written between them is written into the first and waits with its set for
    // the cut, which lands in the render of the next frame: after the edge pass wrote its extents,
    // moved by the set it has no more
    const operations = [SCALING, turnAbout(scaledMiddle())];
    const image: Feature = {
      ...featureOf('image', 'grid', { type: 'Point', coordinates: [135, 30] }, {}, ZOOM),
      type: 'Image',
      properties: {
        'maplibre-gl-draw:createdZoom': ZOOM,
        'maplibre-gl-draw:imageWidth': 10,
        'maplibre-gl-draw:imageHeight': 10,
      },
    };
    const grid = [...gridFeatures().slice(0, 50), image, ...gridFeatures().slice(50)];
    const scene = gridScene(grid, operations);
    await take(page, scene, 'sketch');
    const pictures = await page.evaluate(
      async ({ id, geometry, operations, target }) => {
        const { draw, map } = window as unknown as E2EWindow;
        const out: Array<{ width: number; height: number; base64: string }> = [];
        const frame = (): Promise<void> =>
          new Promise((resolve) => {
            map.once('render', () => resolve());
            map.triggerRepaint();
          });
        draw.sketches.add({
          id: 'move-1',
          edit: { kind: 'transform', target, operation: operations.at(-1) },
          isBeingWritten: true,
        } as SketchInput);
        for (let i = 0; i < 3; i++) await frame();
        map.on('render', () => {
          const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const w = gl.drawingBufferWidth;
          const h = gl.drawingBufferHeight;
          const pixels = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          let text = '';
          for (let i = 0; i < pixels.length; i += 0x8000) {
            text += String.fromCharCode(...pixels.subarray(i, i + 0x8000));
          }
          out.push({ width: w, height: h, base64: btoa(text) });
        });
        await frame();
        // The time of the builds is up at once in the next two frames: the first chunk is built in
        // the second one
        const now = performance.now;
        let late = 0;
        performance.now = () => {
          late += 100;
          return now.call(performance) + late;
        };
        draw.layers.update('grid', { styleRule: { kind: 'single', color: '#2050ff' } });
        await frame();
        await frame();
        performance.now = now;
        // Written at once where the sketches draw it
        draw.features.update(id, { geometry });
        for (let i = 0; i < 6; i++) await frame();
        return out;
      },
      {
        id: SEEN[0] as string,
        geometry: {
          type: 'Polygon' as const,
          coordinates: [drawnPositions(gridFeatures()[44] as Feature, operations) as Position[]],
        },
        operations,
        target: scene.target,
      },
    );
    const masks = pictures.map(({ base64, ...size }) =>
      frameMask({ ...size, pixels: Buffer.from(base64, 'base64') }),
    );
    for (const [i, { base64, ...size }] of pictures.entries()) {
      await keep(`landing-${i}`, { ...size, pixels: Buffer.from(base64, 'base64') });
    }
    // The frame of the row is its box turned until it lands, and the level box of the write after:
    // the pixels of the first picture that are not near one of the last, and the other way around
    // (nothing else changes between the two)
    const [before, after] = [masks[0], masks.at(-1)] as [Mask, Mask];
    const turned = pixelsWithout(before, after);
    const level = pixelsWithout(after, before);
    // The other rows have no extents while the cut is built and in the frame it lands: their frames
    // are those of the boxes of their instances, up to some pixels wider, so the frame of the row is
    // looked for by itself, its own with as much room while it waits
    const seen = masks.map((mask) => ({
      turned: pixelsWithout(turned, mask, WAITING_REACH).on.includes(1) ? 'no' : 'yes',
      level: pixelsWithout(level, mask).on.includes(1) ? 'no' : 'yes',
      others: pixelsWithout(pixelsWithout(mask, after), turned, WAITING_REACH).on.includes(1)
        ? 'instances'
        : 'extents',
    }));
    if (process.env.RECORD_EXTENTS) {
      for (const [i, each] of seen.entries()) {
        process.stdout.write(`landing ${i}: ${JSON.stringify(each)}\n`);
      }
    }
    const count = (mask: Mask): number => mask.on.reduce((sum, each) => sum + each, 0);
    expect(count(turned)).toBeGreaterThan(100);
    expect(count(level)).toBeGreaterThan(100);
    const waits = { turned: 'yes', level: 'no' };
    const lies = { turned: 'no', level: 'yes' };
    const landing = seen.findIndex(({ turned }) => turned === 'no');
    expect(seen.map(({ turned, level }) => ({ turned, level }))).toEqual(
      seen.map((_, i) => (i < landing ? waits : lies)),
    );
    // It landed in a render, after the pass: the others had no extents yet, and had them in the next
    expect(seen.slice(landing - 1, landing + 2).map(({ others }) => others)).toEqual([
      'instances',
      'instances',
      'extents',
    ]);
  });

  it('of a polygon as large as a continent made ten times narrower lie where the write puts them', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const zoom = 2;
    // An ellipse of 150 by 32 degrees with bays, of 600 positions
    const ring = Array.from({ length: 600 }, (_, i): Position => {
      const angle = (2 * Math.PI * i) / 600;
      const bay = 1 - 0.15 * Math.abs(Math.sin(9 * angle));
      return [105 + 75 * bay * Math.cos(angle), 61 + 16 * bay * Math.sin(angle)];
    });
    const continent = featureOf(
      'continent',
      'land',
      { type: 'Polygon', coordinates: [[...ring, ring[0] as Position]] },
      AREA,
      zoom,
    );
    const operation: TransformOperation = {
      kind: 'scale',
      center: [105, 61],
      eastFactor: 0.1,
      northFactor: 1,
      sizeFactor: 1,
    };
    const far = farPoints(
      [
        [-20, -30],
        [175, 84],
      ],
      zoom,
    );
    // A line around the view, out of it: where more than one copy of the world is drawn, the box of
    // the selection is that of the features selected in the view (`selectedInView` of
    // `frame-render.ts`), and its sides are out of the view with it
    const around: Feature['geometry'] = {
      type: 'LineString',
      coordinates: [
        [25, 5],
        [25, 85],
        [178, 85],
        [178, 5],
      ],
    };
    far.push(featureOf('around', 'far', around, { strokeColor: '#2050ff', strokeWidth: 1 }, zoom));
    const scene: Scene = {
      document: documentOf([continent, ...far]),
      camera: { center: [105, 61], zoom },
      ids: ['continent', 'around', ...FAR_IDS],
      target: { layerIds: ['land'] },
      operations: [operation],
    };
    const written = await take(page, scene, 'written');
    const sketched = await take(page, scene, 'sketch');
    const extents = await extentsOf(page, 'land');
    await keep('continent-written', written.picture);
    await keep('continent-sketched', sketched.picture);
    const box = boxOf(drawnPositions(continent, [operation]));
    expect(extentsOff(extents, new Map([['continent', box]]), zoom)).toEqual([]);
    const compared = pixelsApart(frameMask(sketched.picture), frameMask(written.picture));
    record('continent', compared, extents);
    expect(compared.drawn).toBeGreaterThan(1_000);
    expect(compared.apart).toBe(0);
  });
});

/** A map with a surface of the scenes: its camera, and whether the drape paints the terrain */
interface Surface {
  readonly camera: Camera;
  readonly terrain: boolean;
  readonly draped: boolean;
}

/** The surfaces: the terrain seen from below the zooms of the drape, the drape, and the globe */
const SURFACES: Readonly<Record<'terrain' | 'drape' | 'globe', Surface>> = {
  terrain: {
    camera: { ...MAP_SETUPS.terrain.camera, zoom: 10 },
    terrain: true,
    draped: false,
  },
  drape: { camera: MAP_SETUPS.terrain.camera, terrain: true, draped: true },
  globe: { camera: MAP_SETUPS.globe.camera, terrain: false, draped: false },
};

/**
 * The positions of an area out of the view that keeps the drape off the terrain seen from far: more
 * than the drape takes in a wide band (`DRAPE_WIDE_EDGE_BUDGET`)
 */
const HEAVY_POSITIONS = 24_000;

/** The pixels of the tips of the joins of the frames that may differ on the terrain, of 25,000 */
const FOLD_PIXELS = 4;

/** The features of a surface: diamonds, bent lines and points in turn, in a grid about the camera */
function surfaceFeatures({ camera }: Surface): Feature[] {
  const pixel = 360 / (512 * 2 ** camera.zoom);
  return Array.from({ length: SIDE * SIDE }, (_, i) => {
    const x = camera.center[0] + ((i % SIDE) - 4.5) * 44 * pixel;
    const y = camera.center[1] + (Math.floor(i / SIDE) - 4.5) * 32 * pixel;
    const half = 11 * pixel;
    if (i % 3 === 0) return featureOf(`d${i}`, 'grid', diamond([x, y], half), AREA, camera.zoom);
    const [geometry, style]: [Feature['geometry'], Feature['style']] =
      i % 3 === 1
        ? [
            {
              type: 'LineString',
              coordinates: [
                [x - half, y],
                [x, y + half],
                [x + half, y],
              ],
            },
            { strokeColor: '#2050ff', strokeWidth: 2 },
          ]
        : [
            { type: 'Point', coordinates: [x, y] },
            { pointColor: '#2050ff', pointRadius: 4 },
          ];
    return featureOf(`d${i}`, 'grid', geometry, style, camera.zoom);
  });
}

/** A scene of a surface: its grid moved by an operation */
function surfaceScene(surface: Surface, operation: TransformOperation): Scene {
  const { camera, terrain, draped } = surface;
  const grid = surfaceFeatures(surface);
  const far = farPoints(
    [
      [-170, -75],
      [170, 80],
    ],
    camera.zoom,
  );
  const heavy: Feature[] = [];
  if (terrain && !draped) {
    const ring = Array.from({ length: HEAVY_POSITIONS + 1 }, (_, i): Position => {
      const angle = (2 * Math.PI * i) / HEAVY_POSITIONS;
      return [-40 + 0.5 * Math.cos(angle), -34 + 0.5 * Math.sin(angle)];
    });
    ring[HEAVY_POSITIONS] = ring[0] as Position;
    heavy.push(
      featureOf('heavy', 'heavy', { type: 'Polygon', coordinates: [ring] }, AREA, camera.zoom),
    );
  }
  return {
    document: documentOf([...grid, ...far, ...heavy]),
    camera,
    ids: [...grid.map((f) => f.id), ...FAR_IDS],
    target: { layerIds: ['grid'] },
    operations: [operation],
  };
}

/** The operations of the surfaces: a move, and a scaling of other factors east and north */
function surfaceOperations({
  camera,
}: Surface): ReadonlyArray<readonly [string, TransformOperation]> {
  const pixel = 360 / (512 * 2 ** camera.zoom);
  const [x, y] = camera.center;
  return [
    ['moved', { kind: 'translate', from: [x, y], to: [x + 30 * pixel, y - 25 * pixel] }],
    [
      'scaled',
      { kind: 'scale', center: [x, y], eastFactor: 1.4, northFactor: 0.8, sizeFactor: 1.1 },
    ],
  ];
}

for (const name of ['terrain', 'drape', 'globe'] as const) {
  const surface = SURFACES[name];
  describe(`the frames of the rows moved on a surface: ${name}`, () => {
    let page: Page;

    beforeAll(async () => {
      page = await openPage(surface.camera, surface.terrain, name === 'globe');
    }, browserTimeout(180_000));

    afterAll(async () => {
      await page?.close();
    });

    /** Compares the frames under the sketch with those written, and gives the extents read */
    async function compare(label: string, operation: TransformOperation): Promise<MotionExtents> {
      const scene = surfaceScene(surface, operation);
      const written = await take(page, scene, 'written');
      const sketched = await take(page, scene, 'sketch');
      const extents = await extentsOf(page, 'grid');
      await keep(`${label}-written`, written.picture);
      await keep(`${label}-sketched`, sketched.picture);
      expect([written.draped, sketched.draped]).toEqual([surface.draped, surface.draped]);
      const compared = pixelsApart(frameMask(sketched.picture), frameMask(written.picture));
      record(label, compared, extents);
      expect(compared.drawn).toBeGreaterThan(2_000);
      // On the terrain the sides of a frame follow the ground: where one folds back on the screen,
      // the tip of its join, some pixels long, comes and goes with the last bits of its angle
      const tips = surface.terrain ? FOLD_PIXELS : 0;
      expect(compared.apart).toBeLessThanOrEqual(tips);
      return extents;
    }

    /** The boxes of the features of the grid moved, of those a test takes */
    function boxesOf(operation: TransformOperation, takes: (f: Feature) => boolean) {
      const grid = surfaceFeatures(surface).filter(takes);
      return new Map(grid.map((f) => [f.id, boxOf(drawnPositions(f, [operation]))]));
    }

    for (const [label, operation] of surfaceOperations(surface)) {
      it(`lie where the write puts them: ${label}`, {
        timeout: browserTimeout(180_000),
      }, async () => {
        const extents = await compare(`${name}-${label}`, operation);
        // On the drape the areas and the lines are painted on the ground, in no chunk of rows
        const inChunk = (f: Feature) => !surface.draped || f.type === 'Point';
        const middle = new Set([33, 34, 35, 43, 44, 45, 54, 55, 56].map((i) => `d${i}`));
        const boxes = boxesOf(operation, (f) => middle.has(f.id) && inChunk(f));
        expect(boxes.size).toBeGreaterThan(1);
        expect(extentsOff(extents, boxes, surface.camera.zoom)).toEqual([]);
        for (const f of surfaceFeatures(surface)) {
          if (!inChunk(f)) expect(extents.rows[f.id] ?? null, f.id).toBeNull();
        }
      });
    }

    if (surface.draped) {
      it('lie where the write puts them while the chunk of the points of the drape is let go', {
        timeout: browserTimeout(180_000),
      }, async () => {
        // The chunk of the points finds no room in the share of the parts that give way, where the
        // pictures of the drape do
        await page.evaluate(() => {
          type Upload = (this: object, chunk: { readonly refused: number }) => void;
          const w = window as unknown as {
            gpuLedger: () => { fits(bytes: number): boolean };
            e2e: { internals: { RowsRenderer: { prototype: { uploadChunk: Upload } } } };
            refused: Set<number>;
            uploadChunk: Upload;
          };
          const ledger = w.gpuLedger();
          const { prototype } = w.e2e.internals.RowsRenderer;
          const fits = ledger.fits.bind(ledger);
          const refused = new Set<number>();
          let uploading = false;
          w.refused = refused;
          w.uploadChunk = prototype.uploadChunk;
          ledger.fits = (bytes) => {
            if (uploading) refused.add(bytes);
            return refused.has(bytes) ? false : fits(bytes);
          };
          prototype.uploadChunk = function (chunk) {
            uploading = true;
            try {
              w.uploadChunk.call(this, chunk);
            } finally {
              uploading = false;
            }
          };
        });
        try {
          const [, [, operation]] = surfaceOperations(surface) as [
            unknown,
            [string, TransformOperation],
          ];
          const extents = await compare('drape-let-go', operation);
          const refused = await page.evaluate(
            () => (window as unknown as { refused: Set<number> }).refused.size,
          );
          expect(refused).toBeGreaterThan(0);
          // The points are drawn from the chunks of the other frames then, which hold every row
          // where it is drawn: the pass writes them from these
          const boxes = boxesOf(operation, () => true);
          expect(extentsOff(extents, boxes, surface.camera.zoom)).toEqual([]);
          if (process.env.RECORD_EXTENTS) {
            const read = Object.values(extents.rows).filter((box) => box !== null).length;
            process.stdout.write(`drape-let-go: ${refused} refused, ${read} rows with extents\n`);
          }
        } finally {
          await page.evaluate(() => {
            const w = window as unknown as {
              gpuLedger: () => object;
              e2e: { internals: { RowsRenderer: { prototype: { uploadChunk: unknown } } } };
              uploadChunk: unknown;
            };
            Reflect.deleteProperty(w.gpuLedger(), 'fits');
            w.e2e.internals.RowsRenderer.prototype.uploadChunk = w.uploadChunk;
          });
        }
      });
    }
  });
}

/** A scene the extents of the aggregates are read of */
interface GatherScene {
  readonly features: readonly Feature[];
  readonly camera: Camera;
  /** The features selected */
  readonly ids: readonly string[];
  /** The sketches added one after the other, every one but the last being written */
  readonly sketches: ReadonlyArray<{
    readonly target: { readonly layerIds: readonly string[] } | readonly string[];
    readonly operation: TransformOperation;
  }>;
  /** The features written with the operation of the last sketch while it is shown, being written */
  readonly written?: readonly string[];
  /** The sets framed in a color */
  readonly sets?: ReadonlyArray<{
    readonly id: string;
    readonly target: readonly string[];
    readonly frames?: boolean;
  }>;
}

/** The union of boxes (null for none) */
function unionOf(boxes: ReadonlyArray<Box | null>): Box | null {
  const held = boxes.filter((box) => box !== null);
  if (held.length === 0) return null;
  return boxOf(
    held.flatMap(([west, south, east, north]) => [
      [west, south],
      [east, north],
    ]),
  );
}

describe('the extents of the aggregates of the rows moved', () => {
  let page: Page;

  beforeAll(async () => {
    page = await openPage({ center: MIDDLE, zoom: ZOOM });
  }, browserTimeout(180_000));

  afterAll(async () => {
    await page?.close();
  });

  /** Draws a scene until its drawing is settled, and reads the extents of the grid */
  async function gathered(scene: GatherScene): Promise<MotionExtents & { aggregates: Aggregates }> {
    await page.evaluate(
      async ({ document, camera, ids, sketches, written, sets, most }) => {
        const { draw, map } = window as unknown as E2EWindow;
        const frame = (): Promise<void> =>
          new Promise((resolve) => {
            map.once('render', () => resolve());
            map.triggerRepaint();
          });
        const settled = async (): Promise<void> => {
          for (let i = 0; i < most; i++) {
            await frame();
            if (!draw.hasPendingWork() && map.loaded() && map.areTilesLoaded()) return;
          }
          throw new Error('the drawing did not finish');
        };
        for (const sketch of draw.sketches.list()) {
          if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
        }
        for (const { id } of draw.highlights.list()) draw.highlights.remove(id);
        draw.selection.clear();
        map.jumpTo(camera);
        if (!(await draw.document.load(document as DrawDocument))) {
          throw new Error('the document of the scene was not loaded');
        }
        draw.setMode('select');
        for (const { id, target, frames } of sets) {
          draw.highlights.set({ id, target: [...target], color: '#e11d48', frames });
        }
        draw.selection.set('feature', [...ids]);
        await settled();
        sketches.forEach(({ target, operation }, i) => {
          draw.sketches.add({
            id: `move-${i}`,
            edit: { kind: 'transform', target, operation },
            isBeingWritten: i < sketches.length - 1 || written.length > 0,
          } as SketchInput);
        });
        await settled();
        const last = sketches.at(-1);
        if (last && written.length > 0) {
          const { kind, ...values } = last.operation;
          const edit = draw.features[kind] as (t: unknown, v: unknown) => Promise<unknown>;
          if (!(await edit.call(draw.features, [...written], values))) {
            throw new Error('the part of the scene was not written');
          }
          await settled();
        }
      },
      {
        document: documentOf(scene.features),
        camera: scene.camera,
        ids: scene.ids,
        sketches: scene.sketches,
        written: scene.written ?? [],
        sets: scene.sets ?? [],
        most: SETTLE_FRAMES,
      },
    );
    const read = await extentsOf(page, 'grid');
    if (!read.aggregates) throw new Error('nothing was gathered');
    if (process.env.RECORD_EXTENTS) {
      const { passRuns, passDraws } = read;
      process.stdout.write(
        `gathered: runs ${JSON.stringify(passRuns)}, draws ${JSON.stringify(passDraws)}\n`,
      );
    }
    return { ...read, aggregates: read.aggregates };
  }

  /** Expects a box gathered to lie within a pixel of one worked out */
  function near(box: Box | null | undefined, expected: Box | null, zoom = ZOOM, label = ''): void {
    if (!box || !expected) {
      expect(box ?? null, label).toEqual(expected);
      return;
    }
    expect(boxApart(box, expected, zoom), `${label} ${box} for ${expected}`).toBeLessThanOrEqual(1);
  }

  /** Points of the grid, between its diamonds, the ones of `[from, to)` */
  function gridPoints(from: number, to: number): Feature[] {
    return Array.from({ length: to - from }, (_, k) => {
      const i = from + k;
      const at: Position = [
        FIRST[0] + ((i % SIDE) - 0.5) * SPACING,
        FIRST[1] + (Math.floor(i / SIDE) - 0.5) * SPACING,
      ];
      return featureOf(
        `p${i}`,
        'grid',
        { type: 'Point', coordinates: at },
        { pointRadius: 3 },
        ZOOM,
      );
    });
  }

  /** Diamonds of a layer of their own far out of the view, whose chunk no frame has drawn */
  function unseen(): Feature[] {
    return Array.from({ length: 4 }, (_, i) =>
      featureOf(`u${i}`, 'out', diamond([150 + i, 45], HALF), AREA, ZOOM),
    );
  }

  /** The box of a feature drawn moved by operations */
  const drawnBox = (feature: Feature, operations: readonly TransformOperation[]): Box =>
    boxOf(drawnPositions(feature, operations));

  /** The box of a row without extents: the corners and the center of the box held, moved */
  function estimatedBox(feature: Feature, operations: readonly TransformOperation[]): Box {
    const held = drawnBox(feature, []);
    const center: Position = [(held[0] + held[2]) / 2, (held[1] + held[3]) / 2];
    return boxOf(movedBy([...cornersOf(held), center], operations));
  }

  const idsOf = (features: readonly Feature[]): string[] => features.map((f) => f.id);

  const many = farPoints(
    [
      [139, 33],
      [147, 42],
    ],
    ZOOM,
  );

  for (const [label, others] of [
    ['a few', []],
    ['many', many],
  ] as const) {
    const about = { center: scaledMiddle(), zoom: ZOOM };

    it(`are the box of the shapes drawn, with the features of an area apart: ${label} selected`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      // The points reach farther than the diamonds, to the south-west
      const areas = gridFeatures().slice(44);
      const points = gridPoints(0, 30);
      const features = [...areas, ...points, ...others];
      const { aggregates } = await gathered({
        features,
        camera: about,
        ids: idsOf(features),
        sketches: [{ target: idsOf([...areas, ...points]), operation: SCALING }],
      });
      const selection = aggregates.selection;
      if (!selection) throw new Error('the selection is not gathered');
      const moved = [...areas, ...points].map((f) => drawnBox(f, [SCALING]));
      near(selection.all, unionOf([...moved, ...others.map((f) => drawnBox(f, []))]), ZOOM, 'all');
      near(selection.areas, unionOf(areas.map((f) => drawnBox(f, [SCALING]))), ZOOM, 'areas');
      expect(selection.tilts).toEqual([0, 0]);
      if (others.length === 0) {
        expect(selection.few).toEqual({
          moved: areas.length + points.length,
          still: null,
          stillAreas: null,
          hasArea: true,
        });
      } else {
        expect(selection.few).toBeNull();
      }
    });

    it(`hold the rows without extents, by the boxes held moved: ${label} selected`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const grid = gridFeatures();
      const out = unseen();
      const features = [...grid, ...out, ...others];
      const read = await gathered({
        features,
        camera: about,
        ids: idsOf(features),
        sketches: [{ target: idsOf([...grid, ...out]), operation: SCALING }],
      });
      expect(
        extentsOff(read, new Map(grid.map((f) => [f.id, drawnBox(f, [SCALING])])), ZOOM),
      ).toEqual([]);
      const estimated = out.map((f) => estimatedBox(f, [SCALING]));
      const boxes = [...grid.map((f) => drawnBox(f, [SCALING])), ...estimated];
      // The boxes of the corners moved are not those of the shapes, and they set the east side
      const shapes = unionOf(out.map((f) => drawnBox(f, [SCALING]))) as Box;
      expect(boxApart(unionOf(estimated) as Box, shapes, ZOOM)).toBeGreaterThan(2);
      const expected = unionOf([...boxes, ...others.map((f) => drawnBox(f, []))]);
      near(read.aggregates.selection?.all, expected, ZOOM, 'all');
      near(read.aggregates.selection?.areas, unionOf(boxes), ZOOM, 'areas');
    });

    it(`are the level box around the frames turned, or lean with their set: ${label} selected`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const grid = gridFeatures();
      const turn = turnAbout(scaledMiddle());
      const sketches = [SCALING, turn].map((operation) => ({ target: idsOf(grid), operation }));
      const points = gridPoints(0, 10);
      // With points that do not move the box is level; that of the areas leans with a few selected,
      // and with many it is level as that of all of them
      const features = [...grid, ...points, ...others];
      const level = await gathered({ features, camera: about, ids: idsOf(features), sketches });
      const selection = level.aggregates.selection;
      const scaled = grid.map((f) => drawnBox(f, [SCALING]));
      const quads = scaled.map((box) => boxOf(movedBy(cornersOf(box), [turn])));
      const still = [...points, ...others].map((f) => drawnBox(f, []));
      expect(selection?.tilts[0]).toBe(0);
      if (others.length === 0) expect(selection?.tilts[1]).toBeGreaterThan(0);
      else expect(selection?.tilts[1]).toBe(0);
      near(
        unionOf([selection?.all ?? null, selection?.few?.still ?? null]),
        unionOf([...quads, ...still]),
      );
      near(selection?.areas, unionOf(others.length === 0 ? scaled : quads), ZOOM, 'areas');
      if (others.length > 0) return;
      near(selection?.few?.still, unionOf(still));
      expect(selection?.few?.stillAreas).toBeNull();
      // Every feature moves with the set: both boxes are those of the part before, which lean
      const leaning = await gathered({ features: grid, camera: about, ids: idsOf(grid), sketches });
      const all = leaning.aggregates.selection;
      expect(all?.tilts[0]).toBeGreaterThan(0);
      expect(all?.tilts[1]).toBe(all?.tilts[0]);
      near(all?.all, unionOf(scaled));
      near(all?.areas, unionOf(scaled));
    });

    it(`follow the parts of a write: ${label} selected`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const grid = gridFeatures();
      const features = [...grid, ...others];
      const scene = {
        features,
        camera: about,
        ids: idsOf(features),
        sketches: [{ target: idsOf(grid), operation: SCALING }],
      };
      const boxes = grid.map((f) => drawnBox(f, [SCALING]));
      const expected = unionOf([...boxes, ...others.map((f) => drawnBox(f, []))]);
      const { aggregates } = await gathered({ ...scene, written: idsOf(grid.slice(0, 40)) });
      const selection = aggregates.selection;
      near(unionOf([selection?.all ?? null, selection?.few?.still ?? null]), expected);
      near(unionOf([selection?.areas ?? null, selection?.few?.stillAreas ?? null]), unionOf(boxes));
      if (others.length > 0) return;
      // The features written are with those no sketch moves
      expect(selection?.few?.moved).toBe(60);
      near(selection?.all, unionOf(boxes.slice(40)));
      near(selection?.few?.still, unionOf(boxes.slice(0, 40)));
    });
  }

  it('hold the moved part of a selection of a few and of sets, the box of the others apart', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const grid = gridFeatures();
    // Enough features for an extension to move them with a set of motion
    const moved = grid.slice(30);
    const move: TransformOperation = { kind: 'translate', from: [142, 37], to: [142.3, 37.2] };
    const { aggregates } = await gathered({
      features: grid,
      camera: { center: MIDDLE, zoom: ZOOM },
      ids: idsOf(grid.slice(0, 60)),
      sketches: [{ target: idsOf(moved), operation: move }],
      sets: [
        { id: 'framed', target: idsOf(grid.slice(20, 60)) },
        { id: 'boxed', target: idsOf(grid.slice(60, 100)), frames: false },
        { id: 'still', target: idsOf(grid.slice(0, 10)) },
      ],
    });
    const { selection, sets } = aggregates;
    expect(selection?.few).toMatchObject({ moved: 30, hasArea: true });
    const shown = (features: readonly Feature[], operations: readonly TransformOperation[]) =>
      unionOf(features.map((f) => drawnBox(f, operations)));
    near(selection?.all, shown(grid.slice(30, 60), [move]));
    near(selection?.few?.still, shown(grid.slice(0, 30), []));
    // A set none of whose features move is not gathered
    expect(sets.map(({ id }) => id).sort()).toEqual(['boxed', 'framed']);
    const framed = sets.find(({ id }) => id === 'framed');
    near(framed?.box, shown(grid.slice(30, 60), [move]), ZOOM, 'framed');
    near(framed?.others, shown(grid.slice(20, 30), []), ZOOM, 'framed, the others');
    const boxed = sets.find(({ id }) => id === 'boxed');
    near(boxed?.box, shown(grid.slice(60, 100), [move]), ZOOM, 'boxed');
    expect(boxed?.others).toBeNull();
  });

  it('of a set without frames are the box of its shapes, alone in its row group or not', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const grid = gridFeatures();
    const scene = {
      features: grid,
      camera: { center: scaledMiddle(), zoom: ZOOM },
      ids: [],
      sketches: [{ target: idsOf(grid), operation: SCALING }],
      sets: [{ id: 'boxed', target: idsOf(grid), frames: false }],
    };
    const shapes = unionOf(grid.map((f) => drawnBox(f, [SCALING]))) as Box;
    // No row of the group is marked as framed: its rows moved are gathered (6.6)
    const alone = await gathered(scene);
    near(alone.aggregates.sets[0]?.box, shapes, ZOOM, 'alone');
    const boxes = new Map(grid.map((f) => [f.id, drawnBox(f, [SCALING])]));
    expect(extentsOff(alone, boxes, ZOOM)).toEqual([]);
    // The boxes held, moved, lie apart from it
    const estimate = unionOf(grid.map((f) => estimatedBox(f, [SCALING]))) as Box;
    expect(boxApart(estimate, shapes, ZOOM)).toBeGreaterThan(2);
    // With a row of their group selected
    const framed = await gathered({ ...scene, ids: ['d0'] });
    near(framed.aggregates.sets[0]?.box, shapes, ZOOM, 'with a row selected');
  });

  it('of sets lean with the one set of motion their rows are in, and are level else', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const grid = gridFeatures();
    const turn = turnAbout(MIDDLE);
    const { aggregates } = await gathered({
      features: grid,
      camera: { center: MIDDLE, zoom: ZOOM },
      ids: [],
      sketches: [{ target: idsOf(grid.slice(30)), operation: turn }],
      sets: [
        { id: 'leans', target: idsOf(grid.slice(60, 80)) },
        { id: 'level', target: idsOf(grid.slice(20, 60)) },
      ],
    });
    expect(aggregates.selection).toBeNull();
    const held = grid.map((f) => drawnBox(f, []));
    const leans = aggregates.sets.find(({ id }) => id === 'leans');
    expect(leans?.tilt).toBeGreaterThan(0);
    near(leans?.box, unionOf(held.slice(60, 80)), ZOOM, 'leans');
    const level = aggregates.sets.find(({ id }) => id === 'level');
    expect(level?.tilt).toBe(0);
    near(
      level?.box,
      unionOf(held.slice(30, 60).map((box) => boxOf(movedBy(cornersOf(box), [turn])))),
      ZOOM,
      'level',
    );
    near(level?.others, unionOf(held.slice(20, 30)), ZOOM, 'level, the others');
  });

  it('hold the rows moved by a sketch without a set where they are drawn', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const grid = gridFeatures();
    const turn = turnAbout(MIDDLE);
    const turned = grid.slice(20, 80);
    const features = [...grid, ...many];
    const { aggregates } = await gathered({
      features,
      camera: { center: MIDDLE, zoom: ZOOM },
      ids: idsOf(features),
      sketches: [{ target: idsOf(turned), operation: turn }],
      sets: [{ id: 'turned', target: idsOf(turned) }],
    });
    const boxes = grid.map((f, i) => drawnBox(f, i >= 20 && i < 80 ? [turn] : []));
    expect(aggregates.selection?.tilts).toEqual([0, 0]);
    near(aggregates.selection?.areas, unionOf(boxes));
    near(aggregates.sets[0]?.box, unionOf(boxes.slice(20, 80)));
    // The CPU holds them among the rows of no set, where they are drawn: the union is the same box
    near(aggregates.sets[0]?.others, unionOf(boxes.slice(20, 80)));
  });

  for (const [label, others] of [
    ['a few', 0],
    ['many', 1_100],
  ] as const) {
    it(`are one box over the antimeridian, seen on two copies of the world: ${label} selected`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const zoom = 5;
      const areas = [179, -179].map((x, i) =>
        featureOf(`a${i}`, 'grid', diamond([x, 1], 0.5), AREA, zoom),
      );
      const points = [179, -179].map((x, i) =>
        featureOf(
          `p${i}`,
          'grid',
          { type: 'Point', coordinates: [x, -2] },
          { pointRadius: 3 },
          zoom,
        ),
      );
      const rest = Array.from({ length: others }, (_, i) => {
        const at: Position = [((i % 40) - 20) * 0.1, Math.floor(i / 40) * 0.1];
        return featureOf(
          `q${i}`,
          'far',
          { type: 'Point', coordinates: at },
          { pointRadius: 2 },
          zoom,
        );
      });
      const move: TransformOperation = { kind: 'translate', from: [179, 0], to: [179.2, 0.3] };
      const features = [...areas, ...points, ...rest];
      for (const center of [179.9, -179.9]) {
        const { aggregates } = await gathered({
          features,
          camera: { center: [center, 0], zoom },
          ids: idsOf(features),
          sketches: [{ target: idsOf([...areas, ...points]), operation: move }],
        });
        const areaBoxes = areas.map((f) => drawnBox(f, [move]));
        const all = [...areaBoxes, ...points.map((f) => drawnBox(f, [move]))];
        const still = rest.map((f) => drawnBox(f, []));
        near(aggregates.selection?.all, unionOf([...all, ...still]), zoom, `all from ${center}`);
        near(aggregates.selection?.areas, unionOf(areaBoxes), zoom, `areas from ${center}`);
      }
    });

    it(`are the box written of a selection over the world carried to a pole: ${label} selected`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const zoom = 1;
      const spread = Array.from({ length: 70 }, (_, i) =>
        featureOf(
          `w${i}`,
          'grid',
          diamond([-85 + (i % 10) * 19, -50 + Math.floor(i / 10) * 15], 4),
          AREA,
          zoom,
        ),
      );
      const rest = Array.from({ length: others }, (_, i) => {
        const at: Position = [((i % 40) - 20) * 0.1, Math.floor(i / 40) * 0.1];
        return featureOf(
          `q${i}`,
          'grid',
          { type: 'Point', coordinates: at },
          { pointRadius: 2 },
          zoom,
        );
      });
      const features = [...spread, ...rest];
      for (const to of [-25, 25]) {
        const move: TransformOperation = { kind: 'translate', from: [0, 0], to: [0, to] };
        const { aggregates } = await gathered({
          features,
          camera: { center: [0, 0], zoom },
          ids: idsOf(features),
          sketches: [{ target: idsOf(features), operation: move }],
        });
        const { selection } = aggregates;
        const areas = unionOf(spread.map((f) => drawnBox(f, [move])));
        near(selection?.areas, areas, zoom, `areas carried by ${to}`);
        near(selection?.all, unionOf(features.map((f) => drawnBox(f, [move]))), zoom);
      }
    });
  }

  /** The target that holds the features of the scenes below */
  const GRID_LAYER = { layerIds: ['grid'] };

  /** A translation from a position to another */
  const moveFrom = (from: Position, to: Position): TransformOperation => ({
    kind: 'translate',
    from,
    to,
  });

  /** A resize about a center, by one factor or by one along the east and one along the north */
  const resize = (center: Position, east: number, north = east, size = east) =>
    ({
      kind: 'scale',
      center,
      eastFactor: east,
      northFactor: north,
      sizeFactor: size,
    }) as const satisfies TransformOperation;

  /** A move from the middle of the box of some parts, some degrees north */
  const north = (parts: readonly Position[][], degrees: number): TransformOperation => {
    const [x0, y0, x1, y1] = boxOf(parts.flat());
    const from: Position = [(x0 + x1) / 2, (y0 + y1) / 2];
    return moveFrom(from, [from[0], from[1] + degrees]);
  };

  /** A corner of the box of some positions, by the numbers of its sides */
  const cornerOf = (positions: readonly Position[], x: 0 | 2, y: 1 | 3): Position => {
    const box = boxOf(positions);
    return [box[x], box[y]];
  };

  /** The camera that shows a box about where it fills half of the 1,000 pixels it is measured in */
  const cameraOf = ([west, south, east, north]: Box, zoom: number): Camera => ({
    center: [(west + east) / 2, Math.max(-75, Math.min(75, (south + north) / 2))],
    zoom: Math.max(0, zoom - 1),
  });

  /** Expects a box gathered within a pixel of the box written, at a zoom, edge by edge */
  function written(box: Box | null | undefined, expected: Box, zoom: number, label: string): void {
    expect(box, label).toBeTruthy();
    const apart = edgesApart(box as Box, expected, zoom);
    if (process.env.RECORD_EXTENTS) process.stdout.write(`${label}: ${apart.toFixed(4)} pixels\n`);
    expect(apart, `${label} ${box} for ${expected}`).toBeLessThan(1);
  }

  /**
   * Draws features moved by one sketch, all of them selected, and expects the box of them all, the
   * box of the areas and the extents of each area within a pixel of the boxes written, at a zoom or
   * where the box of them all fills 1,000 pixels
   */
  async function expectWritten(
    features: readonly Feature[],
    operation: TransformOperation,
    at?: number,
  ): Promise<void> {
    const boxes = features.map((f) => drawnBox(f, [operation]));
    const all = unionOf(boxes) as Box;
    const zoom = at ?? fillingZoom(all);
    const { aggregates, rows } = await gathered({
      features,
      camera: cameraOf(all, zoom),
      ids: idsOf(features),
      sketches: [{ target: GRID_LAYER, operation }],
    });
    written(aggregates.selection?.all, all, zoom, 'all');
    // A line along a parallel has an area once a move bends it, as the write gives it one
    const areas = boxes.filter(([west, south, east, north]) => west < east && south < north);
    written(aggregates.selection?.areas, unionOf(areas) as Box, zoom, 'areas');
    let worst = 0;
    features.forEach((f, i) => {
      if (f.type === 'Point') return;
      const row = rows[f.id];
      expect(row, `${f.id} has extents`).toBeTruthy();
      worst = Math.max(worst, edgesApart(row as Box, boxes[i] as Box, zoom));
    });
    if (process.env.RECORD_EXTENTS) {
      process.stdout.write(`${areas.length} rows: ${worst.toFixed(4)} pixels\n`);
    }
    expect(worst, 'the extents of the rows').toBeLessThan(1);
  }

  /** An area of the grid layer of one part or more */
  const areaOf = (id: string, parts: readonly (readonly Position[])[]): Feature =>
    featureOf(id, 'grid', partsOf(parts), AREA, 2);

  /** 1,025 points of the grid layer about a center, so that many features are selected */
  const crowdAt = ([x, y]: Position, reachX: number, reachY = reachX): Feature[] =>
    Array.from({ length: 1_025 }, (_, i) => {
      const at: Position = [
        x + (((i % 33) - 16) / 16) * reachX,
        y + ((Math.floor(i / 33) - 16) / 16) * reachY,
      ];
      return featureOf(`c${i}`, 'grid', { type: 'Point', coordinates: at }, { pointRadius: 1 }, 2);
    });

  const FAR_RESIZE = resize([0, 35], 1.5);
  const NEAR_RESIZE = resize([139.5, 35.5], 2);
  const russia = country([30, 42, 170, 78], 3_000, 3);
  const blob = country([-40, 0, 75, 50], 3_000, 1);
  const steep = country([30, 42, 170, 78], 3_000, 1);
  const canada = country([-140, 42, -55, 75], 3_000, 1);
  const mainland = country([-140, 42, -55, 75], 3_000, 2);
  const arctic = [mainland, ...islands([-120, 68, -65, 82], 600, 3, 0.8)];
  const archipelago = islands([95, -11, 141, 6], 1_000, 11, 0.5);
  const usa = country([-125, 25, -66, 49], 3_000, 3);
  const japan = country([129, 31, 146, 45], 3_000, 3);

  /** One area moved: its parts, the operation, and the zoom it is measured at (that it fills) */
  const ALONE: ReadonlyArray<
    readonly [string, readonly Position[][], TransformOperation, number?]
  > = [
    ...[-1e-9, -0.001].flatMap(
      (d) =>
        [
          [`top level but for ${d} degree, resized`, [pentagon([13, 43], 1.5, d)], FAR_RESIZE, 5],
          [
            `top level but for ${d} degree, small, resized`,
            [pentagon([140.5, 36.2], 0.05, d)],
            NEAR_RESIZE,
            11,
          ],
        ] as const,
    ),
    ['ring moved from 78 to 82', [roundRing([0, 78], 2, 64)], moveFrom([0, 78], [0, 82]), 5],
    ['square moved from 35 to 50', [squareRing([10, 35], 2, 16)], moveFrom([10, 35], [10, 50]), 7],
    ['square moved from 60 to 70', [squareRing([10, 60], 1, 16)], moveFrom([10, 60], [10, 70]), 7],
    ['round, resized by 1.5 far away', [roundRing([13, 43], 1.5, 4_096)], FAR_RESIZE],
    ['round, resized by 2', [roundRing([140.5, 36.2], 0.15, 4_096)], NEAR_RESIZE],
    [
      'round, scaled along the east',
      [roundRing([10, 50], 3, 4_096)],
      resize([-20, 50], 1.3, 1, 1.2),
    ],
    ['round, moved from 78 to 82', [roundRing([0, 78], 2, 4_096)], moveFrom([0, 78], [0, 82])],
    [
      'country over 140 degrees moved a little',
      [country([30, 42, 170, 78], 3_000, 1)],
      moveFrom([100, 60], [100.01, 60]),
    ],
    [
      'country up to 83.5 north moved a little',
      [country([-73, 60, -12, 83.5], 3_000, 2)],
      moveFrom([-40, 72], [-39.99, 72]),
    ],
    [
      'country with three capes moved a little',
      [capes([20, 65], 15, 4_000, 5)],
      moveFrom([20, 65], [20.01, 65.01]),
    ],
    ['Russia resized about its south-east', [russia], resize(cornerOf(russia, 2, 1), 1.5)],
    ['Russia resized about its south-west', [russia], resize(cornerOf(russia, 0, 1), 1.5)],
    [
      'Africa moved 39 degrees north',
      [country([-18, -35, 52, 37], 3_000, 3)],
      moveFrom([17, 1], [0.8, 40.1]),
    ],
    [
      'China moved 24 degrees north',
      [country([73, 18, 135, 54], 3_000, 3)],
      moveFrom([104, 36], [102.8, 60]),
    ],
    ['115 by 50 degrees resized by 1.8', [blob], resize(cornerOf(blob, 2, 1), 1.8)],
    ['nine parts moved 21 degrees south', nineParts(1, 0.5), moveFrom([0, 0], [-15, -21])],
    ['nine parts moved 24 degrees north', nineParts(6, 0.5), moveFrom([0, 0], [10, 24])],
    ['Canada with 600 islands halved', arctic, resize(cornerOf(mainland, 2, 1), 0.5)],
    ['1,000 islands moved 40 degrees north', archipelago, north(archipelago, 40)],
    ['the USA moved 25 degrees north', [usa], north([usa], 25)],
    ['17 by 14 degrees moved 40 degrees north', [japan], north([japan], 40)],
    ['Russia carried over a pole by 2.5', [steep], resize(cornerOf(steep, 0, 1), 2.5)],
    ['Canada carried over a pole by 3', [canada], resize(cornerOf(canada, 0, 1), 3)],
    ['Russia carried over a pole by 3', [steep], resize(cornerOf(steep, 2, 1), 3)],
  ];
  for (const [name, parts, operation, zoom] of ALONE) {
    it(`of one area alone are the box written: ${name}`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      await expectWritten([areaOf('alone', parts)], operation, zoom);
    });
  }

  it('of an area held past the antimeridian keep its longitudes', {
    timeout: browserTimeout(180_000),
  }, async () => {
    await expectWritten(
      [areaOf('past', [squareRing([180, 10.5], 0.5, 1)])],
      moveFrom([-100, 40], [-99.99, 40]),
    );
  });

  /** Nine squares of 2 degrees, their corners `reach` degrees of longitude from 0 at most */
  function nineSquares(reach: number): Feature[] {
    const random = randomOf(1);
    return Array.from({ length: 9 }, (_, i) => {
      const x = -reach + random() * (reach * 2 - 2);
      const y = -60 + random() * 118;
      return areaOf(`far${i}`, [squareRing([x + 1, y + 1], 1, 1)]);
    });
  }

  // Seen from near, the edge pass writes no extents of a row with a position more than 180 degrees of
  // longitude from A, nor of a chunk wider than that (motion-extents.e2e.test.ts). At the zooms that
  // show the world it does: the box is that of the shapes drawn, and not that of the boxes held, whose
  // corners and center moved are far from it
  for (const [name, features, operation] of [
    [
      'nine parts of one area, moved south',
      [areaOf('parts', nineParts(1))],
      moveFrom([0, 0], [-15, -21]),
    ],
    [
      'an area in parts split at the antimeridian, from -180 to 180',
      [
        areaOf(
          'split',
          [
            [-125, 25, -66, 49],
            [-168, 54, -140, 71],
            [172, 51, 180, 53],
            [-180, 51, -170, 53],
          ].map((box) => [...cornersOf(box as Box)]),
        ),
      ],
      moveFrom([-100, 40], [-99.99, 40]),
    ],
    [
      'nine squares and many points',
      [...nineSquares(170), ...crowdAt([0, 0], 10)],
      moveFrom([0, 0], [0, 30]),
    ],
  ] as const) {
    it(`of shapes wider than half of the world are the box of the shapes drawn: ${name}`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const all = unionOf(features.map((f) => drawnBox(f, [operation]))) as Box;
      const zoom = fillingZoom(all);
      const { aggregates, rows, far } = await gathered({
        features,
        camera: cameraOf(all, zoom),
        ids: idsOf(features),
        sketches: [{ target: GRID_LAYER, operation }],
      });
      const areas = features.filter((f) => f.type !== 'Point');
      expect(areas.filter((f) => !rows[f.id]).map((f) => f.id)).toEqual([]);
      expect(far).toEqual([]);
      written(aggregates.selection?.all, all, zoom, 'all');
    });
  }

  /** A diamond, a triangle and a ring along the sides, and points in the middle */
  function alongTheSides([x, y]: Position, half: number): Feature[] {
    const tx = x + 3 * half;
    const ring = roundRing([0, 0], half, 64).map(
      ([east, up]): Position => [x + 1.5 * half + east, y + 2.5 * half + up],
    );
    return [
      featureOf('diamond', 'grid', diamond([x, y], half), AREA, 2),
      areaOf('triangle', [
        [
          [tx - half, y - half],
          [tx + half, y - half],
          [tx, y + half],
        ],
      ]),
      areaOf('ring', [ring]),
      ...crowdAt([x, y], half * 0.2),
    ];
  }

  /** The side of the scene of the move at zoom 1.5, in degrees: 28 pixels */
  const UNIT = (28 * 360) / (512 * 2 ** 1.5);
  const STRETCHED = resize([-20, 50], 1.3, 1, 1.2);

  /** Many features moved: the shapes, the operation, and the zoom measured at (that they fill) */
  const MANY: ReadonlyArray<readonly [string, readonly Feature[], TransformOperation, number?]> = [
    [
      'shapes along the sides moved at zoom 1.5',
      alongTheSides([-3 * UNIT, 20], 2 * UNIT),
      moveFrom([-3 * UNIT, 20 - 0.8 * UNIT], [-1.5 * UNIT, 20 + 0.2 * UNIT]),
      1.5,
    ],
    [
      'shapes of 3 degrees along the sides resized by 1.5',
      alongTheSides([13, 43], 1.5),
      FAR_RESIZE,
      5,
    ],
    [
      'shapes of 0.3 degree along the sides resized by 2',
      alongTheSides([140.5, 36.2], 0.15),
      NEAR_RESIZE,
      8,
    ],
    [
      'shapes of 6 degrees along the sides scaled along the east',
      alongTheSides([10, 50], 3),
      STRETCHED,
      4,
    ],
    ...(
      [
        ['3 degrees resized about its corner', [13, 43], 1.5, resize([11.2, 41.5], 1.5), 7.5],
        ['3 degrees resized about a center far away', [13, 43], 1.5, FAR_RESIZE, 5],
        [
          '0.3 degree resized about its corner',
          [140.5, 36.2],
          0.15,
          resize([140.32, 36.05], 2),
          10.5,
        ],
      ] as const
    ).map(([name, [x, y], half, operation, zoom]) => {
      // Two squares near the top, the east one 1e-6 degree higher, and a point at each end
      const side = half * 0.1;
      const squares = [
        [x - half * 0.8, y + half - side],
        [x + half * 0.7, y + half - side + 1e-6],
      ].map(([w, s], i) =>
        areaOf(`tie${i}`, [
          squareRing([(w as number) + side / 2, (s as number) + side / 2], side / 2, 1),
        ]),
      );
      const ends = [x - half * 1.2, x + half * 1.2].map((at, i) =>
        featureOf(
          `end${i}`,
          'grid',
          { type: 'Point', coordinates: [at, y] },
          { pointRadius: 1 },
          2,
        ),
      );
      const features = [...squares, ...ends, ...crowdAt([x, y], half * 0.2)];
      return [`two top rows 1e-6 degree apart, ${name}`, features, operation, zoom] as const;
    }),
    [
      'a line along a parallel at the top moved 15 degrees north',
      [
        featureOf(
          'line',
          'grid',
          {
            type: 'LineString',
            coordinates: Array.from({ length: 17 }, (_, i) => [8 + (4 * i) / 16, 37]),
          },
          { strokeColor: '#2050ff', strokeWidth: 1 },
          2,
        ),
        areaOf('middle', [squareRing([10, 35], 0.1, 1)]),
        ...[8, 12].map((x) =>
          featureOf(
            `low${x}`,
            'grid',
            { type: 'Point', coordinates: [x, 33] },
            { pointRadius: 1 },
            2,
          ),
        ),
        ...crowdAt([10, 35], 0.2),
      ],
      moveFrom([10, 35], [10, 50]),
      7,
    ],
    [
      'a diamond the only area resized by 1.5',
      [featureOf('only', 'grid', diamond([13, 43], 1.5), AREA, 2), ...crowdAt([13, 43], 0.3)],
      FAR_RESIZE,
      5,
    ],
    [
      'an area of the size of Russia and points in it resized by 1.5',
      [areaOf('russia', [russia]), ...crowdAt([100, 60], 10, 5)],
      resize(cornerOf(russia, 2, 1), 1.5),
    ],
    ...([[10, 24] as Position, [0, 30] as Position] as const).map(
      (to) =>
        [
          `nine squares over half of the world moved to ${to}`,
          [...nineSquares(85), ...crowdAt([0, 0], 10)],
          moveFrom([0, 0], to),
        ] as const,
    ),
  ];
  for (const [name, features, operation, zoom] of MANY) {
    it(`of many features are the box written: ${name}`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      await expectWritten(features, operation, zoom);
    });
  }

  it('of many features turned over a scaling are the box the scaling writes', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const features = alongTheSides([10, 50], 3);
    const turn: TransformOperation = {
      kind: 'rotate',
      center: [13, 50],
      counterclockwiseDegrees: 10,
    };
    const scaled = unionOf(features.map((f) => drawnBox(f, [STRETCHED]))) as Box;
    const { aggregates } = await gathered({
      features,
      camera: cameraOf(scaled, 4),
      ids: idsOf(features),
      sketches: [
        { target: GRID_LAYER, operation: STRETCHED },
        { target: GRID_LAYER, operation: turn },
      ],
    });
    expect(aggregates.selection?.tilts[0]).toBeGreaterThan(0);
    written(aggregates.selection?.all, scaled, 4, 'all up to the scaling');
  });

  it('of 200 countries scaled together are the boxes written', {
    timeout: browserTimeout(300_000),
  }, async () => {
    const random = randomOf(1);
    const areas = Array.from({ length: 200 }, (_, k) => {
      const w = 10 + random() * 40;
      const h = 5 + random() * 20;
      const x = -85 + random() * (170 - w);
      const y = -60 + random() * (120 - h);
      return areaOf(`area${k}`, [country([x, y, x + w, y + h], 1_000, k + 1)]);
    });
    await expectWritten(areas, resize([0, 0], 1.17));
  });

  /** 60 countries over half of the world, with islands or not, and 2,000 squares about the middle */
  function worldOf(seed: number, withIslands: boolean): Feature[] {
    const random = randomOf(seed);
    const large = Array.from({ length: 60 }, (_, k) => {
      const w = 8 + random() * 30;
      const h = 5 + random() * 20;
      const x = -85 + random() * (170 - w);
      const y = -55 + random() * (110 - h);
      const box: Box = [x, y, x + w, y + h];
      const around: Box = [x, y + h * 0.6, x + w, y + h * 1.1];
      const beside = withIslands ? islands(around, 100, k + 7, Math.min(w, h) / 60) : [];
      return areaOf(`large${k}`, [country(box, 1_000, k + 1), ...beside]);
    });
    const small = Array.from({ length: 2_000 }, (_, k) => {
      const x = -60 + random() * 120;
      const y = -30 + random() * 60;
      return areaOf(`small${k}`, [squareRing([x + 0.05, y + 0.05], 0.05, 1)]);
    });
    return [...large, ...small];
  }

  for (const [label, seed, withIslands, moves] of [
    [
      '60 countries',
      3,
      false,
      [
        [0, 5],
        [0, 10],
        [0, -5],
        [20, 0],
      ],
    ],
    [
      '60 countries with 100 islands each',
      5,
      true,
      [
        [20, 0],
        [12, 2.4],
      ],
    ],
  ] as const) {
    it(`of many features with ${label} over half of the world are the boxes written`, {
      timeout: browserTimeout(300_000),
    }, async () => {
      const features = worldOf(seed, withIslands);
      for (const to of moves) await expectWritten(features, moveFrom([0, 0], [...to]));
    });
  }
});
