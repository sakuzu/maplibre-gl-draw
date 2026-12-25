// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: the programs a selection that moves is drawn with are built before it moves
 *
 * The calls that link a program are counted on a real WebGL2. Once the map has nothing left to draw
 * after a selection, a sketch that moves the features links no program but the small one that packs
 * the extents to read back. The draws that have the GPU make the rest of a program (five, each with
 * a texture of one texel for its samplers of integers) raise no error of GL and leave no mark: the
 * picture is the one of a page whose browser does not tell that a program is built, where no such
 * draw is made, also in the frames they are made in. None is made during a drag, and none for a
 * selection that cannot be dragged.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../test-utils.js';
import { type Bundle, bundlePage, launchBrowser, openMapPage, pageOf } from './harness.js';

interface TestWindow {
  map: import('maplibre-gl').Map;
  draw: import('../index.js').Draw;
  /** The vertex sources of the programs linked, and the draws made ahead, since the last reading */
  linked: string[];
  drawnAhead: number;
  /** Whether the browser tells that the programs are built (from the next `drawn` on) */
  built: boolean;
}

/** The programs of the edge pass, the gathering pass, the frames, the box and the handles */
const PROGRAMS = 5;

/** The vertex source of the program that packs the extents: three corners, with nothing read */
const PACKS = /void main\(\) \{\s+vec2 corner = vec2\(float\(\(gl_VertexID/;

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(90_000));

afterAll(async () => {
  await browser?.close();
});

/**
 * A page with an area and a point, whose links are counted from now on
 *
 * @param told Whether the browser tells that a program is built. The extension is given here, as the
 *   software WebGL2 of the tests may have none
 */
async function pageOfTwo(told: boolean): Promise<Page> {
  const page = await openMapPage(browser, bundle, { center: [139.7, 35.68], zoom: 12 });
  await page.evaluate((told) => {
    const w = window as unknown as TestWindow;
    w.linked = [];
    w.drawnAhead = 0;
    w.built = true;
    const proto = WebGL2RenderingContext.prototype;
    const { linkProgram, texStorage2D, getExtension, getProgramParameter } = proto;
    /** `COMPLETION_STATUS_KHR` */
    const completion = 0x91b1;
    proto.linkProgram = function (program) {
      for (const shader of this.getAttachedShaders(program) ?? []) {
        if (this.getShaderParameter(shader, this.SHADER_TYPE) !== this.VERTEX_SHADER) continue;
        w.linked.push(this.getShaderSource(shader) ?? '');
      }
      linkProgram.call(this, program);
    };
    proto.texStorage2D = function (target, levels, format, width, height) {
      if (format === this.R8UI && width === 1 && height === 1) w.drawnAhead++;
      texStorage2D.call(this, target, levels, format, width, height);
    };
    proto.getExtension = function (this: WebGL2RenderingContext, name: never) {
      if ((name as string) !== 'KHR_parallel_shader_compile') return getExtension.call(this, name);
      return told ? { COMPLETION_STATUS_KHR: completion } : null;
    } as typeof getExtension;
    proto.getProgramParameter = function (program, asked) {
      if (asked !== completion) return getProgramParameter.call(this, program, asked);
      return w.built && getProgramParameter.call(this, program, this.LINK_STATUS) !== null;
    };
    const area = [
      [139.69, 35.67],
      [139.71, 35.67],
      [139.71, 35.69],
      [139.69, 35.67],
    ];
    w.draw.features.create({
      type: 'Polygon',
      geometry: { type: 'Polygon', coordinates: [area] },
    });
    w.draw.features.create({
      type: 'Point',
      geometry: { type: 'Point', coordinates: [139.72, 35.7] },
    });
    w.draw.setMode('select');
  }, told);
  await drawn(page);
  return page;
}

/** Waits until the map draws no more frames, and gives what was linked and drawn since the last time */
async function drawn(page: Page): Promise<{
  linked: string[];
  drawnAhead: number;
  error: number;
  picture: number;
  /** The pictures of the frames a program was drawn with ahead in */
  during: number[];
}> {
  return page.evaluate(async () => {
    const w = window as unknown as TestWindow;
    const gl = w.map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
    const size = gl.drawingBufferWidth * gl.drawingBufferHeight * 4;
    const pixels = new Uint8Array(size);
    /** The animation frames since the map drew last (a frame asked for is drawn in the next one) */
    let quiet = 0;
    let picture = 0;
    let ahead = w.drawnAhead;
    const during: number[] = [];
    /** FNV-1a over the pixels */
    const hashed = (): number => {
      let hash = 0x811c9dc5;
      for (const value of pixels) hash = Math.imul(hash ^ value, 0x01000193) >>> 0;
      return hash;
    };
    const read = () => {
      quiet = 0;
      gl.readPixels(
        0,
        0,
        gl.drawingBufferWidth,
        gl.drawingBufferHeight,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels,
      );
      picture = hashed();
      if (w.drawnAhead > ahead) during.push(picture);
      ahead = w.drawnAhead;
    };
    w.map.on('render', read);
    w.built = true;
    w.map.triggerRepaint();
    while (quiet < 10) {
      quiet++;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    w.map.off('render', read);
    const { linked, drawnAhead } = w;
    w.linked = [];
    w.drawnAhead = 0;
    return { linked, drawnAhead, error: gl.getError(), picture, during };
  });
}

const selectAll = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const w = window as unknown as TestWindow;
    const { draw } = w;
    // Told built once the frames are read (`drawn`), so that no draw ahead is missed
    w.built = false;
    draw.selection.set(
      'feature',
      draw.features.list().map((f) => f.id),
    );
  });

const move = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const { draw } = window as unknown as TestWindow;
    draw.sketches.add({
      id: 'moved',
      edit: {
        kind: 'transform',
        target: draw.selection.listFeatures().map((f) => f.id),
        operation: { kind: 'translate', from: [139.7, 35.68], to: [139.705, 35.683] },
      },
    });
  });

