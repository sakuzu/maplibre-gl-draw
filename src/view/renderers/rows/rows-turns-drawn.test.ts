// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the program of the rows draws of the turns of the parts, read from a canvas
 *
 * Small chunks are drawn by `RowsRenderer` on the WebGL2 of headless Chromium. The colors are added
 * up, so a fragment two passes both draw, or neither does, shows in the sums.
 *
 * - Across the antimeridian, the two sides add up to the whole, to the pixel, and a fill parts at
 *   the line, still and moved by a set of motion; a point exactly on the line is drawn by the
 *   eastern pass alone. The chunk is drawn on the turn 1, with parts packed on the turns 0 and -1,
 *   and is where the same rows are drawn packed where they are seen
 * - On a frame drawn once, the rows packed on every turn a tag holds are drawn as on the turn 0,
 *   still and moved, solid, dashed and in stations
 *
 * The chunks are drawn by the program with dashes, but for one scene of the two sides drawn by the
 * one without them: the software GL takes seconds to compile each. `rows-turns.test.ts` reads the
 * text of both.
 *
 * The projection of the page is a matrix over the Mercator plane, in place of the prelude of
 * maplibre (`rows-uniform-count.test.ts` links the program with those). The browser is the one
 * playwright-core installs (`npx playwright-core install chromium-headless-shell`).
 */

import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TransformOperation } from '../../../shared/types/model.js';
import { browserTimeout } from '../../../test-utils.js';

type LngLat = [number, number];
type Kind = 'point' | 'line' | 'dash' | 'outline' | 'fill';

/** A row of one part, its coordinates before its turn is added */
interface TurnedRow {
  kind: Kind;
  points: LngLat[];
  k: number;
}

/** A chunk of rows, and the draws of it onto one cleared canvas */
interface Shot {
  rows: TurnedRow[];
  origin: LngLat;
  center: LngLat;
  zoom: number;
  /** The draws, one after the other: without a pass when it is null */
  draws: Array<{ t: number; mode: 'copies' | 'once'; side: -1 | 0 | 1; shift: number } | null>;
  /** The operation the set of motion of every row has (none when omitted) */
  operation?: TransformOperation;
  /** Whether the chunk is drawn by the program without dashes (it has no dashed row) */
  plain?: boolean;
  /** Whether the segments are drawn in stations along the Mercator plane */
  stations?: boolean;
}

/** The modules the page draws with */
interface PageModules {
  RowsRenderer: typeof import('./rows-renderer.js').RowsRenderer;
  RowsPalette: typeof import('./rows-format.js').RowsPalette;
  RowsDraft: typeof import('../../layer/rows-draft.js').RowsDraft;
  GpuLedger: typeof import('../../gpu-ledger.js').GpuLedger;
  TerrainContext: typeof import('../../terrain/context.js').TerrainContext;
  MotionUniformValues: typeof import('../row-motion.js').MotionUniformValues;
  calculateOffsetUniforms: typeof import('../../shaders/helpers.js').calculateOffsetUniforms;
}

type PageWindow = Window & { rowsModules: PageModules; shoot: (shot: Shot) => string };

/** The side of the canvas (px) */
const SIZE = 256;

const f = Math.fround;

let browser: Browser | null = null;
let page: Page;

