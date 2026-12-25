// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures of the points of the rows
 *
 * - The table of their places writes the places that changed only, makes room for more pictures, and
 *   forgets the places of an atlas given up; its texture is in the ledger until it is disposed of
 * - A point with a picture is packed with the number of it, whatever its shape, and its chunk lists
 *   the pictures with the largest radius of each
 * - What the program draws, read from a canvas of headless Chromium (as `rows-turns-drawn.test.ts`
 *   does): the picture upright in place of the point, in the order of the rows, its colors blended
 *   as the picture is; the shape of the point while the picture is not there. The browser is the
 *   one playwright-core installs (`npx playwright-core install chromium-headless-shell`)
 */

import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PointStyle } from '../../../shared/types/style.js';
import { browserTimeout } from '../../../test-utils.js';
import { GpuLedger } from '../../gpu-ledger.js';
import { RowsDraft } from '../../layer/rows-draft.js';
import type { RowsToDraw } from '../../layer/rows-to-draw.js';
import { collectRow, RowStyleSlots, RowsStyles } from '../../layer/table-collect.js';
import { classifyRow, type RowClassifyContext } from '../../layer/table-partition.js';
import type { RetainedStyleResolver } from '../retained.js';
import { RowsPalette, readRowsInstance } from './rows-format.js';
import { RowsPictures } from './rows-pictures.js';

const f = Math.fround;

// === The table ===

/** A GL that keeps the textures made and the texels written into them */
function tableGL() {
  const live = new Map<object, { height: number; texels: Map<string, number[]> }>();
  const uploads: Array<{ x: number; y: number; width: number; height: number }> = [];
  let bound: object | null = null;
  const gl = {
    createTexture: () => {
      const texture = {};
      live.set(texture, { height: 0, texels: new Map() });
      return texture;
    },
    deleteTexture: (texture: object) => live.delete(texture),
    bindTexture: (_target: number, texture: object | null) => {
      bound = texture;
    },
    texStorage2D: (...[, , , , height]: number[]) => {
      const held = live.get(bound as object);
      if (held) held.height = height;
    },
    texParameteri: () => {},
    texSubImage2D: (...args: unknown[]) => {
      const [, , x, y, width, height] = args as number[];
      const values = args[8] as Float32Array;
      uploads.push({ x, y, width, height });
      for (let i = 0; i < width * height; i++) {
        const place = `${x + (i % width)},${y + Math.floor(i / width)}`;
        live.get(bound as object)?.texels.set(place, [...values.subarray(i * 4, i * 4 + 4)]);
      }
    },
  } as unknown as WebGL2RenderingContext;
  return { gl, live, uploads };
}

/** The place of a picture as its texture holds it: 128 pictures a line, two texels each */
function placeOf(table: ReturnType<typeof tableGL>, pictures: RowsPictures, number: number) {
  const { texels } = table.live.get(pictures.table) as { texels: Map<string, number[]> };
  const at = number - 1;
  const [x, y] = [(at % 128) * 2, Math.floor(at / 128)];
  return [...(texels.get(`${x},${y}`) ?? []), texels.get(`${x + 1},${y}`)?.[0]];
}

