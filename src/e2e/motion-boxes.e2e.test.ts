// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What is drawn of a selection and of the sets framed in a color while sketches move their rows, as
 * pictures: the box of all of the selection, its resize and rotate handles, the boxes of the sets,
 * and the frames of the features of a selection of 1,024 features or fewer. They are drawn from the
 * target of the aggregates (`motion-extents/aggregate-box.ts`), the CPU knowing none of them
 *
 * A picture of the features moved by the sketches is compared with the picture of the same selection
 * once the operations are written (the box, the frames and the handles of the features written, drawn
 * from the CPU at rest), where the operations leave the boxes level; and where they lean, with the
 * outlines of the quads worked out in float64, drawn as lines, and the rotate handle worked out from
 * them. No pixel of the color of the frames (green), and none of that of the handles (magenta), is
 * more than 1 pixel away from one of the other picture.
 *
 * - A few and many features selected, moved and scaled, some of them alone, on the flat map, on the
 *   terrain, on the drape and on the globe; in the first frame after the operation changed; while
 *   the write is done in parts
 * - Turned; scaled, then turned; turned, then scaled; turned by a sketch without a set of motion
 * - Over the world, carried toward a pole, where the box of the CPU lies many pixels off
 * - The boxes of the sets, with frames and without, of features all moved or some of them
 * - On both sides of the antimeridian, over two copies of the world: one box on each
 * - Features drawn one at a time (a custom type), in the view and out of it
 * - The resize handles an extension adds to one feature, where the move makes other positions extreme
 * - A layer selected with features hidden on this client: the box of many holds them, at rest and while
 *   they move, the box of a few does not, and neither does that of a set
 *
 * With `DRAW_PICTURES_OUT` set to a folder, the pictures are written there, as
 * `motion-boxes/<name>`; with `RECORD_EXTENTS` set, the pixels compared are printed.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DrawDocument, Feature, SketchInput, TransformOperation } from '../index.js';
import { applyMarginToBoundingBox, type CoordinateTransform } from '../shared/math/transform.js';
import type { BoundingBoxCoords } from '../shared/types/selection-box.js';
import { browserTimeout } from '../test-utils.js';
import { computeRotateHandle } from '../view/ui/handles.js';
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
  boxOf,
  cornersOf,
  diamond,
  documentOf,
  drawnPositions,
  featureOf,
  frameMask,
  type Mask,
  movedBy,
  type Position,
  pixelsApart,
  type Quad,
} from './motion-scenes.js';
import { MAP_SETUPS, TERRAIN_EXAGGERATION } from './picture-scenes.js';

/** The frames the page draws at most, waiting for the drawing to finish */
const SETTLE_FRAMES = 300;

/** The frames and the box of the selection: the width and the margin (CSS px), and the color */
const FRAME = { width: 2, margin: 3, color: '#00c800' } as const;

/** The handles: their size, how far the rotate handle stands off the box (CSS px), their color */
const HANDLE = { size: 8, distance: 12, color: '#e000e0' } as const;

const PICTURES_OUT = process.env.DRAW_PICTURES_OUT;

/** A sketch of an extension that moves features */
interface Move {
  readonly target: readonly string[];
  readonly operation: TransformOperation;
}

/** A scene: what is selected and framed in a color, and what moves it */
interface Scene {
  readonly features: readonly Feature[];
  readonly camera: Camera;
  readonly ids: readonly string[];
  /** The layers selected, in place of the features of `ids` */
  readonly layers?: readonly string[];
  /** The features hidden on this client */
  readonly hidden?: readonly string[];
  /** The sketches added one after the other, every one but the last being written */
  readonly moves: readonly Move[];
  readonly sets?: ReadonlyArray<{
    readonly id: string;
    readonly target: readonly string[];
    readonly frames?: boolean;
  }>;
  /** The features written while the last sketch is shown, being written */
  readonly part?: readonly string[];
  /**
   * The operation the last sketch is put with first, drawn until it settles: the picture is that of
   * the first frame after it changes to the one of the scene
   */
  readonly first?: TransformOperation;
}

/** A picture taken, and the boxes and the handles drawn from the target of the aggregates in it */
interface Taken {
  readonly picture: Picture;
  readonly boxes: number;
  readonly handles: number;
  readonly draped: boolean;
}

/** Which pixels of a picture show the color of the handles */
function handleMask({ width, height, pixels }: Picture): Mask {
  const on = new Uint8Array(width * height);
  for (let i = 0; i < on.length; i++) {
    const r = pixels[i * 4] as number;
    const g = pixels[i * 4 + 1] as number;
    const b = pixels[i * 4 + 2] as number;
    on[i] = r >= 160 && b >= 160 && g <= 110 ? 1 : 0;
  }
  return { width, height, on };
}

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(90_000));

afterAll(async () => {
  await browser?.close();
});