/** Bundles the modules the page draws with, as one script */
async function bundle(): Promise<string> {
  const modules = {
    RowsRenderer: './rows-renderer.ts',
    RowsPalette: './rows-format.ts',
    RowsDraft: '../../layer/rows-draft.ts',
    GpuLedger: '../../gpu-ledger.ts',
    TerrainContext: '../../terrain/context.ts',
    MotionUniformValues: '../row-motion.ts',
    calculateOffsetUniforms: '../../shaders/helpers.ts',
  };
  const entry = 'virtual-rows-page';
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'rows-page',
        // (vite gives the entry as a path under its root)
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
      lib: { entry, formats: ['iife'], name: 'rowsModules', fileName: 'rows' },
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
  const M = w.rowsModules;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const gl = canvas.getContext('webgl2', {
    antialias: false,
    preserveDrawingBuffer: true,
  }) as WebGL2RenderingContext;
  const terrain = new M.TerrainContext();
  const renderer = new M.RowsRenderer(gl, new M.GpuLedger(), terrain);
  const made = renderer.ensureShader({
    variantName: 'mercator',
    vertexShaderPrelude: `uniform mat4 u_projection_matrix;
vec4 projectTile(vec2 p) { return u_projection_matrix * vec4(p, 0.0, 1.0); }
vec4 projectTileWithElevation(vec2 p, float z) { return u_projection_matrix * vec4(p, z, 1.0); }`,
    define: '',
  });
  if (!made) throw new Error('the program of the rows could not be made');

  const mercator = ([lng, lat]: LngLat): LngLat => {
    const s = Math.sin((lat * Math.PI) / 180);
    return [(lng + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
  };
  /** The camera about a center, for the copy of the world moved by a shift */
  const cameraOf = (center: LngLat, zoom: number, shift: number) => {
    const scale = (1024 * 2 ** zoom) / size;
    const [x, y] = mercator([Math.fround(center[0]), Math.fround(center[1])]);
    const left = -scale * (x - shift / 360);
    const matrix = [scale, 0, 0, 0, 0, -scale, 0, 0, 0, 0, 0.1, 0, left, scale * y, 0, 1];
    return {
      projectionData: {
        mainMatrix: matrix,
        tileMercatorCoords: [0, 0, 1, 1],
        clippingPlane: [0, 0, 0, 0],
        projectionTransition: 0,
        fallbackMatrix: matrix,
      } as unknown as import('maplibre-gl').ProjectionData,
      offsetUniforms: M.calculateOffsetUniforms([center[0] - shift, center[1]], matrix),
      terrainState: terrain.renderState,
    };
  };
  /** The four texels of the style of each kind, the widths fixed on the screen */
  const styles: Record<Kind, number[]> = {
    point: [1, 0.2, 0.2, 0.5, 0.2, 0.2, 1, 0.5, 9, 3],
    line: [0.2, 0.6, 0.2, 0.5, 0, -7, 7, 0],
    dash: [0.6, 0.2, 0.6, 0.5, 0, -6, 6, 1],
    outline: [0, 0, 0, 0, 0.2, 0.4, 0.8, 0.5, 0, -5, 5, 0],
    fill: [0.8, 0.5, 0.2, 0.4],
  };

  w.shoot = (shot) => {
    const palette = new M.RowsPalette();
    const draft = new M.RowsDraft(shot.rows.length, 0, undefined, palette);
    draft.dashed = !shot.plain;
    if (shot.stations) draft.lines.surface = true;
    shot.rows.forEach(({ kind, points, k }, row) => {
      const values = new Float32Array(16);
      values.set(styles[kind]);
      const style = palette.add(values);
      draft.setRowStyle(row, style);
      draft.rowStyles[row * 4] = style;
      draft.part(k, null);
      const c = points.map(([x, y]) =>
        draft.coord(x + 360 * k - shot.origin[0], y - shot.origin[1]),
      );
      const n = c.length;
      if (kind === 'point') {
        draft.instance(0, row, c[0], -1, -1, -1);
      } else if (kind === 'line' || kind === 'dash') {
        let longest = 0;
        for (let i = 0; i + 1 < n; i++) {
          const [a, b] = [mercator(points[i]), mercator(points[i + 1])];
          longest = Math.max(longest, Math.hypot(b[0] - a[0], b[1] - a[1]));
        }
        draft.lines.maxSegmentMercator = Math.max(draft.lines.maxSegmentMercator, longest);
        for (let i = 0; i + 1 < n; i++) {
          const before = i > 0 ? c[i - 1] : -1;
          const next = i + 2 < n ? c[i + 2] : -1;
          draft.instance(1, row, before, c[i], c[i + 1], next, 0, 0, longest);
        }
      } else if (kind === 'outline') {
        for (let i = 0; i < n; i++) {
          draft.instance(2, row, c[(i + n - 1) % n], c[i], c[(i + 1) % n], c[(i + 2) % n]);
        }
      } else {
        for (let i = 1; i + 1 < n; i++) draft.instance(3, row, c[0], c[i], c[i + 1], c[i + 1]);
      }
      draft.rowFirst[row + 1] = draft.instanceCount;
      draft.coordFirst[row + 1] = draft.coordCount;
    });
    const chunk = renderer.createChunk(draft.finish(shot.origin, palette));
    renderer.flushUploads();

    // The state of the rows: in the set of motion 1 when they are moved
    const state = gl.createTexture() as WebGLTexture;
    gl.bindTexture(gl.TEXTURE_2D, state);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const bits = new Uint16Array(128).fill(shot.operation ? 2 : 0);
    const { RED_INTEGER, UNSIGNED_SHORT } = gl;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, 128, 1, 0, RED_INTEGER, UNSIGNED_SHORT, bits);

    const base = cameraOf(shot.center, shot.zoom, 0);
    const center = base.offsetUniforms.centerLngLat as LngLat;
    let motion: import('./rows-uniforms.js').RowsMotion | undefined;
    if (shot.operation) {
      const values = new M.MotionUniformValues();
      values.writeSet(1, shot.operation, center, shot.rows[0].points[0]);
      motion = { sets: 2, shapes: 2, dashed: 2, values };
    }
    terrain.globeGrids = shot.stations ? { fill: 1 / 64, line: 1 / 64 } : null;

    // The colors added up, a fifth of each
    gl.viewport(0, 0, size, size);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendColor(0, 0, 0, 0.2);
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE);
    for (const draw of shot.draws) {
      const copy = cameraOf(shot.center, shot.zoom, draw?.shift ?? 0);
      renderer.setOffsetUniforms(copy.offsetUniforms);
      const from = shot.origin[0] + 360 * (draw?.t ?? 0);
      const drawn = renderer.drawRange(
        chunk,
        0,
        shot.rows.length,
        shot.zoom,
        copy.projectionData,
        { texture: state } as unknown as import('../row-state.js').RowStateTexture,
        undefined,
        false,
        false,
        motion,
        draw
          ? {
              origin: [from, shot.origin[1]],
              mode: draw.mode,
              b: draw.side ? from - 180 : 0,
              kMinusB: draw.side ? center[0] - 180 : 0,
              side: draw.side,
              baseCamera: base,
            }
          : undefined,
      );
      if (!drawn) throw new Error('the chunk was not drawn');
    }
    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    renderer.disposeChunk(chunk);
    renderer.retirePalette(palette);
    gl.deleteTexture(state);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`GL error ${error}`);
    let text = '';
    for (let i = 0; i < pixels.length; i += 8192) {
      text += String.fromCharCode(...pixels.subarray(i, i + 8192));
    }
    return btoa(text);
  };
}