describe('the table of the places of the pictures', () => {
  const atlas = {} as WebGLTexture;

  it('is not there until a place is written, and leaves the ledger when it is disposed of', () => {
    const table = tableGL();
    const ledger = new GpuLedger();
    const pictures = new RowsPictures(table.gl, ledger, 'rows');
    expect(pictures.drawn).toBeNull();
    expect(table.live.size).toBe(0);
    pictures.write(atlas, [1, 2], [0, 0, 0.5, 0.25, 2, 0.5, 0, 1, 0.25, 1]);
    expect(pictures.drawn?.atlas).toBe(atlas);
    expect(pictures.drawn?.count).toBe(128);
    expect(placeOf(table, pictures, 1)).toEqual([0, 0, 0.5, 0.25, 2]);
    expect(placeOf(table, pictures, 2)).toEqual([0.5, 0, 1, 0.25, 1]);
    expect(ledger.rowBytesHeld).toBe(256 * 4 * 4);
    pictures.dispose();
    expect(pictures.drawn).toBeNull();
    expect(table.live.size).toBe(0);
    expect(ledger.rowBytesHeld).toBe(0);
  });

  it('writes the places that changed only', () => {
    const table = tableGL();
    const pictures = new RowsPictures(table.gl, new GpuLedger(), 'rows');
    const places = [0, 0, 0.1, 0.1, 1, 0.2, 0, 0.3, 0.1, 1, 0.4, 0, 0.5, 0.1, 0];
    pictures.write(atlas, [1, 2, 3], places);
    table.uploads.length = 0;
    pictures.write(atlas, [1, 2, 3], places);
    expect(table.uploads).toEqual([]);
    // The picture 3 arrives where it was said to be: its width by its height alone changes
    places[14] = 1.5;
    pictures.write(atlas, [1, 2, 3], places);
    expect(table.uploads).toEqual([{ x: 5, y: 0, width: 1, height: 1 }]);
    expect(placeOf(table, pictures, 3)).toEqual([f(0.4), 0, 0.5, f(0.1), 1.5]);
    // The pictures not given keep their places
    pictures.write(atlas, [3], [0, 0, 1, 1, 1]);
    expect(placeOf(table, pictures, 2)).toEqual([f(0.2), 0, f(0.3), f(0.1), 1]);
  });

  it('makes room for a larger number, and keeps the places written', () => {
    const table = tableGL();
    const ledger = new GpuLedger();
    const pictures = new RowsPictures(table.gl, ledger, 'rows');
    pictures.write(atlas, [128], [0, 0, 1, 1, 3]);
    pictures.write(atlas, [129], [0, 0, 0.5, 0.5, 4]);
    expect(pictures.count).toBe(256);
    expect(table.live.size).toBe(1);
    expect(placeOf(table, pictures, 128)).toEqual([0, 0, 1, 1, 3]);
    expect(placeOf(table, pictures, 129)).toEqual([0, 0, 0.5, 0.5, 4]);
    expect(ledger.rowBytesHeld).toBe(2 * 256 * 4 * 4);
  });

  it('forgets the places of an atlas given up', () => {
    const table = tableGL();
    const pictures = new RowsPictures(table.gl, new GpuLedger(), 'rows');
    pictures.write(atlas, [1, 2], [0, 0, 1, 1, 1, 0, 0, 1, 1, 2]);
    const other = {} as WebGLTexture;
    pictures.write(other, [2], [0, 0, 1, 1, 2]);
    expect(pictures.drawn?.atlas).toBe(other);
    expect(placeOf(table, pictures, 1)[4]).toBe(0);
    expect(placeOf(table, pictures, 2)[4]).toBe(2);
    pictures.clear();
    expect(pictures.drawn).toBeNull();
    expect(placeOf(table, pictures, 2)[4]).toBe(0);
  });
});

// === The packing ===

/** A point: its radius (CSS px), the number of its picture and its shape */
interface PicturedPoint {
  readonly radius: number;
  readonly picture: number;
  readonly shape?: string;
}

type Points = readonly PicturedPoint[];

const POINT_ROWS: RowsToDraw<Points> = {
  lengthOf: (points) => points.length,
  typeOf: () => 'Point',
  hasGeometry: () => true,
  geometryOf: (_points, row) => ({
    reader: {
      type: 'Point',
      depth: 0,
      coords: Float64Array.of(row, 0),
      stride: 2,
      offsets: [],
      vertexStart: (at) => at,
      position: () => [row, 0],
      coordinatesOf: () => [row, 0],
    },
    at: 0,
  }),
  boxOf: () => true,
  numberOf: () => undefined,
  attributeOf: () => undefined,
  styleNumberOf: (_points, row) => row,
  styleOf: (number) => ({ pointRadius: number }),
  styleEpochOf: () => 0,
  pictureNumberOf: (points, row) => points[row].picture,
  featureIdOf: () => undefined,
};

