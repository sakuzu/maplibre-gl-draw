// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end test of the example follow-drag: its labels of HTML follow a feature while the real
 * pointer drags it, before anything is written, and stay where it is let go of; the sketch its
 * switch adds draws the plaza moved, the label follows it there, and a click selects the plaza
 * where it is drawn and not where the document holds it
 *
 * The page is built with the vite configuration of the examples (in memory, from the library
 * sources and the standard UI of ui/dist/), the follow-drag page alone, and served to headless
 * Chromium from that build. Nothing goes to the network: the basemap is replaced through the
 * address of the page (`?style=`, examples/basemap.ts) by an empty style served here.
 */

import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../test-utils.js';
import { click, type E2EWindow, launchBrowser, type PagePoint, settle } from './harness.js';

const here = dirname(fileURLToPath(import.meta.url));
const EXAMPLES = join(here, '../../examples');
const ORIGIN = 'http://follow-drag.e2e.test';
const VIEWPORT = { width: 1024, height: 720 } as const;
/** Opening the page compiles the shaders on the software WebGL, which takes seconds */
const TIMEOUT = browserTimeout(60_000);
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
/** The ID of the sketch the switch of the page adds */
const SKETCH_ID = 'another-program';

let browser: Browser;
const files = new Map<string, string | Uint8Array>();

beforeAll(async () => {
  const [launched, result] = await Promise.all([
    launchBrowser(),
    build({
      root: EXAMPLES,
      configFile: join(EXAMPLES, 'vite.config.ts'),
      logLevel: 'silent',
      // The one page; an input that is not an object takes the place of the list of the pages
      build: {
        write: false,
        minify: false,
        rolldownOptions: { input: join(EXAMPLES, 'follow-drag/index.html') },
      },
    }),
  ]);
  browser = launched;
  for (const output of Array.isArray(result) ? result : [result]) {
    if (!('output' in output)) throw new Error('vite returned a watcher instead of a bundle');
    for (const file of output.output) {
      files.set(file.fileName, file.type === 'chunk' ? file.code : file.source);
    }
  }
  if (!files.has('follow-drag/index.html')) {
    throw new Error(`The build has no follow-drag page: ${[...files.keys()].join(', ')}`);
  }
}, browserTimeout(120_000));

afterAll(async () => {
  await browser?.close();
});

/** Opens the page offline and waits for its map and its labels; `close` fails on a page error */
async function open(): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: VIEWPORT });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    const path = url.pathname.slice(1);
    if (path === 'e2e/style.json') return route.fulfill({ json: EMPTY_STYLE });
    const built = files.get(path);
    if (built === undefined) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({
      contentType: CONTENT_TYPES[extname(path)] ?? 'application/octet-stream',
      body: typeof built === 'string' ? built : Buffer.from(built),
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(browserTimeout(30_000));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`${ORIGIN}/follow-drag/index.html?style=${ORIGIN}/e2e/style.json`);
  await page.waitForFunction(
    () => {
      const w = window as unknown as Partial<E2EWindow>;
      return w.draw !== undefined && w.map?.isStyleLoaded() === true;
    },
    undefined,
    { timeout: browserTimeout(30_000) },
  );
  await settle(page);
  return {
    page,
    close: async () => {
      await context.close();
      expect(errors).toEqual([]);
    },
  };
}

/** The ID of the feature of the page with this name */
function idOf(page: Page, name: string): Promise<string> {
  return page.evaluate((wanted) => {
    const { draw } = window as unknown as E2EWindow;
    const feature = draw.features.list().find((f) => f.properties.name === wanted);
    if (!feature) throw new Error(`no feature named ${wanted}`);
    return feature.id;
  }, name);
}

/**
 * Where things are on the map, in CSS pixels of the canvas: the label of a feature (the point
 * its transform puts it at), the first position of the feature as it is drawn, and as the
 * document holds it
 */
interface Places {
  label: PagePoint | null;
  drawn: PagePoint;
  document: PagePoint;
}

