// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The scenes of the pictures of a layer of many features moved, turned and scaled by the sketch of
 * an extension on the terrain and on the globe (`terrain-motion.e2e.test.ts`,
 * `globe-motion.e2e.test.ts`), and the comparisons of their pictures
 *
 * The sketch of the move takes a set of motion, and the program of the rows moves the rows of the
 * drawings that read its kind of operation (the fast path). With five extensions that name more
 * features than are kept taking the sets 3 to 7 first, the same sketch takes none, and every row is
 * drawn as the sketch draws it (the current path): the picture the fast path is compared with.
 *
 * The surfaces: the terrain seen from far (below the band of the drape, kept off it by a layer of
 * many edges out of the view, so that the areas and the lines are drawn on the plain), the terrain
 * in the band of the drape (the areas and the lines painted on the ground), and the globe.
 */

import type { Browser, Page } from 'playwright-core';
import type { DrawDocument, Feature, SketchInput, TransformOperation } from '../index.js';
import type { Picture } from './compare-pictures.js';
import { type Bundle, type Camera, type E2EWindow, openMapPage } from './harness.js';
import { MAP_SETUPS, TERRAIN_EXAGGERATION } from './picture-scenes.js';

/** The frames the page draws at most before a picture, waiting for the drawing to finish */
const SETTLE_FRAMES = 300;

/** The size of the unit of the places, in CSS pixels of the map at the zoom of its camera */
const UNIT_PX = 28;

/** The features of the layer moved, of each document: more than an extension moves without a set */
const MANY = 1_100;

/** The sketches of extensions that take the sets 3 to 7 before the move of the current path */
const FILLERS = 5;

/** The name of the custom type of the scenes, drawn one feature at a time by its own renderer */
const MARK_TYPE = 'MotionMark';

/**
 * The positions of the edges of the layer that keeps the drape off the terrain seen from far: more
 * than the drape takes in a wide band (`DRAPE_WIDE_EDGE_BUDGET`)
 */
const HEAVY_POSITIONS = 24_000;

/** The surfaces of the scenes */
export type SurfaceName = 'terrain' | 'drape' | 'globe';

/** How the map of a surface is set up */
interface SurfaceSetup {
  readonly camera: Camera;
  readonly terrain: boolean;
  readonly globe: boolean;
  /** Whether the document holds the layer of many edges that keeps the drape off */
  readonly heavy: boolean;
}

/** The setups of the surfaces */
const SURFACES: Readonly<Record<SurfaceName, SurfaceSetup>> = {
  terrain: {
    camera: { ...MAP_SETUPS.terrain.camera, zoom: 10 },
    terrain: true,
    globe: false,
    heavy: true,
  },
  drape: { camera: MAP_SETUPS.terrain.camera, terrain: true, globe: false, heavy: false },
  globe: { camera: MAP_SETUPS.globe.camera, terrain: false, globe: true, heavy: false },
};

/** The kinds of the features of the layer moved */
export type Kind =
  | 'point'
  | 'line'
  | 'area'
  | 'circle'
  | 'dashed'
  | 'dotted'
  | 'dashedArea'
  | 'mark';

/** A position `dx`, `dy` units from the center of the camera of a surface */
function placeOf(surface: SurfaceName): (dx: number, dy: number) => [number, number] {
  const { camera } = SURFACES[surface];
  const unit = (UNIT_PX * 360) / (512 * 2 ** camera.zoom);
  return (dx, dy) => [camera.center[0] + dx * unit, camera.center[1] + dy * unit];
}

/** The meters a unit spans at the center of the camera of a surface */
function unitMeters(surface: SurfaceName): number {
  const { camera } = SURFACES[surface];
  const unit = (UNIT_PX * 360) / (512 * 2 ** camera.zoom);
  return unit * 111_320 * Math.cos((camera.center[1] * Math.PI) / 180);
}

/**
 * The document of the layer of many small features of the kinds given, in turn, of a layer of
 * more points out of the view that the fillers name, and on the terrain seen from far of the layer
 * of many edges out of the view
 *
 * @param solid Draws the dashed and dotted kinds solid (the line where their dashes lie)
 */
