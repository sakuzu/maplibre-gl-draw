// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The benchmark of the datasets: the rows of a GeoJSON file, or points made in the page, drawn as
 * datasets while the camera moves
 *
 * The map has a background layer only and a fixed size of 1280 x 800. One scene is run at a time,
 * from a button or from `window.runDatasetBench(name)`; nothing runs between scenes, and a scene
 * stops after 20 seconds. The rows are given as a table prepared before the scenes (the time it
 * takes is given apart). `pan` and `zoom` put the camera at a new place every frame, which the
 * library sees as a camera that is still: chunks are built in every frame. `gesture` moves it as a
 * hand does, with an animation, while which nothing is built.
 *
 * Address parameters:
 *   - `data`: the address of a GeoJSON file, `points` for points made in the page (default), or
 *     `mixed` for points and small polygons made in the page, in turn
 *   - `n`: the number of the rows made in the page (default 10000)
 *   - `pictures`: draws the points, of a radius of 12 px, with this many pictures, in turn (default
 *     0: none). `there=0` leaves the pictures out of their texture, so that the points stay circles
 *   - `order`: `file` (default), `hilbert` (along a Hilbert curve) or `shuffled`
 *   - `split`: the number of datasets the rows are dealt to, in runs (default 1)
 *   - `thinning`: `1` thins the points that overlap
 *   - `terrain`: `1` puts hills made in the page under the rows
 *   - `wait`: `1` waits for the GPU after each frame, so that its time is in the drawing times.
 *     The wait makes frames late that are not late without it: the intervals are read without it
 *
 * On window:
 *   - `window.datasetReady`: a Promise that settles once the rows are read
 *   - `window.runDatasetBench(name)`: runs one scene and returns its result
 */

import {
  createDraw,
  type DatasetOptions,
  type DatasetRow,
  type PointPictureSource,
} from '@sakuzu/maplibre-gl-draw';
import { type PreparedTable, prepareTable } from '@sakuzu/maplibre-gl-draw/table';
import * as maplibregl from 'maplibre-gl';
import { nextFrame, type Spread, spreadOf } from './edit-measure';
import { gpuMemoryOf, recordCustomLayers } from './edit-scenes';
import { addHillTerrain, installHillTerrain } from './edit-terrain';

// Worker URL setup for v6 (side effect). Required before the Map is created.
import './maplibre-setup';

type Table = Extract<Extract<DatasetOptions, { table: unknown }>['table'], { geometry: unknown }>;
type Geometry = NonNullable<DatasetRow['geometry']>;
type Column = { type: string; coords: number[]; offsets: number[][] };
type Box = [number, number, number, number];

/** The longest a scene may take (ms) */
const SCENE_LIMIT_MS = 20_000;

/** The result of one run of a scene */
interface SceneResult {
  readonly scene: string;
  readonly rows: number;
  /** The time the tables took to be prepared (ms) */
  readonly prepareMs: number;
  /** The time from the change that starts the scene until every chunk in view was built (ms) */
  readonly runMs: number;
  /** The intervals of the frames */
  readonly frames: Spread;
  /** The time the map took to draw each frame (with `wait=1`, until the GPU had finished it) */
  readonly draws: Spread;
  /** The draw calls of the last frame, those of the background included */
  readonly drawCalls: number;
  /** What the drawing holds on the GPU at the end */
  readonly gpuBytes: number | null;
  /** The time the frames that enter another zoom band of the thinning took to draw */
  readonly bandFrames: Spread;
}

declare global {
  interface Window {
    datasetReady: Promise<number>;
    runDatasetBench: (name: string) => Promise<SceneResult>;
  }
}

const params = new URLSearchParams(location.search);
const data = params.get('data') ?? 'points';
const order = params.get('order') ?? 'file';
const split = Number(params.get('split') ?? 1);
const thinning = params.get('thinning') === '1';
const terrain = params.get('terrain') === '1';
const wait = params.get('wait') === '1';
const pictures = Number(params.get('pictures') ?? 0);
const there = params.get('there') !== '0';

const statusEl = document.getElementById('status') as HTMLElement;
const resultsEl = document.getElementById('results') as HTMLElement;
const scenesEl = document.getElementById('scenes') as HTMLElement;

/** Numbers from 0 to 1, the same on every visit */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

/** Points in clusters, as places of a city are */
function makePoints(count: number): Geometry[] {
  const random = randomOf(11);
  const centers = Array.from({ length: 40 }, () => [139.5 + random() * 0.5, 35.5 + random() * 0.4]);
  return Array.from({ length: count }, () => {
    const [x, y] = centers[Math.floor(random() * centers.length)];
    const spread = 0.12 * random() * random();
    const angle = 2 * Math.PI * random();
    return {
      type: 'Point',
      coordinates: [x + spread * Math.cos(angle), y + spread * Math.sin(angle)],
    };
  });
}