/** Reads the places of a feature once the map has drawn the latest change */
async function placesOf(page: Page, id: string): Promise<Places> {
  await settle(page);
  return page.evaluate((featureId) => {
    const { map, draw } = window as unknown as E2EWindow;
    const first = (feature: import('../index.js').Feature | undefined): [number, number] => {
      const g = feature?.geometry;
      if (g?.type === 'Point') return g.coordinates as [number, number];
      if (g?.type === 'LineString') return g.coordinates[0] as [number, number];
      if (g?.type === 'Polygon') return g.coordinates[0][0] as [number, number];
      throw new Error(`no shape for ${featureId}`);
    };
    const project = (lngLat: [number, number]) => {
      const p = map.project(lngLat);
      return { x: p.x, y: p.y };
    };
    const element = document.querySelector<HTMLElement>(
      `.feature-label[data-feature-id="${featureId}"]`,
    );
    const match = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/.exec(element?.style.transform ?? '');
    return {
      label:
        element && !element.hidden && match ? { x: Number(match[1]), y: Number(match[2]) } : null,
      drawn: project(first(draw.rendered.get(featureId))),
      document: project(first(draw.features.get(featureId))),
    };
  }, id);
}

/** The point of the page at the middle of the box of the plaza, as it is drawn or as written */
function middleOfPlaza(page: Page, id: string, drawn: boolean): Promise<PagePoint> {
  return page.evaluate(
    ({ featureId, asDrawn }) => {
      const { map, draw } = window as unknown as E2EWindow;
      const feature = asDrawn ? draw.rendered.get(featureId) : draw.features.get(featureId);
      if (feature?.geometry.type !== 'Polygon') throw new Error('the plaza is an area');
      const ring = feature.geometry.coordinates[0];
      const lngs = ring.map((p) => p[0]);
      const lats = ring.map((p) => p[1]);
      const middle: [number, number] = [
        (Math.min(...lngs) + Math.max(...lngs)) / 2,
        (Math.min(...lats) + Math.max(...lats)) / 2,
      ];
      const p = map.project(middle);
      const box = map.getCanvas().getBoundingClientRect();
      return { x: box.left + p.x, y: box.top + p.y };
    },
    { featureId: id, asDrawn: drawn },
  );
}

/**
 * Waits for the map to be still: the standard UI pans a new selection out from under the right
 * pane that opens for it, a few frames later, with `easeTo`
 */
async function still(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const { map } = window as unknown as E2EWindow;
              const before = map.getCenter().toArray().join();
              let frames = 6;
              const next = () => {
                frames -= 1;
                if (frames > 0) {
                  requestAnimationFrame(next);
                  return;
                }
                resolve(!map.isMoving() && map.getCenter().toArray().join() === before);
              };
              requestAnimationFrame(next);
            }),
        ),
      { timeout: browserTimeout(10_000) },
    )
    .toBe(true);
}

function selected(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as E2EWindow).draw.selection.get().ids.toArray());
}

