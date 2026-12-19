// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The uniforms of the program of the rows, and of the program of the frames of the rows, fit the
 * vertex uniforms every WebGL2 has
 *
 * WebGL2 gives a vertex shader at least 256 uniform vectors (`MAX_VERTEX_UNIFORM_VECTORS`). The
 * motions of the sets of motion take 84 of them (`row-motion.ts`: 7 sets, two motions each, six
 * vectors a motion). The program of the rows is built with the preludes maplibre hands to a
 * custom layer (Mercator and globe, taken from a map running in the page), in both variants (with
 * and without the dashes), and linked on the WebGL2 of headless Chromium; so is the program of the
 * frames of the rows (`ui/bulk-frames.ts`), which moves the frames by the same motions and by those
 * of the parts after of the stacks that turn (`motion-extents/after-motion.ts`: 42 more, one motion
 * a set), in both projections (it has no other variant), and so is the program of the edge pass of the extents of
 * the rows (`motion-extents/extent-pass.ts`), which moves the positions by the same motions (it
 * takes no prelude), and the program of the gathering pass of the extents
 * (`motion-extents/extent-gather.ts`), which moves the boxes of the rows by both banks of motions
 * (it takes no prelude either), and the forms of the programs of the strokes and of the shapes of the
 * points that draw the box of an aggregate and its handles (`renderers/stroke.ts`,
 * `renderers/point/point-shape.ts`), which move the corners of the box by the parts after, in both
 * projections. The active uniforms of each are counted as vectors, an element of a scalar or a vector type one vector, of a matrix one vector
 * a column, of a sampler one: the count is of the whole program, the uniforms of the fragment
 * stage too, so it is no less than what the vertex stage takes.
 *
 * - Every variant of every program counts fewer than 256 vectors, and no more than the browser
 *   gives
 * - The uniforms of the motions are active (the count holds them)
 * - The GLSL of the motions of the rows, made of the part every bank of motions uses and of the bank
 *   of the sets, is the text it was before it was split, letter for letter (its SHA-256)
 *
 * The browser is the one playwright-core installs (`npx playwright-core install
 * chromium-headless-shell`).
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../../../test-utils.js';
import {
  EXTENT_GATHER_FRAGMENT_SOURCE,
  EXTENT_GATHER_VERTEX_SOURCE,
} from '../../motion-extents/extent-gather.js';
import {
  EXTENT_PASS_FRAGMENT_SOURCE,
  EXTENT_PASS_VERTEX_SOURCE,
} from '../../motion-extents/extent-pass.js';
import type { ShaderData } from '../../shaders/helpers.js';
import { BULK_FRAMES_FRAGMENT_SOURCE, buildBulkFramesVertexSource } from '../../ui/bulk-frames.js';
import { PointShapeRenderer } from '../point/point-shape.js';
import { MOTION_SETS, MOTION_SLOTS, ROW_MOTION_GLSL, rowMotionBankGlsl } from '../row-motion.js';
import { StrokeRenderer } from '../stroke.js';
import { buildRowsFragmentSource, buildRowsVertexSource } from './rows-shader.js';

/** The uniform vectors every WebGL2 gives a vertex shader */
const WEBGL2_VERTEX_UNIFORM_VECTORS = 256;

const maplibreDist = join(
  dirname(createRequire(import.meta.url).resolve('maplibre-gl/package.json')),
  'dist',
);
const ORIGIN = 'http://rows-uniforms.test';

/** The SHA-256 of the GLSL of the motions of the rows as it was in one piece, and its length */
const ROW_MOTION_SHA256 = '2c15aa01388c844e58fc060a42aa41b359390af4ab3c77dba66a37f182287dea';
const ROW_MOTION_LENGTH = 7_843;

/** What the page counts of a program linked */
interface UniformCount {
  name: string;
  linked: boolean;
  log: string;
  /** The vectors of the active uniforms of the program */
  vectors: number;
  /** The vectors of the active uniforms of the motions */
  motionVectors: number;
  /** The vectors of the active uniforms of the motions of the parts after (`after-motion.ts`) */
  afterVectors: number;
  /** MAX_VERTEX_UNIFORM_VECTORS of the browser */
  max: number;
}

