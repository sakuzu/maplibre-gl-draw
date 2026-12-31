// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end test of the playground: the page opens for a visitor on its small drawing, with
 * nothing selected, no shape under a part of the interface at the sizes of the frame of its page,
 * of a wide window and of a phone, and the line that says what to try first, which goes away at the
 * first thing done; it holds none of the controls of a test; `?showcase=overview` opens it as its
 * picture is taken, and `?plain` empty; and nothing throws an error
 *
 * The playground is built with its own vite configuration (in memory, the library from its
 * sources and the standard UI from ui/dist/) and served to headless Chromium from that build.
 * Nothing goes to the network: the basemap is replaced through the address of the page
 * (`?style=`, examples/basemap.ts) by an empty style served here.
 */

import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTimeout } from '../test-utils.js';
import { type E2EWindow, launchBrowser, settle } from './harness.js';

const here = dirname(fileURLToPath(import.meta.url));
const PLAYGROUND = join(here, '../../playground');
const ORIGIN = 'http://playground.e2e.test';
const EMPTY_STYLE = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eef0f2' } }],
};
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
};

let browser: Browser;
const files = new Map<string, string | Uint8Array>();

beforeAll(async () => {
  const [launched, result] = await Promise.all([
    launchBrowser(),
    build({
      root: PLAYGROUND,
      configFile: join(PLAYGROUND, 'vite.config.ts'),
      logLevel: 'silent',
      build: { write: false, minify: false },
    }),
  ]);
  browser = launched;
  for (const output of Array.isArray(result) ? result : [result]) {
    if (!('output' in output)) throw new Error('vite returned a watcher instead of a bundle');
    for (const file of output.output) {
      files.set(file.fileName, file.type === 'chunk' ? file.code : file.source);
    }
  }
}, testTimeout(120_000));

afterAll(async () => {
  await browser?.close();
});

/**
 * The sizes of the page: the frame of docs/examples/playground.md in a small window, also at its
 * lowest, a wide window, a phone, the frame in a wide window, and a window where the width beside
 * the layer panel limits the drawing
 */
const SIZES = [
  { width: 688, height: 560 },
  { width: 688, height: 420 },
  { width: 1440, height: 860 },
  { width: 390, height: 760 },
  { width: 1040, height: 640 },
  { width: 1280, height: 1300 },
];

/**
 * Opens the playground at the given query (after the replaced basemap), in a page of the given
 * size, and waits for its map; with `withoutStyle`, for a page whose basemap never comes, only
 * for the draw instance
 */
async function open(
  query = '',
  viewport = { width: 1024, height: 720 },
  { withoutStyle = false } = {},
): Promise<{ page: Page; context: BrowserContext; errors: string[] }> {
  const context = await browser.newContext({ viewport });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    const path = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    // Left without an answer, the request of the style waits until the page closes
    if (path === 'e2e/style.json') {
      return withoutStyle ? undefined : route.fulfill({ json: EMPTY_STYLE });
    }
    const built = files.get(path);
    if (built === undefined) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({
      contentType: CONTENT_TYPES[extname(path)] ?? 'application/octet-stream',
      body: typeof built === 'string' ? built : Buffer.from(built),
    });
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`${ORIGIN}/?style=${encodeURIComponent(`${ORIGIN}/e2e/style.json`)}${query}`);
  await page.waitForFunction(
    (styled) => {
      const { draw, map } = window as unknown as Partial<E2EWindow>;
      return draw !== undefined && (!styled || map?.isStyleLoaded() === true);
    },
    !withoutStyle,
    { timeout: testTimeout(30_000) },
  );
  await settle(page);
  return { page, context, errors };
}

/**
 * Waits until the drawing of the scene is in and the map has drawn it. The page is ready before
 * that, and software WebGL then stops it for some ten seconds to compile the shaders of the first
 * drawing, which a wait after a click would run out in.
 */
async function ready(page: Page): Promise<void> {
  await page.waitForFunction(
    () => document.documentElement.dataset.showcase === 'ready',
    undefined,
    { timeout: testTimeout(30_000) },
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const { map } = window as unknown as E2EWindow;
        map.once('idle', () => resolve());
        map.triggerRepaint();
      }),
  );
  await settle(page);
}

/** The point of the page where a coordinate is drawn (the map takes the whole page) */
function pointOf(page: Page, lngLat: [number, number]): Promise<{ x: number; y: number }> {
  return page.evaluate((at) => {
    const { x, y } = (window as unknown as E2EWindow).map.project(at);
    return { x, y };
  }, lngLat);
}

const selected = (page: Page) =>
  page.evaluate(() => (window as unknown as E2EWindow).draw.selection.get().ids.toArray());

/** A point inside the market away from the star that stands in it */
const IN_THE_MARKET: [number, number] = [139.7758, 35.6783];

/** A point of the map with no shape near it */
const BESIDE_THE_SHAPES: [number, number] = [139.773, 35.6755];