/** The distance between two points */
function apart(a: PagePoint, b: PagePoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

describe('the example follow-drag', () => {
  it('keeps the label of the plaza over it while the pointer drags it, before the write, and where it is let go of', {
    timeout: TIMEOUT,
  }, async () => {
    const { page, close } = await open();
    const plaza = await idOf(page, 'Plaza');
    const written = () =>
      page.evaluate(
        (id) => (window as unknown as E2EWindow).draw.features.get(id)?.geometry,
        plaza,
      );
    const before = await written();

    // Every feature has its label, at the first position of its shape
    for (const name of ['Plaza', 'Walking route', 'Meeting point']) {
      const places = await placesOf(page, await idOf(page, name));
      expect(places.label, name).not.toBeNull();
      expect(apart(places.label as PagePoint, places.document), name).toBeLessThan(0.5);
    }

    // Select the plaza, and wait for the map to settle after the pane opens
    await click(page, await middleOfPlaza(page, plaza, false));
    await still(page);
    expect(await selected(page)).toEqual([plaza]);
    const start = await placesOf(page, plaza);

    // Drag it with the pointer pressed: the label follows the shape as it is drawn
    const from = await middleOfPlaza(page, plaza, false);
    const move = { x: 90, y: 40 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + move.x, from.y + move.y, { steps: 8 });
    const during = await placesOf(page, plaza);
    const dragging = await page.evaluate(() =>
      (window as unknown as E2EWindow).draw.sketches.list().map((s) => s.id),
    );
    expect(dragging.some((id) => id.startsWith('maplibre-gl-draw:'))).toBe(true);
    // Nothing is written yet, and the document keeps the plaza where it was
    expect(await written()).toEqual(before);
    expect(apart(during.document, start.document)).toBeLessThan(0.5);
    // The label is where the plaza is drawn, moved with the pointer, far from the document
    const label = during.label as PagePoint;
    expect(label).not.toBeNull();
    expect(apart(label, during.drawn)).toBeLessThan(0.5);
    expect(apart(label, { x: start.label!.x + move.x, y: start.label!.y + move.y })).toBeLessThan(
      2,
    );
    expect(apart(label, during.document)).toBeGreaterThan(50);

    // Let go of: the move is written, and the label stays where it was drawn
    await page.mouse.up();
    await page.evaluate(() => (window as unknown as E2EWindow).draw.waitForWrites());
    const after = await placesOf(page, plaza);
    expect(await written()).not.toEqual(before);
    expect(apart(after.label as PagePoint, label)).toBeLessThan(1);
    expect(apart(after.label as PagePoint, after.document)).toBeLessThan(0.5);
    await close();
  });

  it('draws the plaza moved by the sketch of its switch, with the label over it, and a click selects it where it is drawn and not where it was', {
    timeout: TIMEOUT,
  }, async () => {
    const { page, close } = await open();
    const plaza = await idOf(page, 'Plaza');
    const meeting = await idOf(page, 'Meeting point');
    const written = () =>
      page.evaluate(
        (id) => (window as unknown as E2EWindow).draw.features.get(id)?.geometry,
        plaza,
      );
    const before = await written();

    // The switch in the card of actions adds the sketch
    await page
      .locator('.mgd-ui [data-role="actions"]')
      .getByText('Drag of another program', { exact: true })
      .click();
    await settle(page);
    // It moves the plaza by the move of the page (`PLAZA_MOVE` of data.ts)
    const shown = await page.evaluate((id) => {
      const w = window as unknown as E2EWindow & { PLAZA_MOVE: unknown };
      return { edit: w.draw.sketches.get(id)?.edit, move: w.PLAZA_MOVE };
    }, SKETCH_ID);
    expect(shown.move).toEqual({ from: expect.any(Array), to: expect.any(Array) });
    expect(shown.edit).toEqual({
      kind: 'transform',
      target: [plaza],
      operation: { kind: 'translate', ...(shown.move as object) },
    });
    const moved = await placesOf(page, plaza);
    expect(apart(moved.drawn, moved.document)).toBeGreaterThan(100);
    expect(apart(moved.label as PagePoint, moved.drawn)).toBeLessThan(0.5);

    // A click where the document holds it hits nothing: it clears the selection of the meeting
    // point, so the click reached the map. A click where it is drawn selects it
    await page.evaluate(
      (id) => (window as unknown as E2EWindow).draw.selection.set('feature', [id]),
      meeting,
    );
    await still(page);
    expect(await selected(page)).toEqual([meeting]);
    // The selection pans the map out from under the right pane, which puts the place the plaza
    // had under the panel of the layers: that place is put back in the middle of the map
    const was = await middleOfPlaza(page, plaza, false);
    await page.evaluate((p) => {
      const { map } = window as unknown as E2EWindow;
      const box = map.getCanvas().getBoundingClientRect();
      map.jumpTo({ center: map.unproject([p.x - box.left, p.y - box.top]) });
    }, was);
    await still(page);
    await click(page, await middleOfPlaza(page, plaza, false));
    await still(page);
    expect(await selected(page)).toEqual([]);
    await click(page, await middleOfPlaza(page, plaza, true));
    await still(page);
    expect(await selected(page)).toEqual([plaza]);
    // Nothing was written
    expect(await written()).toEqual(before);

    // Pressed again, it removes the sketch: the plaza and its label are back where it is written
    await page
      .locator('.mgd-ui [data-role="actions"]')
      .getByText('Drag of another program', { exact: true })
      .click();
    const back = await placesOf(page, plaza);
    expect(
      await page.evaluate(
        (id) => (window as unknown as E2EWindow).draw.sketches.get(id),
        SKETCH_ID,
      ),
    ).toBeUndefined();
    expect(apart(back.drawn, back.document)).toBeLessThan(0.5);
    expect(apart(back.label as PagePoint, back.document)).toBeLessThan(0.5);
    await close();
  });
});
