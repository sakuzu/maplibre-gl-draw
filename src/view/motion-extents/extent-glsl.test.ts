// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The GLSL of the extents (`extent-glsl.ts`) on a real WebGL2, read back with `readExtentsNow`
 * (`extent-readback.ts`)
 *
 * The programs run on the WebGL2 of headless Chromium (ANGLE on SwiftShader).
 *
 * - The asinh and the sinh written in GLSL agree with `Math.asinh` and `Math.sinh` of the float32
 *   they are given, within the step of the mapping (about 8e-6 × the distance from A,
 *   `extentStepDegrees`): an error of asinh moves the offset it stands for by the error times
 *   sqrt(d² + ε²), so it is held under 8e-6; an error of sinh moves it by ε times the error, so it is
 *   held under 8e-6 × cosh. They are read in the range of the series (below 1e-3), around 1e-3, and
 *   in the range of `log` and `exp` up to the offsets the mapping holds
 * - The GLSL mapping of offsets from A of 0.001, 1, 30 and 720 degrees and their negatives is
 *   written into a depth target (as the passes write it: the depth of a point), read with
 *   `readExtentsNow`, and mapped back in JavaScript within the step. An offset past 720 degrees is
 *   held clamped. A texel not written reads 0
 * - The extents of rows written into a target of the extents of the rows (the greatest of the
 *   values written to each texel kept), read in GLSL (`extentRowRead`), give the box of each row
 *   within the step, and a row not written is told (its box is left as it was)
 * - What `readExtentsNow` makes is recorded in the ledger while it is held and deleted after: the
 *   ledger holds only the program of the compacting pass, and nothing once it is disposed
 *
 * The modules are bundled from the sources with vite (in memory), as the end-to-end tests bundle
 * theirs, and loaded into the page. The targets are small (at most 512 × 1 texels); every GL object
 * the page makes is deleted, and the context is lost, before the page is closed.
 *
 * The browser is the one playwright-core installs (`npx playwright-core install
 * chromium-headless-shell`).
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../../test-utils.js';
import {
  EXTENT_INVERSE_EPSILON,
  EXTENT_LIMIT_DEGREES,
  EXTENT_SCALE,
  extentDegreesOf,
  extentStepDegrees,
} from './extent-targets.js';

const here = dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'http://extent-glsl.test';

/** The step of the mapping, as a part of the distance from A (`extentStepDegrees`) */
const STEP_RATIO = extentStepDegrees(1);

/** Bundles the modules the page runs, in memory: file name to code */
async function bundleModules(): Promise<Map<string, string>> {
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    root: here,
    build: {
      write: false,
      minify: false,
      sourcemap: false,
      lib: {
        entry: {
          'extent-readback': join(here, 'extent-readback.ts'),
          'extent-glsl': join(here, 'extent-glsl.ts'),
          'gpu-ledger': join(here, '..', 'gpu-ledger.ts'),
        },
        formats: ['es'],
        fileName: (_format, name) => `${name}.js`,
      },
    },
  });
  const files = new Map<string, string>();
  for (const output of Array.isArray(result) ? result : [result]) {
    if (!('output' in output)) throw new Error('vite returned a watcher instead of a bundle');
    for (const chunk of output.output) {
      if (chunk.type === 'chunk') files.set(chunk.fileName, chunk.code);
    }
  }
  return files;
}

/**
 * Opens an empty page that loads the bundled modules and puts what they export on
 * `window.modules`
 */
async function openPage(browser: Browser, files: Map<string, string>): Promise<Page> {
  const page = await browser.newPage();
  page.setDefaultTimeout(browserTimeout(30_000));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><script type="module">' +
          "import * as readback from '/extent-readback.js';" +
          "import * as glsl from '/extent-glsl.js';" +
          "import * as ledger from '/gpu-ledger.js';" +
          'window.modules = { ...readback, ...glsl, ...ledger };' +
          '</script>',
      });
    }
    const code = files.get(path.slice(1));
    if (code === undefined) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: 'text/javascript', body: code });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => 'modules' in window);
  return page;
}

