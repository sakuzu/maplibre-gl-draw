// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Benchmark page for points among areas on the terrain
 *
 * Areas and points cover the view of a pitched camera over a flat terrain, and the same frame is
 * drawn again and again. The drape paints the areas, and is cut where an area comes after a point,
 * so the order of the rows decides in how many sections it is painted. A frame is timed from the
 * start of its drawing until the GPU has finished it (a read of one pixel).
 *
 * The terrain is served in the page (a flat terrarium tile made once), so nothing is fetched
 * from the network.
 *
 * URL parameters:
 *   - `cuts`  : in how many places a point run is followed by areas inside each entry: 0 has every
 *     area below every point, 1 every point below every area, more parts both into as many runs
 *     (default 1)
 *   - `entries`: number of layers (or datasets) the rows are shared out to (default 1)
 *   - `as`    : `layer` or `dataset` (default `layer`)
 *   - `areas` : number of areas (default 2000)
 *   - `points`: number of points (default 10000)
 *   - `frames`: number of frames measured (default 30)
 *
 * The following are exposed on window for automation.
 *   - `window.orderReady`: a Promise that settles once the areas are on the drape
 *   - `window.runOrderBench()`: runs one measurement and returns the statistics
 */

import { createDraw } from '@sakuzu/maplibre-gl-draw';
import * as maplibregl from 'maplibre-gl';
import { gpuMemoryOf, recordCustomLayers } from './edit-scenes';

// Worker URL setup for v6 (side effect). Required before the Map is created.
import './maplibre-setup';

/** The camera of the measurement */
const CENTER: [number, number] = [139.55, 35.75];
const ZOOM = 15;
const PITCH = 60;

/** The protocol of the flat terrain */
const DEM_PROTOCOL = 'bench-dem';

interface OrderBenchStats {
  frames: number;
  p50: number;
  p90: number;
  worst: number;
  /** What the instance holds on the GPU (null where it cannot be read) */
  gpuBytes: number | null;
  /** The size of the drawing buffer */
  size: [number, number];
  gpu: string | null;
  drape: { used: boolean; reason: string; edgeCount: number };
}

declare global {
  interface Window {
    orderReady: Promise<void>;
    runOrderBench: () => Promise<OrderBenchStats>;
    orderError?: string;
  }
}

const params = new URLSearchParams(location.search);
const numberOf = (key: string, fallback: number): number =>
  Number(params.get(key) ?? String(fallback));
const cuts = numberOf('cuts', 1);
const entries = numberOf('entries', 1);
const areaCount = numberOf('areas', 2000);
const pointCount = numberOf('points', 10_000);
const frameCount = numberOf('frames', 30);
const asDatasets = params.get('as') === 'dataset';

const statusEl = document.getElementById('status') as HTMLElement;
const setStatus = (text: string): void => {
  statusEl.textContent = text;
};

/** One flat terrarium tile (0 m everywhere), made once and served for every tile */
let flatTile: Promise<ArrayBuffer> | null = null;
function flatDemTile(): Promise<ArrayBuffer> {
  flatTile ??= (async () => {
    const size = 256;
    const pixels = new Uint8ClampedArray(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      // 32768 = 0 m in the terrarium encoding
      pixels[i * 4] = 128;
      pixels[i * 4 + 1] = 0;
      pixels[i * 4 + 2] = 0;
      pixels[i * 4 + 3] = 255;
    }
    const canvas = new OffscreenCanvas(size, size);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no 2d context for the terrain');
    context.putImageData(new ImageData(pixels, size, size), 0, 0);
    return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
  })();
  return flatTile;
}
maplibregl.addProtocol(DEM_PROTOCOL, async () => ({ data: await flatDemTile() }));

const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    sources: {},
    layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef0f4' } }],
  },
  center: CENTER,
  zoom: ZOOM,
  pitch: PITCH,
  maxPitch: 85,
  attributionControl: false,
  fadeDuration: 0,
  // The frame is read back after it is drawn
  canvasContextAttributes: { preserveDrawingBuffer: true },
});

const customLayerIds = recordCustomLayers(map);
const draw = createDraw(map, { defaultMode: 'select', autoName: false });

/** Numbers from 0 to 1, the same in every run */
let seed = 7;
const next = (): number => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
const color = (): string =>
  `#${Array.from({ length: 3 }, () =>
    Math.floor(next() * 256)
      .toString(16)
      .padStart(2, '0'),
  ).join('')}`;