/** Opens the page of a kind of map, with the boxes and the handles drawn from the target counted */
async function openPage(camera: Camera, terrain = false, globe = false): Promise<Page> {
  const page = await openMapPage(browser, bundle, camera);
  await page.evaluate(
    async ({ terrain, globe, exaggeration }) => {
      type Draws = (...args: unknown[]) => boolean;
      const w = window as unknown as {
        map: import('maplibre-gl').Map;
        e2e: {
          terrain: {
            addTestTerrain(map: import('maplibre-gl').Map, exaggeration: number): Promise<void>;
          };
          internals: {
            StrokeRenderer: { prototype: { drawBox: Draws } };
            PointShapeRenderer: { prototype: { drawHandle: Draws } };
          };
        };
        counts: { boxes: number; handles: number };
      };
      if (globe) w.map.setProjection({ type: 'globe' });
      if (terrain) await w.e2e.terrain.addTestTerrain(w.map, exaggeration);
      const counts = { boxes: 0, handles: 0 };
      w.counts = counts;
      const strokes = w.e2e.internals.StrokeRenderer.prototype;
      const { drawBox } = strokes;
      strokes.drawBox = function (this: unknown, ...args) {
        const drawn = drawBox.apply(this, args);
        if (drawn) counts.boxes++;
        return drawn;
      };
      const points = w.e2e.internals.PointShapeRenderer.prototype;
      const { drawHandle } = points;
      points.drawHandle = function (this: unknown, ...args) {
        const drawn = drawHandle.apply(this, args);
        if (drawn) counts.handles++;
        return drawn;
      };
      // A type drawn one feature at a time, of which nothing is seen but the frame
      const { draw } = window as unknown as E2EWindow;
      draw.extensions.featureTypes.add({
        type: 'note',
        geometry: 'Polygon',
        renderer: { onAdd: () => {}, draw: () => {}, onRemove: () => {} },
      });
    },
    { terrain, globe, exaggeration: TERRAIN_EXAGGERATION },
  );
  return page;
}

/** The picture of a scene with its features moved by the sketches, or by the writes */
async function take(page: Page, scene: Scene, how: 'sketch' | 'written'): Promise<Taken> {
  const read = await page.evaluate(
    async ({
      document,
      camera,
      ids,
      layers,
      hidden,
      moves,
      sets,
      part,
      first,
      how,
      frameStyle,
      handle,
      most,
    }) => {
      const { draw, map } = window as unknown as E2EWindow;
      const { counts } = window as unknown as { counts: { boxes: number; handles: number } };
      for (const sketch of draw.sketches.list()) {
        if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
      }
      for (const { id } of draw.highlights.list()) draw.highlights.remove(id);
      draw.setMode('select');
      draw.selection.clear();
      draw.hidden.clear();
      map.jumpTo(camera);
      const { width, color, margin } = frameStyle;
      const line = { width, color, opacity: 1, lineStyle: 'solid' } as const;
      const point = {
        shape: 'square',
        size: handle.size,
        fillColor: handle.color,
        fillOpacity: 1,
        strokeColor: handle.color,
        strokeWidth: 0,
        strokeOpacity: 1,
      } as const;
      draw.options.update({
        selectionStyle: {
          boundingBox: { stroke: line, margin },
          resizeHandle: { point },
          rotateHandle: {
            point,
            distance: handle.distance,
            connector: { ...line, color: handle.color },
          },
        },
      });
      if (!(await draw.document.load(document as DrawDocument))) {
        throw new Error('the document of the scene was not loaded');
      }
      const write = async (target: readonly string[], operation: TransformOperation) => {
        const { kind, ...values } = operation;
        const edit = draw.features[kind] as (t: unknown, v: unknown) => Promise<unknown>;
        if (!(await edit.call(draw.features, [...target], values))) {
          throw new Error('an operation of the scene was not written');
        }
      };
      const settled = async (): Promise<void> => {
        for (let i = 0; i < most; i++) {
          await new Promise<void>((resolve) => {
            map.once('render', () => resolve());
            map.triggerRepaint();
          });
          if (i >= 6 && !draw.hasPendingWork() && map.loaded() && map.areTilesLoaded()) return;
        }
        throw new Error('the drawing did not finish');
      };
      if (how === 'written')
        for (const { target, operation } of moves) await write(target, operation);
      for (const { id, target, frames } of sets) {
        draw.highlights.set({ id, target: [...target], color, frames });
      }
      draw.hidden.addMany([...hidden]);
      if (layers.length > 0) draw.selection.set('layer', [...layers]);
      else draw.selection.set('feature', [...ids]);
      await settled();
      const put = (i: number, operation: TransformOperation, isBeingWritten: boolean) => {
        const { target } = moves[i] as { target: readonly string[] };
        const edit = { kind: 'transform', target: [...target], operation };
        draw.sketches.add({ id: `move-${i}`, edit, isBeingWritten } as SketchInput);
      };
      const last = moves.at(-1);
      if (how === 'sketch' && last) {
        moves.forEach(({ operation }, i) => {
          const top = i === moves.length - 1;
          put(i, top && first ? first : operation, !top || part.length > 0);
        });
        await settled();
        if (part.length > 0) {
          await write(part, last.operation);
          await settled();
        }
        if (first) put(moves.length - 1, last.operation, false);
      }
      return new Promise<{
        width: number;
        height: number;
        base64: string;
        boxes: number;
        handles: number;
        draped: boolean;
      }>((resolve) => {
        counts.boxes = 0;
        counts.handles = 0;
        map.once('render', () => {
          const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
          const pixels = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          let text = '';
          for (let i = 0; i < pixels.length; i += 0x8000) {
            text += String.fromCharCode(...pixels.subarray(i, i + 0x8000));
          }
          const draped = draw.debug.terrain().drape.used;
          resolve({ width: w, height: h, base64: btoa(text), ...counts, draped });
        });
        map.triggerRepaint();
      });
    },
    {
      document: documentOf(scene.features),
      camera: scene.camera,
      ids: scene.ids,
      layers: scene.layers ?? [],
      hidden: scene.hidden ?? [],
      moves: scene.moves,
      sets: scene.sets ?? [],
      part: scene.part ?? [],
      first: scene.first ?? null,
      how,
      frameStyle: FRAME,
      handle: HANDLE,
      most: SETTLE_FRAMES,
    },
  );
  const { width, height, base64, boxes, handles, draped } = read;
  return {
    picture: { width, height, pixels: Buffer.from(base64, 'base64') },
    boxes,
    handles,
    draped,
  };
}