/** Points, and a square of about 200 m around every other one */
function makeMixed(count: number): Geometry[] {
  const h = 0.001;
  return makePoints(count).map((geometry, i) => {
    if (i % 2 === 0 || geometry.type !== 'Point') return geometry;
    const [x, y] = geometry.coordinates;
    const ring = [
      [x - h, y - h],
      [x + h, y - h],
      [x + h, y + h],
      [x - h, y + h],
      [x - h, y - h],
    ];
    return { type: 'Polygon', coordinates: [ring] };
  });
}

/** Disks of a color each, of 48 texels, in one texture */
function makePictures(count: number): PointPictureSource {
  const cell = 48;
  const across = Math.ceil(Math.sqrt(count));
  const side = across * cell;
  let texture: WebGLTexture | null = null;
  const make = (context: WebGL2RenderingContext): WebGLTexture => {
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
    for (let i = 0; i < count; i++) {
      pen.fillStyle = `hsl(${(i * 137) % 360} 80% 45%)`;
      pen.beginPath();
      pen.arc(((i % across) + 0.5) * cell, (Math.floor(i / across) + 0.5) * cell, 22, 0, 7);
      pen.fill();
    }
    const made = context.createTexture();
    const premultiply = context.UNPACK_PREMULTIPLY_ALPHA_WEBGL;
    const before = context.getParameter(premultiply) as boolean;
    context.bindTexture(context.TEXTURE_2D, made);
    context.pixelStorei(premultiply, true);
    context.texImage2D(
      context.TEXTURE_2D,
      0,
      context.RGBA,
      context.RGBA,
      context.UNSIGNED_BYTE,
      canvas,
    );
    context.pixelStorei(premultiply, before);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.LINEAR);
    return made;
  };
  return {
    resolve: (request) => {
      texture ??= make(request.gl);
      const places = new Float32Array(request.pictures.length * 5);
      request.pictures.forEach((name, at) => {
        const x = Number(name) % across;
        const y = Math.floor(Number(name) / across);
        const place = [x / across, y / across, (x + 1) / across, (y + 1) / across, there ? 1 : 0];
        places.set(place, at * 5);
      });
      return { texture, places };
    },
  };
}

function boxOf(geometry: Geometry): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (value: unknown): void => {
    const list = value as unknown[];
    if (typeof list[0] !== 'number') {
      list.forEach(visit);
      return;
    }
    const [x, y] = list as number[];
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  };
  if (geometry.type === 'GeometryCollection') throw new Error('no geometry collections here');
  visit(geometry.coordinates);
  return box;
}

function unionOf(boxes: readonly Box[]): Box {
  return boxes.reduce<Box>(
    (all, box) => [
      Math.min(all[0], box[0]),
      Math.min(all[1], box[1]),
      Math.max(all[2], box[2]),
      Math.max(all[3], box[3]),
    ],
    [Infinity, Infinity, -Infinity, -Infinity],
  );
}

/** The distance of a cell of a grid of 65,536 x 65,536 cells along a Hilbert curve */
function hilbertDistance(cellX: number, cellY: number): number {
  let x = cellX;
  let y = cellY;
  let distance = 0;
  for (let side = 32_768; side > 0; side >>= 1) {
    const right = (x & side) > 0 ? 1 : 0;
    const up = (y & side) > 0 ? 1 : 0;
    distance += side * side * ((3 * right) ^ up);
    if (up === 0) {
      if (right === 1) {
        x = side - 1 - x;
        y = side - 1 - y;
      }
      [x, y] = [y, x];
    }
  }
  return distance;
}