/** The styles of points, and what they are classified with */
function pointStyles(points: Points) {
  const resolver = {
    getPointStyle: ({ style }: { style: { pointRadius: number } }) => {
      const { radius, shape = 'square' } = points[style.pointRadius];
      const color = [1, 0, 0, 1];
      return {
        fillColor: color,
        fillOpacity: 1,
        size: radius * 2,
        strokeColor: color,
        strokeOpacity: 0,
        shape,
      };
    },
  } as unknown as RetainedStyleResolver & { getPointStyle(): PointStyle };
  const slots = new RowStyleSlots(resolver, POINT_ROWS, undefined, (own) => own);
  const palette = new RowsPalette();
  const rowsStyles = new RowsStyles(slots, palette, 2, POINT_ROWS);
  const classify = {
    rows: POINT_ROWS,
    slots,
    customTypes: new Map(),
    companions: { any: () => false },
    document: {},
    sampleOfRow: () => undefined,
  } as unknown as Omit<RowClassifyContext<Points>, 'oneDraw'>;
  return { slots, palette, rowsStyles, classify };
}

describe('the packing of the points with a picture', () => {
  it('writes the number of the picture, and lists those of the chunk with their radii', () => {
    const points: Points = [
      { radius: 4, picture: 2 },
      { radius: 9, picture: 0 },
      { radius: 6, picture: 2 },
      { radius: 5, picture: 7 },
    ];
    const { slots, palette, rowsStyles } = pointStyles(points);
    const draft = new RowsDraft(points.length, 0, undefined, palette);
    const context = { rows: POINT_ROWS, slots, rowsStyles };
    points.forEach((_, row) => {
      collectRow(points, row, row, draft, [0, 0], context);
    });
    const data = draft.finish([0, 0], palette);
    expect(points.map((_, row) => readRowsInstance(data.instances, row).t0)).toEqual([2, 0, 2, 7]);
    expect(data.pictures).toEqual({
      numbers: Int32Array.of(2, 7),
      radii: Float32Array.of(6, 5),
    });
  });

  it('lists nothing for points without a picture', () => {
    const points: Points = [{ radius: 4, picture: 0 }];
    const { slots, palette, rowsStyles } = pointStyles(points);
    const draft = new RowsDraft(1, 0, undefined, palette);
    collectRow(points, 0, 0, draft, [0, 0], { rows: POINT_ROWS, slots, rowsStyles });
    expect(draft.finish([0, 0], palette).pictures).toBeNull();
  });

  it('puts a point of a shape drawn at once in a chunk, as a circle, for its picture only', () => {
    const points: Points = [
      { radius: 4, picture: 1, shape: 'a shape of an extension' },
      { radius: 4, picture: 0, shape: 'a shape of an extension' },
      { radius: 4, picture: 1 },
    ];
    const { slots, palette, rowsStyles, classify } = pointStyles(points);
    const kinds = (oneDraw: boolean) =>
      points.map((_, row) => classifyRow(points, row, { ...classify, oneDraw }));
    expect(kinds(true)).toEqual(['rows', 'immediate', 'rows']);
    expect(kinds(false)).toEqual(['immediate', 'immediate', 'point-square']);
    const draft = new RowsDraft(points.length, 0, undefined, palette);
    const context = { rows: POINT_ROWS, slots, rowsStyles };
    points.forEach((_, row) => {
      collectRow(points, row, row, draft, [0, 0], context);
    });
    expect(draft.instanceCount).toBe(2);
    // The code of the shape: a circle, then the square of the point itself
    const shapeOf = (row: number) => palette.values[draft.rowStyle[row] * 16 + 10];
    expect([shapeOf(0), shapeOf(2)]).toEqual([0, 1]);
    // The style of the circle is given back with its last row
    draft.releaseStyles();
    expect(rowsStyles.size).toBe(0);
  });
});

// === The drawing ===

/** What a row of the page draws */
type PageRow = { kind: 'point'; picture: number } | { kind: 'fill' };

/** A chunk about the center of the canvas: every row covers it */
interface Shot {
  rows: PageRow[];
  /** The width by the height of the picture 1 (0: not there yet; null: no pictures are given) */
  aspect: number | null;
  /** The factor of the sizes (the points have a radius of 32 px) */
  scale?: number;
  opacity?: number;
  /** Where the points are, in degrees north of the center (the center when omitted) */
  north?: number;
  /** How much the w of the clip position grows by degree north (0 when omitted: seen from above) */
  tilt?: number;
  /** The whole picture is red: taken from within its upper left */
  red?: boolean;
}