const HINT = '.pg-hint';

describe('the playground', () => {
  it('opens on a small drawing in three layers, with nothing selected and no control of a test', {
    timeout: testTimeout(60_000),
  }, async () => {
    const { page, context, errors } = await open();
    await ready(page);
    const drawing = await page.evaluate(() => {
      const { draw } = window as unknown as E2EWindow;
      return {
        layers: draw.layers.list().map((layer) => layer.name),
        features: draw.features.list().map((feature) => [feature.properties.name, feature.type]),
        active: draw.layers.getActive()?.name,
        selected: draw.selection.get().ids.count(),
      };
    });
    expect(drawing).toEqual({
      layers: ['Areas', 'Routes', 'Places'],
      features: [
        ['Five minutes on foot', 'Circle'],
        ['Market', 'Polygon'],
        ['Garden', 'Polygon'],
        ['Way around', 'LineString'],
        ['Parade', 'LineString'],
        ['Start', 'Point'],
        ['Stage', 'Point'],
        ['Information', 'Point'],
        ['Goal', 'Point'],
        ['Station', 'Image'],
      ],
      active: 'Places',
      selected: 0,
    });
    // The tools a visitor knows, and no card of actions nor a button of the page but the hint's
    const tools = page.locator('.mgd-ui [data-role="drawbar"] button');
    expect(
      await tools.evaluateAll((buttons) => buttons.map((b) => b.getAttribute('aria-label'))),
    ).toEqual([
      'Select',
      'Point',
      'Line',
      'Polygon',
      'Circle',
      'Freehand',
      'Image',
      'Delete',
      'Snapping',
    ]);
    expect(await page.locator('.mgd-ui [data-role="actions"]').count()).toBe(0);
    expect(
      await page.locator('#map > :not(.mgd-ui):not(.maplibregl-control-container) button').count(),
    ).toBe(1);
    await context.close();
    expect(errors).toEqual([]);
  });

  it('shows every shape clear of the parts of the interface, in its frame, in a wide window and on a phone', {
    timeout: testTimeout(180_000),
  }, async () => {
    for (const size of SIZES) {
      const { page, context, errors } = await open('', size);
      await ready(page);
      // The layer panel starts open only where the drawing has room beside it
      expect(
        await page.locator('.mgd-ui [data-role="layer-panel"]').isVisible(),
        `the layer panel at ${size.width} x ${size.height}`,
      ).toBe(size.width >= 1280);
      const covered = await page.evaluate(() => {
        const { draw, map } = window as unknown as E2EWindow;
        const canvas = map.getCanvas();
        const under: string[] = [];
        for (const feature of draw.features.list()) {
          const { geometry } = feature;
          // Every corner of a line and of an area, and the place of a point, a circle and an image
          const corners =
            geometry.type === 'Point'
              ? [geometry.coordinates]
              : geometry.type === 'LineString'
                ? geometry.coordinates
                : geometry.type === 'Polygon'
                  ? geometry.coordinates[0]
                  : [];
          if (corners.length === 0) under.push(`${feature.id}: no corners`);
          for (const [lng, lat] of corners) {
            const { x, y } = map.project([lng, lat]);
            const hit = document.elementFromPoint(x, y);
            if (hit !== canvas) under.push(`${feature.id} at ${Math.round(x)}, ${Math.round(y)}`);
          }
        }
        return under;
      });
      expect(covered, `${size.width} x ${size.height}`).toEqual([]);
      await context.close();
      expect(errors).toEqual([]);
    }
  });

  it('selects the area clicked in its frame, opens the inspector on it and keeps it in view', {
    timeout: testTimeout(60_000),
  }, async () => {
    const { page, context, errors } = await open('', SIZES[0]);
    await ready(page);
    const at = await pointOf(page, IN_THE_MARKET);
    await page.mouse.click(at.x, at.y);
    await page.locator('.mgd-ui [data-role="inspector"]').waitFor();
    expect(await selected(page)).toEqual(['market']);
    // The map moves the area out from under the panel
    await expect
      .poll(
        async () => {
          const now = await pointOf(page, IN_THE_MARKET);
          return page.evaluate(
            ({ x, y }) =>
              document.elementFromPoint(x, y) === (window as unknown as E2EWindow).map.getCanvas(),
            now,
          );
        },
        { timeout: testTimeout(10_000) },
      )
      .toBe(true);
    await context.close();
    expect(errors).toEqual([]);
  });

  it('says what to try first until a shape is selected, a tool is taken or the line is closed', {
    timeout: testTimeout(120_000),
  }, async () => {
    const ways: Array<[string, (page: Page) => Promise<void>]> = [
      [
        'a shape selected',
        async (page) => {
          const at = await pointOf(page, IN_THE_MARKET);
          await page.mouse.click(at.x, at.y);
        },
      ],
      [
        'a tool taken',
        (page) => page.getByRole('button', { name: 'Polygon', exact: true }).click(),
      ],
      ['closed', (page) => page.locator(`${HINT} button`).click()],
    ];
    for (const [name, act] of ways) {
      const { page, context, errors } = await open();
      await ready(page);
      expect(await page.locator(HINT).innerText(), name).toContain('Click a shape');
      // A press beside the shapes selects nothing: the line stays
      const beside = await pointOf(page, BESIDE_THE_SHAPES);
      await page.mouse.click(beside.x, beside.y);
      await settle(page);
      expect(await page.locator(HINT).count(), name).toBe(1);
      await act(page);
      await expect
        .poll(() => page.locator(HINT).count(), { message: name, timeout: testTimeout(5_000) })
        .toBe(0);
      // Not again, after the selection and the mode change once more
      await page.evaluate(() => {
        const { draw } = window as unknown as E2EWindow;
        const changed = [draw.setMode('drawLine'), draw.setMode('select')];
        draw.selection.set('feature', ['garden']);
        draw.selection.clear();
        if (changed.includes(false)) throw new Error('the mode did not change');
      });
      await settle(page);
      expect(await page.locator(HINT).count(), name).toBe(0);
      await context.close();
      expect(errors).toEqual([]);
    }
  });

  it('has the document, its place on the map and the tools before the basemap comes', {
    timeout: testTimeout(60_000),
  }, async () => {
    const { page, context, errors } = await open('', SIZES[2], { withoutStyle: true });
    await expect
      .poll(() => page.evaluate(() => (window as unknown as E2EWindow).draw.features.count()), {
        timeout: testTimeout(10_000),
      })
      .toBe(10);
    // The room of the layer panel is told to the map a moment after the page opens
    await page.waitForFunction(
      () => ((window as unknown as E2EWindow).map.getPadding().left ?? 0) > 0,
      undefined,
      { timeout: testTimeout(10_000) },
    );
    await settle(page);
    const early = await pointOf(page, IN_THE_MARKET);
    await page.getByRole('button', { name: 'Polygon', exact: true }).click();
    const state = await page.evaluate(() => {
      const { draw, map } = window as unknown as E2EWindow;
      return { mode: draw.getMode(), styled: map.isStyleLoaded() === true };
    });
    expect(state).toEqual({ mode: 'drawPolygon', styled: false });
    await context.close();
    // Where the drawing is once the basemap is in too: the map does not jump when it comes
    const later = await open('', SIZES[2]);
    await ready(later.page);
    const there = await pointOf(later.page, IN_THE_MARKET);
    expect(Math.hypot(there.x - early.x, there.y - early.y)).toBeLessThan(1);
    await later.context.close();
    expect([...errors, ...later.errors]).toEqual([]);
  });

  it('?showcase=overview opens as its picture is taken: the market selected and no line over the map', {
    timeout: testTimeout(60_000),
  }, async () => {
    const { page, context, errors } = await open('&showcase=overview');
    await ready(page);
    expect(await selected(page)).toEqual(['market']);
    expect(await page.locator(HINT).count()).toBe(0);
    await context.close();
    expect(errors).toEqual([]);
  });

  it('opens for a visitor with the name of a scene there is not', {
    timeout: testTimeout(60_000),
  }, async () => {
    const { page, context, errors } = await open('&showcase=none');
    await ready(page);
    expect(await selected(page)).toEqual([]);
    expect(await page.locator(HINT).count()).toBe(1);
    await context.close();
    expect(errors).toEqual([]);
  });

  it('?locale=ja names the drawing, the interface and the line in Japanese', {
    timeout: testTimeout(60_000),
  }, async () => {
    const { page, context, errors } = await open('&locale=ja');
    await ready(page);
    const names = await page.evaluate(() => {
      const { draw } = window as unknown as E2EWindow;
      return [
        ...draw.layers.list().map((layer) => layer.name),
        draw.features.get('market')?.properties.name,
      ];
    });
    expect(names).toEqual(['エリア', '道', '場所', '市場']);
    expect(await page.locator(HINT).innerText()).toContain('図形をクリックすると');
    await page.getByRole('button', { name: '選択', exact: true }).waitFor();
    await context.close();
    expect(errors).toEqual([]);
  });

  it('?plain is empty', { timeout: testTimeout(60_000) }, async () => {
    const { page, context, errors } = await open('&plain');
    const drawing = await page.evaluate(() => {
      const { draw } = window as unknown as E2EWindow;
      return {
        features: draw.features.count(),
        layers: draw.layers.list().length,
        showcase: document.documentElement.dataset.showcase ?? null,
      };
    });
    expect(drawing).toEqual({ features: 0, layers: 1, showcase: null });
    await page.getByRole('button', { name: 'Polygon', exact: true }).waitFor();
    expect(await page.locator(HINT).count()).toBe(0);
    await context.close();
    expect(errors).toEqual([]);
  });
});