/** Serves the maplibre build to the page, so the page can run a real map */
async function openPage(browser: Browser): Promise<Page> {
  const page = await browser.newPage();
  page.setDefaultTimeout(browserTimeout(30_000));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><div id="map" style="width:256px;height:256px"></div>' +
          '<script type="module">' +
          "import * as maplibre from '/maplibre-gl.mjs';" +
          "maplibre.setWorkerUrl('/maplibre-gl-worker.mjs');" +
          'window.maplibre = maplibre;' +
          '</script>',
      });
    }
    return route.fulfill({
      contentType: 'text/javascript',
      body: await readFile(join(maplibreDist, path.slice(1))),
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => 'maplibre' in window);
  return page;
}

/** The preludes maplibre hands to a custom layer, in Mercator and on the globe */
async function capturePreludes(page: Page): Promise<ShaderData[]> {
  return page.evaluate(async (renderTimeout) => {
    const maplibre = (window as unknown as { maplibre: typeof import('maplibre-gl') }).maplibre;
    const map = new maplibre.Map({
      container: 'map',
      style: {
        version: 8,
        sources: {},
        layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#fff' } }],
      },
      center: [0, 0],
      zoom: 1,
    });
    const seen = new Map<string, ShaderData>();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('maplibre did not render')), renderTimeout);
      map.on('load', () => {
        map.addLayer({
          id: 'capture',
          type: 'custom',
          renderingMode: '3d',
          render(_gl: unknown, options: { shaderData: ShaderData }) {
            const { variantName, vertexShaderPrelude, define } = options.shaderData;
            seen.set(variantName, { variantName, vertexShaderPrelude, define });
            if (seen.size >= 2) {
              clearTimeout(timer);
              resolve();
            } else {
              map.setProjection({ type: 'globe' });
              map.triggerRepaint();
            }
          },
        });
      });
    });
    map.remove();
    return [...seen.values()];
  }, browserTimeout(15_000));
}

/**
 * The sources of the forms of the programs that draw the box of an aggregate and its handles, taken
 * as the renderers hand them to a WebGL2 that accepts every call
 */
function boxPrograms(
  prelude: ShaderData,
): Array<{ name: string; vertex: string; fragment: string }> {
  let sources: string[] = [];
  const calls: Record<string, unknown> = {
    shaderSource: (_shader: unknown, source: string) => sources.push(source),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
  };
  const gl = new Proxy(
    {},
    { get: (_target, name) => calls[String(name)] ?? (() => ({})) },
  ) as unknown as WebGL2RenderingContext;
  const map = {} as unknown as MapLibreMap;
  const formOf = (name: string, build: () => boolean) => {
    sources = [];
    expect(build(), name).toBe(true);
    const [vertex, fragment] = sources.slice(-2);
    return { name: `${name} ${prelude.variantName}`, vertex, fragment };
  };
  const strokes = new StrokeRenderer(map, gl);
  strokes.ensureShader(prelude);
  const points = new PointShapeRenderer(map, gl);
  points.ensureShader(prelude);
  return [
    formOf('box', () => strokes.ensureBoxShader()),
    formOf('handles', () => points.ensureHandleShader()),
  ];
}