/** The modules the page draws with */
interface PageModules {
  RowsRenderer: typeof import('./rows-renderer.js').RowsRenderer;
  RowsPalette: typeof import('./rows-format.js').RowsPalette;
  RowsPictures: typeof import('./rows-pictures.js').RowsPictures;
  RowsDraft: typeof import('../../layer/rows-draft.js').RowsDraft;
  GpuLedger: typeof import('../../gpu-ledger.js').GpuLedger;
  calculateOffsetUniforms: typeof import('../../shaders/helpers.js').calculateOffsetUniforms;
}

type PageWindow = Window & { pictureModules: PageModules; shoot: (shot: Shot) => number[] };

/** The side of the canvas (px) */
const SIZE = 128;

let browser: Browser | null = null;
let page: Page;

/** Bundles the modules the page draws with, as one script */
async function bundle(): Promise<string> {
  const modules = {
    RowsRenderer: './rows-renderer.ts',
    RowsPalette: './rows-format.ts',
    RowsPictures: './rows-pictures.ts',
    RowsDraft: '../../layer/rows-draft.ts',
    GpuLedger: '../../gpu-ledger.ts',
    calculateOffsetUniforms: '../../shaders/helpers.ts',
  };
  const entry = 'virtual-pictures-page';
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'pictures-page',
        resolveId: (id) => (id.endsWith(entry) ? entry : undefined),
        load: (id) =>
          id === entry
            ? Object.entries(modules)
                .map(([name, path]) => {
                  const file = fileURLToPath(new URL(path, import.meta.url));
                  return `export { ${name} } from ${JSON.stringify(file)};`;
                })
                .join('\n')
            : undefined,
      },
    ],
    build: {
      write: false,
      minify: false,
      lib: { entry, formats: ['iife'], name: 'pictureModules', fileName: 'pictures' },
    },
  });
  for (const output of Array.isArray(result) ? result : [result]) {
    if (!('output' in output)) continue;
    for (const chunk of output.output) if (chunk.type === 'chunk') return chunk.code;
  }
  throw new Error('no script was bundled');
}