/** What the page runs of the modules */
interface PageModules {
  readExtentsNow: typeof import('./extent-readback.js').readExtentsNow;
  ExtentCompactor: typeof import('./extent-readback.js').ExtentCompactor;
  EXTENT_MAP_GLSL: string;
  EXTENT_READ_GLSL: string;
  GpuLedger: typeof import('../gpu-ledger.js').GpuLedger;
}

/** A row written into a target of the extents of the rows, and the values written to its sides */
interface RowWritten {
  row: number;
  /** (west, south, east, north), offsets from A in degrees */
  box: [number, number, number, number];
  /** Values written to a side besides the box, less far out (the greatest is kept) */
  inner?: Array<{ side: number; degrees: number }>;
}

/** The inputs of the page */
interface PageInputs {
  asinh: number[];
  sinh: number[];
  offsets: number[];
  rows: RowWritten[];
  /** The rows read back in GLSL (those written, and some not) */
  read: number[];
}

/** What the page gives back */
interface PageResults {
  asinh: number[];
  sinh: number[];
  /** The depth target of the offsets, read with `readExtentsNow` (one texel more than offsets) */
  depths: number[];
  /** Per row read: whether it has extents, then its box (west, south, east, north) */
  boxes: Array<{ read: boolean; box: number[] }>;
  /** The texels of the target of the rows, read with `readExtentsNow` */
  rowTexels: number[];
  /** The objects the ledger holds after the reads, and after the compactor is disposed */
  ledgerObjects: number;
  ledgerObjectsDisposed: number;
  ledgerBytes: number;
  errors: number[];
}

