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
 * ring drawn again about its center moved, with its radius scaled).
 *
 * And the rows without extents: long lines of the same layer out of the view, which have no chunk,
 * read no box (their texels are 0), and once the camera moves to them and the chunks are made
 * again, those of the shapes, now out of the view, are dropped and their rows read no box.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateCirclePolygon } from '../geometry/circle.js';
import type { DrawDocument, Feature, SketchInput, TransformOperation } from '../index.js';
import { applyBuiltInTransform } from '../shared/math/enu-transform.js';
import { browserTimeout } from '../test-utils.js';
import { type Bundle, bundlePage, launchBrowser, openMapPage } from './harness.js';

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
          createDrawWithEngine: (map: unknown) => { draw: unknown; readMotionExtents: unknown };
        };
      };
      readMotionExtents: unknown;
    };
    w.draw.destroy();
    const made = w.e2e.internals.createDrawWithEngine(w.map);
    w.draw = made.draw as typeof w.draw;
    w.readMotionExtents = made.readMotionExtents;
  });
}, browserTimeout(90_000));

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

describe('the extents of the rows moved by a set of motion on the flat map', () => {
  for (const [name, operation] of OPERATIONS) {
    it(`are within a pixel at zoom 18 of the boxes moved in float64: ${name}`, {
      timeout: browserTimeout(120_000),
    }, async () => {
      const extents = await moved(operation);
      expect(extents.passRuns.edge).toBeGreaterThan(0);
      expect(extents.anchor).not.toBeNull();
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

  it('are not written for the rows without a chunk, nor for those whose chunk was dropped', {
    timeout: browserTimeout(120_000),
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