/** Draws on the page, and gives the pixels of the canvas */
async function shoot(shot: Shot): Promise<Buffer> {
  const text = await page.evaluate((s) => (window as unknown as PageWindow).shoot(s), shot);
  return Buffer.from(text, 'base64');
}

/** The box of the pixels something is drawn on, and their number */
function inkOf(pixels: Buffer): { box: [number, number, number, number]; count: number } {
  const box: [number, number, number, number] = [SIZE, SIZE, -1, -1];
  let count = 0;
  for (let i = 0; i < SIZE * SIZE; i++) {
    if (pixels[i * 4] + pixels[i * 4 + 1] + pixels[i * 4 + 2] === 0) continue;
    const [x, y] = [i % SIZE, Math.floor(i / SIZE)];
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
    count++;
  }
  return { box, count };
}

/** The most a level of a pixel differs between two pictures */
function mostApart(a: Buffer, b: Buffer): number {
  let most = 0;
  for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
  return most;
}

/** The number of pixels a level of which is more than some levels apart in two pictures */
function pixelsApart(a: Buffer, b: Buffer, levels: number): number {
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    if ([0, 1, 2, 3].some((c) => Math.abs(a[i + c] - b[i + c]) > levels)) count++;
  }
  return count;
}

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
  const script = await bundle();
  page = await browser.newPage();
  await page.addScriptTag({ content: script });
  await page.evaluate(setUp, SIZE);
  // The first draw of each program compiles it, which takes the software GL seconds
  for (const plain of [false, true]) {
    await shoot({
      rows: [{ kind: 'point', points: [[0, 0]], k: 0 }],
      origin: [0, 0],
      center: [0, 0],
      zoom: 2,
      draws: [null],
      plain,
    });
  }
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