/** The geometries in the order asked for */
function ordered(geometries: Geometry[]): Geometry[] {
  if (order === 'shuffled') {
    const random = randomOf(7);
    const out = [...geometries];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  if (order !== 'hilbert') return geometries;
  const boxes = geometries.map(boxOf);
  const all = unionOf(boxes);
  const cell = (value: number, from: number, to: number) =>
    Math.round(((value - from) / (to - from || 1)) * 65_535);
  const keys = boxes.map((box) =>
    hilbertDistance(
      cell((box[0] + box[2]) / 2, all[0], all[2]),
      cell((box[1] + box[3]) / 2, all[1], all[3]),
    ),
  );
  return geometries
    .map((geometry, i) => ({ geometry, key: keys[i] }))
    .sort((a, b) => a.key - b.key)
    .map(({ geometry }) => geometry);
}

/** The table of the geometries, a column for each type */
function tableOf(geometries: readonly Geometry[]): Table {
  const columns: Column[] = [];
  const types = new Int8Array(geometries.length);
  const offsets = new Int32Array(geometries.length);
  const levels: Record<string, number> = {
    Point: 0,
    LineString: 1,
    MultiPoint: 1,
    Polygon: 2,
    MultiLineString: 2,
    MultiPolygon: 3,
  };
  const write = (column: Column, value: unknown, level: number): void => {
    if (level === column.offsets.length) {
      const [x, y] = value as number[];
      column.coords.push(x, y);
      return;
    }
    for (const part of value as unknown[]) write(column, part, level + 1);
    const inner = column.offsets[level + 1];
    column.offsets[level].push(inner ? inner.length - 1 : column.coords.length / 2);
  };
  geometries.forEach((geometry, row) => {
    if (geometry.type === 'GeometryCollection') throw new Error('no geometry collections here');
    const { type } = geometry;
    let at = columns.findIndex((column) => column.type === type);
    if (at < 0) {
      at = columns.length;
      columns.push({ type, coords: [], offsets: Array.from({ length: levels[type] }, () => [0]) });
    }
    const column = columns[at];
    types[row] = at;
    offsets[row] = column.offsets[0] ? column.offsets[0].length - 1 : column.coords.length / 2;
    write(column, geometry.coordinates, 0);
  });
  const children = columns.map((column) => ({
    type: column.type,
    coordinates: Float64Array.from(column.coords),
    offsets: column.offsets.map((level) => Int32Array.from(level)),
  }));
  return {
    length: geometries.length,
    geometry: children.length === 1 ? children[0] : { type: 'Mixed', types, offsets, children },
    ids: geometries.map((_, i) => `r${i}`),
    columns: { value: Float64Array.from(geometries, (_, i) => (i * 7) % 100) },
  } as Table;
}

if (terrain) installHillTerrain(maplibregl);
const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    sources: {},
    layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef0f4' } }],
  },
  center: [139.7, 35.7],
  zoom: 10,
  maxPitch: 85,
  attributionControl: false,
  fadeDuration: 0,
});
const customLayerIds = recordCustomLayers(map);
const draw = createDraw(map, { defaultMode: 'select' });

// The draw calls are counted where they are made
let drawCalls = 0;
const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
for (const name of [
  'drawArrays',
  'drawElements',
  'drawArraysInstanced',
  'drawElementsInstanced',
] as const) {
  const call = gl[name].bind(gl) as (...args: unknown[]) => void;
  (gl as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
    drawCalls++;
    call(...args);
  };
}

let tables: PreparedTable[] = [];
let prepareMs = 0;
let extent: Box = [0, 0, 0, 0];
let middle: [number, number] = [0, 0];
let rowCount = 0;
let deadline = 0;
let busy = false;

function look(view: 'whole' | 'tenth'): void {
  map.fitBounds(extent, { padding: 24, animate: false, pitch: terrain ? 50 : 0, bearing: 0 });
  if (view === 'tenth') map.jumpTo({ center: middle, zoom: map.getZoom() + Math.log2(10) });
}

async function frame(): Promise<void> {
  if (performance.now() > deadline) throw new Error('the time ran out');
  drawCalls = 0;
  await nextFrame();
}

/** Draws until nothing is left to build */
async function settle(): Promise<void> {
  for (let i = 0; i < 3 || draw.hasPendingWork() || !map.areTilesLoaded(); i++) {
    map.triggerRepaint();
    await frame();
  }
}

function clear(): void {
  draw.datasets.removeMany(draw.datasets.list().map((dataset) => dataset.id));
}

const source = pictures > 0 ? makePictures(pictures) : null;

function add(): void {
  draw.datasets.addMany(
    tables.map(
      (table, i): DatasetOptions => ({
        id: `data-${i}`,
        table,
        styleRule: {
          kind: 'graduated',
          property: 'value',
          breaks: [33, 66],
          colors: ['#a5d8ff', '#4dabf7', '#1864ab'],
          other: '#868e96',
        },
        ...(thinning ? { collisionThinning: { enabled: true } } : {}),
        ...(source
          ? {
              baseStyle: { point: { pointRadius: 12 } },
              pointPictures: {
                getPicture: (row) => String(Number(String(row.id).slice(1)) % pictures),
                source,
              },
            }
          : {}),
      }),
    ),
  );
}