/** Links programs on the page's WebGL2 and counts the vectors of their active uniforms */
async function countOnPage(
  page: Page,
  programs: Array<{ name: string; vertex: string; fragment: string }>,
): Promise<UniformCount[]> {
  return page.evaluate((list) => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) throw new Error('WebGL2 is not available in the browser');
    const columns = new Map<number, number>([
      [gl.FLOAT_MAT2, 2],
      [gl.FLOAT_MAT3, 3],
      [gl.FLOAT_MAT4, 4],
      [gl.FLOAT_MAT2x3, 2],
      [gl.FLOAT_MAT2x4, 2],
      [gl.FLOAT_MAT3x2, 3],
      [gl.FLOAT_MAT3x4, 3],
      [gl.FLOAT_MAT4x2, 4],
      [gl.FLOAT_MAT4x3, 4],
    ]);
    const max = gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) as number;
    return list.map(({ name, vertex, fragment }) => {
      const shader = (type: number, source: string): WebGLShader => {
        const s = gl.createShader(type) as WebGLShader;
        gl.shaderSource(s, source);
        gl.compileShader(s);
        return s;
      };
      const vs = shader(gl.VERTEX_SHADER, vertex);
      const fs = shader(gl.FRAGMENT_SHADER, fragment);
      const program = gl.createProgram() as WebGLProgram;
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      const linked = gl.getProgramParameter(program, gl.LINK_STATUS) === true;
      let vectors = 0;
      let motionVectors = 0;
      let afterVectors = 0;
      if (linked) {
        const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
        for (let i = 0; i < count; i++) {
          const info = gl.getActiveUniform(program, i);
          if (!info) continue;
          const taken = info.size * (columns.get(info.type) ?? 1);
          vectors += taken;
          if (info.name.startsWith('u_motion_')) motionVectors += taken;
          if (info.name.startsWith('u_after_')) afterVectors += taken;
        }
      }
      const log = linked
        ? ''
        : `${gl.getShaderInfoLog(vs)} ${gl.getShaderInfoLog(fs)} ${gl.getProgramInfoLog(program)}`;
      return { name, linked, log, vectors, motionVectors, afterVectors, max };
    });
  }, programs);
}

describe('the GLSL of the motions of the rows', () => {
  it('is the text it was in one piece, with the bank of the motions of the sets in it', () => {
    expect(ROW_MOTION_GLSL.length).toBe(ROW_MOTION_LENGTH);
    expect(createHash('sha256').update(ROW_MOTION_GLSL).digest('hex')).toBe(ROW_MOTION_SHA256);
    const bank = rowMotionBankGlsl({
      uniforms: 'u_motion',
      move: 'rowMotionMove',
      slots: MOTION_SLOTS,
      slotOf: (set, keeps) => `2 * (${set} - 1) + (${keeps} ? 1 : 0)`,
    });
    expect(ROW_MOTION_GLSL.split(bank.uniforms)).toHaveLength(2);
    expect(ROW_MOTION_GLSL.split(bank.move)).toHaveLength(2);
  });
});