describe('the two passes across the antimeridian', () => {
  /** A degree of longitude is about 23,300 px: the canvas is about 0.011 degrees wide */
  const ZOOM = 14;
  /** The line is 14 px west of the middle of the canvas */
  const CENTER: LngLat = [180.0006, 35.3];
  const LINE = SIZE / 2 - ((f(CENTER[0]) - 180) / 360) * 512 * 2 ** ZOOM;
  /** The origin of the chunk, not near the line; it is drawn on the turn 1, at 175.3 */
  const ORIGIN: LngLat = [f(-184.7), f(35.31)];
  const WHOLE = { t: 1, mode: 'copies', side: 0, shift: 0 } as const;
  const WEST = { t: 1, mode: 'copies', side: -1, shift: 0 } as const;
  const EAST = { t: 1, mode: 'copies', side: 1, shift: 360 } as const;
  const MOVE: LngLat = [0.0015, 0.0008];
  const operation: TransformOperation = {
    kind: 'translate',
    from: [-180, 35.3],
    to: [-180 + MOVE[0], 35.3 + MOVE[1]],
  };

  /** A place on the canvas, in thousandths of a degree from the line and from the center */
  const at = (x: number, y: number): LngLat => [180 + x / 1000, 35.3 + y / 1000];
  /** Rows of every kind over the line and on each side of it, at the longitudes they are seen at */
  const SEEN: Array<{ kind: Kind; points: LngLat[] }> = [
    { kind: 'fill', points: [at(-3.5, -2.5), at(2.7, -2.7), at(2.4, 0.4), at(-3.1, 0.8)] },
    { kind: 'outline', points: [at(-3.5, -2.5), at(2.7, -2.7), at(2.4, 0.4), at(-3.1, 0.8)] },
    { kind: 'line', points: [at(-3.6, 1.2), at(-0.4, 2.0), at(1.2, 1.1), at(3.2, 1.6)] },
    { kind: 'dash', points: [at(-3.6, 2.3), at(0.4, 2.8), at(3.2, 2.2)] },
    { kind: 'line', points: [at(-3, -1), at(-1, -1.4)] },
    { kind: 'point', points: [at(-1.5, -0.4)] },
    { kind: 'point', points: [at(1.5, -1.8)] },
    { kind: 'point', points: [at(0, 0)] },
  ];

  /**
   * The rows as the document holds them, on the turn that brings each near the origin: 0 for those
   * east of the line, which are stored near -180, and -1 for those west of it, stored near 180
   */
  const packed = (rows: typeof SEEN): TurnedRow[] =>
    rows.map(({ kind, points }) => {
      const west = points[0][0] < 180;
      return {
        kind,
        k: west ? -1 : 0,
        points: points.map(([x, y]): LngLat => [west ? x : x - 360, y]),
      };
    });
  const shotOf = (
    draws: Shot['draws'],
    moved: boolean,
    rows: typeof SEEN = SEEN,
    plain = false,
  ): Promise<Buffer> =>
    shoot({
      rows: packed(rows),
      origin: ORIGIN,
      center: CENTER,
      zoom: ZOOM,
      draws,
      operation: moved ? operation : undefined,
      plain,
    });

  for (const moved of [false, true]) {
    const name = moved ? 'moved by a set of motion' : 'still';

    it(`draw what one pass draws, with no gap and nothing twice: ${name}`, async () => {
      const whole = await shotOf([WHOLE], moved);
      const parts = await shotOf([WEST, EAST], moved);
      expect(inkOf(whole).count).toBeGreaterThan(5_000);
      // (where rows lie on each other near the line, the passes may add them up in another order,
      // which rounds a level away; a fragment too many or too few is ten levels)
      expect(mostApart(whole, parts)).toBeLessThanOrEqual(1);
      for (const row of SEEN) {
        const alone = await shotOf([WHOLE], moved, [row]);
        expect(inkOf(alone).count).toBeGreaterThan(100);
        expect(mostApart(alone, await shotOf([WEST, EAST], moved, [row])), row.kind).toBe(0);
      }
    });

    it(`draw the rows where they are seen: ${name}`, async () => {
      const seen = await shoot({
        rows: SEEN.map(({ kind, points }) => ({
          kind,
          k: 0,
          points: moved ? points.map(([x, y]): LngLat => [x + MOVE[0], y + MOVE[1]]) : points,
        })),
        origin: [180, ORIGIN[1]],
        center: CENTER,
        zoom: ZOOM,
        draws: [null],
      });
      expect(inkOf(seen).count).toBeGreaterThan(5_000);
      // (written there, the longitudes of moved rows round otherwise: a few pixels at their edges)
      const drawn = await shotOf([WEST, EAST], moved);
      expect(pixelsApart(drawn, seen, 2)).toBeLessThanOrEqual(20);
    });

    it(`part at the line: ${name}`, async () => {
      const fill = SEEN.slice(0, 1);
      const [west, east] = [await shotOf([WEST], moved, fill), await shotOf([EAST], moved, fill)];
      // The last column of the west and the first one of the east are next to each other, the line
      // between their centers
      expect(inkOf(west).box[2] + 1).toBe(inkOf(east).box[0]);
      expect(Math.abs(inkOf(east).box[0] - LINE)).toBeLessThanOrEqual(1);
      expect(inkOf(west).count).toBeGreaterThan(1_000);
      expect(inkOf(east).count).toBeGreaterThan(1_000);
    });
  }

  it('draw what one pass draws with the program without dashes too', async () => {
    const rows = SEEN.filter(({ kind }) => kind !== 'dash');
    const whole = await shotOf([WHOLE], false, rows, true);
    expect(inkOf(whole).count).toBeGreaterThan(5_000);
    expect(mostApart(whole, await shotOf([WEST, EAST], false, rows, true))).toBeLessThanOrEqual(1);
    expect(mostApart(whole, await shotOf([WHOLE], false, rows))).toBe(0);
  });

  it('draw a point on the line in the eastern one alone, whole', async () => {
    const point = SEEN.slice(-1);
    expect(inkOf(await shotOf([WEST], false, point)).count).toBe(0);
    const east = await shotOf([EAST], false, point);
    expect(inkOf(east).count).toBeGreaterThan(100);
    expect(mostApart(east, await shotOf([WHOLE], false, point))).toBe(0);
  });
});