export function motionDocument(
  surface: SurfaceName,
  kinds: readonly Kind[],
  solid = false,
): DrawDocument {
  const at = placeOf(surface);
  const { camera } = SURFACES[surface];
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
      properties: { 'maplibre-gl-draw:createdZoom': camera.zoom, ...properties },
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
          { pointColor: '#fb5607', pointRadius: 3 },
        );
        break;
      case 'line':
        feature(
          id,
          'many',
          'LineString',
          { type: 'LineString', coordinates: bent },
          { strokeColor: '#ff006e', strokeWidth: 2 },
        );
        break;
      case 'area':
        feature(
          id,
          'many',
          'Polygon',
          { type: 'Polygon', coordinates: [ring] },
          { fillColor: '#3a86ff', fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 1 },
        );
        break;
      case 'dashed':
      case 'dotted':
        feature(
          id,
          'many',
          'LineString',
          { type: 'LineString', coordinates: bent },
          { strokeColor: '#e11d48', strokeWidth: 2, lineStyle: solid ? 'solid' : kind },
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
          { fillColor: '#06d6a0', fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 1 },
          { 'maplibre-gl-draw:radiusMeters': 0.15 * unitMeters(surface) },
        );
        break;
      case 'mark':
        feature(
          id,
          'many',
          MARK_TYPE,
          { type: 'Polygon', coordinates: [ring] },
          { fillColor: '#ffbe0b' },
        );
        break;
    }
  }
  // Far out of the view, on the other side of the earth
  const away = (dx: number, dy: number): [number, number] => [
    camera.center[0] > 0 ? camera.center[0] - 180 + dx : camera.center[0] + 180 - dx,
    -camera.center[1] + dy,
  ];
  for (let i = 0; i < 1_025; i++) {
    feature(
      `f${i}`,
      'filler',
      'Point',
      { type: 'Point', coordinates: away(0.001 * (i % 40), 0.001 * Math.floor(i / 40)) },
      { pointRadius: 2 },
    );
  }
  const layerOrder = ['many', 'filler'];
  if (SURFACES[surface].heavy) {
    // A ring of many positions far out of the view
    const ring: [number, number][] = [];
    for (let i = 0; i < HEAVY_POSITIONS; i++) {
      const angle = (2 * Math.PI * i) / HEAVY_POSITIONS;
      ring.push(away(1 + 0.5 * Math.cos(angle), 1 + 0.5 * Math.sin(angle)));
    }
    ring.push(ring[0] as [number, number]);
    feature(
      'heavy',
      'heavy',
      'Polygon',
      { type: 'Polygon', coordinates: [ring] },
      { fillColor: '#999999', fillOpacity: 0.5 },
    );
    layerOrder.push('heavy');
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
    layerOrder,
    layers: layerOrder.map(layer),
    features,
  };
}

/** The kinds of the operations of the scenes */
export type OperationName = 'translate' | 'rotate' | 'scale' | 'scale-uniformly';

/**
 * The operations of the scenes on a surface: a move, a turn, a scaling of other factors along the
 * east and the north, and a uniform scaling
 */
export function operationsOf(
  surface: SurfaceName,
): ReadonlyArray<readonly [OperationName, TransformOperation]> {
  const at = placeOf(surface);
  return [
    ['translate', { kind: 'translate', from: at(0, 0), to: at(3, -2) }],
    ['rotate', { kind: 'rotate', center: at(0, 0), counterclockwiseDegrees: 8 }],
    [
      'scale',
      { kind: 'scale', center: at(0, 0), eastFactor: 1.25, northFactor: 0.85, sizeFactor: 1.1 },
    ],
    [
      'scale-uniformly',
      { kind: 'scale', center: at(0, 0), eastFactor: 1.25, northFactor: 1.25, sizeFactor: 1.25 },
    ],
  ];
}

/** What the test page carries besides the map and the draw instance */
interface SurfaceWindow extends E2EWindow {
  e2e: {
    terrain: {
      addTestTerrain(map: import('maplibre-gl').Map, exaggeration: number): Promise<void>;
    };
  };
}