/** Writes a picture to the folder of the pictures, when one is given */
async function keep(name: string, picture: Picture): Promise<void> {
  if (PICTURES_OUT) await writePicture(PICTURES_OUT, `motion-boxes/${name}`, picture);
}

/**
 * Expects the frames and the handles of two pictures to lie within a pixel of each other
 *
 * @param least The pixels of the frames and of the handles to be drawn at least, in both pictures
 * @param tips The pixels that may lie farther, by `TIP_REACH` at most (the tips of the joins on the
 *   terrain)
 */
async function expectSame(
  name: string,
  picture: Picture,
  expected: Picture,
  least: { readonly frames: number; readonly handles: number },
  tips = 0,
): Promise<void> {
  await keep(name, picture);
  await keep(`${name}-expected`, expected);
  const frames = pixelsApart(frameMask(picture), frameMask(expected));
  const handles = pixelsApart(handleMask(picture), handleMask(expected));
  if (process.env.RECORD_EXTENTS) {
    process.stdout.write(
      `${name}: frames ${JSON.stringify(frames)}, handles ${JSON.stringify(handles)}\n`,
    );
  }
  expect(frames.drawn, `${name}: the frames`).toBeGreaterThan(least.frames);
  expect(handles.drawn, `${name}: the handles`).toBeGreaterThanOrEqual(least.handles);
  expect(frames.apart, `${name}: the frames`).toBeLessThanOrEqual(tips);
  expect(handles.apart, `${name}: the handles`).toBe(0);
  if (tips > 0) {
    const farther = pixelsApart(frameMask(picture), frameMask(expected), TIP_REACH);
    expect(farther.apart, `${name}: the tips of the frames`).toBe(0);
  }
}

const ZOOM = 9;
/** The degrees of longitude of a CSS px at the zoom of the flat map */
const PX = 360 / (512 * 2 ** ZOOM);
const MIDDLE: Position = [143, 38];

/** A position so many CSS px east and north of the middle of the flat map */
const at = (east: number, north: number): Position => [
  MIDDLE[0] + east * PX,
  MIDDLE[1] + north * PX * Math.cos((MIDDLE[1] * Math.PI) / 180),
];

/** The diamonds of the grid: enough for the sketch of an extension that moves them to hold a set */
const GRID = 100;

/** A grid of diamonds over 320 by 240 px about the middle of the flat map */
function grid(): Feature[] {
  return Array.from({ length: GRID }, (_, i) =>
    featureOf(
      `d${i}`,
      'grid',
      diamond(at(((i % 10) - 4.5) * 32, (Math.floor(i / 10) - 4.5) * 24), 8 * PX),
      AREA,
      ZOOM,
    ),
  );
}

/** Small diamonds in the middle of the grid, which make the features selected more than 1,024 */
function crowd(): Feature[] {
  return Array.from({ length: 1_089 }, (_, i) =>
    featureOf(
      `c${i}`,
      'grid',
      diamond(at(((i % 33) - 16) * 5, (Math.floor(i / 33) - 16) * 5), PX),
      AREA,
      ZOOM,
    ),
  );
}

const idsOf = (features: readonly Feature[]): string[] => features.map((f) => f.id);

const MOVED: TransformOperation = { kind: 'translate', from: at(0, 0), to: at(37, 21) };
const SCALED: TransformOperation = {
  kind: 'scale',
  center: at(-30, -20),
  eastFactor: 1.3,
  northFactor: 0.8,
  sizeFactor: 1.1,
};
const TURNED: TransformOperation = {
  kind: 'rotate',
  center: at(10, 5),
  counterclockwiseDegrees: 25,
};

/** The west, the bottom, the east and the top pixel of a mask */
function boundsOf({ width, on }: Mask): [number, number, number, number] {
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  on.forEach((set, i) => {
    if (!set) return;
    const [x, y] = [i % width, Math.floor(i / width)];
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  });
  return box;
}

/** Whether two numbers of pixels are the same to 2 */
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 2;

/** The quad of a box of the document moved by operations, its sides straight between its corners */
function quadOf(positions: readonly number[][], after: readonly TransformOperation[]): Quad {
  return movedBy(cornersOf(boxOf(positions)), after) as Quad;
}

/** A quad widened by a margin, as the frame of the selection */
function widened([topLeft, topRight, bottomRight, bottomLeft]: Quad, zoom: number) {
  return applyMarginToBoundingBox(
    { topLeft, topRight, bottomRight, bottomLeft },
    FRAME.margin,
    null as unknown as CoordinateTransform,
    zoom,
  );
}