/** Draws every frame until stopped, with the intervals and the drawing times of the frames */
function record(): { stop(): { intervals: number[]; draws: number[]; bandDraws: number[] } } {
  const intervals: number[] = [];
  const draws: number[] = [];
  const bandDraws: number[] = [];
  const pixel = new Uint8Array(4);
  const bandOf = () => draw.datasets.list()[0]?.getThinningStats().band;
  let band = bandOf();
  const render = map._render;
  map._render = function (this: maplibregl.Map, at: number) {
    const started = performance.now();
    const out = render.call(this, at);
    if (wait) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    draws.push(performance.now() - started);
    const now = bandOf();
    if (now !== band) bandDraws.push(draws[draws.length - 1]);
    band = now;
    return out;
  };
  let last = 0;
  let alive = true;
  const tick = (now: number): void => {
    if (!alive) return;
    if (last > 0) intervals.push(now - last);
    last = now;
    map.triggerRepaint();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return {
    stop() {
      alive = false;
      map._render = render;
      return { intervals, draws, bandDraws };
    },
  };
}

/** What a scene does after its view is set: the steps of the camera, a frame each */
const MOVES: Readonly<Record<string, () => Promise<void>>> = {
  build: async () => add(),
  pan: async () => {
    for (let i = 0; i < 180; i++) {
      map.panBy([i < 90 ? 6 : -6, 0], { animate: false });
      await frame();
    }
  },
  gesture: async () => {
    const zoom = map.getZoom();
    for (const to of [zoom - 2, zoom]) {
      map.easeTo({ zoom: to, duration: 1500, essential: true });
      while (map.isMoving()) await frame();
    }
  },
  // Out and back in by two zooms
  zoom: async () => {
    const zoom = map.getZoom();
    for (let i = 1; i <= 200; i++) {
      map.jumpTo({ zoom: zoom - 0.02 * (i <= 100 ? i : 200 - i) });
      await frame();
    }
  },
};

const SCENES = Object.keys(MOVES).flatMap((move) => [`${move}-whole`, `${move}-tenth`]);

async function runScene(name: string): Promise<SceneResult> {
  const [move, view] = name.split('-') as [string, 'whole' | 'tenth'];
  deadline = performance.now() + SCENE_LIMIT_MS;
  clear();
  look(view);
  if (move !== 'build') add();
  await settle();

  const recording = record();
  const started = performance.now();
  let recorded: ReturnType<typeof recording.stop>;
  let runMs: number;
  try {
    await MOVES[move]();
    await settle();
    runMs = performance.now() - started;
  } finally {
    recorded = recording.stop();
  }
  map.triggerRepaint();
  await frame();
  const calls = drawCalls;
  return {
    scene: name,
    rows: rowCount,
    prepareMs,
    runMs,
    frames: spreadOf(recorded.intervals),
    draws: spreadOf(recorded.draws),
    drawCalls: calls,
    gpuBytes: gpuMemoryOf(map, customLayerIds)?.bytes ?? null,
    bandFrames: spreadOf(recorded.bandDraws),
  };
}

window.runDatasetBench = async (name) => {
  if (!SCENES.includes(name)) {
    throw new Error(`no scene ${name}; the scenes are ${SCENES.join(', ')}`);
  }
  await window.datasetReady;
  if (busy) throw new Error('a scene is running');
  busy = true;
  statusEl.textContent = `Running ${name}...`;
  try {
    const result = await runScene(name);
    resultsEl.textContent = `${JSON.stringify(result, null, 1)}\n${resultsEl.textContent}`;
    return result;
  } finally {
    busy = false;
    statusEl.textContent = `Ready: ${rowCount.toLocaleString('en')} rows`;
  }
};

for (const name of SCENES) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = name;
  button.addEventListener('click', () => {
    window.runDatasetBench(name).catch((error: unknown) => {
      statusEl.textContent = `ERROR: ${String(error)}`;
    });
  });
  scenesEl.append(button, ' ');
}

window.datasetReady = (async () => {
  await new Promise<void>((resolve) => {
    map.once('load', () => resolve());
  });
  if (terrain) addHillTerrain(map);
  const made = { points: makePoints, mixed: makeMixed }[data];
  const read = made
    ? made(Number(params.get('n') ?? 10_000))
    : ((await (await fetch(data)).json()) as { features: DatasetRow[] }).features.flatMap(
        ({ geometry }) => (geometry ? [geometry] : []),
      );
  const geometries = ordered(read);
  const boxes = geometries.map(boxOf);
  extent = unionOf(boxes);
  rowCount = geometries.length;
  // The middle of the row nearest to the middle of the extent
  const center = [(extent[0] + extent[2]) / 2, (extent[1] + extent[3]) / 2];
  let nearest = Infinity;
  for (const box of boxes) {
    const at: [number, number] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const distance = Math.hypot(at[0] - center[0], at[1] - center[1]);
    if (distance < nearest) {
      nearest = distance;
      middle = at;
    }
  }
  const size = Math.ceil(rowCount / split);
  const bare = Array.from({ length: split }, (_, i) =>
    tableOf(geometries.slice(i * size, (i + 1) * size)),
  );
  const started = performance.now();
  tables = bare.map(prepareTable);
  prepareMs = performance.now() - started;
  statusEl.textContent = `Ready: ${rowCount.toLocaleString('en')} rows`;
  return rowCount;
})();
window.datasetReady.catch((error: unknown) => {
  statusEl.textContent = `ERROR: ${String(error)}`;
});