function runOnPage(page: Page, inputs: PageInputs): Promise<PageResults> {
  return page.evaluate((input) => {
    const m = (window as unknown as { modules: PageModules }).modules;
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const gl = canvas.getContext('webgl2');
    if (!gl) throw new Error('WebGL2 is not available in the browser');
    const deletes: Array<() => void> = [];

    const programOf = (vertex: string, fragment: string): WebGLProgram => {
      const shader = (type: number, source: string) => {
        const s = gl.createShader(type);
        if (!s) throw new Error('no shader');
        gl.shaderSource(s, source);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
          throw new Error(String(gl.getShaderInfoLog(s)));
        }
        return s;
      };
      const program = gl.createProgram();
      const v = shader(gl.VERTEX_SHADER, vertex);
      const f = shader(gl.FRAGMENT_SHADER, fragment);
      gl.attachShader(program, v);
      gl.attachShader(program, f);
      gl.linkProgram(program);
      gl.deleteShader(v);
      gl.deleteShader(f);
      deletes.push(() => gl.deleteProgram(program));
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(String(gl.getProgramInfoLog(program)));
      }
      return program;
    };
    const textureOf = (format: number, width: number): WebGLTexture => {
      const texture = gl.createTexture();
      deletes.push(() => gl.deleteTexture(texture));
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return texture;
    };
    const framebufferOf = (texture: WebGLTexture, attachment: number): WebGLFramebuffer => {
      const framebuffer = gl.createFramebuffer();
      deletes.push(() => gl.deleteFramebuffer(framebuffer));
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, texture, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('the framebuffer is not complete');
      }
      return framebuffer;
    };
    /** The pixels of an RGBA8 target of one line, each the float32 its bytes hold */
    const floatsOf = (width: number): number[] => {
      const bytes = new Uint8Array(width * 4);
      gl.readPixels(0, 0, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      const view = new DataView(bytes.buffer);
      return Array.from({ length: width }, (_, i) => view.getFloat32(i * 4, true));
    };
    /** A point of a line of `width` pixels at the pixel of a number */
    const pointAt = 'vec4((float(at) + 0.5) / float(u_width) * 2.0 - 1.0, 0.0';
    const bitsFragment = `#version 300 es
precision highp float;
precision highp int;
flat in float v_value;
out vec4 fragColor;
void main() {
    uint bits = floatBitsToUint(v_value);
    fragColor = vec4(uvec4(bits, bits >> 8u, bits >> 16u, bits >> 24u) & 255u) / 255.0;
}`;

    // The asinh and the sinh, their results written as bits into an RGBA8 target
    const functions = programOf(
      `#version 300 es
${m.EXTENT_MAP_GLSL}
uniform float u_x[64];
uniform int u_width;
uniform int u_sinh;
flat out float v_value;
void main() {
    int at = gl_VertexID;
    v_value = u_sinh == 1 ? extentSinh(u_x[at]) : extentAsinh(u_x[at]);
    gl_Position = ${pointAt}, 0.0, 1.0);
    gl_PointSize = 1.0;
}`,
      bitsFragment,
    );
    const evaluate = (values: number[], sinh: boolean): number[] => {
      const width = values.length;
      const target = textureOf(gl.RGBA8, width);
      framebufferOf(target, gl.COLOR_ATTACHMENT0);
      gl.viewport(0, 0, width, 1);
      gl.useProgram(functions);
      gl.uniform1fv(gl.getUniformLocation(functions, 'u_x'), values);
      gl.uniform1i(gl.getUniformLocation(functions, 'u_width'), width);
      gl.uniform1i(gl.getUniformLocation(functions, 'u_sinh'), sinh ? 1 : 0);
      gl.drawArrays(gl.POINTS, 0, width);
      return floatsOf(width);
    };
    const asinh = evaluate(input.asinh, false);
    const sinh = evaluate(input.sinh, true);

    // Writes depths into a depth target as the passes do: a point, its depth the mapping
    const depthProgram = programOf(
      `#version 300 es
${m.EXTENT_MAP_GLSL}
uniform float u_at[64];
uniform float u_d[64];
uniform int u_width;
void main() {
    int at = int(u_at[gl_VertexID]);
    gl_Position = ${pointAt}, 2.0 * extentDepth(u_d[gl_VertexID]) - 1.0, 1.0);
    gl_PointSize = 1.0;
}`,
      '#version 300 es\nprecision highp float;\nvoid main() {}',
    );
    const depthTarget = (width: number, at: number[], d: number[]): WebGLTexture => {
      const target = textureOf(gl.DEPTH_COMPONENT32F, width);
      framebufferOf(target, gl.DEPTH_ATTACHMENT);
      gl.viewport(0, 0, width, 1);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.GREATER);
      gl.depthMask(true);
      gl.clearDepth(0);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(depthProgram);
      gl.uniform1fv(gl.getUniformLocation(depthProgram, 'u_at'), at);
      gl.uniform1fv(gl.getUniformLocation(depthProgram, 'u_d'), d);
      gl.uniform1i(gl.getUniformLocation(depthProgram, 'u_width'), width);
      gl.drawArrays(gl.POINTS, 0, at.length);
      gl.disable(gl.DEPTH_TEST);
      return target;
    };

    const ledger = new m.GpuLedger();
    const compactor = new m.ExtentCompactor(gl, ledger);

    // The offsets, one a texel, and one texel more not written
    const offsetsWidth = input.offsets.length + 1;
    const offsets = depthTarget(
      offsetsWidth,
      input.offsets.map((_, i) => i),
      input.offsets,
    );
    const [depths] = m.readExtentsNow(
      gl,
      [{ texture: offsets, width: offsetsWidth, height: 1 }],
      compactor,
    );

    // The rows: the side s of the row r at the texel s × 128 + r
    const at: number[] = [];
    const d: number[] = [];
    for (const row of input.rows) {
      const [west, south, east, north] = row.box;
      const sides = [-west, east, -south, north];
      sides.forEach((value, side) => {
        at.push(side * 128 + row.row);
        d.push(value);
      });
      for (const inner of row.inner ?? []) {
        at.push(inner.side * 128 + row.row);
        d.push(inner.side === 0 || inner.side === 2 ? -inner.degrees : inner.degrees);
      }
    }
    const rowsTarget = depthTarget(512, at, d);
    const [rowTexels] = m.readExtentsNow(
      gl,
      [{ texture: rowsTarget, width: 512, height: 1 }],
      compactor,
    );

    // The rows read in GLSL: per row, whether it has extents, then its box
    const reader = programOf(
      `#version 300 es
${m.EXTENT_MAP_GLSL}
${m.EXTENT_READ_GLSL}
uniform highp sampler2D u_target;
uniform float u_rows[16];
uniform int u_width;
flat out float v_value;
void main() {
    int at = gl_VertexID;
    vec4 box = vec4(-1.0);
    bool read = extentRowRead(u_target, int(u_rows[at / 5]), box);
    int k = at % 5;
    v_value = k == 0 ? (read ? 1.0 : 0.0) : box[k - 1];
    gl_Position = ${pointAt}, 0.0, 1.0);
    gl_PointSize = 1.0;
}`,
      bitsFragment,
    );
    const readWidth = input.read.length * 5;
    framebufferOf(textureOf(gl.RGBA8, readWidth), gl.COLOR_ATTACHMENT0);
    gl.viewport(0, 0, readWidth, 1);
    gl.useProgram(reader);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, rowsTarget);
    gl.uniform1i(gl.getUniformLocation(reader, 'u_target'), 0);
    gl.uniform1fv(gl.getUniformLocation(reader, 'u_rows'), input.read);
    gl.uniform1i(gl.getUniformLocation(reader, 'u_width'), readWidth);
    gl.drawArrays(gl.POINTS, 0, readWidth);
    const read = floatsOf(readWidth);
    const boxes = input.read.map((_, i) => ({
      read: read[i * 5] === 1,
      box: read.slice(i * 5 + 1, i * 5 + 5),
    }));
    gl.bindTexture(gl.TEXTURE_2D, null);

    const errors: number[] = [];
    for (let error = gl.getError(); error !== gl.NO_ERROR; error = gl.getError()) {
      errors.push(error);
    }
    const ledgerObjects = ledger.snapshot().objects;
    const ledgerBytes = ledger.snapshot().bytes;
    compactor.dispose();
    const ledgerObjectsDisposed = ledger.snapshot().objects;

    // Leaves nothing behind on the GPU
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(null);
    for (const remove of deletes) remove();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return {
      asinh,
      sinh,
      depths: Array.from(depths),
      boxes,
      rowTexels: Array.from(rowTexels),
      ledgerObjects,
      ledgerObjectsDisposed,
      ledgerBytes,
      errors,
    };
  }, inputs);
}