/** Makes the canvas, the renderer and `shoot` on the page (runs there) */
function setUp(size: number): void {
  const w = window as unknown as PageWindow;
  const M = w.pictureModules;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const gl = canvas.getContext('webgl2', {
    antialias: false,
    preserveDrawingBuffer: true,
  }) as WebGL2RenderingContext;
  const ledger = new M.GpuLedger();
  const renderer = new M.RowsRenderer(gl, ledger);
  const made = renderer.ensureShader({
    variantName: 'mercator',
    vertexShaderPrelude: `uniform mat4 u_projection_matrix;
vec4 projectTile(vec2 p) { return u_projection_matrix * vec4(p, 0.0, 1.0); }
vec4 projectTileWithElevation(vec2 p, float z) { return u_projection_matrix * vec4(p, z, 1.0); }`,
    define: '',
  });
  if (!made) throw new Error('the program of the rows could not be made');

  // The atlas: 64 x 32 texels, the picture 1 on its right half. The upper left of the picture is
  // red, its upper right green at half its opacity (its color multiplied by it), its lower left
  // blue, its lower right clear. The left half is white: a picture taken from there is seen
  const atlas = gl.createTexture() as WebGLTexture;
  gl.bindTexture(gl.TEXTURE_2D, atlas);
  const texels = new Uint8Array(64 * 32 * 4).fill(255);
  for (let y = 0; y < 32; y++) {
    for (let x = 32; x < 64; x++) {
      const left = y < 16 ? [255, 0, 0, 255] : [0, 0, 255, 255];
      const right = y < 16 ? [0, 128, 0, 128] : [0, 0, 0, 0];
      texels.set(x < 48 ? left : right, (y * 64 + x) * 4);
    }
  }
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 32, 0, gl.RGBA, gl.UNSIGNED_BYTE, texels);
  for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
    gl.texParameteri(gl.TEXTURE_2D, name, gl.LINEAR);
  }
  for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
    gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
  }

  // The whole canvas is 0.004 of the Mercator plane, about its center
  const s = 500;
  w.shoot = ({ rows, aspect, scale = 1, opacity = 1, north = 0, tilt = 0, red = false }) => {
    // The w is 1 at the center, and grows to the north
    const perDegree = -360 * tilt;
    const w0 = 1 - perDegree / 2;
    const matrix = [s, 0, 0, 0, 0, -s, 0, perDegree, 0, 0, 0.1, 0, -s / 2, s / 2, 0, w0];
    const projectionData = {
      mainMatrix: matrix,
      tileMercatorCoords: [0, 0, 1, 1],
      clippingPlane: [0, 0, 0, 0],
      projectionTransition: 0,
      fallbackMatrix: matrix,
    } as unknown as import('maplibre-gl').ProjectionData;
    renderer.setOffsetUniforms(M.calculateOffsetUniforms([0, 0], matrix));
    const palette = new M.RowsPalette();
    const draft = new M.RowsDraft(rows.length, 0, undefined, palette);
    rows.forEach((row, at) => {
      // A point: yellow, a circle of 32 px. A fill: black, half opaque
      const values = new Float32Array(16);
      values.set(row.kind === 'point' ? [1, 1, 0, 1, 1, 1, 0, 1, 32, 0, 0] : [0, 0, 0, 0.5]);
      const style = palette.add(values);
      draft.setRowStyle(at, style);
      draft.rowStyles[at * 4] = style;
      draft.part(0, null);
      if (row.kind === 'point') {
        if (row.picture > 0) draft.picture(row.picture, 32);
        draft.instance(0, at, draft.coord(0, north), -1, -1, -1, 0, row.picture);
      } else {
        const c = [
          [-1, -1],
          [1, -1],
          [-1, 1],
          [1, 1],
        ].map(([x, y]) => draft.coord(x, y));
        draft.instance(3, at, c[0], c[1], c[2], c[2]);
        draft.instance(3, at, c[1], c[2], c[3], c[3]);
      }
      draft.rowFirst[at + 1] = draft.instanceCount;
      draft.coordFirst[at + 1] = draft.coordCount;
    });
    const chunk = renderer.createChunk(draft.finish([0, 0], palette));
    renderer.flushUploads();

    const state = gl.createTexture() as WebGLTexture;
    gl.bindTexture(gl.TEXTURE_2D, state);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const { RED_INTEGER, UNSIGNED_SHORT } = gl;
    const bits = new Uint16Array(128);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, 128, 1, 0, RED_INTEGER, UNSIGNED_SHORT, bits);

    const pictures = new M.RowsPictures(gl, ledger, 'rows');
    if (aspect !== null)
      pictures.write(atlas, [1], red ? [0.55, 0.1, 0.7, 0.4, aspect] : [0.5, 0, 1, 1, aspect]);

    gl.viewport(0, 0, size, size);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const drawn = renderer.drawRange(
      chunk,
      0,
      rows.length,
      10,
      projectionData,
      { texture: state } as unknown as import('../row-state.js').RowStateTexture,
      { scale, opacity } as import('../draw-factors.js').RetainedDrawFactors,
      false,
      false,
      undefined,
      undefined,
      pictures.drawn,
    );
    if (!drawn) throw new Error('the chunk was not drawn');
    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    pictures.dispose();
    renderer.disposeChunk(chunk);
    renderer.retirePalette(palette);
    gl.deleteTexture(state);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`GL error ${error}`);
    return [...pixels];
  };
}

/** Draws on the page, and reads the color at a place from the center (px, up the screen) */
async function shoot(shot: Shot): Promise<(x: number, y: number) => number[]> {
  const pixels = await page.evaluate((s) => (window as unknown as PageWindow).shoot(s), shot);
  return (x, y) => {
    const at = ((SIZE / 2 + y) * SIZE + SIZE / 2 + x) * 4;
    return pixels.slice(at, at + 3);
  };
}

/** Whether a color is another to 2 levels a channel */
function expectColor(color: number[], wanted: number[]): void {
  const apart = Math.max(...color.map((level, i) => Math.abs(level - wanted[i])));
  expect(apart, `${color} is not ${wanted}`).toBeLessThanOrEqual(2);
}

const WHITE = [255, 255, 255];
const YELLOW = [255, 255, 0];
const PICTURED: PageRow = { kind: 'point', picture: 1 };
const FILL: PageRow = { kind: 'fill' };

