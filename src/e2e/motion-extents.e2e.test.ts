// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The extents of the rows moved by a set of motion, as the edge pass writes them on the flat map
 * (`motion-extents/extent-pass.ts`), read back from the GPU
 *
 * The draw instance is made with `createDrawWithEngine` (`page-entry.ts`), which keeps its engine,
 * so that the targets of the extents can be read (`readMotionExtents`). A layer of shapes of every
 * kind of the rows (a diamond, a triangle, an area with a hole, an area with no outline, whose
 * fills give the positions, a line, a point and a small Circle) and of more points than an
 * extension moves without a set is selected and moved by the sketch of an extension, scaled about
 * the center of the camera and moved. The box each row reads back is within a pixel at zoom 18 of
 * the box of its positions moved by the write in float64 (`applyBuiltInTransform`; a Circle: its
 * ring drawn again about its center moved, with its radius scaled). They are so as well when each
 * run of the pass finds the depth range narrowed, as maplibre narrows it for a layer before the
 * render of a custom layer, and the pass gives the narrowed range back.
 *
 * And the rows without extents: long lines of the same layer out of the view, which have no chunk,
 * read no box (their texels are 0), and once the camera moves to them and the chunks are made
 * again, those of the shapes, now out of the view, are dropped and their rows read no box.
 *
 * And the frames of the rows drawn around their extents, in the scene of the boxes of the corners
 * moved that swing out of a shape with no position at the corners of its box: diamonds of 0.3
 * degrees scaled 1.5 times by a sketch about a point to their south-west, at zoom 9, selected with
 * points far out of the view (more than 1,024 features: the frames are drawn by the program of the
 * frames). The picture of their frames lies within a pixel of the picture of the frames once the
 * scaling is written (`features.scale`), compared as `frame-pictures.e2e.test.ts` compares them
 * (`framePixelsApart`, copied here); the boxes of the corners of the diamonds moved lie more than
 * 2 pixels outside the boxes written there. And the frame of a row of the set the CPU moves: a level
 * dashed line among the diamonds, whose dashes slide by more than half a dash, so that the drawing
 * packs it as it is drawn, has its extents from the positions its chunk holds, within a pixel of
 * its box moved by the write, and its frame lies within a pixel of its frame once the scaling is
 * written. With `DRAW_PICTURES_OUT` set to a
 * folder, the pictures are written there (`compare-pictures.ts`), as `extents/<name>`.
 *
 * And the rows moved across the antimeridian, at zoom 18, more than 1,024 features selected: small
 * diamonds written just west of it, seen from a camera just east of it (maplibre gives the
 * longitude of the center wrapped, a whole turn from the rows), have their extents within a pixel,
 * written about the copy of the center nearest the rows (A a whole turn from where maplibre gives
 * it), and their frames lie within a pixel of their frames once the scaling is written. With
 * diamonds on both sides in a layer a side, those more than 180 degrees from A have no extents
 * (written as the far mark) and are framed from the boxes of their instances, the others have their
 * extents within a pixel, and the frames of both sides lie within a pixel of the frames written. In
 * that scene, with two copies of the
 * world in view, the diamonds just east of the antimeridian under the sketch show their fills
 * where they show them once the scaling is written: the motion of the rows is written about the
 * center of the camera of each copy, not only of the copy drawn first. With the diamonds of both
 * sides in one layer (one chunk, its rows packed on the turns that bring them near one another),
 * seen from just east and from just west of the antimeridian, A is on the copy of the camera (the
 * box of the rows moved is wider than 180 degrees, its middle a little past the antipode of the
 * camera seen from the east): the diamonds of the side of A have their extents within a pixel,
 * those of the other side are written as the far mark, and the frames of both sides lie within a
 * pixel of the frames written. Held still, the pass does not run and the drawing finishes. And that
 * chunk, seen from just west of the antimeridian at zoom 10, then zoomed in to 18 about the same
 * center and built again about the view: the new origin runs the pass once, and the diamonds of the
 * side of A have extents before and after, those of the other side none.
 *
 * And the rows packed a turn from their stored longitudes: a layer of points just west of the
 * antimeridian and of diamonds 1 degree east of it, opened on the antimeridian, so that its chunk is
 * built about an origin there, then looked at where the diamonds are. They are packed past 180
 * degrees, and their extents and their frames are where the write puts them. And a layer of two rows
 * only, one in Tokyo and one in Hawaii (one chunk, wider than half the world), the one in Tokyo
 * selected and scaled at zoom 10: the frame of the selection lies within a pixel of the frame
 * written, where the box of the corners moved lies more than 2 pixels outside.
 */

import { generateCirclePolygon } from '@sakuzu/geo-shapes/coordinates';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DrawDocument, Feature, Scaling, SketchInput, TransformOperation } from '../index.js';
import { applyBuiltInTransform } from '../shared/math/enu-transform.js';
import { testTimeout } from '../test-utils.js';
import { type Picture, writePicture } from './compare-pictures.js';
import { type Bundle, bundlePage, type E2EWindow, launchBrowser, openMapPage } from './harness.js';
import { rowsDraws, watchRowsDraws } from './rows-draws.js';

/** The camera of the scenes: zoom 18 */
const CAMERA = { center: [139.7, 35.68] as [number, number], zoom: 18 };

/** The frames the page draws at most, waiting for the drawing to finish */
const SETTLE_FRAMES = 300;

/** A pixel at the zoom of the camera, along the longitude and along the latitude (degrees) */
const PIXEL_LON = 360 / (512 * 2 ** CAMERA.zoom);
const PIXEL_LAT = PIXEL_LON * Math.cos((CAMERA.center[1] * Math.PI) / 180);

/** The unit of the places of the shapes (degrees): about 10 pixels */
const UNIT = 10 * PIXEL_LON;

/** The points of the layer besides the shapes: more than an extension moves without a set */
const PADDING = 70;

/**
 * The lines of the layer out of the view (east of it, by 6,000 pixels), after the shapes: each of the
 * coordinates of a whole chunk (`CHUNK_TARGET_VERTICES`), so that their chunks are not those of the
 * shapes
 */
const FAR = 2;
const FAR_EAST = 6_000 * PIXEL_LON;
const FAR_VERTICES = 40_000;

/** The radius of the Circle (metres): small enough that its ring is moved on the fast path */
const RADIUS = 6;

/** A position `dx`, `dy` units from the center of the camera */
function at(dx: number, dy: number): [number, number] {
  return [CAMERA.center[0] + dx * UNIT, CAMERA.center[1] + dy * UNIT];
}