/**
 * The document that draws what is expected of a selection: the outlines of quads with the margin of
 * the frames, and the handles of the last one: the rotate handle with its line, and for a level box,
 * the resize handles at its corners
 */
function expectedDocument(quads: readonly Quad[], handles: boolean, zoom = ZOOM): Feature[] {
  const out = quads.map((quad, i) => {
    const wide = widened(quad, zoom);
    const ring = [wide.topLeft, wide.topRight, wide.bottomRight, wide.bottomLeft, wide.topLeft];
    return featureOf(
      `o${i}`,
      'outlines',
      { type: 'Polygon', coordinates: [ring as Position[]] },
      { fillOpacity: 0, strokeColor: FRAME.color, strokeWidth: FRAME.width },
      zoom,
    );
  });
  if (!handles) return out;
  const box = { ...widened(quads.at(-1) as Quad, zoom), center: MIDDLE } as BoundingBoxCoords;
  const { position } = computeRotateHandle(box, HANDLE.distance, zoom);
  const from: Position = [
    (box.topLeft[0] + box.topRight[0]) / 2,
    (box.topLeft[1] + box.topRight[1]) / 2,
  ];
  const line: Feature['geometry'] = {
    type: 'LineString',
    coordinates: [from, position as Position],
  };
  const color = { strokeColor: HANDLE.color, strokeWidth: FRAME.width };
  out.push(featureOf('stem', 'handle', line, color, zoom));
  const style = {
    pointColor: HANDLE.color,
    pointRadius: HANDLE.size / 2,
    pointShape: 'square',
    pointStrokeWidth: 0,
    pointSizeUnit: 'pixels',
  } as Feature['style'];
  const level = Math.abs(box.topLeft[1] - box.topRight[1]) < 1e-9;
  const corners = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft];
  [position, ...(level ? corners : [])].forEach((corner, i) => {
    const point: Feature['geometry'] = { type: 'Point', coordinates: corner as Position };
    out.push(featureOf(`handle-${i}`, 'handle', point, style, zoom));
  });
  return out;
}

