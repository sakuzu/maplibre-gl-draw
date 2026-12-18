// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A pass that draws into a target of its own gives the GL state back as it took it
 * (`GlStateBorrow` of `gl-state.ts`)
 *
 * maplibre does not set the GL state again after the pass before the main one and after the
 * drawing of a slot: it only drops its record of it. The borrow is run on the WebGL2 of headless
 * Chromium (ANGLE on SwiftShader): a state unlike the defaults is set, taken, changed the way a
 * pass changes it (another framebuffer, viewport, depth and its range, masks, capabilities,
 * program, vertex array, textures, and a buffer bound for the pixels read), and given back. Every value read back
 * is the one set before, the record of the depth test (`depth-state.ts`) agrees with the state,
 * and the pixel pack buffer is unbound. The same is run from the defaults, so that each switch is
 * given back both ways.
 *
 * The modules are bundled from the sources with vite (in memory), as the end-to-end tests bundle
 * theirs, and loaded into the page. Every GL object the page makes is deleted, and the context is
 * lost, before the page is closed.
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

const here = dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'http://gl-state-borrow.test';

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
          'gl-state': join(here, 'gl-state.ts'),
          'depth-state': join(here, 'depth-state.ts'),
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
          "import * as glState from '/gl-state.js';" +
          "import * as depthState from '/depth-state.js';" +
          'window.modules = { ...glState, ...depthState };' +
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
  GlStateBorrow: typeof import('./gl-state.js').GlStateBorrow;
  isDepthTestEnabled: typeof import('./depth-state.js').isDepthTestEnabled;
  setDepthTestEnabled: typeof import('./depth-state.js').setDepthTestEnabled;
}

/** What the page reads of the GL state, the objects by the names the page gave them */
type StateRead = Record<string, unknown>;

/** The state read before the borrow, after it was given back, and what the page saw besides */
interface BorrowRun {
  before: StateRead;
  after: StateRead;
  /** The state read while the pass had it (so that the pass did change it) */
  during: StateRead;
  /** The record of the depth test after the state was given back */
  recordedDepthTest: boolean;
  /** GL errors seen */
  errors: number[];
}

/**
 * Sets a state, takes it, changes it as a pass does, gives it back, and reads it at each step
 *
 * @param changed Whether the state set first is unlike the defaults of GL (else it is the
 *   defaults, and the pass sets the other values)
 */