/** Opens the page of a surface: its camera, its terrain or its globe, and the custom type */
export async function openSurfacePage(
  browser: Browser,
  bundle: Bundle,
  surface: SurfaceName,
): Promise<Page> {
  const setup = SURFACES[surface];
  const page = await openMapPage(browser, bundle, setup.camera);
  await page.evaluate(
    async ({ terrain, globe, exaggeration, markType }) => {
      const w = window as unknown as SurfaceWindow;
      const { map, draw } = w;
      if (globe) map.setProjection({ type: 'globe' });
      if (terrain) await w.e2e.terrain.addTestTerrain(map, exaggeration);
      draw.extensions.featureTypes.add({
        type: markType,
        geometry: 'Polygon',
        renderer: {
          onAdd() {},
          draw(feature, ctx) {
            const rings = (feature.geometry as { coordinates: number[][][] }).coordinates;
            ctx.fill.draw(rings, { color: feature.style.fillColor ?? '#808080', opacity: 0.6 });
            ctx.line.draw(
              rings[0],
              { width: 2, color: '#202020', opacity: 1, lineStyle: 'solid' },
              { closed: true },
            );
          },
          onRemove() {},
        },
      });
    },
    {
      terrain: setup.terrain,
      globe: setup.globe,
      exaggeration: TERRAIN_EXAGGERATION,
      markType: MARK_TYPE,
    },
  );
  return page;
}

/** What a picture was drawn with: whether the drape painted the areas and the lines */
export interface Drawn extends Picture {
  readonly draped: boolean;
}

/** Reads the pixels of the page once the drawing has finished */
async function capture(page: Page): Promise<Drawn> {
  const { width, height, base64, draped } = await page.evaluate(
    async ({ frames }) => {
      const { draw, map } = window as unknown as E2EWindow;
      const frame = (): Promise<void> =>
        new Promise((resolve) => requestAnimationFrame(() => resolve()));
      // Enough frames for the drape to settle, then until everything is in and built
      for (let i = 0; i < 12; i++) {
        map.triggerRepaint();
        await frame();
      }
      for (let i = 0; ; i++) {
        if (i >= 2 && !draw.hasPendingWork() && map.loaded() && map.areTilesLoaded()) break;
        if (i >= frames) throw new Error('the drawing did not finish');
        map.triggerRepaint();
        await frame();
      }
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
            resolve({
              width: w,
              height: h,
              base64: btoa(text),
              draped: draw.debug.terrain().drape.used,
            });
          });
          map.triggerRepaint();
        },
      );
    },
    { frames: SETTLE_FRAMES },
  );
  return { width, height, pixels: Buffer.from(base64, 'base64'), draped };
}

/** Loads a document again, adds sketches, and reads the pixels once drawn */
export async function take(
  page: Page,
  document: DrawDocument,
  sketches: readonly SketchInput[],
): Promise<Drawn> {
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
  return capture(page);
}

/** The sketch of the move of the layer, and the fillers that take the sets 3 to 7 before it */
export function sketchesOf(
  surface: SurfaceName,
  operation: TransformOperation,
): { move: SketchInput; fillers: SketchInput[] } {
  const at = placeOf(surface);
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

/** Whether two pictures are the same, every channel within `levels` */
export function sameWithin(a: Picture, b: Picture, levels: number): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  for (let i = 0; i < a.pixels.length; i++) {
    if (Math.abs((a.pixels[i] as number) - (b.pixels[i] as number)) > levels) return false;
  }
  return true;
}

/** The alpha from which a pixel is taken as drawn on (the half of its coverage) */
const INK_ALPHA = 128;

/**
 * The pixels drawn on in either picture (alpha from half the coverage) with none drawn on in the
 * other at most `radius` pixels away along each axis: where the shapes of the two lie apart, the
 * shades of their antialiased edges left aside
 */
export function inkOff(a: Picture, b: Picture, radius: number): number {
  if (a.width !== b.width || a.height !== b.height) return a.width * a.height;
  const { width, height } = a;
  let off = 0;
  for (const [p, q] of [
    [a.pixels, b.pixels],
    [b.pixels, a.pixels],
  ] as const) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if ((p[(y * width + x) * 4 + 3] as number) < INK_ALPHA) continue;
        let near = false;
        for (let dy = -radius; dy <= radius && !near; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -radius; dx <= radius && !near; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            near = (q[(ny * width + nx) * 4 + 3] as number) >= INK_ALPHA;
          }
        }
        if (!near) off++;
      }
    }
  }
  return off;
}