describe('the box, the frames and the handles of a selection moved on the flat map', () => {
  let page: Page;

  beforeAll(async () => {
    page = await openPage({ center: MIDDLE, zoom: ZOOM });
  }, browserTimeout(180_000));

  afterAll(async () => {
    await page?.close();
  });

  /** Compares a scene under its sketches with the same one written */
  async function compareWritten(name: string, scene: Scene, frames = 1_000): Promise<void> {
    const written = await take(page, scene, 'written');
    const sketched = await take(page, scene, 'sketch');
    // At rest the CPU draws them, under the sketch the target of the aggregates does
    expect([written.boxes, written.handles]).toEqual([0, 0]);
    expect(sketched.boxes).toBeGreaterThanOrEqual(1);
    const handles = scene.ids.length > 0 ? 150 : 0;
    if (handles > 0) expect(sketched.handles).toBe(5);
    await expectSame(name, sketched.picture, written.picture, { frames, handles });
  }

  /** Compares a scene under its sketches with quads worked out, the last the box of all of it */
  async function compareQuads(name: string, scene: Scene, quads: readonly Quad[]): Promise<void> {
    const features = expectedDocument(quads, true);
    const outlines = { features, camera: scene.camera, ids: [], moves: [] };
    const expected = await take(page, outlines, 'written');
    const sketched = await take(page, scene, 'sketch');
    expect(sketched.boxes).toBeGreaterThanOrEqual(2);
    await expectSame(name, sketched.picture, expected.picture, { frames: 1_000, handles: 100 });
  }

  for (const [label, others] of [
    ['few', []],
    ['many', crowd()],
  ] as const) {
    const features = [...grid(), ...others];
    const camera: Camera = { center: MIDDLE, zoom: ZOOM };
    const ids = idsOf(features);

    for (const [name, operation] of [
      ['moved', MOVED],
      ['scaled', SCALED],
    ] as const) {
      it(`lie where the write puts them: ${name}, ${label} selected`, {
        timeout: browserTimeout(180_000),
      }, async () => {
        const moves = [{ target: ids, operation }];
        await compareWritten(`${label}-${name}`, { features, camera, ids, moves });
      });
    }

    it(`hold the features that stay with those that move: ${label} selected`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const target = idsOf(features.slice(0, 80));
      const move: TransformOperation = { kind: 'translate', from: at(0, 0), to: at(45, -60) };
      const moves = [{ target, operation: move }];
      await compareWritten(`${label}-some`, { features, camera, ids, moves });
    });

    it(`follow the parts of a write: ${label} selected`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const moves = [{ target: ids, operation: SCALED }];
      for (const part of [idsOf(features.slice(0, 20)), idsOf(features.slice(20))]) {
        const scene = { features, camera, ids, moves, part };
        await compareWritten(`${label}-part-${part.length}`, scene);
      }
    });

    it(`are drawn in the frame the features are moved in: ${label} selected`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const moves = [{ target: ids, operation: SCALED }];
      await compareWritten(`${label}-first`, { features, camera, ids, moves, first: MOVED });
    });

    for (const [name, before, after] of [
      ['turned', [], [TURNED]],
      ['scaled-turned', [SCALED], [TURNED]],
      ['turned-scaled', [TURNED, SCALED], []],
    ] as ReadonlyArray<
      readonly [string, readonly TransformOperation[], readonly TransformOperation[]]
    >) {
      it(`lean as the features turn: ${name}, ${label} selected`, {
        timeout: browserTimeout(180_000),
      }, async () => {
        const moves = [...before, ...after].map((operation) => ({ target: ids, operation }));
        const shapes = features.map((f) => drawnPositions(f, before));
        const quads = shapes.map((shape) => quadOf(shape, after));
        // The box of all of them last: that of the positions moved before, turned
        quads.push(quadOf(shapes.flat(), after));
        await compareQuads(`${label}-${name}`, { features, camera, ids, moves }, quads);
      });
    }
  }

  it('are level boxes of the shapes as drawn for a sketch without a set of motion', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const features = grid().slice(0, 40);
    const ids = idsOf(features);
    // Too few features for the sketch of an extension to hold a set
    const moves = [{ target: ids.slice(4, 24), operation: TURNED }];
    const camera: Camera = { center: MIDDLE, zoom: ZOOM };
    await compareWritten('unset-turned', { features, camera, ids, moves });
  });

  it('are those of one feature, its frame the box of all of it', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const big = featureOf('big', 'grid', diamond(MIDDLE, 120 * PX), AREA, ZOOM);
    const camera: Camera = { center: MIDDLE, zoom: ZOOM };
    const moves = [{ target: ['big'], operation: SCALED }];
    await compareWritten('one', { features: [big], camera, ids: ['big'], moves }, 900);
  });

  it('hold the features drawn one at a time, in the view and out of it', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const note = (id: string, east: number, north: number): Feature => ({
      ...featureOf(id, 'notes', diamond(at(east, north), 8 * PX), {}, ZOOM),
      type: 'note',
    });
    const camera: Camera = { center: MIDDLE, zoom: ZOOM };
    for (const [label, others] of [
      ['few', []],
      ['many', crowd()],
    ] as const) {
      // One moved and one that stays set the east and the west side of the box in the view, and one
      // out of the view the south side
      const notes = [note('n0', 200, 20), note('n1', -200, -10), note('n2', 0, -800)];
      const features = [...grid(), ...others, ...notes];
      const ids = idsOf(features);
      const target = ids.filter((id) => id !== 'n1');
      const moves = [{ target, operation: MOVED }];
      const scene = { features, camera, ids, moves };
      const written = await take(page, scene, 'written');
      const sketched = await take(page, scene, 'sketch');
      // The box, and the line of the rotate handle
      expect(sketched.boxes).toBe(2);
      await expectSame(`${label}-notes`, sketched.picture, written.picture, {
        frames: 1_000,
        handles: 50,
      });
    }
  });

  for (const [label, others] of [
    ['few', []],
    ['many', crowd()],
  ] as const) {
    it(`are those of the same features at rest and moved, some of them hidden: ${label} selected`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      // Hidden on this client, away from the others: a diamond east of them and one drawn one at a
      // time west of them. The box of a layer of many holds them, that of a few does not
      const shown = [...grid(), ...others];
      const away = [
        featureOf('east', 'grid', diamond(at(230, 40), 8 * PX), AREA, ZOOM),
        { ...featureOf('west', 'notes', diamond(at(-240, -30), 8 * PX), {}, ZOOM), type: 'note' },
      ];
      const features = [...shown, ...away];
      const ids = idsOf(features);
      const base = { features, camera: { center: MIDDLE, zoom: ZOOM } as Camera, ids };
      const scene = { ...base, layers: ['grid', 'notes'], hidden: idsOf(away), moves: [] };
      const before = await take(page, scene, 'sketch');
      const held = { target: ids, operation: MOVED };
      const during = await take(page, { ...scene, moves: [held] }, 'sketch');
      const after = await take(page, { ...scene, moves: [held] }, 'written');
      // The box, and the line of the rotate handle
      expect([before.boxes, during.boxes, after.boxes]).toEqual([0, 2, 0]);
      const sides = boundsOf(frameMask(before.picture));
      const many = others.length > 0;
      // The half of the canvas is 320 px: the sides of the box with its margin and half its line
      expect(near(sides[0], 320 - (many ? 248 : 152) - 4), `west ${sides[0]}`).toBe(true);
      expect(near(sides[2], 320 + (many ? 238 : 152) + 4), `east ${sides[2]}`).toBe(true);
      const moved = boundsOf(frameMask(during.picture));
      expect([moved[0] - sides[0], moved[2] - sides[2]].every((by) => near(by, 37))).toBe(true);
      await expectSame(`${label}-hidden`, during.picture, after.picture, {
        frames: 1_000,
        handles: 0,
      });
      // Turned, the box leans around those it holds
      const turning = { ...scene, moves: [{ target: ids, operation: TURNED }] };
      const shapes = (many ? features : shown).map((f) => drawnPositions(f, []));
      const quads = shown.map((f) => quadOf(drawnPositions(f, []), [TURNED]));
      quads.push(quadOf(shapes.flat(), [TURNED]));
      await compareQuads(`${label}-hidden-turned`, turning, quads);
    });
  }

  it('lean with the features drawn one at a time, scaled, then turned', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const notes = [-190, 190].map(
      (east, i): Feature => ({
        ...featureOf(`n${i}`, 'notes', diamond(at(east, 10), 8 * PX), {}, ZOOM),
        type: 'note',
      }),
    );
    const features = [...grid(), ...notes];
    const ids = idsOf(features);
    const moves = [SCALED, TURNED].map((operation) => ({ target: ids, operation }));
    // The frame of each: the box of its positions scaled, turned; the last, that of all of them
    const shapes = features.map((f) => drawnPositions(f, [SCALED]));
    const quads = [...shapes, shapes.flat()].map((shape) => quadOf(shape, [TURNED]));
    const camera: Camera = { center: MIDDLE, zoom: ZOOM };
    await compareQuads('notes-scaled-turned', { features, camera, ids, moves }, quads);
  });

  it('are those of a selection over the world carried toward a pole', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const zoom = 0.5;
    const features = Array.from({ length: 70 }, (_, i) =>
      featureOf(
        `w${i}`,
        'grid',
        diamond([-85 + (i % 10) * 19, -50 + Math.floor(i / 10) * 15], 4),
        AREA,
        zoom,
      ),
    );
    const ids = idsOf(features);
    for (const to of [-25, 25]) {
      const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [0, to] };
      const scene = {
        features,
        camera: { center: [0, to], zoom } as Camera,
        ids,
        moves: [{ target: ids, operation }],
      };
      await compareWritten(`world-${to}`, scene);
    }
  });
});