/** The values and their negatives */
const signed = (values: number[]): number[] => values.flatMap((v) => [v, -v]);

/** The arguments of asinh: d / ε for offsets around 1e-3 and up to the limit (and its negatives) */
const ASINH_ARGUMENTS = signed([
  1e-6, 3e-4, 9.99e-4, 1e-3, 1.001e-3, 2e-3, 7e-3, 0.1, 1, 10, 1e4, 1e7, 3e8, 1.79e9, 7.2e9,
]);

/** The arguments of sinh: around 1e-3 and up to the scale of the mapping (and its negatives) */
const SINH_ARGUMENTS = signed([
  1e-6,
  3e-4,
  9.99e-4,
  1e-3,
  1.001e-3,
  2e-3,
  7e-3,
  0.1,
  1,
  5,
  10,
  16,
  20,
  23,
  EXTENT_SCALE,
]);

/** The offsets from A written into a depth target (the last past the limit, held clamped) */
const OFFSETS = [...signed([0.001, 1, 30, 720]), -1_000, 1_000];

/** The rows written into a target of the extents of the rows */
const ROWS: RowWritten[] = [
  { row: 0, box: [-0.001, -0.002, 0.003, 0.004] },
  {
    row: 1,
    box: [-30, -1, 30, 2],
    inner: [
      { side: 0, degrees: -10 },
      { side: 3, degrees: 1.5 },
    ],
  },
  { row: 2, box: [-720, -85, 179, 85] },
  { row: 127, box: [100, 10, 101, 11] },
];