/** The document of the layer `shapes` */
function shapesDocument(): DrawDocument {
  const features: Feature[] = [];
  const feature = (
    id: string,
    type: string,
    geometry: Feature['geometry'],
    style: Feature['style'],
    properties: Record<string, unknown> = {},
  ) =>
    features.push({
      id,
      type,
      geometry,
      layerId: 'shapes',
      groupId: undefined,
      visible: true,
      locked: false,
      properties: { 'maplibre-gl-draw:createdZoom': CAMERA.zoom, ...properties },
      style,
    });
  const area = { fillColor: '#3a86ff', fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 1 };
  feature(
    'diamond',
    'Polygon',
    { type: 'Polygon', coordinates: [[at(-8, 3), at(-6, 5), at(-4, 3), at(-6, 1), at(-8, 3)]] },
    area,
  );
  feature(
    'triangle',
    'Polygon',
    { type: 'Polygon', coordinates: [[at(-2, 1), at(2, 1), at(0, 5), at(-2, 1)]] },
    area,
  );
  feature(
    'hole',
    'Polygon',
    {
      type: 'Polygon',
      coordinates: [
        [at(4, 1), at(9, 1), at(9, 6), at(4, 6), at(4, 1)],
        [at(5, 2), at(5, 5), at(8, 5), at(8, 2), at(5, 2)],
      ],
    },
    area,
  );
  feature(
    'bare',
    'Polygon',
    { type: 'Polygon', coordinates: [[at(-9, -5), at(-4, -6), at(-5, -2), at(-9, -5)]] },
    { fillColor: '#8338ec', fillOpacity: 0.5, strokeWidth: 0 },
  );
  feature(
    'line',
    'LineString',
    { type: 'LineString', coordinates: [at(-2, -6), at(0, -2), at(3, -5), at(5, -3)] },
    { strokeColor: '#ff006e', strokeWidth: 2 },
  );
  feature(
    'point',
    'Point',
    { type: 'Point', coordinates: at(7, -4) },
    { pointColor: '#fb5607', pointRadius: 3 },
  );
  feature(
    'circle',
    'Circle',
    { type: 'Point', coordinates: at(2, -9) },
    { fillColor: '#06d6a0', fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 1 },
    { 'maplibre-gl-draw:radiusMeters': RADIUS },
  );
  for (let i = 0; i < PADDING; i++) {
    feature(
      `p${i}`,
      'Point',
      { type: 'Point', coordinates: at(-10 + (i % 10) * 2, 8 + Math.floor(i / 10) * 0.6) },
      { pointColor: '#118ab2', pointRadius: 2 },
    );
  }
  for (let i = 0; i < FAR; i++) {
    const coordinates = Array.from({ length: FAR_VERTICES }, (_, j): [number, number] => {
      const [x, y] = at((j / FAR_VERTICES) * 6 - 3, i * 2 + (j % 2) * 0.5);
      return [x + FAR_EAST, y];
    });
    feature(
      `far${i}`,
      'LineString',
      { type: 'LineString', coordinates },
      { strokeColor: '#118ab2', strokeWidth: 2 },
    );
  }
  return {
    version: '3.0.0',
    metadata: { title: 'extents' },
    layerOrder: ['shapes'],
    layers: [
      {
        id: 'shapes',
        name: 'shapes',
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

/** Positions moved by an operation as the write moves them, in float64 */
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
  return positions.map((_, i) => [
    output.coordinates[i * 2] as number,
    output.coordinates[i * 2 + 1] as number,
  ]);
}

/** A box `[west, south, east, north]` */
type Box = [number, number, number, number];

/** The box of positions */
function boxOf(positions: readonly number[][]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of positions as [number, number][]) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/** The box of a feature moved by an operation as the write moves it, in float64 */
function movedBox(feature: Feature, operation: TransformOperation): Box {
  const geometry = feature.geometry;
  if (feature.type === 'Circle') {
    const [center] = movedBy([(geometry as GeoJSON.Point).coordinates], operation);
    const factor = operation.kind === 'scale' ? operation.sizeFactor : 1;
    const ring = generateCirclePolygon(center as [number, number], RADIUS * factor);
    return boxOf(ring);
  }
  const positions =
    geometry.type === 'Point'
      ? [geometry.coordinates]
      : geometry.type === 'LineString'
        ? geometry.coordinates
        : (geometry as GeoJSON.Polygon).coordinates.flat();
  return boxOf(movedBy(positions, operation));
}

/** What `readMotionExtents` gives */
interface MotionExtents {
  anchor: [number, number] | null;
  rows: Record<string, Box | null>;
  /** The rows written as the far mark */
  far: string[];
  passRuns: { edge: number; gather: number; compact: number };
  passDraws: { edge: number; gather: number; compact: number };
}

/** The operations of the scenes: a scaling about the center of the camera, and a move */
const OPERATIONS: ReadonlyArray<readonly [string, TransformOperation]> = [
  [
    'scale',
    { kind: 'scale', center: at(0, 0), eastFactor: 1.5, northFactor: 1.5, sizeFactor: 1.5 },
  ],
  ['translate', { kind: 'translate', from: at(0, 0), to: at(3, -2) }],
];

let browser: Browser;
let bundle: Bundle;
let page: Page;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
  page = await openMapPage(browser, bundle, CAMERA);
  // The instance of the page is made again with the engine kept
  await page.evaluate(() => {
    const w = window as unknown as {
      draw: { destroy(): void };
      map: unknown;
      e2e: {
        internals: {
          createDrawWithEngine: (map: unknown) => {
            draw: unknown;
            readMotionExtents: unknown;
            rowExtents: unknown;
          };
        };
      };
      readMotionExtents: unknown;
      rowExtents: unknown;
    };
    w.draw.destroy();
    const made = w.e2e.internals.createDrawWithEngine(w.map);
    w.draw = made.draw as typeof w.draw;
    w.readMotionExtents = made.readMotionExtents;
    w.rowExtents = made.rowExtents;
  });
}, testTimeout(90_000));

afterAll(async () => {
  await page?.close();
  await browser?.close();
});

/** Draws frames until the drawing has no work left, then reads the extents of the layer */
async function extentsNow(): Promise<MotionExtents> {
  const read = await page.evaluate(
    async ({ frames }) => {
      const w = window as unknown as {
        draw: import('../index.js').Draw;
        map: import('maplibre-gl').Map;
        readMotionExtents: (layerId: string) => unknown;
      };
      const frame = (): Promise<void> =>
        new Promise((resolve) => requestAnimationFrame(() => resolve()));
      for (let i = 0; ; i++) {
        if (i >= 2 && !w.draw.hasPendingWork() && w.map.loaded()) break;
        if (i >= frames) throw new Error('the drawing did not finish');
        w.map.triggerRepaint();
        await frame();
      }
      return w.readMotionExtents('shapes');
    },
    { frames: SETTLE_FRAMES },
  );
  if (!read) throw new Error('the instance has no extents');
  return read as MotionExtents;
}

/** Loads the document, selects the layer and moves it by the sketch of an extension */
async function moved(operation: TransformOperation): Promise<MotionExtents> {
  await page.evaluate(
    async ({ document, operation, center, zoom }) => {
      const w = window as unknown as {
        draw: import('../index.js').Draw;
        map: import('maplibre-gl').Map;
      };
      const { draw, map } = w;
      map.jumpTo({ center, zoom });
      for (const sketch of draw.sketches.list()) {
        if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
      }
      draw.setMode('select');
      draw.selection.clear();
      if (!(await draw.document.load(document as DrawDocument))) {
        throw new Error('the document of the scene was not loaded');
      }
      draw.selection.set('layer', ['shapes']);
      draw.sketches.add({
        id: 'move',
        edit: { kind: 'transform', target: { layerIds: ['shapes'] }, operation },
      } as SketchInput);
    },
    { document: shapesDocument(), operation, center: CAMERA.center, zoom: CAMERA.zoom },
  );
  return extentsNow();
}

/** The shapes whose extents are compared */
const SHAPES = ['diamond', 'triangle', 'hole', 'bare', 'line', 'point', 'circle'];

/**
 * The rows of the shapes and the points whose extents are more than a pixel at zoom 18 from the
 * boxes moved in float64 (or that have none), and the farthest side in pixels
 */
function rowsOff(
  extents: MotionExtents,
  operation: TransformOperation,
): { off: string[]; worst: number } {
  const features = new Map(shapesDocument().features.map((f) => [f.id, f]));
  const ids = [...SHAPES, ...Array.from({ length: PADDING }, (_, i) => `p${i}`)];
  const off: string[] = [];
  let worst = 0;
  for (const id of ids) {
    const read = extents.rows[id];
    const expected = movedBox(features.get(id) as Feature, operation);
    if (!read) {
      off.push(`${id}: no extents`);
      continue;
    }
    const apart = [
      Math.abs(read[0] - expected[0]) / PIXEL_LON,
      Math.abs(read[1] - expected[1]) / PIXEL_LAT,
      Math.abs(read[2] - expected[2]) / PIXEL_LON,
      Math.abs(read[3] - expected[3]) / PIXEL_LAT,
    ];
    worst = Math.max(worst, ...apart);
    if (apart.some((pixels) => !(pixels <= 1))) {
      off.push(`${id}: ${apart.map((p) => p.toFixed(3)).join(', ')} pixels`);
    }
  }
  return { off, worst };
}

describe('the extents of the rows moved by a set of motion on the flat map', () => {
  for (const [name, operation] of OPERATIONS) {
    it(`are within a pixel at zoom 18 of the boxes moved in float64: ${name}`, {
      timeout: testTimeout(120_000),
    }, async () => {
      const extents = await moved(operation);
      expect(extents.passRuns.edge).toBeGreaterThan(0);
      expect(extents.anchor).not.toBeNull();
      const { off, worst } = rowsOff(extents, operation);
      expect(off).toEqual([]);
      // The record of 10.1: the farthest side, and the runs and the draws of the pass
      if (process.env.RECORD_EXTENTS) {
        const { passRuns, passDraws } = extents;
        process.stdout.write(
          `${name}: ${worst.toFixed(4)} pixels at most, runs ${JSON.stringify(passRuns)}, draws ${JSON.stringify(passDraws)}\n`,
        );
      }
    });
  }

  it('are written over the whole depth range when it was narrowed, which is given back', {
    timeout: testTimeout(120_000),
  }, async () => {
    // Each run of the pass finds the depth range narrowed, as maplibre narrows it for a layer
    // before the render of a custom layer, and the range it gives back is read
    await page.evaluate(() => {
      const w = window as unknown as {
        map: import('maplibre-gl').Map;
        rowExtents: () => { run: (...args: unknown[]) => boolean } | null;
        rangesAfterRuns: number[][];
      };
      const extents = w.rowExtents();
      if (!extents) throw new Error('the instance has no extents');
      const gl = w.map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
      const run = extents.run.bind(extents);
      w.rangesAfterRuns = [];
      extents.run = (...args: unknown[]) => {
        const before = Array.from(gl.getParameter(gl.DEPTH_RANGE) as Float32Array);
        gl.depthRange(0, 0.5);
        try {
          const ran = run(...args);
          if (ran) w.rangesAfterRuns.push(Array.from(gl.getParameter(gl.DEPTH_RANGE)));
          return ran;
        } finally {
          gl.depthRange(before[0] as number, before[1] as number);
        }
      };
    });
    try {
      const operation = OPERATIONS[0]?.[1] as TransformOperation;
      const extents = await moved(operation);
      const ranges = await page.evaluate(
        () => (window as unknown as { rangesAfterRuns: number[][] }).rangesAfterRuns,
      );
      expect(ranges.length).toBeGreaterThan(0);
      for (const range of ranges) expect(range).toEqual([0, 0.5]);
      expect(rowsOff(extents, operation).off).toEqual([]);
    } finally {
      await page.evaluate(() => {
        const w = window as unknown as { rowExtents: () => object | null };
        const extents = w.rowExtents();
        if (extents) Reflect.deleteProperty(extents, 'run');
      });
    }
  });

  it('are not written for the rows without a chunk, nor for those whose chunk was dropped', {
    timeout: testTimeout(120_000),
  }, async () => {
    const operation = OPERATIONS[1]?.[1] as TransformOperation;
    const extents = await moved(operation);
    // The lines out of the view have no chunk
    for (let i = 0; i < FAR; i++) expect(extents.rows[`far${i}`] ?? null, `far${i}`).toBeNull();
    expect(extents.rows.diamond).not.toBeNull();
    // The camera moves to them, and the chunks are made again (the pixel ratio changed): those of
    // the shapes, out of the view now, are dropped
    await page.evaluate(
      ({ center }) => {
        const w = window as unknown as {
          draw: import('../index.js').Draw;
          map: import('maplibre-gl').Map;
        };
        w.map.jumpTo({ center });
        w.draw.options.update({ rendering: { pixelRatio: 2 } });
      },
      { center: [CAMERA.center[0] + FAR_EAST, CAMERA.center[1]] as [number, number] },
    );
    const after = await extentsNow();
    await page.evaluate(() => {
      const w = window as unknown as { draw: import('../index.js').Draw };
      w.draw.options.update({ rendering: { pixelRatio: 1 } });
    });
    for (const id of SHAPES) expect(after.rows[id] ?? null, id).toBeNull();
    for (let i = 0; i < FAR; i++) expect(after.rows[`far${i}`], `far${i}`).not.toBeNull();
  });
});

/** The zoom of the scene of the frames */
const FRAME_ZOOM = 9;

/** A pixel at the zoom of the scene of the frames, along the longitude (degrees) */
const FRAME_PIXEL = 360 / (512 * 2 ** FRAME_ZOOM);

/** The diamonds of the scene of the frames: a side of the grid, their spacing and half a size */
const DIAMOND_SIDE = 10;
const DIAMOND_SPACING = 0.35;
const DIAMOND_HALF = 0.15;
/** The south-west corner of the grid of the diamonds */
const DIAMOND_FROM: [number, number] = [142, 37];

/** The scaling of the scene: 1.5 times about a point to the south-west of the grid */
const FRAME_SCALING: Scaling = {
  center: [139, 35],
  eastFactor: 1.5,
  northFactor: 1.5,
  sizeFactor: 1.5,
};

/** The points selected with the diamonds, far out of the view (half south-west, half north-east) */
const FAR_POINTS = 1_000;

/** The color of the frames (green), apart from the diamonds (blue) */
const FRAME_COLOR = '#00c800';

const PICTURES_OUT = process.env.DRAW_PICTURES_OUT;

/** The IDs of the diamonds and of the far points */
const DIAMOND_IDS = Array.from({ length: DIAMOND_SIDE * DIAMOND_SIDE }, (_, i) => `d${i}`);
const FAR_POINT_IDS = Array.from({ length: FAR_POINTS }, (_, i) => `q${i}`);

/** The center of a diamond of the grid, by its column and its row (whole or between two) */
function diamondCenter(column: number, row: number): [number, number] {
  return [
    DIAMOND_FROM[0] + DIAMOND_HALF + column * DIAMOND_SPACING,
    DIAMOND_FROM[1] + DIAMOND_HALF + row * DIAMOND_SPACING,
  ];
}

/** The positions of a diamond: west, north, east and south of its center */
function diamondRing([x, y]: [number, number]): [number, number][] {
  return [
    [x - DIAMOND_HALF, y],
    [x, y + DIAMOND_HALF],
    [x + DIAMOND_HALF, y],
    [x, y - DIAMOND_HALF],
  ];
}

/**
 * The dashed line of the scene of the frames without extents: level, across the gap between the
 * diamonds of rows 4 and 5 of the grid, from the middle of column 3 to that of column 6, with a
 * position at its middle (the box of its corners and its middle moved is that of its positions
 * moved)
 */
const DASHED_ID = 'dashed';
function dashedLine(): [number, number][] {
  const y = diamondCenter(0, 4)[1] + DIAMOND_HALF + (DIAMOND_SPACING - 2 * DIAMOND_HALF) / 2;
  const [west, east] = [diamondCenter(3, 0)[0], diamondCenter(6, 0)[0]];
  return [
    [west, y],
    [(west + east) / 2, y],
    [east, y],
  ];
}

/**
 * The document of the scene of the frames: the layer of the diamonds and the layer of the points,
 * and the dashed line in the layer of the diamonds when asked for
 */
function diamondsDocument(dashed = false): DrawDocument {
  const features: Feature[] = [];
  const add = (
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
      properties: { 'maplibre-gl-draw:createdZoom': FRAME_ZOOM },
      style,
    });
  DIAMOND_IDS.forEach((id, i) => {
    const ring = diamondRing(diamondCenter(i % DIAMOND_SIDE, Math.floor(i / DIAMOND_SIDE)));
    add(
      id,
      'grid',
      { type: 'Polygon', coordinates: [[...ring, ring[0]]] },
      { fillColor: '#2050ff', fillOpacity: 0.5, strokeColor: '#2050ff', strokeWidth: 1 },
    );
  });
  if (dashed) {
    add(
      DASHED_ID,
      'grid',
      { type: 'LineString', coordinates: dashedLine() },
      { strokeColor: '#2050ff', strokeWidth: 2, lineStyle: 'dashed' },
    );
  }
  FAR_POINT_IDS.forEach((id, i) => {
    const corner: [number, number] = i % 2 === 0 ? [110, 5] : [170, 65];
    const at: [number, number] = [
      corner[0] + (i % 40) * 0.05,
      corner[1] + Math.floor(i / 40) * 0.05,
    ];
    add(id, 'points', { type: 'Point', coordinates: at }, { pointRadius: 2 });
  });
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
    metadata: { title: 'frames of the extents' },
    layerOrder: ['grid', 'points'],
    layers: [layer('grid'), layer('points')],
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

/** Which pixels show the color of the frames (green over the blue of the diamonds) */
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
 * other (as `frame-pictures.e2e.test.ts` compares them)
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

/** A scene of frames: its document, its camera, the features selected and the scaling of layers */
interface FrameScene {
  readonly document: DrawDocument;
  readonly center: [number, number];
  readonly zoom: number;
  readonly ids: readonly string[];
  /** The layers scaled */
  readonly layerIds: readonly string[];
  /** The features scaled, in place of whole layers */
  readonly scaled?: readonly string[];
  readonly scaling: Scaling;
}

/**
 * The picture of the frames of the scene: the document loaded at the camera given, its diamonds
 * scaled by the sketch of an extension, or by the write (`features.scale`) first; and whether the
 * selection is one of many
 */
function takeFrames(
  center: [number, number],
  how: 'sketch' | 'written',
  dashed = false,
): Promise<{ picture: Picture; many: boolean }> {
  return framesOf(
    {
      document: diamondsDocument(dashed),
      center,
      zoom: FRAME_ZOOM,
      ids: [...DIAMOND_IDS, ...(dashed ? [DASHED_ID] : []), ...FAR_POINT_IDS],
      layerIds: ['grid'],
      scaling: FRAME_SCALING,
    },
    how,
  );
}

/**
 * The picture of the frames of a scene, its layers scaled by the sketch of an extension, or by the
 * write (`features.scale`) first; and whether the selection is one of many
 */
async function framesOf(
  scene: FrameScene,
  how: 'sketch' | 'written',
): Promise<{ picture: Picture; many: boolean }> {
  const many = await page.evaluate(
    async ({ document, center, zoom, ids, layerIds, scaled, color, scaling, how }) => {
      const { draw, map } = window as unknown as E2EWindow;
      const target = scaled ? [...scaled] : { layerIds: [...layerIds] };
      map.jumpTo({ center, zoom });
      for (const sketch of draw.sketches.list()) {
        if (!sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
      }
      draw.setMode('select');
      draw.selection.clear();
      draw.options.update({
        selectionStyle: {
          ...draw.options.get().selectionStyle,
          boundingBox: { stroke: { width: 2, color, opacity: 1, lineStyle: 'solid' }, margin: 2 },
        },
      });
      if (!(await draw.document.load(document as DrawDocument))) {
        throw new Error('the document of the scene was not loaded');
      }
      if (how === 'written' && !(await draw.features.scale(target, scaling))) {
        throw new Error('the scaling of the scene was not written');
      }
      draw.selection.set('feature', ids);
      if (how === 'sketch') {
        draw.sketches.add({
          id: 'scale',
          edit: {
            kind: 'transform',
            target,
            operation: { kind: 'scale', ...scaling },
          },
        } as SketchInput);
      }
      return ids.length > 1_024;
    },
    { ...scene, color: FRAME_COLOR, how },
  );
  return { picture: await capture(page), many };
}

describe('the frames of the rows drawn around their extents', () => {
  it('lie within a pixel of the frames written, where the corners moved swing out', {
    timeout: testTimeout(180_000),
  }, async () => {
    const operation: TransformOperation = { kind: 'scale', ...FRAME_SCALING };
    // The camera: between four diamonds of the middle of the grid, scaled
    const [center] = movedBy([diamondCenter(4.5, 4.5)], operation) as [number, number][];
    // The scene is one where the boxes of the corners moved swing out: by more than 2 pixels on a
    // side for the diamonds around the camera
    for (const [column, row] of [
      [4, 4],
      [5, 4],
      [4, 5],
      [5, 5],
    ]) {
      const ring = diamondRing(diamondCenter(column, row));
      const written = boxOf(movedBy(ring, operation));
      const xs = ring.map(([x]) => x);
      const ys = ring.map(([, y]) => y);
      const [west, east, south, north] = [
        Math.min(...xs),
        Math.max(...xs),
        Math.min(...ys),
        Math.max(...ys),
      ];
      const corners = boxOf(
        movedBy(
          [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
          ],
          operation,
        ),
      );
      const pixelLat = FRAME_PIXEL * Math.cos((((written[1] + written[3]) / 2) * Math.PI) / 180);
      const out = Math.max(
        (written[0] - corners[0]) / FRAME_PIXEL,
        (written[1] - corners[1]) / pixelLat,
        (corners[2] - written[2]) / FRAME_PIXEL,
        (corners[3] - written[3]) / pixelLat,
      );
      expect(out, `${column}/${row}`).toBeGreaterThan(2);
    }

    // The frames written first: a sketch added with the first document an instance loads and its
    // selection, in the same task, gets no frames of its rows drawn (as before the extents)
    const written = await takeFrames(center, 'written');
    const sketched = await takeFrames(center, 'sketch');
    const extents = (await page.evaluate(() => {
      const w = window as unknown as { readMotionExtents: (layerId: string) => unknown };
      return w.readMotionExtents('grid');
    })) as MotionExtents | null;
    if (PICTURES_OUT) {
      await writePicture(PICTURES_OUT, 'extents/sketched', sketched.picture);
      await writePicture(PICTURES_OUT, 'extents/written', written.picture);
    }
    expect(sketched.many).toBe(true);
    // The frames were drawn around the extents the edge pass wrote
    expect(extents?.passRuns.edge ?? 0).toBeGreaterThan(0);
    for (const [column, row] of [
      [4, 4],
      [5, 5],
    ]) {
      const id = DIAMOND_IDS[row * DIAMOND_SIDE + column] as string;
      expect(extents?.rows[id] ?? null, id).not.toBeNull();
    }
    const compared = framePixelsApart(sketched.picture, written.picture);
    expect(compared.drawn).toBeGreaterThan(2_000);
    expect(compared.apart).toBe(0);
    if (process.env.RECORD_EXTENTS) {
      process.stdout.write(
        `frames: ${compared.drawn} pixels drawn, ${compared.apart} apart, runs ${JSON.stringify(extents?.passRuns)}, draws ${JSON.stringify(extents?.passDraws)}\n`,
      );
    }
  });

  it('of a dashed row of the set the CPU moves are drawn around the positions of its chunk', {
    timeout: testTimeout(180_000),
  }, async () => {
    const operation: TransformOperation = { kind: 'scale', ...FRAME_SCALING };
    const [center] = movedBy([diamondCenter(4.5, 4.5)], operation) as [number, number][];
    // The dashed line scaled slides its dashes by far more than half a dash: the drawing packs it
    // as it is drawn, and the edge pass writes it where its chunk holds it
    const written = await takeFrames(center, 'written', true);
    const sketched = await takeFrames(center, 'sketch', true);
    const extents = (await page.evaluate(() => {
      const w = window as unknown as { readMotionExtents: (layerId: string) => unknown };
      return w.readMotionExtents('grid');
    })) as MotionExtents | null;
    if (PICTURES_OUT) {
      await writePicture(PICTURES_OUT, 'extents/dashed-sketched', sketched.picture);
      await writePicture(PICTURES_OUT, 'extents/dashed-written', written.picture);
    }
    expect(sketched.many).toBe(true);
    expect(extents?.passRuns.edge ?? 0).toBeGreaterThan(0);
    expect(extents?.rows[DIAMOND_IDS[44] as string] ?? null).not.toBeNull();
    const box = extents?.rows[DASHED_ID];
    const expected = boxOf(movedBy(dashedLine(), operation));
    expect(box).toBeTruthy();
    const pixelLat = FRAME_PIXEL * Math.cos((center[1] * Math.PI) / 180);
    expected.forEach((side, k) => {
      const pixels = Math.abs((box as Box)[k] - side) / (k % 2 === 0 ? FRAME_PIXEL : pixelLat);
      expect(pixels, `side ${k}`).toBeLessThanOrEqual(1);
    });
    const compared = framePixelsApart(sketched.picture, written.picture);
    expect(compared.drawn).toBeGreaterThan(2_000);
    expect(compared.apart).toBe(0);
  });
});

/** The zoom and the latitude of the scenes across the antimeridian */
const EDGE_ZOOM = 18;
const EDGE_LAT = 10;

/** A pixel of the scenes across the antimeridian, along the longitude and the latitude (degrees) */
const EDGE_PIXEL_LON = 360 / (512 * 2 ** EDGE_ZOOM);
const EDGE_PIXEL_LAT = EDGE_PIXEL_LON * Math.cos((EDGE_LAT * Math.PI) / 180);

/** A side of a grid of diamonds of the scenes across the antimeridian, their spacing, half a size */
const EDGE_SIDE = 3;
const EDGE_SPACING = 30 * EDGE_PIXEL_LON;
const EDGE_HALF = 6 * EDGE_PIXEL_LON;

/**
 * The points of the layer of the diamonds, out of the view: the sketch moves more features than an
 * extension moves without a set (`EXTENSION_ROWS`), and more than 1,024 are selected
 */
const EDGE_PADS = 1_020;

/** The diamonds of a grid of the scenes across the antimeridian about a center, by their IDs */
function edgeDiamonds(prefix: string, center: [number, number]): Map<string, [number, number][]> {
  const rings = new Map<string, [number, number][]>();
  for (let i = 0; i < EDGE_SIDE * EDGE_SIDE; i++) {
    const x = center[0] + ((i % EDGE_SIDE) - (EDGE_SIDE - 1) / 2) * EDGE_SPACING;
    const y = center[1] + (Math.floor(i / EDGE_SIDE) - (EDGE_SIDE - 1) / 2) * EDGE_SPACING;
    rings.set(`${prefix}${i}`, [
      [x - EDGE_HALF, y],
      [x, y + EDGE_HALF],
      [x + EDGE_HALF, y],
      [x, y - EDGE_HALF],
    ]);
  }
  return rings;
}

/**
 * A line around the view of a scene across the antimeridian, out of it (to the west, the north and
 * the east of a center, `west` and `east` degrees away), whose box holds the view: the box of the
 * features selected in the view, drawn on each of two copies of the world from the boxes the
 * document holds them in (`selectedInView` of `frame-render.ts`, not moved by a sketch), has its
 * sides out of the view, as it has once the scaling is written
 */
function edgeSurround(center: [number, number], west: number, east: number): [number, number][] {
  const [x, y] = center;
  return [
    [x - west, y - 0.005],
    [x - west, y + 0.005],
    [x + east, y + 0.005],
    [x + east, y - 0.005],
  ];
}

/** A layer of a scene across the antimeridian: its diamonds, its points and its line around */
interface EdgeLayer {
  readonly id: string;
  readonly diamonds: ReadonlyMap<string, [number, number][]>;
  readonly pads: readonly [number, number][];
  readonly surround: [number, number][];
  /** A line around the view on the other copy of the world in view (`<layer>-v`) */
  readonly otherSurround?: [number, number][];
}

/**
 * A scene across the antimeridian: layers of diamonds, of points out of the view (`<layer>-q0`,
 * `<layer>-q1`...) and of a line around it (`<layer>-u`), every feature selected and scaled, the
 * camera at zoom 18
 */
function edgeScene(
  center: [number, number],
  layers: readonly EdgeLayer[],
  scaling: Scaling,
): FrameScene {
  const features: Feature[] = [];
  const add = (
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
      properties: { 'maplibre-gl-draw:createdZoom': EDGE_ZOOM },
      style,
    });
  for (const { id: layerId, diamonds, pads, surround, otherSurround } of layers) {
    for (const [id, ring] of diamonds) {
      add(
        id,
        layerId,
        { type: 'Polygon', coordinates: [[...ring, ring[0] as [number, number]]] },
        { fillColor: '#2050ff', fillOpacity: 0.5, strokeColor: '#2050ff', strokeWidth: 1 },
      );
    }
    pads.forEach((at, i) => {
      add(`${layerId}-q${i}`, layerId, { type: 'Point', coordinates: at }, { pointRadius: 2 });
    });
    for (const [suffix, line] of [
      ['u', surround],
      ['v', otherSurround],
    ] as const) {
      if (!line) continue;
      add(
        `${layerId}-${suffix}`,
        layerId,
        { type: 'LineString', coordinates: line },
        { strokeColor: '#2050ff', strokeWidth: 1 },
      );
    }
  }
  const layerIds = layers.map((layer) => layer.id);
  return {
    document: {
      version: '3.0.0',
      metadata: { title: 'extents across the antimeridian' },
      layerOrder: layerIds,
      layers: layerIds.map((id) => ({
        id,
        name: id,
        visible: true,
        locked: false,
        opacity: 1,
        styleRule: undefined,
        metadata: undefined,
        items: features.filter((f) => f.layerId === id).map((f) => f.id),
      })),
      features,
    },
    center,
    zoom: EDGE_ZOOM,
    ids: features.map((f) => f.id),
    layerIds,
    scaling,
  };
}

/**
 * Points out of the view to the north of a scene (and to its south, when asked), from one longitude
 * to another
 */
function edgePads(
  count: number,
  [from, to]: [number, number],
  southToo: boolean,
): [number, number][] {
  return Array.from({ length: count }, (_, i): [number, number] => {
    const north = !southToo || i % 2 === 0;
    const k = southToo ? Math.floor(i / 2) : i;
    const lon = from + ((k % 40) / 39) * (to - from);
    const lat = EDGE_LAT + (north ? 1 : -1) * (0.01 + Math.floor(k / 40) * 1e-4);
    return [lon, lat];
  });
}

/**
 * The diamonds of a scene across the antimeridian whose extents are more than a pixel from their
 * boxes moved in float64 (or that have none), but those given
 */
function edgeRowsOff(
  extents: MotionExtents,
  diamonds: ReadonlyMap<string, [number, number][]>,
  operation: TransformOperation,
  skipped: ReadonlySet<string> = new Set(),
): string[] {
  const off: string[] = [];
  for (const [id, ring] of diamonds) {
    if (skipped.has(id)) continue;
    const read = extents.rows[id];
    if (!read) {
      off.push(`${id}: no extents`);
      continue;
    }
    const expected = boxOf(movedBy(ring, operation));
    const apart = [
      Math.abs(read[0] - expected[0]) / EDGE_PIXEL_LON,
      Math.abs(read[1] - expected[1]) / EDGE_PIXEL_LAT,
      Math.abs(read[2] - expected[2]) / EDGE_PIXEL_LON,
      Math.abs(read[3] - expected[3]) / EDGE_PIXEL_LAT,
    ];
    if (apart.some((pixels) => !(pixels <= 1))) {
      off.push(`${id}: ${apart.map((p) => p.toFixed(3)).join(', ')} pixels`);
    }
  }
  return off;
}

/**
 * The extents of the rows of some layers as the page holds them now, together (null when the
 * instance has none)
 */
async function extentsOf(layerIds: readonly string[]): Promise<MotionExtents | null> {
  const read = (await page.evaluate(
    (layerIds) => {
      const w = window as unknown as { readMotionExtents: (layerId: string) => unknown };
      return layerIds.map((layerId) => w.readMotionExtents(layerId));
    },
    [...layerIds],
  )) as (MotionExtents | null)[];
  const [first] = read;
  if (!first) return null;
  return {
    ...first,
    rows: Object.assign({}, ...read.map((each) => each?.rows ?? {})),
    far: read.flatMap((each) => each?.far ?? []),
  };
}

/**
 * The scene of diamonds on both sides of the antimeridian (`w0`... just west of it, `e0`... just
 * east of it), with points out of the view to the north and a line around the view on each side,
 * scaled about the center of the camera, just east of it, at zoom 18 (two copies of the world in
 * view). One layer a side, so that each row group is drawn on one copy of the world (one layer for
 * both sides is the scene of the test of one layer). The box of the rows moved is wider than 180 degrees, so A is on the copy of the camera as
 * maplibre gives it
 */
function bothSides() {
  const center: [number, number] = [-179.99995, EDGE_LAT];
  const scaling: Scaling = { center, eastFactor: 1.5, northFactor: 1.5, sizeFactor: 1.5 };
  const diamonds = new Map([
    ...edgeDiamonds('w', [179.99975, EDGE_LAT]),
    ...edgeDiamonds('e', [-179.99965, EDGE_LAT]),
  ]);
  const side = (prefix: string) => new Map([...diamonds].filter(([id]) => id.startsWith(prefix)));
  const scene = edgeScene(
    center,
    [
      {
        id: 'west',
        diamonds: side('w'),
        pads: edgePads(EDGE_PADS / 2, [179.999, 179.9999], false),
        surround: edgeSurround([center[0] + 360, EDGE_LAT], 0.002, 0.002),
      },
      {
        id: 'east',
        diamonds: side('e'),
        pads: edgePads(EDGE_PADS / 2, [-179.99999, -179.999], false),
        surround: edgeSurround(center, 0.004, 0.002),
      },
    ],
    scaling,
  );
  const operation: TransformOperation = { kind: 'scale', ...scaling };
  return { diamonds, side, scene, operation };
}

/**
 * The scene of diamonds on both sides of the antimeridian in one layer (`w0`... just west of it,
 * `e0`... just east of it), with points out of the view to the north and a line around the view,
 * scaled about the center of the camera, just east of the antimeridian (or just west of it, for
 * `west`) at zoom 18. Their chunk meets both copies of the world in view, and is drawn on each from
 * the same instances
 */
function oneLayer(west = false) {
  const center: [number, number] = [west ? 179.99995 : -179.99995, EDGE_LAT];
  const scaling: Scaling = { center, eastFactor: 1.5, northFactor: 1.5, sizeFactor: 1.5 };
  const diamonds = new Map([
    ...edgeDiamonds('w', [179.99975, EDGE_LAT]),
    ...edgeDiamonds('e', [-179.99965, EDGE_LAT]),
  ]);
  const scene = edgeScene(
    center,
    [
      {
        id: 'both',
        diamonds,
        pads: edgePads(EDGE_PADS, [179.999, 179.9999], false),
        surround: west ? edgeSurround(center, 0.002, 0.004) : edgeSurround(center, 0.004, 0.002),
        // The box of the features selected in the view of each copy holds the view (the whole box
        // of a selection on two copies in view under a sketch is of a later change), as in the
        // scene of a layer a side. Seen from the east, the line on the copy west of the
        // antimeridian reaches farther east, so that the middle of the box of the rows moved is a
        // little past the antipode of the camera: A is on the copy of the camera by the width of
        // the box, not by its middle
        otherSurround: west
          ? edgeSurround([center[0] - 360, EDGE_LAT], 0.002, 0.002)
          : edgeSurround([center[0] + 360, EDGE_LAT], 0.002, 0.006),
      },
    ],
    scaling,
  );
  const operation: TransformOperation = { kind: 'scale', ...scaling };
  return { diamonds, scene, operation };
}

/**
 * The longitudes of the origins of the chunks the edge pass read when it ran last (read through
 * what `RowExtents` keeps of its run, for the record of the test)
 */
async function originsRead(): Promise<number[]> {
  return page.evaluate(() => {
    const w = window as unknown as {
      rowExtents: () => {
        last: { chunks: { chunk: { data: { origin: [number, number] } } }[] } | null;
      } | null;
    };
    return (w.rowExtents()?.last?.chunks ?? []).map(({ chunk }) => chunk.data.origin[0]);
  });
}

/**
 * The longitudes of the origins the chunks the edge pass read when it ran last are built about now
 * (read from their states, which a build for a new origin keeps)
 */
async function originsNow(): Promise<number[]> {
  return page.evaluate(() => {
    const w = window as unknown as {
      rowExtents: () => {
        last: { chunks: { held: { origin: [number, number] | null } }[] } | null;
      } | null;
    };
    return (w.rowExtents()?.last?.chunks ?? []).map(({ held }) => held.origin?.[0] ?? Number.NaN);
  });
}

/**
 * The pixels of a picture of the page at positions (the camera of the page as it is now), as RGBA:
 * each position projected by the map, at the scale of the drawing buffer
 */
async function pixelsAt(
  picture: Picture,
  positions: readonly [number, number][],
): Promise<[number, number, number, number][]> {
  const points = await page.evaluate((positions) => {
    const { map } = window as unknown as E2EWindow;
    const canvas = map.getCanvas();
    const ratio = canvas.width / canvas.clientWidth;
    return positions.map((at) => {
      const { x, y } = map.project(at);
      return [x * ratio, y * ratio];
    });
  }, positions);
  return points.map(([x, y]) => {
    // The rows of the picture go from the bottom
    const at =
      ((picture.height - 1 - Math.round(y as number)) * picture.width + Math.round(x as number)) *
      4;
    const p = picture.pixels;
    return [p[at] ?? 0, p[at + 1] ?? 0, p[at + 2] ?? 0, p[at + 3] ?? 0];
  });
}

describe('the extents of the rows moved across the antimeridian', () => {
  it('of rows just west of it seen from just east of it are written about the copy of the rows', {
    timeout: testTimeout(180_000),
  }, async () => {
    // The camera just east of the antimeridian (maplibre gives its longitude wrapped), the
    // diamonds just west of it, points west of it out of the view to the north and to the south,
    // and a line around the view, scaled about a point east of the diamonds and west of it
    const scaling: Scaling = {
      center: [179.99995, EDGE_LAT],
      eastFactor: 1.5,
      northFactor: 1.5,
      sizeFactor: 1.5,
    };
    const diamonds = edgeDiamonds('w', [179.99975, EDGE_LAT]);
    const scene = edgeScene(
      [-179.9999, EDGE_LAT],
      [
        {
          id: 'west',
          diamonds,
          pads: edgePads(EDGE_PADS, [179.999, 179.9999], true),
          surround: edgeSurround([180.0001, EDGE_LAT], 0.002, 0.002),
        },
      ],
      scaling,
    );
    const operation: TransformOperation = { kind: 'scale', ...scaling };
    const written = await framesOf(scene, 'written');
    const sketched = await framesOf(scene, 'sketch');
    const extents = await extentsOf(scene.layerIds);
    if (PICTURES_OUT) {
      await writePicture(PICTURES_OUT, 'extents/west-sketched', sketched.picture);
      await writePicture(PICTURES_OUT, 'extents/west-written', written.picture);
    }
    expect(sketched.many).toBe(true);
    if (!extents) throw new Error('the instance has no extents');
    expect(extents.passRuns.edge).toBeGreaterThan(0);
    // Every diamond has its extents within a pixel, and no row is written as the far mark
    expect(edgeRowsOff(extents, diamonds, operation)).toEqual([]);
    expect(extents.far).toEqual([]);
    // Their frames are drawn around them
    const compared = framePixelsApart(sketched.picture, written.picture);
    expect(compared.drawn).toBeGreaterThan(1_000);
    expect(compared.apart).toBe(0);
    // A is the center of the camera on the copy of the rows, a whole turn from where maplibre gives
    // it
    expect(extents.anchor?.[0]).toBeCloseTo(180.0001, 9);
    if (process.env.RECORD_EXTENTS) {
      process.stdout.write(
        `west: A at ${extents.anchor?.[0]}, ${compared.drawn} pixels drawn, ${compared.apart} apart, runs ${JSON.stringify(extents.passRuns)}\n`,
      );
    }
  });

  it('of rows on both sides of it are those of the side of A, and none on the other', {
    timeout: testTimeout(180_000),
  }, async () => {
    const { diamonds, scene, operation } = bothSides();
    const written = await framesOf(scene, 'written');
    const sketched = await framesOf(scene, 'sketch');
    const extents = await extentsOf(scene.layerIds);
    if (PICTURES_OUT) {
      await writePicture(PICTURES_OUT, 'extents/both-sketched', sketched.picture);
      await writePicture(PICTURES_OUT, 'extents/both-written', written.picture);
    }
    expect(sketched.many).toBe(true);
    if (!extents?.anchor) throw new Error('the instance has no extents');
    expect(extents.passRuns.edge).toBeGreaterThan(0);
    // The diamonds more than 180 degrees from A along the longitude, moved: one side of them
    const anchor = extents.anchor[0];
    const far = new Set(
      [...diamonds].flatMap(([id, ring]) => {
        const box = boxOf(movedBy(ring, operation));
        return Math.abs((box[0] + box[2]) / 2 - anchor) > 180 ? [id] : [];
      }),
    );
    expect(far.size).toBe(EDGE_SIDE * EDGE_SIDE);
    // Those have no extents, and are written as the far mark. The others have their extents within
    // a pixel
    expect([...far].filter((id) => extents.rows[id])).toEqual([]);
    expect(extents.far.filter((id) => diamonds.has(id)).sort()).toEqual([...far].sort());
    expect(edgeRowsOff(extents, diamonds, operation, far)).toEqual([]);
    // The frames of both sides are drawn where they are written: of the far ones, from the box of
    // their instance moved, within a pixel at zoom 18 for diamonds this small
    const compared = framePixelsApart(sketched.picture, written.picture);
    expect(compared.drawn).toBeGreaterThan(2_000);
    expect(compared.apart).toBe(0);
    if (process.env.RECORD_EXTENTS) {
      process.stdout.write(
        `both: A at ${anchor}, ${far.size} far, ${compared.drawn} pixels drawn, ${compared.apart} apart, runs ${JSON.stringify(extents.passRuns)}\n`,
      );
    }
  });

  it('of rows just east of it seen from just east of it, with two copies in view, have their fills', {
    timeout: testTimeout(180_000),
  }, async () => {
    // The scene of both sides: the copy west of the antimeridian is drawn first, about the center
    // of the camera moved a turn east. The motion of the rows is written again for the center of
    // each copy, so that the rows just east of it are drawn on their copy, where they are written
    const { side, scene, operation } = bothSides();
    const east = [...side('e').values()].map((ring) => {
      const [west, south, eastSide, north] = boxOf(ring);
      const middle = [(west + eastSide) / 2, (south + north) / 2];
      return movedBy([middle], operation)[0] as [number, number];
    });
    const written = await framesOf(scene, 'written');
    const writtenFills = await pixelsAt(written.picture, east);
    const sketched = await framesOf(scene, 'sketch');
    const sketchedFills = await pixelsAt(sketched.picture, east);
    if (PICTURES_OUT) {
      await writePicture(PICTURES_OUT, 'extents/east-fills-sketched', sketched.picture);
      await writePicture(PICTURES_OUT, 'extents/east-fills-written', written.picture);
    }
    expect(sketched.many).toBe(true);
    // The middle of each diamond east of the antimeridian shows its fill, as once written
    const filled = ([r, g, b, a]: [number, number, number, number]) => a > 0 && b > r && b > g;
    expect(writtenFills.map(filled)).toEqual(east.map(() => true));
    const off = sketchedFills.flatMap((pixel, i) => {
      const like = pixel.every((v, c) => Math.abs(v - (writtenFills[i]?.[c] ?? 0)) <= 8);
      return filled(pixel) && like ? [] : [`e${i}: ${pixel.join(', ')}`];
    });
    expect(off).toEqual([]);
  });

  it('of rows on both sides of it in one layer are written once, and the drawing finishes', {
    timeout: testTimeout(180_000),
  }, async () => {
    // The chunk of the diamonds is drawn on both copies from the same instances. The rows east of
    // the antimeridian are not looked at: what they show under the sketch is not of the extents
    const { diamonds, scene } = oneLayer();
    // The frames are taken once the drawing has no work left: it does not finish while the pass
    // runs at every frame
    const sketched = await framesOf(scene, 'sketch');
    expect(sketched.many).toBe(true);
    // Held still: the map draws no more frames by itself, and frames drawn run no pass
    const after = await page.evaluate(async () => {
      const w = window as unknown as {
        draw: import('../index.js').Draw;
        map: import('maplibre-gl').Map;
        rowExtents: () => { passRuns: { edge: number } } | null;
      };
      const frame = (): Promise<void> =>
        new Promise((resolve) => requestAnimationFrame(() => resolve()));
      const runs = () => w.rowExtents()?.passRuns.edge ?? 0;
      // The extents are read back some frames after the picture, as soon as the GPU is done
      const gl = w.map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
      for (let i = 0; i < 5; i++) {
        // Reading a pixel waits for what was drawn before it; Chromium makes a flush of `finish`
        const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
        await frame();
      }
      let renders = 0;
      const count = () => {
        renders++;
      };
      w.map.on('render', count);
      const before = runs();
      for (let i = 0; i < 10; i++) await frame();
      const drawnByItself = renders;
      for (let i = 0; i < 10; i++) {
        w.map.triggerRepaint();
        await frame();
      }
      w.map.off('render', count);
      return {
        before,
        runs: runs() - before,
        drawnByItself,
        drawn: renders - drawnByItself,
        pending: w.draw.hasPendingWork(),
      };
    });
    if (process.env.RECORD_EXTENTS) {
      process.stdout.write(`one layer: ${JSON.stringify(after)}\n`);
    }
    expect(after.before).toBeGreaterThan(0);
    expect(after.drawn).toBeGreaterThan(0);
    expect(after.runs).toBe(0);
    expect(after.drawnByItself).toBe(0);
    expect(after.pending).toBe(false);
    // The diamonds of the side of A, just east of the antimeridian, have extents, the others none
    const extents = await extentsOf(scene.layerIds);
    const ofEast = [...diamonds.keys()].filter((id) => id.startsWith('e'));
    expect([...diamonds.keys()].filter((id) => extents?.rows[id])).toEqual(ofEast);
  });

  it('of rows on both sides of it in one layer, built again about a new origin near A, are those of its side', {
    timeout: testTimeout(180_000),
  }, async () => {
    // The camera just west of the antimeridian. At zoom 10 the chunk of the diamonds of both sides
    // keeps its first origin, the middle of its extent, about 0 degrees: the error it leaves is
    // below what builds it again there. Zoomed in to 18 about the same center, with one copy in
    // view, the chunk is built again about the view: the same rows, the same A (the center held), a
    // new origin near A. The new origin runs the pass once, and the diamonds of the side of A, west
    // of the antimeridian, have extents before and after
    const center: [number, number] = [179.996, EDGE_LAT];
    const scaling: Scaling = { center, eastFactor: 1.5, northFactor: 1.5, sizeFactor: 1.5 };
    const diamonds = new Map([
      ...edgeDiamonds('w', [179.99975, EDGE_LAT]),
      ...edgeDiamonds('e', [-179.99965, EDGE_LAT]),
    ]);
    const scene = edgeScene(
      center,
      [
        {
          id: 'both',
          diamonds,
          pads: edgePads(EDGE_PADS, [179.999, 179.9999], false),
          surround: edgeSurround(center, 0.002, 0.002),
        },
      ],
      scaling,
    );
    const sketched = await framesOf({ ...scene, zoom: 10 }, 'sketch');
    expect(sketched.many).toBe(true);
    const before = await extentsOf(scene.layerIds);
    const originsBefore = await originsRead();
    await page.evaluate(
      ({ center, zoom }) => (window as unknown as E2EWindow).map.jumpTo({ center, zoom }),
      { center, zoom: EDGE_ZOOM },
    );
    await capture(page);
    const extents = await extentsOf(scene.layerIds);
    const origins = await originsRead();
    if (!before || !extents?.anchor) throw new Error('the instance has no extents');
    const [origin = Number.NaN, ...more] = await originsNow();
    const withExtents = (read: MotionExtents) => [...diamonds.keys()].filter((id) => read.rows[id]);
    if (process.env.RECORD_EXTENTS) {
      process.stdout.write(
        `new origin near A: A at ${extents.anchor[0]}, origins ${JSON.stringify(originsBefore)} then ${JSON.stringify(origins)}, built about ${origin}, runs ${before.passRuns.edge} then ${extents.passRuns.edge}, draws ${extents.passDraws.edge}\n`,
      );
    }
    // The first origin about 0 degrees, A held on the copy of the camera
    expect(originsBefore.length).toBe(1);
    expect(Math.abs(originsBefore[0] ?? Number.NaN)).toBeLessThan(1);
    expect(before.anchor?.[0]).toBeCloseTo(center[0], 9);
    expect(extents.anchor[0]).toBeCloseTo(center[0], 9);
    // The chunk is built again about the view, and the pass runs once for it, about the new origin
    expect(more).toEqual([]);
    expect(Math.abs(origin - center[0])).toBeLessThan(0.01);
    expect(extents.passRuns.edge).toBe(before.passRuns.edge + 1);
    expect(origins.length).toBe(1);
    expect(Math.abs((origins[0] ?? Number.NaN) - center[0])).toBeLessThan(0.01);
    expect(extents.passDraws.edge).toBeGreaterThan(before.passDraws.edge);
    // The diamonds of the side of A have extents before and after, those of the other side are
    // written as the far mark
    const ofSide = (prefix: string) => [...diamonds.keys()].filter((id) => id.startsWith(prefix));
    for (const read of [before, extents]) {
      expect(withExtents(read)).toEqual(ofSide('w'));
      expect(read.far.filter((id) => diamonds.has(id)).sort()).toEqual(ofSide('e').sort());
    }
  });

  for (const west of [false, true]) {
    const camera = west ? 'west' : 'east';
    it(`of rows on both sides of it in one layer, seen from just ${camera} of it, are within a pixel on the side of A`, {
      timeout: testTimeout(180_000),
    }, async () => {
      // A is on the copy of the camera: the box of the rows moved spans both sides of the
      // antimeridian, more than 180 degrees. The diamonds of the side of A have their extents, those
      // of the other side are written as the far mark. The frames of both sides (of the far ones,
      // made from the boxes of their instances) lie within a pixel of the frames written
      const { diamonds, scene, operation } = oneLayer(west);
      const written = await framesOf(scene, 'written');
      const sketched = await framesOf(scene, 'sketch');
      const extents = await extentsOf(scene.layerIds);
      const origins = await originsRead();
      if (PICTURES_OUT) {
        await writePicture(PICTURES_OUT, `extents/one-${camera}-sketched`, sketched.picture);
        await writePicture(PICTURES_OUT, `extents/one-${camera}-written`, written.picture);
      }
      expect(sketched.many).toBe(true);
      if (!extents?.anchor) throw new Error('the instance has no extents');
      expect(extents.passRuns.edge).toBeGreaterThan(0);
      const anchor = extents.anchor[0];
      const none = new Set([...diamonds.keys()].filter((id) => !extents.rows[id]));
      const compared = framePixelsApart(sketched.picture, written.picture);
      if (process.env.RECORD_EXTENTS) {
        process.stdout.write(
          `one layer from the ${camera}: A at ${anchor}, origins ${JSON.stringify(origins)}, ${none.size} with no extents, ${extents.far.length} far, ${compared.drawn} pixels drawn, ${compared.apart} apart, runs ${JSON.stringify(extents.passRuns)}\n`,
        );
      }
      expect(edgeRowsOff(extents, diamonds, operation, none)).toEqual([]);
      // The diamonds of the other copy from A have no extents
      const other = [...diamonds].flatMap(([id, ring]) => {
        const box = boxOf(movedBy(ring, operation));
        return Math.abs((box[0] + box[2]) / 2 - anchor) > 180 ? [id] : [];
      });
      expect(other.length).toBe(EDGE_SIDE * EDGE_SIDE);
      expect(other.filter((id) => !none.has(id))).toEqual([]);
      // Only those, and all of them are written as the far mark
      expect(none.size).toBe(other.length);
      expect(extents.far.filter((id) => diamonds.has(id)).sort()).toEqual([...other].sort());
      expect(compared.drawn).toBeGreaterThan(2_000);
      expect(compared.apart).toBe(0);
      // A is on the copy of the camera
      expect(anchor).toBeCloseTo(scene.center[0], 9);
    });
  }
});

describe('the extents of the rows of a chunk that holds rows far apart', () => {
  it('of rows packed a turn from their stored longitudes are where the write puts them', {
    timeout: testTimeout(180_000),
  }, async () => {
    // Opened on the antimeridian at zoom 14, the chunk is built again about it. Zoomed in to 18 on
    // the diamonds, 1 degree east of it, it keeps that origin (a degree from it, a position is held
    // within a tenth of a pixel), and the diamonds are packed past 180 degrees
    const center: [number, number] = [-179, EDGE_LAT];
    const scaling: Scaling = { center, eastFactor: 1.5, northFactor: 1.5, sizeFactor: 1.5 };
    const diamonds = edgeDiamonds('d', center);
    const scene = edgeScene(
      center,
      [
        {
          id: 'turned',
          diamonds,
          pads: edgePads(EDGE_PADS, [179.99, 179.9999], false),
          surround: edgeSurround(center, 0.002, 0.002),
        },
      ],
      scaling,
    );
    const operation: TransformOperation = { kind: 'scale', ...scaling };
    const written = await framesOf(scene, 'written');
    await framesOf({ ...scene, center: [-179.995, EDGE_LAT], zoom: 14 }, 'sketch');
    await page.evaluate(
      ({ center, zoom }) => (window as unknown as E2EWindow).map.jumpTo({ center, zoom }),
      { center, zoom: EDGE_ZOOM },
    );
    await capture(page);
    await watchRowsDraws(page);
    const sketched = await capture(page);
    const draws = await rowsDraws(page);
    const extents = await extentsOf(scene.layerIds);
    if (PICTURES_OUT) {
      await writePicture(PICTURES_OUT, 'extents/turned-sketched', sketched);
      await writePicture(PICTURES_OUT, 'extents/turned-written', written.picture);
    }
    if (!extents?.anchor) throw new Error('the instance has no extents');
    if (process.env.RECORD_EXTENTS) {
      const drawn = draws.map(({ origin, turn, side }) => ({ origin, turn, side }));
      process.stdout.write(
        `packed a turn on: A at ${extents.anchor[0]}, draws ${JSON.stringify(drawn)}\n`,
      );
    }
    // The chunk is packed about the antimeridian, the diamonds (its first rows) on the turn past it,
    // and moved by the program of the rows
    expect(draws.length).toBeGreaterThan(0);
    for (const { rows, origin, turns, moved } of draws) {
      expect(rows).toBe(scene.ids.length);
      expect(Math.abs(origin - 180)).toBeLessThan(0.1);
      expect(turns.slice(0, diamonds.size)).toEqual([...diamonds].map(() => 1));
      expect(moved).toBe(true);
    }
    expect(extents.anchor[0]).toBeCloseTo(center[0], 9);
    expect(edgeRowsOff(extents, diamonds, operation)).toEqual([]);
    const compared = framePixelsApart(sketched, written.picture);
    expect(compared.drawn).toBeGreaterThan(1_000);
    expect(compared.apart).toBe(0);
  });

  it('of a row in Tokyo in a layer with one in Hawaii frame it where it is drawn', {
    timeout: testTimeout(180_000),
  }, async () => {
    const zoom = 10;
    const pixel = 360 / (512 * 2 ** zoom);
    // A diamond of more positions than an extension moves without a set (`EXTENSION_VERTICES`)
    const half = 0.08;
    const diamond = ([x, y]: [number, number], steps: number): [number, number][] =>
      [
        [-1, 0],
        [0, 1],
        [1, 0],
        [0, -1],
      ].flatMap(([dx, dy], i, corners) => {
        const [nx, ny] = corners[(i + 1) % corners.length] as [number, number];
        return Array.from({ length: steps }, (_, k): [number, number] => {
          const t = k / steps;
          return [x + half * (dx + (nx - dx) * t), y + half * (dy + (ny - dy) * t)];
        });
      });
    const tokyo = diamond([139.7, 35.68], 200);
    const scaling: Scaling = {
      center: [135, 31.5],
      eastFactor: 1.5,
      northFactor: 1.5,
      sizeFactor: 1.5,
    };
    const operation: TransformOperation = { kind: 'scale', ...scaling };
    const expected = boxOf(movedBy(tokyo, operation));
    const center: [number, number] = [
      (expected[0] + expected[2]) / 2,
      (expected[1] + expected[3]) / 2,
    ];
    const pixelLat = pixel * Math.cos((center[1] * Math.PI) / 180);
    const apart = (box: Box): number =>
      Math.max(
        ...box.map((side, k) => Math.abs(side - expected[k]) / (k % 2 === 0 ? pixel : pixelLat)),
      );
    // The box of the corners moved, which a row without extents is framed by, lies outside
    const [west, south, east, north] = boxOf(tokyo);
    const corners = [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
    ];
    expect(apart(boxOf(movedBy(corners, operation)))).toBeGreaterThan(2);

    const features = [
      ['tokyo', tokyo],
      ['hawaii', diamond([-157.86, 21.31], 1)],
    ].map(
      ([id, ring]): Feature => ({
        id: id as string,
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]] as [number, number][]] },
        layerId: 'two',
        groupId: undefined,
        visible: true,
        locked: false,
        properties: { 'maplibre-gl-draw:createdZoom': zoom },
        style: { fillColor: '#2050ff', fillOpacity: 0.5, strokeColor: '#2050ff', strokeWidth: 1 },
      }),
    );
    const scene: FrameScene = {
      document: {
        version: '3.0.0',
        metadata: { title: 'Tokyo and Hawaii' },
        layerOrder: ['two'],
        layers: [
          {
            id: 'two',
            name: 'two',
            visible: true,
            locked: false,
            opacity: 1,
            styleRule: undefined,
            metadata: undefined,
            items: features.map((f) => f.id),
          },
        ],
        features,
      },
      center,
      zoom,
      ids: ['tokyo'],
      layerIds: ['two'],
      scaled: ['tokyo'],
      scaling,
    };
    const written = await framesOf(scene, 'written');
    await framesOf(scene, 'sketch');
    await watchRowsDraws(page);
    const sketched = await capture(page);
    const draws = await rowsDraws(page);
    const extents = await extentsOf(scene.layerIds);
    if (PICTURES_OUT) {
      await writePicture(PICTURES_OUT, 'extents/tokyo-sketched', sketched);
      await writePicture(PICTURES_OUT, 'extents/tokyo-written', written.picture);
    }
    // One chunk holds the two rows, and the program of the rows moves the one in Tokyo
    expect(draws.length).toBeGreaterThan(0);
    for (const { rows, moved } of draws) {
      expect(rows).toBe(2);
      expect(moved).toBe(true);
    }
    const box = extents?.rows.tokyo;
    if (!box) throw new Error('the row in Tokyo has no extents');
    expect(apart(box)).toBeLessThanOrEqual(1);
    const compared = framePixelsApart(sketched, written.picture);
    if (process.env.RECORD_EXTENTS) {
      process.stdout.write(
        `Tokyo: origin ${draws[0].origin}, ${apart(box)} pixels, ${compared.drawn} drawn, ${compared.apart} apart\n`,
      );
    }
    expect(compared.drawn).toBeGreaterThan(1_000);
    expect(compared.apart).toBe(0);
  });
});