describe('the resize handles an extension adds to a feature a sketch moves', () => {
  const WIDE = 2;
  let page: Page;

  beforeAll(async () => {
    page = await openPage({ center: [0, 66], zoom: WIDE });
    await page.evaluate(
      (px) => {
        type Corner = [number, number];
        type Box = Record<'topLeft' | 'topRight' | 'bottomRight' | 'bottomLeft', Corner>;
        const w = window as unknown as E2EWindow & {
          e2e: {
            internals: {
              createDrawWithEngine: (map: unknown) => {
                draw: E2EWindow['draw'];
                selectionExtensions: {
                  registerAdditionalResizeHandles(
                    type: string,
                    handles: (
                      feature: unknown,
                      box: Box,
                    ) => Array<{ type: string; position: Corner }>,
                  ): void;
                };
              };
            };
          };
        };
        w.draw.destroy();
        const { draw, selectionExtensions } = w.e2e.internals.createDrawWithEngine(w.map);
        w.draw = draw;
        // The middles of the sides, and one that stands off the west side, nearer the bottom
        selectionExtensions.registerAdditionalResizeHandles('Polygon', (_feature, box) => {
          const { topLeft, topRight, bottomRight, bottomLeft } = box;
          const between = (a: Corner, b: Corner, t = 0.5): Corner => [
            a[0] + (b[0] - a[0]) * t,
            a[1] + (b[1] - a[1]) * t,
          ];
          const off = between(topLeft, bottomLeft, 0.75);
          return [
            { type: 'resize-n', position: between(topLeft, topRight) },
            { type: 'resize-e', position: between(topRight, bottomRight) },
            { type: 'resize-s', position: between(bottomRight, bottomLeft) },
            { type: 'resize-w', position: between(bottomLeft, topLeft) },
            { type: 'resize-w', position: [off[0] - 20 * px, off[1]] },
          ];
        });
      },
      360 / (512 * 2 ** WIDE),
    );
  }, browserTimeout(180_000));

  afterAll(async () => {
    await page?.close();
  });

  it('lie on the box drawn, and as far off it, where the move makes other positions extreme', {
    timeout: browserTimeout(180_000),
  }, async () => {
    // An arch as wide as a continent, made ten times narrower: the top of its hollow, deep inside it,
    // becomes its south end, which no corner of its box moved shows
    const ring: Position[] = [
      [-75, 35],
      [0, 58],
      [75, 35],
      [0, 72],
      [-75, 35],
    ];
    const arch = featureOf('arch', 'land', { type: 'Polygon', coordinates: [ring] }, AREA, WIDE);
    const operation: TransformOperation = {
      kind: 'scale',
      center: [0, 61],
      eastFactor: 0.1,
      northFactor: 1,
      sizeFactor: 1,
    };
    const moves = [{ target: ['arch'], operation }];
    const camera: Camera = { center: [0, 66], zoom: WIDE };
    const scene = { features: [arch], camera, ids: ['arch'], moves };
    const written = await take(page, scene, 'written');
    const sketched = await take(page, scene, 'sketch');
    await expectSame('added-handles', sketched.picture, written.picture, {
      frames: 500,
      handles: 400,
    });
    // The four corners, the rotate handle and the five added
    expect([written.handles, sketched.handles]).toEqual([0, 10]);
  });
});