describe('the programs of a selection that moves', () => {
  it('are linked and drawn with before it moves, and leave no mark', {
    timeout: browserTimeout(120_000),
  }, async () => {
    const [page, untold] = await Promise.all([pageOfTwo(true), pageOfTwo(false)]);
    try {
      await Promise.all([selectAll(page), selectAll(untold)]);
      const [rest, plain] = await Promise.all([drawn(page), drawn(untold)]);
      expect(rest.error).toBe(0);
      expect(rest.linked.length).toBeGreaterThanOrEqual(PROGRAMS);
      expect(plain.linked).toEqual(rest.linked);
      expect(rest.drawnAhead).toBe(PROGRAMS);
      expect(plain.drawnAhead).toBe(0);
      expect(rest.picture).toBe(plain.picture);
      expect(rest.during).toEqual(Array(PROGRAMS).fill(plain.picture));

      await Promise.all([move(page), move(untold)]);
      const [moved, plainMoved] = await Promise.all([drawn(page), drawn(untold)]);
      expect(moved.error).toBe(0);
      expect(moved.drawnAhead).toBe(0);
      expect(moved.picture).not.toBe(rest.picture);
      expect(moved.picture).toBe(plainMoved.picture);
      for (const { linked } of [moved, plainMoved]) {
        expect(linked.filter((source) => !PACKS.test(source))).toEqual([]);
      }
    } finally {
      await Promise.all([page.close(), untold.close()]);
    }
  });

  it('wait while a drag goes on, when it starts before they are built', {
    timeout: browserTimeout(60_000),
  }, async () => {
    const page = await pageOfTwo(true);
    try {
      await page.evaluate(() => {
        const w = window as unknown as TestWindow;
        w.built = false;
        const [area] = w.draw.features.list().filter((f) => f.type === 'Polygon');
        w.draw.selection.set('feature', [area.id]);
      });
      const { x, y } = await pageOf(page, [139.703, 35.676]);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 30, y + 20, { steps: 5 });
      expect((await drawn(page)).drawnAhead).toBe(0);
      await page.mouse.up();
      const after = await drawn(page);
      expect(after.error).toBe(0);
      // Those the drag did not draw with: it moves one area, with no handle shown
      expect(after.drawnAhead).toBeGreaterThan(0);
    } finally {
      await page.close();
    }
  });

  it('are not started for a selection that cannot be dragged', {
    timeout: browserTimeout(60_000),
  }, async () => {
    const page = await pageOfTwo(true);
    try {
      await page.evaluate(() => (window as unknown as TestWindow).draw.setInteractionLocked(true));
      await selectAll(page);
      expect((await drawn(page)).drawnAhead).toBe(0);
    } finally {
      await page.close();
    }
  });
});