describe('what the program draws of the pictures', () => {
  beforeAll(async () => {
    try {
      browser = await chromium.launch({
        args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
      });
    } catch (error) {
      throw new Error(
        `Headless Chromium could not be started. Install it with ` +
          `\`npx playwright-core install chromium-headless-shell\`.\n${String(error)}`,
      );
    }
    page = await browser.newPage();
    page.setDefaultTimeout(browserTimeout(60_000));
    await page.addScriptTag({ content: await bundle() });
    await page.evaluate(setUp, SIZE);
    // The software GL compiles the program at its first draw
    await shoot({ rows: [PICTURED], aspect: 1 });
  }, browserTimeout(120_000));

  afterAll(async () => {
    await browser?.close();
  });

  it('is the picture upright, as high as the point is wide, its clear parts seen through', async () => {
    const at = await shoot({ rows: [PICTURED], aspect: 1 });
    expectColor(at(-24, 24), [255, 0, 0]);
    // Green at half its opacity over white: neither darkened nor lightened by the alpha
    expectColor(at(24, 24), [127, 255, 127]);
    expectColor(at(-24, -24), [0, 0, 255]);
    expectColor(at(24, -24), WHITE);
    // The corners of the picture are out of the circle of the point; past its edges nothing is
    expectColor(at(-31, 31), [255, 0, 0]);
    expectColor(at(-34, 24), WHITE);
    expectColor(at(-24, 34), WHITE);
  });

  it('is as wide as the picture is by its height', async () => {
    const at = await shoot({ rows: [PICTURED], aspect: 1.5 });
    expectColor(at(-46, 24), [255, 0, 0]);
    expectColor(at(-50, 24), WHITE);
    expectColor(at(-24, 34), WHITE);
  });

  it('follows the size and the opacity of the drawing', async () => {
    const at = await shoot({ rows: [PICTURED], aspect: 1, scale: 0.5, opacity: 0.5 });
    expectColor(at(-12, 12), [255, 127, 127]);
    expectColor(at(-18, 12), WHITE);
  });

  it('is smaller the farther it is on a pitched map, by half of the perspective', async () => {
    // The point is at 0.2 degrees north, where the w is 2: 8.9 px up the screen from the center,
    // its picture 3 / 4 of its size
    const at = await shoot({ rows: [PICTURED], aspect: 1, north: 0.2, tilt: 5, red: true });
    const heights = Array.from({ length: SIZE }, (_, i) => i - SIZE / 2).filter(
      (y) => at(0, y)[1] < 128,
    );
    expect(heights.length).toBeGreaterThanOrEqual(47);
    expect(heights.length).toBeLessThanOrEqual(49);
    expect((heights[0] + (heights.at(-1) as number)) / 2).toBeCloseTo(8.4, 0);
  });

  it('is a pixel, fainter by as much, when it is smaller than a pixel', async () => {
    // Half a pixel high and wide: a quarter of the ink of a pixel, wherever it falls
    const at = await shoot({ rows: [PICTURED], aspect: 1, scale: 1 / 128, red: true });
    let ink = 0;
    for (let y = -3; y < 3; y++) for (let x = -3; x < 3; x++) ink += 255 - at(x, y)[1];
    expect(Math.abs(ink - 255 / 4)).toBeLessThanOrEqual(2);
  });

  it('is under the rows after it, and over those before it', async () => {
    const under = await shoot({ rows: [PICTURED, FILL], aspect: 1 });
    expectColor(under(-24, 24), [127, 0, 0]);
    const over = await shoot({ rows: [FILL, PICTURED], aspect: 1 });
    expectColor(over(-24, 24), [255, 0, 0]);
    expectColor(over(24, -24), [127, 127, 127]);
  });

  it('is the point in its shape while the picture is not there', async () => {
    const waiting = await shoot({ rows: [PICTURED], aspect: 0 });
    const none = await shoot({ rows: [PICTURED], aspect: null });
    // A number the table has no room for, and a point without a picture in a chunk with some
    const past = await shoot({ rows: [{ kind: 'point', picture: 129 }], aspect: 1 });
    const plain = await shoot({ rows: [PICTURED, { kind: 'point', picture: 0 }], aspect: 1 });
    for (const at of [waiting, none, past, plain]) {
      expectColor(at(0, 0), YELLOW);
      expectColor(at(20, 20), YELLOW);
    }
    for (const at of [waiting, none, past]) expectColor(at(-31, 31), WHITE);
  });
});