describe('the boxes of the sets framed in a color moved on the flat map', () => {
  let page: Page;

  beforeAll(async () => {
    page = await openPage({ center: MIDDLE, zoom: ZOOM });
  }, browserTimeout(180_000));

  afterAll(async () => {
    await page?.close();
  });

  const camera: Camera = { center: MIDDLE, zoom: ZOOM };

  for (const frames of [true, false]) {
    it(`lie where the write puts them, all or some of the features moved: ${frames ? 'with' : 'without'} frames`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const features = [...grid(), ...crowd()];
      const all = idsOf(features.slice(0, GRID));
      for (const [label, target] of [
        ['all', all],
        ['some', idsOf(features.slice(24, 200))],
      ] as const) {
        const sets = [{ id: 'a', target: all, frames }];
        const moves = [{ target, operation: SCALED }];
        const scene = { features, camera, ids: [], moves, sets };
        const written = await take(page, scene, 'written');
        const sketched = await take(page, scene, 'sketch');
        expect([written.boxes, sketched.boxes]).toEqual([0, 1]);
        await expectSame(
          `set-${label}${frames ? '' : '-unframed'}`,
          sketched.picture,
          written.picture,
          { frames: frames ? 2_000 : 500, handles: 0 },
        );
      }
    });
  }

  it('hold no feature hidden on this client, at rest or moved', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const away = [
      featureOf('east', 'grid', diamond(at(230, 40), 8 * PX), AREA, ZOOM),
      { ...featureOf('west', 'notes', diamond(at(-240, -30), 8 * PX), {}, ZOOM), type: 'note' },
    ];
    const features = [...grid(), ...away];
    const target = idsOf(features);
    // A small set is read from its features, a large one from its rows
    for (const [label, rows] of [
      ['small', ['d0', 'd55', 'd99']],
      ['large', idsOf(grid())],
    ] as const) {
      const sets = [{ id: 'a', target: [...rows, 'east', 'west'], frames: false }];
      const moves = [{ target, operation: MOVED }];
      const scene = { features, camera, ids: [], hidden: ['east', 'west'], moves, sets };
      const written = await take(page, scene, 'written');
      const sketched = await take(page, scene, 'sketch');
      expect([written.boxes, sketched.boxes]).toEqual([0, 1]);
      await expectSame(`set-hidden-${label}`, sketched.picture, written.picture, {
        frames: 500,
        handles: 0,
      });
    }
  });

  it('lean when every feature of the set turns with one set of motion', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const features = [...grid(), ...crowd()];
    const target = idsOf(features);
    const sets = [{ id: 'a', target: idsOf(features.slice(0, GRID)), frames: false }];
    const moves = [SCALED, TURNED].map((operation) => ({ target, operation }));
    const shapes = features.slice(0, GRID).flatMap((f) => drawnPositions(f, [SCALED]));
    /** How far the pixels of the dashes lie out of a quad: the least and the most, in px */
    const reach = async (name: string, scaledOnly: boolean): Promise<[number, number]> => {
      const scene = { features, camera, ids: [], moves: scaledOnly ? [moves[0]] : moves, sets };
      const { picture, boxes } = await take(page, scene as Scene, 'sketch');
      expect(boxes).toBe(1);
      await keep(name, picture);
      const quad = quadOf(shapes, scaledOnly ? [] : [TURNED]);
      const px = await page.evaluate(
        (corners) =>
          corners.map((corner) => {
            const p = (window as unknown as E2EWindow).map.project(corner as [number, number]);
            return [p.x, p.y] as [number, number];
          }),
        quad,
      );
      const { width, height, on } = frameMask(picture);
      const off: number[] = [];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (!on[(height - 1 - y) * width + x]) continue;
          off.push(Math.max(...[0, 1, 2, 3].map((k) => outOf(px, k, [x + 0.5, y + 0.5]))));
        }
      }
      expect(off.length, name).toBeGreaterThan(400);
      return [Math.min(...off), Math.max(...off)];
    };
    // The dashes lie along the sides of the quad as they do along those of a level box, within a
    // pixel: out of it by the margin of the box of a set
    const level = await reach('set-level', true);
    const leaning = await reach('set-leans', false);
    if (process.env.RECORD_EXTENTS) process.stdout.write(`set: ${level}, leaning ${leaning}\n`);
    expect(level[0]).toBeGreaterThan(FRAME.margin);
    expect(Math.abs(leaning[0] - level[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(leaning[1] - level[1])).toBeLessThanOrEqual(1);
  });
});

/** How far a point lies out of a side of a quad of the screen (clockwise, y down), in px */
function outOf(quad: readonly [number, number][], side: number, [x, y]: [number, number]): number {
  const [ax, ay] = quad[side] as [number, number];
  const [bx, by] = quad[(side + 1) % 4] as [number, number];
  return ((by - ay) * (x - ax) - (bx - ax) * (y - ay)) / Math.hypot(bx - ax, by - ay);
}