describe('the GLSL of the extents on a real WebGL2', () => {
  let browser: Browser | null = null;
  let page: Page;
  let results: PageResults;

  beforeAll(async () => {
    const files = await bundleModules();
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
    page = await openPage(browser, files);
    results = await runOnPage(page, {
      asinh: ASINH_ARGUMENTS,
      sinh: SINH_ARGUMENTS,
      offsets: OFFSETS,
      rows: ROWS,
      read: [...ROWS.map((r) => r.row), 3, 126],
    });
  }, browserTimeout(60_000));

  afterAll(async () => {
    await page?.close();
    await browser?.close();
  });

  it('runs without a GL error', () => {
    expect(results.errors).toEqual([]);
  });

  it('has an asinh within the step of Math.asinh', () => {
    ASINH_ARGUMENTS.forEach((x, i) => {
      const error = Math.abs(results.asinh[i] - Math.asinh(Math.fround(x)));
      expect(error, String(x)).toBeLessThan(STEP_RATIO);
    });
  });

  it('has a sinh within the step of Math.sinh', () => {
    SINH_ARGUMENTS.forEach((y, i) => {
      const exact = Math.fround(y);
      const error = Math.abs(results.sinh[i] - Math.sinh(exact));
      expect(error, String(y)).toBeLessThan(STEP_RATIO * Math.cosh(exact));
    });
  });

  it('gives back the offsets written in GLSL within the step', () => {
    OFFSETS.forEach((d, i) => {
      const expected = Math.fround(
        Math.min(Math.max(d, -EXTENT_LIMIT_DEGREES), EXTENT_LIMIT_DEGREES),
      );
      const back = extentDegreesOf(results.depths[i]);
      expect(Math.abs(back - expected), String(d)).toBeLessThanOrEqual(extentStepDegrees(expected));
      expect(results.depths[i], String(d)).toBeGreaterThan(0);
    });
  });

  it('reads 0 at a texel not written', () => {
    expect(results.depths[OFFSETS.length]).toBe(0);
    for (let side = 0; side < 4; side++) {
      for (let row = 0; row < 128; row++) {
        const written = ROWS.some((r) => r.row === row);
        const texel = results.rowTexels[side * 128 + row];
        if (written) expect(texel, `${side}/${row}`).toBeGreaterThan(0);
        else expect(texel, `${side}/${row}`).toBe(0);
      }
    }
  });

  it('reads the box of each row written in GLSL within the step, the outermost values kept', () => {
    ROWS.forEach((row, i) => {
      const { read, box } = results.boxes[i];
      expect(read, String(row.row)).toBe(true);
      row.box.forEach((value, k) => {
        const expected = Math.fround(value);
        const step = extentStepDegrees(expected);
        expect(Math.abs(box[k] - expected), `${row.row}/${k}`).toBeLessThanOrEqual(step);
      });
    });
  });

  it('tells a row without extents, and leaves its box as it was', () => {
    for (const i of [ROWS.length, ROWS.length + 1]) {
      expect(results.boxes[i].read).toBe(false);
      expect(results.boxes[i].box).toEqual([-1, -1, -1, -1]);
    }
  });

  it('holds in the ledger only the program of the compacting pass after a read', () => {
    expect(results.ledgerObjects).toBe(1);
    expect(results.ledgerBytes).toBe(0);
    expect(results.ledgerObjectsDisposed).toBe(0);
  });

  it('keeps ε exact in float32', () => {
    expect(Math.fround(EXTENT_INVERSE_EPSILON)).toBe(EXTENT_INVERSE_EPSILON);
  });
});