describe('a frame drawn once', () => {
  /** The world is 2,048 px wide: the canvas is 45 degrees wide */
  const ZOOM = 2;
  const CENTER: LngLat = [10, 20];
  const ORIGIN: LngLat = [0, 20];
  const ONCE = { t: 0, mode: 'once', side: 0, shift: 0 } as const;
  const TURNS = [-4, -3, -2, -1, 0, 1, 2, 3];
  const operation: TransformOperation = { kind: 'translate', from: [0, 10], to: [6, 13] };
  const solid: Array<{ kind: Kind; points: LngLat[] }> = [
    {
      kind: 'fill',
      points: [
        [-4, 10],
        [18, 9],
        [16, 20],
        [-3, 22],
      ],
    },
    {
      kind: 'outline',
      points: [
        [-4, 10],
        [18, 9],
        [16, 20],
        [-3, 22],
      ],
    },
    {
      kind: 'line',
      points: [
        [-6, 24],
        [6, 27],
        [12, 23],
        [20, 26],
      ],
    },
    { kind: 'point', points: [[8, 14]] },
  ];
  const dashed: typeof solid = [
    {
      kind: 'dash',
      points: [
        [-6, 12],
        [8, 27],
        [20, 14],
      ],
    },
  ];
  const scenes: Array<[string, typeof solid, boolean]> = [
    ['solid', solid, false],
    ['dashed', dashed, false],
    ['solid, in stations', solid, true],
    ['dashed, in stations', dashed, true],
  ];

  for (const [name, rows, stations] of scenes) {
    for (const moved of [false, true]) {
      it(`draws the rows of every turn as those of the turn 0: ${name}, ${moved ? 'moved' : 'still'}`, async () => {
        const shotOf = (k: number, draw: Shot['draws'][number] = ONCE, move = moved) =>
          shoot({
            rows: rows.map((row) => ({ ...row, k })),
            origin: ORIGIN,
            center: CENTER,
            zoom: ZOOM,
            draws: [draw],
            operation: move ? operation : undefined,
            stations,
          });
        const first = await shotOf(0);
        expect(inkOf(first).count).toBeGreaterThan(500);
        // The turn 0 is what a draw without a pass gives, and a moved row is not where it was
        expect(mostApart(first, await shotOf(0, null))).toBe(0);
        if (moved) expect(mostApart(first, await shotOf(0, ONCE, false))).toBeGreaterThan(20);
        for (const k of TURNS) {
          // A step of float32 at 1,440 degrees is under a thousandth of a pixel here: the levels
          // of the smooth edges, and a pixel centered on the edge two stations share
          const picture = await shotOf(k);
          expect(pixelsApart(first, picture, 2), `the turn ${k}`).toBeLessThanOrEqual(2);
        }
      });
    }
  }
});