describe('the box and the handles of a selection on both sides of the antimeridian', () => {
  it('are one box on each of two copies of the world while it moves', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const zoom = 3;
    const camera: Camera = { center: [180, 0], zoom };
    const page = await openPage(camera);
    try {
      const areas = [179, -179].flatMap((x, i) =>
        [10, -10].map((y, k) =>
          featureOf(`a${i}${k}`, 'grid', diamond([x + (i === 0 ? -6 : 6), y], 3), AREA, zoom),
        ),
      );
      const move: TransformOperation = { kind: 'translate', from: [179, 0], to: [177, 4] };
      for (const [label, others] of [
        ['few', 0],
        ['many', 1_100],
      ] as const) {
        const rest = Array.from({ length: others }, (_, i) =>
          featureOf(
            `r${i}`,
            'grid',
            diamond([170 + (i % 40) * 0.1, -2 + Math.floor(i / 40) * 0.1], 0.03),
            AREA,
            zoom,
          ),
        );
        const features = [...areas, ...rest];
        const ids = idsOf(features);
        const shapes = features.map((f) => drawnPositions(f, [move]));
        const quads = shapes.map((shape) => quadOf(shape, []));
        quads.push(quadOf(shapes.flat(), []));
        const outlines = expectedDocument(quads, true, zoom);
        const expected = await take(
          page,
          { features: outlines, camera, ids: [], moves: [] },
          'written',
        );
        const scene = { features, camera, ids, moves: [{ target: ids, operation: move }] };
        const sketched = await take(page, scene, 'sketch');
        await keep(`${label}-antimeridian`, sketched.picture);
        await keep(`${label}-antimeridian-expected`, expected.picture);
        // The box and the line of the rotate handle, on each copy
        expect(sketched.boxes).toBe(4);
        expect(sketched.handles).toBe(10);
        const compared = pixelsApart(frameMask(sketched.picture), frameMask(expected.picture));
        if (process.env.RECORD_EXTENTS) {
          process.stdout.write(`${label}-antimeridian: ${JSON.stringify(compared)}\n`);
        }
        expect(compared.drawn).toBeGreaterThan(1_500);
        expect(compared.apart).toBe(0);
      }
    } finally {
      await page.close();
    }
  });
});

/**
 * The pixels of the tips of the joins of the frames that may differ on the terrain, of about 15,000,
 * and how far they may lie (px). The sides of a frame follow the ground: where two of them meet at an
 * angle at the limit of the miters, the last bits of the angle tell whether the tip is drawn, and at
 * rest the frames of a few features are drawn by another program than while they move
 */
const TIP_PIXELS = 12;
const TIP_REACH = 3;

/** The positions of an area out of the view that keeps the drape off the terrain seen from far */
const HEAVY_POSITIONS = 24_000;

for (const [name, camera, terrain, draped] of [
  ['terrain', { ...MAP_SETUPS.terrain.camera, zoom: 10 }, true, false],
  ['drape', MAP_SETUPS.terrain.camera, true, true],
  ['globe', MAP_SETUPS.globe.camera, false, false],
] as ReadonlyArray<readonly [string, Camera, boolean, boolean]>) {
  describe(`the box, the frames and the handles of a selection moved on a surface: ${name}`, () => {
    let page: Page;

    beforeAll(async () => {
      page = await openPage(camera, terrain, name === 'globe');
    }, browserTimeout(180_000));

    afterAll(async () => {
      await page?.close();
    });

    const pixel = 360 / (512 * 2 ** camera.zoom);
    const [x, y] = camera.center;
    const features = Array.from({ length: 36 }, (_, i) =>
      featureOf(
        `d${i}`,
        'grid',
        i % 2 === 0
          ? diamond(
              [x + ((i % 6) - 2.5) * 44 * pixel, y + (Math.floor(i / 6) - 2.5) * 32 * pixel],
              11 * pixel,
            )
          : {
              type: 'Point',
              coordinates: [
                x + ((i % 6) - 2.5) * 44 * pixel,
                y + (Math.floor(i / 6) - 2.5) * 32 * pixel,
              ],
            },
        i % 2 === 0 ? AREA : { pointColor: '#2050ff', pointRadius: 4 },
        camera.zoom,
      ),
    );
    const heavy: Feature[] = [];
    if (terrain && !draped) {
      const ring = Array.from({ length: HEAVY_POSITIONS + 1 }, (_, i): Position => {
        const angle = (2 * Math.PI * (i % HEAVY_POSITIONS)) / HEAVY_POSITIONS;
        return [-40 + 0.5 * Math.cos(angle), -34 + 0.5 * Math.sin(angle)];
      });
      heavy.push(
        featureOf('heavy', 'heavy', { type: 'Polygon', coordinates: [ring] }, AREA, camera.zoom),
      );
    }
    const ids = idsOf(features);

    for (const [label, operation] of [
      ['moved', { kind: 'translate', from: [x, y], to: [x + 30 * pixel, y - 25 * pixel] }],
      [
        'scaled',
        { kind: 'scale', center: [x, y], eastFactor: 1.4, northFactor: 0.8, sizeFactor: 1.1 },
      ],
    ] as ReadonlyArray<readonly [string, TransformOperation]>) {
      it(`lie where the write puts them: ${label}`, {
        timeout: browserTimeout(180_000),
      }, async () => {
        const all = [...features, ...heavy];
        const scene = { features: all, camera, ids, moves: [{ target: ids, operation }] };
        const written = await take(page, scene, 'written');
        const sketched = await take(page, scene, 'sketch');
        expect([written.draped, sketched.draped]).toEqual([draped, draped]);
        expect([written.boxes, sketched.boxes, sketched.handles]).toEqual([0, 2, 5]);
        await expectSame(
          `${name}-${label}`,
          sketched.picture,
          written.picture,
          { frames: 1_000, handles: 100 },
          terrain ? TIP_PIXELS : 0,
        );
      });
    }
  });
}