function runBorrow(page: Page, changed: boolean): Promise<BorrowRun> {
  return page.evaluate((unlikeDefaults) => {
    const { GlStateBorrow, isDepthTestEnabled, setDepthTestEnabled } = (
      window as unknown as { modules: PageModules }
    ).modules;
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const gl = canvas.getContext('webgl2');
    if (!gl) throw new Error('WebGL2 is not available in the browser');
    const names = new Map<unknown, string>();
    const deletes: Array<() => void> = [];
    const named = <T>(name: string, object: T, remove: (o: T) => void): T => {
      names.set(object, name);
      deletes.push(() => remove(object));
      return object;
    };
    const nameOf = (value: unknown): unknown =>
      value === null || typeof value !== 'object' || ArrayBuffer.isView(value)
        ? value
        : (names.get(value) ?? 'unknown object');
    const list = (value: unknown): unknown =>
      ArrayBuffer.isView(value) || Array.isArray(value)
        ? Array.from(value as ArrayLike<unknown>)
        : value;
    const units = [0, 2];

    const read = (): Record<string, unknown> => {
      const state: Record<string, unknown> = {
        readFramebuffer: nameOf(gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)),
        drawFramebuffer: nameOf(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)),
        viewport: list(gl.getParameter(gl.VIEWPORT)),
        depthTest: gl.isEnabled(gl.DEPTH_TEST),
        depthMask: gl.getParameter(gl.DEPTH_WRITEMASK),
        depthFunc: gl.getParameter(gl.DEPTH_FUNC),
        clearDepth: gl.getParameter(gl.DEPTH_CLEAR_VALUE),
        depthRange: list(gl.getParameter(gl.DEPTH_RANGE)),
        colorMask: list(gl.getParameter(gl.COLOR_WRITEMASK)),
        blend: gl.isEnabled(gl.BLEND),
        scissor: gl.isEnabled(gl.SCISSOR_TEST),
        cull: gl.isEnabled(gl.CULL_FACE),
        stencil: gl.isEnabled(gl.STENCIL_TEST),
        program: nameOf(gl.getParameter(gl.CURRENT_PROGRAM)),
        vertexArray: nameOf(gl.getParameter(gl.VERTEX_ARRAY_BINDING)),
        activeTexture: gl.getParameter(gl.ACTIVE_TEXTURE) - gl.TEXTURE0,
        pixelPackBuffer: nameOf(gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)),
      };
      const active = gl.getParameter(gl.ACTIVE_TEXTURE);
      for (const unit of [0, 1, 2, 3]) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        state[`texture${unit}`] = nameOf(gl.getParameter(gl.TEXTURE_BINDING_2D));
      }
      gl.activeTexture(active);
      return state;
    };

    const framebuffer = (name: string) =>
      named(name, gl.createFramebuffer(), (o) => gl.deleteFramebuffer(o));
    const texture = (name: string) => named(name, gl.createTexture(), (o) => gl.deleteTexture(o));
    const vertexArray = (name: string) =>
      named(name, gl.createVertexArray(), (o) => gl.deleteVertexArray(o));
    const program = (name: string) => {
      const shader = (type: number, source: string) => {
        const s = gl.createShader(type);
        if (!s) throw new Error('no shader');
        gl.shaderSource(s, source);
        gl.compileShader(s);
        return s;
      };
      const p = named(name, gl.createProgram(), (o) => gl.deleteProgram(o));
      const vertex = shader(
        gl.VERTEX_SHADER,
        '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }',
      );
      const fragment = shader(
        gl.FRAGMENT_SHADER,
        '#version 300 es\nprecision highp float;\nout vec4 c;\nvoid main() { c = vec4(1.0); }',
      );
      gl.attachShader(p, vertex);
      gl.attachShader(p, fragment);
      gl.linkProgram(p);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('the program did not link');
      return p;
    };

    const switchOn = (cap: number, on: boolean) => (on ? gl.enable(cap) : gl.disable(cap));
    /**
     * Sets one of the two states: the one unlike the defaults (`odd`), or the defaults, with
     * textures bound to some of the units
     */
    const setState = (odd: boolean, tag: string, bound: readonly number[]) => {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, odd ? framebuffer(`${tag} read`) : null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, odd ? framebuffer(`${tag} draw`) : null);
      if (odd) gl.viewport(1, 2, 3, 4);
      else gl.viewport(0, 0, 16, 16);
      setDepthTestEnabled(gl, odd);
      gl.depthMask(!odd);
      gl.depthFunc(odd ? gl.GEQUAL : gl.LESS);
      gl.clearDepth(odd ? 0.25 : 1);
      // A range narrowed as maplibre narrows it for a layer, or the whole range
      gl.depthRange(0, odd ? 0.75 : 1);
      gl.colorMask(!odd, odd, !odd, odd);
      switchOn(gl.BLEND, odd);
      switchOn(gl.SCISSOR_TEST, odd);
      switchOn(gl.CULL_FACE, odd);
      switchOn(gl.STENCIL_TEST, odd);
      gl.useProgram(odd ? program(`${tag} program`) : null);
      gl.bindVertexArray(odd ? vertexArray(`${tag} vertex array`) : null);
      for (const unit of bound) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, odd ? texture(`${tag} texture ${unit}`) : null);
      }
      gl.activeTexture(gl.TEXTURE0 + (odd ? 3 : 0));
    };

    setState(unlikeDefaults, 'before', [0, 1, 2, 3]);
    const before = read();
    const borrowed = new GlStateBorrow(gl, units);
    // The pass: it sets the other state, binds textures to its units, and reads pixels into a
    // buffer
    setState(!unlikeDefaults, 'pass', units);
    const pixels = named('pass pixels', gl.createBuffer(), (o) => gl.deleteBuffer(o));
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pixels);
    const during = read();
    borrowed.restore();
    const after = read();
    const recordedDepthTest = isDepthTestEnabled(gl);
    const errors: number[] = [];
    for (let error = gl.getError(); error !== gl.NO_ERROR; error = gl.getError()) {
      errors.push(error);
    }

    // Leaves nothing behind on the GPU
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(null);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    for (const remove of deletes) remove();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { before, during, after, recordedDepthTest, errors };
  }, changed);
}

describe('GlStateBorrow on a real WebGL2', () => {
  let browser: Browser | null = null;
  let page: Page;
  let fromOdd: BorrowRun;
  let fromDefaults: BorrowRun;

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
    fromOdd = await runBorrow(page, true);
    fromDefaults = await runBorrow(page, false);
  }, browserTimeout(60_000));

  afterAll(async () => {
    await page?.close();
    await browser?.close();
  });

  it('gives back a state unlike the defaults as it was taken', () => {
    expect(fromOdd.errors).toEqual([]);
    expect(fromOdd.after).toEqual(fromOdd.before);
    expect(fromOdd.before.depthTest).toBe(true);
    expect(fromOdd.recordedDepthTest).toBe(true);
  });

  it('gives back the defaults as they were taken', () => {
    expect(fromDefaults.errors).toEqual([]);
    expect(fromDefaults.after).toEqual(fromDefaults.before);
    expect(fromDefaults.before.depthTest).toBe(false);
    expect(fromDefaults.recordedDepthTest).toBe(false);
  });

  it('is given back what the pass changed (the pass did change every value)', () => {
    for (const run of [fromOdd, fromDefaults]) {
      for (const key of Object.keys(run.before)) {
        if (key === 'texture1' || key === 'texture3' || key === 'pixelPackBuffer') continue;
        expect(run.during[key], key).not.toEqual(run.before[key]);
      }
      // The units the pass does not bind are not touched
      expect(run.during.texture1).toEqual(run.before.texture1);
      expect(run.during.texture3).toEqual(run.before.texture3);
      expect(run.during.pixelPackBuffer).toBe('pass pixels');
    }
  });

  it('unbinds the pixel pack buffer', () => {
    expect(fromOdd.after.pixelPackBuffer).toBeNull();
    expect(fromDefaults.after.pixelPackBuffer).toBeNull();
  });
});
