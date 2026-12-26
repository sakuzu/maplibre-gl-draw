// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A known terrain for the end-to-end tests, served without the network
 *
 * The elevation tiles are made in the page: a `raster-dem` source reads them through a
 * protocol registered with maplibre, and each tile is drawn with the terrarium encoding into an
 * OffscreenCanvas and handed over as a PNG. The surface is a steep peak on a tilted plane, so
 * reading the DEM half a pixel off moves the elevation by meters, not by rounding. A flat
 * surface at 0 m is there too, for what must look the same with the terrain as without it, and
 * a rough one, for what the fine relief of real elevation tiles must not disturb.
 *
 * It runs in the page (it is bundled into `page-entry.ts`).
 */

import type * as MapLibre from 'maplibre-gl';

/** The protocol the elevation tiles are read through */
const PROTOCOL = 'e2e-dem';

/** The source id of the terrain */
export const TEST_DEM_SOURCE = 'e2e-dem';

/** The deepest zoom of the elevation tiles */
const DEM_MAX_ZOOM = 12;

/** The deepest zoom of the elevation tiles of the rough terrain (as fine as real ones get) */
const ROUGH_DEM_MAX_ZOOM = 16;

/** The side of an elevation tile in pixels */
const DEM_TILE_SIZE = 256;

/** The top of the peak */
export const TEST_PEAK: readonly [number, number] = [138.73, 35.36];

/**
 * The elevation of the test terrain in meters (before the exaggeration)
 *
 * A Gaussian peak of 3000 m with a spread of about 1.5 km on a plane that rises 200 m per
 * kilometer to the east, crossed by ridges 40 m high and a few hundred meters apart. Its
 * steepest slope is above 1, so half a DEM pixel (about 15 m at the zoom the tests use) moves
 * the elevation by more than ten meters, and the ridges make a coarser DEM tile of the same
 * place differ from a finer one by meters.
 */
export function testElevation(lng: number, lat: number): number {
  const kmPerDegLat = 111.32;
  const kmPerDegLng = kmPerDegLat * Math.cos((TEST_PEAK[1] * Math.PI) / 180);
  const dx = (lng - TEST_PEAK[0]) * kmPerDegLng;
  const dy = (lat - TEST_PEAK[1]) * kmPerDegLat;
  const peak = 3000 * Math.exp(-(dx * dx + dy * dy) / (2 * 1.5 * 1.5));
  const ridges = 40 * Math.sin((dx * 2 * Math.PI) / 0.35) * Math.sin((dy * 2 * Math.PI) / 0.45);
  return 1000 + peak + 200 * dx + ridges;
}

/**
 * The elevation of the rough terrain in meters
 *
 * Low hills a kilometer or two apart, and on them a height of its own, within a meter, for
 * every pixel of the deepest tiles (about 2 m on the ground). `x` and `y` are in those pixels.
 */
function roughElevation(x: number, y: number): number {
  const hills = 60 * Math.sin(x / 125) + 60 * Math.sin(y / 110);
  const random = Math.sin(Math.floor(x) * 12.9898 + Math.floor(y) * 78.233) * 43758.5453;
  return 500 + hills + (random - Math.floor(random) - 0.5);
}

/**
 * The elevation of the stepped terrain in meters
 *
 * Flat ground in terraces about 70 m wide, with banks of 8 m between them that rise and fall in
 * turn, each a pixel of the deepest tiles wide.
 */
function steppedElevation(x: number, y: number): number {
  const terrace = Math.floor((x + 2 * y) / 80);
  return 500 + 8 * (((terrace % 2) + 2) % 2);
}

/** The rows after which the banked and the ridged terrains repeat (whole elevation tiles) */
export const BANKED_PERIOD = 5 * DEM_TILE_SIZE;

/** A row of the banked terrain beside a bank, at a tile border and away from any */
export const BANKED_ROWS = { atBorder: 0, awayFromBorders: 740 } as const;

/**
 * The elevation of the banked terrain in meters
 *
 * Flat ground with banks of 8 m along the rows of the deepest tiles. The ground is raised from 4
 * rows before each of `BANKED_ROWS` on, so the same ground lies across a tile border and away
 * from any.
 */
function bankedElevation(_x: number, y: number): number {
  const row = Math.floor(y) % BANKED_PERIOD;
  const raised = Object.values(BANKED_ROWS).some(
    (from) => (row - (from - 4) + BANKED_PERIOD) % BANKED_PERIOD < 300,
  );
  return raised ? 508 : 500;
}

/** The row of the crest of a round ridge of the ridged terrain */
export const RIDGED_CREST = 45;

/**
 * The elevation of the ridged terrain in meters
 *
 * Round ridges along the rows, 30 rows apart, on ground that rises to the south.
 */
function ridgedElevation(_x: number, y: number): number {
  const row = ((y + BANKED_PERIOD / 2) % BANKED_PERIOD) - BANKED_PERIOD / 2;
  const rise = 0.45 * Math.max(-80, Math.min(80, row - 50));
  return 500 + rise + 6.6 * Math.cos(((row - RIDGED_CREST) * 2 * Math.PI) / 30);
}