describe('the uniforms of the program of the rows', () => {
  let browser: Browser | null = null;
  let counts: UniformCount[] = [];
  /** The counts of the program of the frames of the rows */
  let frameCounts: UniformCount[] = [];
  /** The count of the program of the edge pass of the extents */
  let edgeCounts: UniformCount[] = [];
  /** The count of the program of the gathering pass of the extents */
  let gatherCounts: UniformCount[] = [];
  /** The counts of the programs of the box of an aggregate and of its handles */
  let boxCounts: UniformCount[] = [];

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
    const page = await openPage(browser);
    const preludes = await capturePreludes(page);
    const programs = preludes.flatMap((prelude) =>
      [false, true].map((withDashes) => ({
        name: `${prelude.variantName}${withDashes ? ' with dashes' : ''}`,
        vertex: buildRowsVertexSource(prelude.vertexShaderPrelude, prelude.define, withDashes),
        fragment: buildRowsFragmentSource(withDashes),
      })),
    );
    counts = await countOnPage(page, programs);
    frameCounts = await countOnPage(
      page,
      preludes.map((prelude) => ({
        name: `frames ${prelude.variantName}`,
        vertex: buildBulkFramesVertexSource(prelude.vertexShaderPrelude, prelude.define),
        fragment: BULK_FRAMES_FRAGMENT_SOURCE,
      })),
    );
    edgeCounts = await countOnPage(page, [
      {
        name: 'edge pass',
        vertex: EXTENT_PASS_VERTEX_SOURCE,
        fragment: EXTENT_PASS_FRAGMENT_SOURCE,
      },
    ]);
    gatherCounts = await countOnPage(page, [
      {
        name: 'gathering pass',
        vertex: EXTENT_GATHER_VERTEX_SOURCE,
        fragment: EXTENT_GATHER_FRAGMENT_SOURCE,
      },
    ]);
    boxCounts = await countOnPage(page, preludes.flatMap(boxPrograms));
  }, browserTimeout(60_000));

  afterAll(async () => {
    await browser?.close();
  });

  it('links the four variants', () => {
    expect(counts.map((c) => c.name).sort()).toEqual([
      'globe',
      'globe with dashes',
      'mercator',
      'mercator with dashes',
    ]);
    expect(counts.filter((c) => !c.linked)).toEqual([]);
  });

  it('counts fewer vectors than every WebGL2 gives a vertex shader', () => {
    for (const count of counts) {
      expect(count.vectors, count.name).toBeLessThan(WEBGL2_VERTEX_UNIFORM_VECTORS);
      expect(count.vectors, count.name).toBeLessThanOrEqual(count.max);
    }
  });

  it('holds the uniforms of the motions in the count', () => {
    for (const count of counts) {
      // The sets read, and six vectors a motion
      expect(count.motionVectors, count.name).toBe(1 + 6 * MOTION_SLOTS);
    }
  });

  it('links the program of the frames in both projections', () => {
    expect(frameCounts.map((c) => c.name).sort()).toEqual(['frames globe', 'frames mercator']);
    expect(frameCounts.filter((c) => !c.linked)).toEqual([]);
  });

  it('counts fewer vectors for the program of the frames than every WebGL2 gives', () => {
    for (const count of frameCounts) {
      expect(count.vectors, count.name).toBeLessThan(WEBGL2_VERTEX_UNIFORM_VECTORS);
      expect(count.vectors, count.name).toBeLessThanOrEqual(count.max);
      // The sets read, the pass of the second origin, the sets that turn, and six vectors a motion
      expect(count.motionVectors, count.name).toBe(3 + 6 * MOTION_SLOTS);
      // The parts after the last scaling of the sets that turn: one motion a set
      expect(count.afterVectors, count.name).toBe(6 * MOTION_SETS);
    }
  });

  it('counts fewer vectors for the program of the edge pass than every WebGL2 gives', () => {
    expect(edgeCounts.filter((c) => !c.linked)).toEqual([]);
    for (const count of edgeCounts) {
      expect(count.vectors, count.name).toBeLessThan(WEBGL2_VERTEX_UNIFORM_VECTORS);
      expect(count.vectors, count.name).toBeLessThanOrEqual(count.max);
      // The sets read, and six vectors a motion
      expect(count.motionVectors, count.name).toBe(1 + 6 * MOTION_SLOTS);
    }
  });

  it('counts fewer vectors for the program of the gathering pass than every WebGL2 gives', () => {
    expect(gatherCounts.map((c) => [c.name, c.log])).toEqual([['gathering pass', '']]);
    for (const count of gatherCounts) {
      expect(count.vectors, count.name).toBeLessThan(WEBGL2_VERTEX_UNIFORM_VECTORS);
      expect(count.vectors, count.name).toBeLessThanOrEqual(count.max);
      // As the program of the frames
      expect(count.motionVectors, count.name).toBe(3 + 6 * MOTION_SLOTS);
      expect(count.afterVectors, count.name).toBe(6 * MOTION_SETS);
    }
  });

  it('counts fewer vectors for the programs of the box of an aggregate than every WebGL2 gives', () => {
    expect(boxCounts.map((c) => [c.name, c.log]).sort()).toEqual([
      ['box globe', ''],
      ['box mercator', ''],
      ['handles globe', ''],
      ['handles mercator', ''],
    ]);
    for (const count of boxCounts) {
      expect(count.vectors, count.name).toBeLessThan(WEBGL2_VERTEX_UNIFORM_VECTORS);
      expect(count.vectors, count.name).toBeLessThanOrEqual(count.max);
      // The sets that turn, and one motion a set for the corners: none of the motions of the rows
      expect(count.motionVectors, count.name).toBe(1);
      expect(count.afterVectors, count.name).toBe(6 * MOTION_SETS);
    }
    // The record of 10.1: the counts are kept in the report of the work
    if (process.env.RECORD_UNIFORMS) {
      const all = [...counts, ...frameCounts, ...edgeCounts, ...gatherCounts, ...boxCounts];
      for (const { name, vectors, motionVectors } of all) {
        process.stdout.write(`${name}: ${vectors} vectors, ${motionVectors} of the motions\n`);
      }
    }
  });
});