/** The rows, over the ground the camera sees up to two thirds of the screen */
function buildRows(): { areas: object[]; points: object[] } {
  const canvas = map.getCanvas();
  const from = map.unproject([0, canvas.clientHeight]);
  const to = map.unproject([canvas.clientWidth, canvas.clientHeight / 3]);
  const width = to.lng - from.lng;
  const height = to.lat - from.lat;
  const radius = (width / Math.sqrt(areaCount)) * 1.2;
  const place = (): [number, number] => [from.lng + width * next(), from.lat + height * next()];
  const areas = Array.from({ length: areaCount }, () => {
    const [x, y] = place();
    const ring = Array.from({ length: 13 }, (_, i) => {
      const angle = (i % 12) * (Math.PI / 6);
      return [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius * 0.8];
    });
    return {
      type: 'Polygon',
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: {},
      style: {
        fillColor: color(),
        fillOpacity: 0.4,
        strokeColor: '#222222',
        strokeWidth: 1,
      },
    };
  });
  const points = Array.from({ length: pointCount }, () => ({
    type: 'Point',
    geometry: { type: 'Point', coordinates: place() },
    properties: {},
    style: {
      pointColor: color(),
      pointRadius: 5,
      pointStrokeColor: '#ffffff',
      pointStrokeWidth: 1,
    },
  }));
  return { areas, points };
}

/** The part `i` of `count` equal parts of a list */
const partOf = <T>(list: readonly T[], i: number, count: number): T[] =>
  list.slice(Math.floor((list.length * i) / count), Math.floor((list.length * (i + 1)) / count));

/** The rows of each entry, in the order of the scene */
function entriesOf(): object[][] {
  const all = buildRows();
  return Array.from({ length: entries }, (_, e) => {
    const areas = partOf(all.areas, e, entries);
    const points = partOf(all.points, e, entries);
    if (cuts === 0) return [...areas, ...points];
    return Array.from({ length: cuts }, (_, i) => [
      ...partOf(points, i, cuts),
      ...partOf(areas, i, cuts),
    ]).flat();
  });
}

/** When the drawing of the frame began (the wait for the animation frame is not counted) */
let started = 0;
{
  const drawn = map as unknown as { _render: (...args: unknown[]) => unknown };
  const render = drawn._render;
  drawn._render = function (this: unknown, ...args: unknown[]) {
    finishGpu();
    started = performance.now();
    return render.apply(this, args);
  };
}

function glOf(): WebGL2RenderingContext {
  return map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
}

/** Waits until the GPU has done what it was given */
function finishGpu(): void {
  const gl = glOf();
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
}

/** Draws one frame, and gives its time */
function drawFrame(): Promise<number> {
  return new Promise((resolve) => {
    map.once('render', () => {
      finishGpu();
      resolve(performance.now() - started);
    });
    map.triggerRepaint();
  });
}

/** One measurement run (the frames are drawn back to back with the camera at rest) */
async function runOrderBench(): Promise<OrderBenchStats> {
  for (let i = 0; i < 10; i++) await drawFrame();
  const times: number[] = [];
  for (let i = 0; i < frameCount; i++) times.push(await drawFrame());
  times.sort((a, b) => a - b);
  const at = (p: number): number => times[Math.min(times.length - 1, Math.floor(times.length * p))];
  const { used, reason, edgeCount } = draw.debug.terrain().drape;
  const gl = glOf();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    frames: times.length,
    p50: at(0.5),
    p90: at(0.9),
    worst: at(1),
    gpuBytes: gpuMemoryOf(map, customLayerIds)?.bytes ?? null,
    size: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    gpu: info && String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)),
    drape: { used, reason: String(reason), edgeCount },
  };
}

window.runOrderBench = runOrderBench;

window.orderReady = (async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    if (map.loaded()) resolve();
    else map.once('load', () => resolve());
  });
  map.addSource('dem', {
    type: 'raster-dem',
    tiles: [`${DEM_PROTOCOL}://{z}/{x}/{y}`],
    tileSize: 256,
    maxzoom: 12,
    encoding: 'terrarium',
  });
  map.setTerrain({ source: 'dem', exaggeration: 1 });

  entriesOf().forEach((rows, e) => {
    const id = `entry${e}`;
    if (asDatasets) {
      const features = rows.map((row, i) => ({ ...row, type: 'Feature', id: `${id}-${i}` }));
      draw.datasets.add({ id, rows: features as never });
      return;
    }
    draw.layers.create({ id, name: id } as never);
    draw.features.createMany(rows.map((row) => ({ ...row, layerId: id })) as never);
  });

  // Draw until every tile is in, the drape has settled on its index and nothing is left to do
  let settled = false;
  for (let i = 0; i < 400 && !settled; i++) {
    await drawFrame();
    settled =
      i > 30 && map.areTilesLoaded() && draw.debug.terrain().drape.used && !draw.hasPendingWork();
  }
  const { used, reason, edgeCount } = draw.debug.terrain().drape;
  if (!settled) throw new Error(`the drawing did not settle (drape: ${String(reason)})`);
  setStatus(
    `cuts=${cuts} entries=${entries} as=${asDatasets ? 'dataset' : 'layer'}\n` +
      `drape used=${used} (${String(reason)}) edges=${edgeCount}`,
  );
})();

window.orderReady.catch((error: unknown) => {
  window.orderError = error instanceof Error ? error.message : String(error);
  setStatus(`ERROR: ${window.orderError}`);
});