/** The terrains as fine as real ones get, by their name */
const FINE_SURFACES = {
  rough: roughElevation,
  stepped: steppedElevation,
  banked: bankedElevation,
  ridged: ridgedElevation,
} as const;

/** The surfaces the elevation tiles are of */
type Surface = 'peak' | 'flat' | keyof typeof FINE_SURFACES;

/** Whether a surface is one of the fine terrains */
function isFine(surface: Surface): surface is keyof typeof FINE_SURFACES {
  return surface in FINE_SURFACES;
}

/** The longitude and latitude of a point of a tile (fractions of the tile) */
function tilePointToLngLat(z: number, x: number, y: number, fx: number, fy: number): number[] {
  const n = 2 ** z;
  const lng = ((x + fx) / n) * 360 - 180;
  const my = Math.PI * (1 - (2 * (y + fy)) / n);
  const lat = (Math.atan(Math.sinh(my)) * 180) / Math.PI;
  return [lng, lat];
}

/**
 * One elevation tile as a terrarium PNG
 *
 * @param surface The peak, the flat terrain (0 m everywhere) or one of the fine ones
 */
async function renderTile(z: number, x: number, y: number, surface: Surface): Promise<ArrayBuffer> {
  const size = DEM_TILE_SIZE;
  const elevationAt = (i: number, j: number): number => {
    if (surface === 'flat') return 0;
    if (isFine(surface)) {
      const scale = 2 ** (ROUGH_DEM_MAX_ZOOM - z);
      return FINE_SURFACES[surface]((x * size + i + 0.5) * scale, (y * size + j + 0.5) * scale);
    }
    const [lng, lat] = tilePointToLngLat(z, x, y, (i + 0.5) / size, (j + 0.5) / size);
    return testElevation(lng, lat);
  };
  const pixels = new Uint8ClampedArray(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      // A DEM pixel describes the cell centred on it
      const v = elevationAt(i, j) + 32768;
      const o = (j * size + i) * 4;
      pixels[o] = Math.floor(v / 256);
      pixels[o + 1] = Math.floor(v) % 256;
      pixels[o + 2] = Math.floor((v - Math.floor(v)) * 256);
      pixels[o + 3] = 255;
    }
  }
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no 2d context for the elevation tiles');
  context.putImageData(new ImageData(pixels, size, size), 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return blob.arrayBuffer();
}

/** Registers the protocol of the elevation tiles (once per page) */
export function installTestDem(maplibregl: typeof MapLibre): void {
  maplibregl.addProtocol(PROTOCOL, async (params) => {
    const match = /^e2e-dem:\/\/(?:(flat|rough|stepped|banked|ridged)\/)?(\d+)\/(\d+)\/(\d+)$/.exec(
      params.url,
    );
    if (!match) throw new Error(`unexpected elevation tile ${params.url}`);
    const [z, x, y] = match.slice(2).map(Number);
    return { data: await renderTile(z, x, y, (match[1] as Surface | undefined) ?? 'peak') };
  });
}

/** The options of the test terrain */
export interface TestTerrainOptions {
  /**
   * A flat terrain at 0 m instead of the peak, for what must look the same as without the
   * terrain (the widths of the lines)
   */
  flat?: boolean;
  /**
   * Low hills with a fine relief on them, read from tiles as deep as zoom 16, for what is drawn
   * at a high zoom
   */
  rough?: boolean;
  /** Flat terraces with banks between them, read from tiles as deep as zoom 16 */
  stepped?: boolean;
  /** Flat ground with banks along the rows, read from tiles as deep as zoom 16 (`BANKED_ROWS`) */
  banked?: boolean;
  /** Round ridges along the rows, read from tiles as deep as zoom 16 (`RIDGED_CREST`) */
  ridged?: boolean;
}

/**
 * Puts the test terrain on a map and waits until every tile of it has arrived
 *
 * @param exaggeration The vertical exaggeration of the terrain
 */
export async function addTestTerrain(
  map: MapLibre.Map,
  exaggeration: number,
  options: TestTerrainOptions = {},
): Promise<void> {
  const names = ['flat', 'rough', 'stepped', 'banked', 'ridged'] as const;
  const surface: Surface = names.find((name) => options[name]) ?? 'peak';
  map.addSource(TEST_DEM_SOURCE, {
    type: 'raster-dem',
    tiles: [`${PROTOCOL}://${surface === 'peak' ? '' : `${surface}/`}{z}/{x}/{y}`],
    tileSize: DEM_TILE_SIZE,
    maxzoom: isFine(surface) ? ROUGH_DEM_MAX_ZOOM : DEM_MAX_ZOOM,
    encoding: 'terrarium',
  });
  map.setTerrain({ source: TEST_DEM_SOURCE, exaggeration });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the terrain did not load')), 20_000);
    map.once('idle', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
