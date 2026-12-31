// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: the engine on a real maplibre Map, driven by the real pointer
 *
 * The unit tests feed normalized events to the modes on a linear stub of the map (one degree
 * per ten pixels). These tests go through everything that stub skips: the browser's mouse and
 * keyboard events, maplibre's event system and projection, the InputNormalizer (the drag
 * threshold, a click told from a drag), the focus of the canvas and the hit testing against
 * what is drawn. See `harness.ts` for how the page is built.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Feature } from '../index.js';
import { coordinatesOf } from '../shared/utils/coordinates.js';
import { testTimeout } from '../test-utils.js';
import {
  type Bundle,
  bundlePage,
  type Camera,
  click,
  drag,
  type E2EWindow,
  features,
  launchBrowser,
  lngLatOf,
  MAP_SIZE,
  mode,
  openMapPage,
  type PagePoint,
  pageOf,
  press,
  selectedIds,
  settle,
} from './harness.js';

/** The camera of the page: a flat map (the pitched tests tilt and rotate it) */
const FLAT: Camera = { center: [139.7, 35.68], zoom: 14 };

/** The page point of the center of the map */
const CENTER: PagePoint = { x: 40 + MAP_SIZE.width / 2, y: 30 + MAP_SIZE.height / 2 };

/** A page point relative to the center of the map */
function at(dx: number, dy: number): PagePoint {
  return { x: CENTER.x + dx, y: CENTER.y + dy };
}

/** Degrees of error allowed between a coordinate and the point it was drawn at (about 1 px) */
const TOLERANCE_DEG = 2e-5;

function expectNear(actual: number[], expected: number[], tolerance = TOLERANCE_DEG): void {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, i) => {
    expect(Math.abs(value - expected[i])).toBeLessThan(tolerance);
  });
}

async function setMode(page: Page, name: string): Promise<boolean> {
  const ok = await page.evaluate((m) => (window as unknown as E2EWindow).draw.setMode(m), name);
  await settle(page);
  return ok;
}

/** Whether a drawing is in progress, read through the context of a probe plugin */
async function isDrawing(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const { draw } = window as unknown as E2EWindow;
    const probe = window as unknown as { e2eDrawing?: { isDrawing(): boolean } };
    if (!probe.e2eDrawing) {
      draw.extensions.plugins.add({
        name: 'e2e-probe',
        onAdd(ctx) {
          probe.e2eDrawing = ctx.drawing;
        },
      });
    }
    return probe.e2eDrawing?.isDrawing() === true;
  });
}

async function clearAll(page: Page): Promise<void> {
  await page.evaluate(() => {
    const { draw } = window as unknown as E2EWindow;
    draw.setReadOnly(false);
    draw.setMode('select');
    draw.features.deleteMany(draw.features.list().map((feature) => feature.id));
  });
  await settle(page);
}

/** The outer ring of a Polygon feature */
function outerRing(feature: Feature): number[][] {
  return (coordinatesOf(feature) as number[][][])[0];
}

let browser: Browser;
/**
 * One page serves every test: a new page means a new GL context, and compiling the shaders
 * again on the software WebGL of the headless browser costs seconds
 */
let page: Page;

beforeAll(async () => {
  let bundle: Bundle;
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
  page = await openMapPage(browser, bundle, FLAT);
}, testTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

describe('drawing with the real pointer on a flat map', () => {
  it('draws a point with a click, and Escape leaves the mode without one', async () => {
    await clearAll(page);
    await setMode(page, 'drawPoint');
    await click(page, at(-50, 20));
    const [point] = await features(page);
    expect(point.type).toBe('Point');
    expectNear(coordinatesOf(point) as number[], await lngLatOf(page, at(-50, 20)));
    expect(await mode(page)).toBe('select');

    await setMode(page, 'drawPoint');
    await page.mouse.move(at(80, 80).x, at(80, 80).y);
    await press(page, 'Escape');
    expect(await mode(page)).toBe('select');
    expect(await features(page)).toHaveLength(1);
  });

  it('draws a line with clicks and a click on the last vertex, and Escape discards one', async () => {
    await clearAll(page);
    await setMode(page, 'drawLine');
    await click(page, at(-100, 0));
    await click(page, at(0, -60));
    await click(page, at(100, 0));
    await click(page, at(100, 0));
    const [line] = await features(page);
    expect(line.type).toBe('LineString');
    expect(coordinatesOf(line)).toHaveLength(3);
    expectNear((coordinatesOf(line) as number[][])[1], await lngLatOf(page, at(0, -60)));
    expect(await mode(page)).toBe('select');

    await setMode(page, 'drawLine');
    await click(page, at(-100, 100));
    await click(page, at(0, 120));
    await press(page, 'Escape');
    expect(await features(page)).toHaveLength(1);
    expect(await isDrawing(page)).toBe(false);
    // The first Escape discards the line being drawn, the second leaves the mode
    expect(await mode(page)).toBe('drawLine');
    await press(page, 'Escape');
    expect(await mode(page)).toBe('select');
  });

  it('finishes a line with a double click on a new position', async () => {
    await clearAll(page);
    await setMode(page, 'drawLine');
    await click(page, at(-100, 0));
    await click(page, at(0, -60));
    await page.mouse.dblclick(at(100, 0).x, at(100, 0).y);
    await settle(page);
    expect(await mode(page)).toBe('select');
    const [line] = await features(page);
    expect(coordinatesOf(line)).toHaveLength(3);
    expectNear((coordinatesOf(line) as number[][])[2], await lngLatOf(page, at(100, 0)));
  });

  it('draws a polygon closed on its first vertex, and Escape discards one', async () => {
    await clearAll(page);
    await setMode(page, 'drawPolygon');
    await click(page, at(-80, -60));
    await click(page, at(80, -60));
    await click(page, at(80, 60));
    await click(page, at(-80, 60));
    await click(page, at(-80, -60));
    const [polygon] = await features(page);
    expect(polygon.type).toBe('Polygon');
    const ring = outerRing(polygon);
    expect(ring).toHaveLength(5);
    expectNear(ring[2], await lngLatOf(page, at(80, 60)));

    await setMode(page, 'drawPolygon');
    await click(page, at(120, 100));
    await click(page, at(200, 100));
    await press(page, 'Escape');
    expect(await features(page)).toHaveLength(1);
    expect(await isDrawing(page)).toBe(false);
    expect(await mode(page)).toBe('drawPolygon');
    await press(page, 'Escape');
    expect(await mode(page)).toBe('select');
  });

  it('finishes a polygon with a double click, on its last vertex or on a new position', async () => {
    await clearAll(page);
    const zoom = await page.evaluate(() => (window as unknown as E2EWindow).map.getZoom());
    await setMode(page, 'drawPolygon');
    await click(page, at(-80, -60));
    await click(page, at(80, -60));
    await click(page, at(80, 60));
    await page.mouse.dblclick(at(80, 60).x, at(80, 60).y);
    await settle(page);
    expect(await mode(page)).toBe('select');
    expect(await isDrawing(page)).toBe(false);
    const [triangle] = await features(page);
    expect(triangle.type).toBe('Polygon');
    expect(outerRing(triangle)).toHaveLength(4);
    expectNear(outerRing(triangle)[2], await lngLatOf(page, at(80, 60)));

    await clearAll(page);
    await setMode(page, 'drawPolygon');
    await click(page, at(-80, -60));
    await click(page, at(80, -60));
    await click(page, at(80, 60));
    await page.mouse.dblclick(at(-80, 60).x, at(-80, 60).y);
    await settle(page);
    expect(await mode(page)).toBe('select');
    const [square] = await features(page);
    expect(outerRing(square)).toHaveLength(5);
    expectNear(outerRing(square)[3], await lngLatOf(page, at(-80, 60)));
    // The double clicks did not zoom the map
    expect(await page.evaluate(() => (window as unknown as E2EWindow).map.getZoom())).toBe(zoom);
  });

  it('draws a circle from its center and radius, and Escape discards one', async () => {
    await clearAll(page);
    await setMode(page, 'drawCircle');
    await click(page, at(0, 0));
    await page.mouse.move(at(60, 0).x, at(60, 0).y, { steps: 4 });
    await click(page, at(60, 0));
    const [circle] = await features(page);
    expect(circle.type).toBe('Circle');
    expect(await mode(page)).toBe('select');

    await setMode(page, 'drawCircle');
    await click(page, at(-150, -100));
    await page.mouse.move(at(-100, -100).x, at(-100, -100).y, { steps: 4 });
    await press(page, 'Escape');
    expect(await features(page)).toHaveLength(1);
    expect(await isDrawing(page)).toBe(false);
  });

  it('draws an area from code with draw.drawing, through the input of the plugins', async () => {
    await clearAll(page);
    await setMode(page, 'drawPolygon');
    const seen = await page.evaluate(() => {
      const { draw } = window as unknown as E2EWindow;
      const clicks: string[] = [];
      const remove = draw.extensions.plugins.add({
        name: 'e2e-drawing-probe',
        onAdd() {},
        input: {
          onClick(event) {
            clicks.push(event.original.type);
          },
        },
      });
      const placed = [
        [139.699, 35.679],
        [139.701, 35.679],
        [139.701, 35.681],
      ].map((position) => draw.drawing.addVertex(position));
      const finished = draw.drawing.finish();
      remove();
      return { placed, finished, clicks };
    });
    await settle(page);
    expect(seen).toEqual({
      placed: [true, true, true],
      finished: true,
      clicks: ['click', 'click', 'click'],
    });
    const [area] = await features(page);
    expect(area.type).toBe('Polygon');
    expectNear(outerRing(area)[1], [139.701, 35.679], 1e-9);
    expect(await mode(page)).toBe('select');
  });

  it('draws a freehand stroke with a drag, and Escape during a stroke discards it', async () => {
    await clearAll(page);
    await setMode(page, 'drawFreehand');
    await drag(page, at(-120, 80), at(120, 40), 16);
    const [stroke] = await features(page);
    expect(stroke.type).toBe('Freehand');
    expect((coordinatesOf(stroke) as number[][]).length).toBeGreaterThan(2);
    expect(await mode(page)).toBe('drawFreehand');

    // Escape while the button is down cancels the drag (dragcancel), and the release that
    // follows draws nothing
    await page.mouse.move(at(-120, -80).x, at(-120, -80).y);
    await page.mouse.down();
    await page.mouse.move(at(100, -60).x, at(100, -60).y, { steps: 12 });
    await press(page, 'Escape');
    await page.mouse.up();
    await settle(page);
    expect(await features(page)).toHaveLength(1);
    expect(await isDrawing(page)).toBe(false);

    await press(page, 'Escape');
    expect(await mode(page)).toBe('select');
  });

  it('zooms on a double tap on the empty map only, not on a feature or while drawing', async () => {
    await clearAll(page);
    const start = await page.evaluate(() => (window as unknown as E2EWindow).map.getZoom());
    const cdp = await page.context().newCDPSession(page);
    let time = Date.now() / 1000;
    /** Taps of a finger, their events stamped, so a slow page does not change the gaps */
    async function tapsAt(taps: readonly (readonly [PagePoint, number])[]): Promise<number> {
      time += 2;
      for (const [point, ms] of taps) {
        const touchPoints = [{ x: point.x, y: point.y }];
        const timestamp = time + ms / 1000;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints, timestamp });
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchEnd',
          touchPoints: [],
          timestamp: timestamp + 0.03,
        });
      }
      // Long enough for the zoom animation
      await page.waitForTimeout(400);
      await settle(page);
      return page.evaluate((zoom) => {
        const { map } = window as unknown as E2EWindow;
        const zoomed = map.getZoom() - zoom;
        map.jumpTo({ zoom, center: [139.7, 35.68] });
        return zoomed;
      }, start);
    }

    const taps = (point: PagePoint, times: number[]) =>
      tapsAt(times.map((ms) => [point, ms] as const));
    const twoTaps = (first: PagePoint, second: PagePoint, gapMs: number) =>
      tapsAt([
        [first, 0],
        [second, gapMs],
      ]);

    // On the empty map
    expect(await twoTaps(at(0, 0), at(0, 0), 150)).toBeCloseTo(1, 6);
    expect(await twoTaps(at(0, 0), at(0, 0), 150)).toBeCloseTo(1, 6);

    // The two taps after the first, which MapLibre alone pairs with it
    expect(await taps(at(0, 0), [0, 400, 550])).toBeCloseTo(1, 6);
    // The camera an application moves on the dblclick of two taps, with the zoom off, goes on
    await page.evaluate(() => {
      const { map } = window as unknown as E2EWindow;
      map.doubleClickZoom.disable();
      map.once('dblclick', () => map.easeTo({ zoom: map.getZoom() - 1, duration: 100 }));
    });
    expect(await twoTaps(at(0, 0), at(0, 0), 150)).toBeCloseTo(-1, 6);
    await page.evaluate(() => (window as unknown as E2EWindow).map.doubleClickZoom.enable());

    // On a feature: a double tap, and two taps MapLibre alone pairs (in time, in distance)
    const ring = await Promise.all(
      [at(-60, -60), at(60, -60), at(60, 60), at(-60, 60), at(-60, -60)].map((p) =>
        lngLatOf(page, p),
      ),
    );
    await page.evaluate((coordinates) => {
      (window as unknown as E2EWindow).draw.features.create({
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [coordinates] },
      });
    }, ring);
    await settle(page);
    expect(await twoTaps(at(0, 0), at(0, 0), 150)).toBe(0);
    expect(await selectedIds(page)).toHaveLength(1);
    expect(await twoTaps(at(0, 0), at(0, 0), 400)).toBe(0);
    expect(await twoTaps(at(0, 0), at(25, 0), 150)).toBe(0);

    // While drawing: two vertices 25 pixels apart, then a double tap
    await setMode(page, 'drawLine');
    expect(await twoTaps(at(-120, 100), at(-95, 100), 200)).toBe(0);
    expect(await isDrawing(page)).toBe(true);
    expect(await twoTaps(at(120, 100), at(120, 100), 150)).toBe(0);
    expect(await isDrawing(page)).toBe(false);

    expect(
      await page.evaluate(() => (window as unknown as E2EWindow).map.doubleClickZoom.isEnabled()),
    ).toBe(true);
    await cdp.detach();
    await clearAll(page);
  });

  it('leaves the pan on after a freehand click, and a double click does not zoom the map', async () => {
    await clearAll(page);
    const zoom = await page.evaluate(() => (window as unknown as E2EWindow).map.getZoom());
    await setMode(page, 'drawFreehand');
    await click(page, at(0, 0));
    expect(
      await page.evaluate(() => (window as unknown as E2EWindow).map.dragPan.isEnabled()),
    ).toBe(true);

    await page.mouse.dblclick(at(40, 20).x, at(40, 20).y);
    // Long enough for the zoom animation of a double click to have moved the map
    await page.waitForTimeout(400);
    await settle(page);
    expect(await page.evaluate(() => (window as unknown as E2EWindow).map.getZoom())).toBe(zoom);
    expect(
      await page.evaluate(() => (window as unknown as E2EWindow).map.dragPan.isEnabled()),
    ).toBe(true);
    expect(await features(page)).toHaveLength(0);

    await press(page, 'Escape');
    expect(await mode(page)).toBe('select');
  });

  it('selects a polygon with a click and moves it with a drag', async () => {
    await clearAll(page);
    await setMode(page, 'drawPolygon');
    for (const p of [at(-40, -40), at(40, -40), at(40, 40), at(-40, 40), at(-40, -40)]) {
      await click(page, p);
    }
    const [before] = await features(page);

    await click(page, at(0, 0));
    expect(await selectedIds(page)).toEqual([before.id]);

    await drag(page, at(0, 0), at(100, 50));
    const [after] = await features(page);
    expectNear(outerRing(after)[0], await lngLatOf(page, at(60, 10)));
  });

  it('moves a vertex of the selected polygon with a drag on its handle', async () => {
    await clearAll(page);
    await setMode(page, 'drawPolygon');
    for (const p of [at(-40, -40), at(40, -40), at(40, 40), at(-40, 40), at(-40, -40)]) {
      await click(page, p);
    }
    await click(page, at(0, 0));

    await drag(page, at(40, 40), at(90, 70));
    const [after] = await features(page);
    const ring = outerRing(after);
    expectNear(ring[2], await lngLatOf(page, at(90, 70)));
    expectNear(ring[1], await lngLatOf(page, at(40, -40)));
  });

  it('moves a selected point with a drag anywhere in its frame: the marker and the margin', async () => {
    await clearAll(page);
    await setMode(page, 'drawPoint');
    await click(page, at(0, 0));
    const [before] = await features(page);
    await click(page, at(0, 0));
    expect(await selectedIds(page)).toEqual([before.id]);

    // The frame spans the marker (a radius of 6 px and an outline of 2 px) and the margin of
    // 10 px: 18 px from the point, beyond the 16 px of a 12 px box with the margin
    await drag(page, at(17, 0), at(67, 20));
    const [after] = await features(page);
    expectNear(coordinatesOf(after) as number[], await lngLatOf(page, at(50, 20)));
  });

  it('does not move a feature when the press stays within the drag threshold', async () => {
    await clearAll(page);
    await setMode(page, 'drawPoint');
    await click(page, at(0, 0));
    const [before] = await features(page);

    await click(page, at(0, 0));
    await drag(page, at(0, 0), at(2, 0), 2);
    const [after] = await features(page);
    expect(coordinatesOf(after)).toEqual(coordinatesOf(before));
    expect(await selectedIds(page)).toEqual([before.id]);
  });

  it('deletes the selection with the Delete key', async () => {
    await clearAll(page);
    await setMode(page, 'drawPoint');
    await click(page, at(30, 30));
    await setMode(page, 'drawPoint');
    await click(page, at(-30, -30));
    const [first, second] = await features(page);

    await click(page, at(30, 30));
    expect(await selectedIds(page)).toEqual([first.id]);
    await press(page, 'Delete');
    expect((await features(page)).map((f) => f.id)).toEqual([second.id]);
  });

  it('stops editing while read-only and resumes when it is turned off', async () => {
    await clearAll(page);
    await setMode(page, 'drawPolygon');
    for (const p of [at(-40, -40), at(40, -40), at(40, 40), at(-40, 40), at(-40, -40)]) {
      await click(page, p);
    }
    const [before] = await features(page);
    await page.evaluate(() => (window as unknown as E2EWindow).draw.setReadOnly(true));

    await click(page, at(0, 0));
    await drag(page, at(0, 0), at(100, 50));
    await drag(page, at(40, 40), at(90, 70));
    await press(page, 'Delete');
    expect(await features(page)).toEqual([before]);
    // Entering a drawing mode is local state and passes; the drawing is not written
    await setMode(page, 'drawPoint');
    await click(page, at(150, 150));
    expect(await features(page)).toEqual([before]);
    await setMode(page, 'select');

    await page.evaluate(() => (window as unknown as E2EWindow).draw.setReadOnly(false));
    await click(page, at(0, 0));
    await drag(page, at(0, 0), at(100, 50));
    const [after] = await features(page);
    expectNear(outerRing(after)[0], await lngLatOf(page, at(60, 10)));
  });
});

describe('a thin line and the stroke of a polygon under the real pointer', () => {
  afterAll(async () => {
    await page.evaluate(
      (camera) => (window as unknown as E2EWindow).map.jumpTo(camera),
      FLAT as { center: [number, number]; zoom: number },
    );
    await settle(page);
  });

  it('selects a line drawn far under one pixel wide, and a polygon by its stroke and its fill', async () => {
    await clearAll(page);
    await setMode(page, 'drawLine');
    for (const p of [at(-200, -40), at(-40, -120), at(-40, -120)]) await click(page, p);
    await setMode(page, 'drawPolygon');
    for (const p of [at(40, 40), at(200, 40), at(200, 200), at(40, 200), at(40, 40)]) {
      await click(page, p);
    }
    const [line, polygon] = await features(page);
    expect([line.type, polygon.type]).toEqual(['LineString', 'Polygon']);
    const [start, end] = coordinatesOf(line) as number[][];
    const ring = outerRing(polygon);

    // Created at zoom 14 with a width of 2 px: at zoom 11 it is drawn a quarter of a pixel wide
    for (const zoom of [14, 12, 11]) {
      await page.evaluate((z) => (window as unknown as E2EWindow).map.setZoom(z), zoom);
      await settle(page);
      const a = await pageOf(page, start);
      const b = await pageOf(page, end);
      const corner = await pageOf(page, ring[0]);
      const opposite = await pageOf(page, ring[2]);
      const clicks: Array<[PagePoint, string]> = [
        // On the path of the line, and 4 px beside it
        [{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, line.id],
        [{ x: a.x + (b.x - a.x) * 0.25, y: a.y + (b.y - a.y) * 0.25 + 4 }, line.id],
        // On the top edge of the polygon, 3 px outside it, and inside its fill
        [{ x: (corner.x + opposite.x) / 2, y: corner.y - 3 }, polygon.id],
        [{ x: (corner.x + opposite.x) / 2, y: (corner.y + opposite.y) / 2 }, polygon.id],
      ];
      for (const [p, id] of clicks) {
        await page.evaluate(() => (window as unknown as E2EWindow).draw.selection.clear());
        await click(page, p);
        expect({ zoom, p, ids: await selectedIds(page) }).toEqual({ zoom, p, ids: [id] });
      }
    }
  });
});

describe('a point with a companion under the real pointer', () => {
  it('selects the point with a click on its marker, and gives a click on the companion to it', async () => {
    await clearAll(page);
    const position = await lngLatOf(page, CENTER);
    const id = await page.evaluate((coordinates) => {
      const { draw } = window as unknown as E2EWindow;
      const w = window as unknown as { e2eLeadClicks: string[] };
      w.e2eLeadClicks = [];
      const feature = draw.features.create({
        type: 'Point',
        geometry: { type: 'Point', coordinates },
        properties: { companion: true },
      });
      if (!feature) throw new Error('no feature');
      // Hit within 60 px of the point, as the padding of a leader line starting there
      draw.extensions.companionProviders.add({
        name: 'e2e-lead',
        has: (f) => f.getProperty('companion') === true,
        draw() {},
        hitTest(f, ctx) {
          const [x, y] = ctx.screen.project((f.geometry as { coordinates: number[] }).coordinates);
          const distancePx = Math.hypot(ctx.point[0] - x, ctx.point[1] - y);
          return distancePx <= 60
            ? { kind: 'companion', id: 'lead', featureId: f.id, distancePx }
            : null;
        },
        onClick(f) {
          w.e2eLeadClicks.push(f.id);
          return true;
        },
      });
      return feature.id;
    }, position);
    const leadClicks = () =>
      page.evaluate(() => (window as unknown as { e2eLeadClicks: string[] }).e2eLeadClicks);

    try {
      // The center and the outline of the marker (6 px and a 2 px outline by default), beyond
      // the tolerance of the position
      for (const p of [at(0, 0), at(7, 0), at(0, -7)]) {
        await page.evaluate(() => (window as unknown as E2EWindow).draw.selection.clear());
        await click(page, p);
        expect(await selectedIds(page)).toEqual([id]);
      }
      expect(await leadClicks()).toEqual([]);

      // Away from the marker the companion takes the click, and the selection stays
      await click(page, at(40, 0));
      expect(await leadClicks()).toEqual([id]);
      expect(await selectedIds(page)).toEqual([id]);
    } finally {
      await page.evaluate(() =>
        (window as unknown as E2EWindow).draw.extensions.companionProviders.remove('e2e-lead'),
      );
    }
  });
});

describe('the snap indicator belongs to the input of the mode', () => {
  /** The pixels of the snap color (#00C7BE) in a box of 60 px around a page point */
  async function snapPixels(point: PagePoint): Promise<number> {
    return page.evaluate(
      (pt) =>
        new Promise<number>((resolve) => {
          const { map } = window as unknown as E2EWindow;
          map.once('render', () => {
            const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
            const rect = map.getCanvas().getBoundingClientRect();
            const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
            const size = Math.round(60 * ratio);
            const x = Math.round((pt.x - rect.left) * ratio) - size / 2;
            const y = gl.drawingBufferHeight - Math.round((pt.y - rect.top) * ratio) - size / 2;
            const pixels = new Uint8Array(size * size * 4);
            gl.readPixels(x, y, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            let count = 0;
            for (let i = 0; i < pixels.length; i += 4) {
              const near =
                Math.abs(pixels[i] - 0x00) < 24 &&
                Math.abs(pixels[i + 1] - 0xc7) < 24 &&
                Math.abs(pixels[i + 2] - 0xbe) < 24;
              if (near && pixels[i + 3] > 0) count++;
            }
            resolve(count);
          });
          map.triggerRepaint();
        }),
      point,
    );
  }

  /** The last result snap.changed carried: its kind, or null */
  async function lastSnap(): Promise<string | null | undefined> {
    return page.evaluate(() => {
      const snaps = (window as unknown as { e2eSnaps: Array<string | null> }).e2eSnaps;
      return snaps[snaps.length - 1];
    });
  }

  beforeAll(async () => {
    await clearAll(page);
    const target = await lngLatOf(page, at(0, 0));
    await page.evaluate((coordinates) => {
      const { draw } = window as unknown as E2EWindow;
      draw.features.create({ type: 'Point', geometry: { type: 'Point', coordinates } });
      const w = window as unknown as { e2eSnaps: Array<string | null> };
      w.e2eSnaps = [];
      draw.on('snap.changed', ({ result }) => w.e2eSnaps.push(result?.target?.kind ?? null));
    }, target);
    await settle(page);
  });

  afterAll(async () => {
    await page.evaluate(() =>
      (window as unknown as E2EWindow).draw.options.update({ snapping: { enabled: true } }),
    );
    await clearAll(page);
  });

  /** Enters drawLine and snaps to the point with the real pointer */
  async function snapInDrawLine(): Promise<void> {
    await setMode(page, 'drawLine');
    await page.mouse.move(at(20, 20).x, at(20, 20).y);
    await page.mouse.move(at(4, 0).x, at(4, 0).y);
    await settle(page);
    expect(await lastSnap()).toBe('vertex');
    expect(await snapPixels(at(0, 0))).toBeGreaterThan(0);
  }

  it('goes when the mode is left, and a hover in select does not snap', async () => {
    await snapInDrawLine();

    await setMode(page, 'select');
    expect(await lastSnap()).toBeNull();
    expect(await snapPixels(at(0, 0))).toBe(0);

    await page.mouse.move(at(3, 1).x, at(3, 1).y);
    await page.mouse.move(at(4, 0).x, at(4, 0).y);
    await settle(page);
    expect(await lastSnap()).toBeNull();
    expect(await snapPixels(at(0, 0))).toBe(0);
  });

  it('goes when snapping is turned off', async () => {
    await snapInDrawLine();

    await page.evaluate(() =>
      (window as unknown as E2EWindow).draw.options.update({ snapping: { enabled: false } }),
    );
    expect(await lastSnap()).toBeNull();
    expect(await snapPixels(at(0, 0))).toBe(0);
  });
});

describe('the stacking order on a real map', () => {
  it('places external entries and layerOrder datasets with reorder, and the runs follow', async () => {
    const result = await page.evaluate(() => {
      const { draw } = window as unknown as E2EWindow;
      draw.options.update({ isExternalEntry: (id) => id.startsWith('base:') });
      const [first] = draw.layers.list();
      const itemsOf = (id: string) =>
        draw.layers.listItemIds(id, { start: 0, end: draw.layers.countItems(id) });
      const itemsBefore = itemsOf(first.id);
      draw.layers.create({ id: 'e2e-second' });
      draw.datasets.add({ id: 'e2e-parcels', rows: [], order: 'layerOrder' });
      draw.layers.reorder([first.id, 'base:roads', 'e2e-parcels', 'e2e-second']);
      const placed = {
        order: [...draw.getStore().getLayerOrder()],
        runs: draw.getLayerStack().map(({ from, to }) => [from, to]),
        items: draw.layers.list().map((layer) => itemsOf(layer.id)),
      };
      draw.layers.delete('e2e-second');
      draw.datasets.remove('e2e-parcels');
      draw.options.update({ isExternalEntry: () => false });
      return { ...placed, firstId: first.id, itemsBefore };
    });
    expect(result.order).toEqual([result.firstId, 'base:roads', 'e2e-parcels', 'e2e-second']);
    expect(result.runs).toEqual([
      [0, 1],
      [2, 4],
    ]);
    expect(result.items).toEqual([result.itemsBefore, []]);
  });
});

describe('drawing on a pitched and rotated map', () => {
  beforeAll(async () => {
    await page.evaluate(() =>
      (window as unknown as E2EWindow).map.jumpTo({ zoom: 15, pitch: 55, bearing: 35 }),
    );
    await settle(page);
  });

  afterAll(async () => {
    await page.evaluate((camera) => {
      const { map, draw } = window as unknown as E2EWindow;
      map.jumpTo({ ...camera, pitch: 0, bearing: 0 });
      draw.options.update({ snapping: { enabled: true } });
    }, FLAT);
  });

  it('puts the vertices under the pointer and moves the polygon to where it is dropped', async () => {
    await clearAll(page);
    // Snapping is turned off: its constraints (a right angle, the extension of an edge) are
    // taken on the ground and would rightly pull a vertex off the pointer
    await page.evaluate(() =>
      (window as unknown as E2EWindow).draw.options.update({ snapping: { enabled: false } }),
    );
    const corners = [at(-60, -30), at(60, -40), at(70, 60), at(-70, 50)];
    await setMode(page, 'drawPolygon');
    for (const p of [...corners, corners[0]]) await click(page, p);
    const [polygon] = await features(page);
    const ring = outerRing(polygon);
    for (let i = 0; i < corners.length; i++) {
      // The projection is not linear: the vertex is where maplibre unprojects the pointer
      expectNear(ring[i], await lngLatOf(page, corners[i]));
    }

    await click(page, at(0, 10));
    expect(await selectedIds(page)).toEqual([polygon.id]);
    await drag(page, at(0, 10), at(40, -30));
    const [moved] = await features(page);
    const from = await lngLatOf(page, at(0, 10));
    const to = await lngLatOf(page, at(40, -30));
    // The polygon is carried by the ground offset between the press and the release, which on
    // a pitched and rotated map is nothing like the screen offset
    for (let i = 0; i < corners.length; i++) {
      expectNear(outerRing(moved)[i], [ring[i][0] + to[0] - from[0], ring[i][1] + to[1] - from[1]]);
    }

    // A vertex handle is hit where it is drawn and follows the pointer
    await drag(page, await pageOf(page, outerRing(moved)[1]), at(120, -90));
    const [edited] = await features(page);
    expectNear(outerRing(edited)[1], await lngLatOf(page, at(120, -90)));
  });
});

describe('the combined frame of a multiple selection on a turned and pitched map', () => {
  /**
   * How the frame (green) and the corner handles (blue) lie: how far the frame strays outside
   * the convex hull of the handles, and how far the farthest corner of that hull is from the
   * frame (CSS px)
   */
  async function frameAgainstHandles(): Promise<{ outside: number; reach: number }> {
    return page.evaluate(
      () =>
        new Promise<{ outside: number; reach: number }>((resolve) => {
          const { map } = window as unknown as E2EWindow;
          map.once('render', () => {
            const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
            const width = gl.drawingBufferWidth;
            const height = gl.drawingBufferHeight;
            const ratio = width / map.getCanvas().clientWidth;
            const pixels = new Uint8Array(width * height * 4);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            const green: number[][] = [];
            const blue: number[][] = [];
            for (let y = 0; y < height; y++) {
              for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4;
                const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
                const at = [x / ratio, (height - 1 - y) / ratio];
                if (g > 200 && r < 60 && b < 60) green.push(at);
                else if (b > 200 && r < 60 && g < 60) blue.push(at);
              }
            }
            // The convex hull of the handles (monotone chain), counterclockwise in y-down terms
            const sorted = [...blue].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
            const cross = (o: number[], a: number[], b: number[]) =>
              (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
            const half = (points: number[][]) => {
              const chain: number[][] = [];
              for (const p of points) {
                while (
                  chain.length >= 2 &&
                  cross(chain[chain.length - 2], chain[chain.length - 1], p) <= 0
                ) {
                  chain.pop();
                }
                chain.push(p);
              }
              chain.pop();
              return chain;
            };
            const hull = [...half(sorted), ...half([...sorted].reverse())];
            // How far a point is outside the hull (0 inside)
            const outsideOf = (p: number[]) => {
              let worst = 0;
              for (let i = 0; i < hull.length; i++) {
                const a = hull[i];
                const b = hull[(i + 1) % hull.length];
                const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
                if (length === 0) continue;
                worst = Math.max(worst, -cross(a, b, p) / length);
              }
              return worst;
            };
            const outside = Math.max(...green.map(outsideOf));
            const reach = Math.max(
              ...hull.map((corner) =>
                Math.min(...green.map((p) => Math.hypot(p[0] - corner[0], p[1] - corner[1]))),
              ),
            );
            resolve({ outside, reach });
          });
          map.triggerRepaint();
        }),
    );
  }

  beforeAll(async () => {
    await clearAll(page);
    const squares = [
      [at(-120, -60), at(-40, 20)],
      [at(30, 0), at(110, 70)],
    ];
    const rings: number[][][] = [];
    for (const [from, to] of squares) {
      const corners = [from, { x: to.x, y: from.y }, to, { x: from.x, y: to.y }, from];
      rings.push(await Promise.all(corners.map((corner) => lngLatOf(page, corner))));
    }
    await page.evaluate((list) => {
      const { draw } = window as unknown as E2EWindow;
      const w = window as unknown as { e2eSelectionStyle: unknown };
      w.e2eSelectionStyle = draw.options.get().selectionStyle;
      draw.options.update({
        selectionStyle: {
          boundingBox: {
            stroke: { width: 2, color: '#00ff00', opacity: 1, lineStyle: 'solid' },
            margin: 10,
          },
          resizeHandle: {
            point: {
              shape: 'square',
              size: 10,
              fillColor: '#0000ff',
              fillOpacity: 1,
              strokeColor: '#0000ff',
              strokeWidth: 0,
              strokeOpacity: 1,
            },
          },
        },
      });
      const ids = list.map(
        (ring) =>
          draw.features.create({
            type: 'Polygon',
            geometry: { type: 'Polygon', coordinates: [ring] },
            style: { strokeColor: '#808080', fillColor: '#808080' },
          })?.id ?? '',
      );
      draw.selection.set('feature', ids);
    }, rings);
    await settle(page);
  });

  afterAll(async () => {
    await page.evaluate((camera) => {
      const { map, draw } = window as unknown as E2EWindow;
      map.jumpTo({ ...camera, pitch: 0, bearing: 0 });
      const saved = (window as unknown as { e2eSelectionStyle: unknown }).e2eSelectionStyle;
      draw.options.update({ selectionStyle: saved as never });
    }, FLAT);
    await clearAll(page);
  });

  it.each([
    { bearing: 30, pitch: 0 },
    { bearing: 30, pitch: 50 },
  ])('has its corners on the corner handles at bearing $bearing, pitch $pitch', async (view) => {
    await page.evaluate((camera) => (window as unknown as E2EWindow).map.jumpTo(camera), view);
    await settle(page);
    const { outside, reach } = await frameAgainstHandles();
    // The frame stays within the hull of the handles (its line is 2 px wide)
    expect(outside).toBeLessThanOrEqual(1.5);
    // and runs into every handle: the frame leaves a 10 px handle within its side
    expect(reach).toBeLessThanOrEqual(12);
  });
});

describe('a replaced Store that held its features before the instance, with null fields', () => {
  afterAll(async () => {
    // The other tests use an instance over the built-in Store
    await page.evaluate(() => {
      const w = window as unknown as E2EWindow & {
        e2e: { createDraw: typeof import('../index.js').createDraw };
      };
      w.draw.destroy();
      w.draw = w.e2e.createDraw(w.map);
    });
    await settle(page);
  });

  it('selects them with a click and with a Shift box', async () => {
    const ids = await page.evaluate(
      ({ point, line, polygon }) => {
        type RowStore = import('../store/index.js').Store;
        type Written = import('../index.js').Feature;
        const w = window as unknown as E2EWindow & {
          e2e: {
            createDraw: typeof import('../index.js').createDraw;
            internals: {
              createStore: () => RowStore;
              writeFeatureRows: (store: RowStore, features: readonly Written[]) => boolean;
            };
          };
        };
        // The built-in Store spread into an object of its own, written with rows
        const store: RowStore = { ...w.e2e.internals.createStore() };
        const base = {
          properties: {},
          layerId: 'held',
          groupId: null as unknown as undefined,
          visible: true,
          locked: false,
          style: {},
        };
        store.transact(() => {
          store.createLayer({
            id: 'held',
            name: 'Held',
            visible: true,
            locked: false,
            opacity: 1,
            // A Store may give the optional fields as null
            styleRule: null as unknown as undefined,
            metadata: null as unknown as undefined,
          });
          w.e2e.internals.writeFeatureRows(store, [
            {
              ...base,
              id: 'p',
              type: 'Point',
              geometry: { type: 'Point', coordinates: point },
            },
            {
              ...base,
              id: 'l',
              type: 'LineString',
              geometry: { type: 'LineString', coordinates: line },
            },
            {
              ...base,
              id: 'g',
              type: 'Polygon',
              geometry: { type: 'Polygon', coordinates: [polygon] },
            },
          ]);
        }, 'remote');
        w.draw.destroy();
        w.draw = w.e2e.createDraw(w.map, { store, initDefaultLayer: false });
        // The instance reads the null of the Store as undefined
        return w.draw.features
          .list()
          .filter((feature) => feature.groupId === undefined)
          .map((feature) => feature.id);
      },
      {
        point: await lngLatOf(page, at(-120, -80)),
        line: [await lngLatOf(page, at(-40, -100)), await lngLatOf(page, at(40, -100))],
        polygon: [
          await lngLatOf(page, at(60, 40)),
          await lngLatOf(page, at(160, 40)),
          await lngLatOf(page, at(160, 120)),
          await lngLatOf(page, at(60, 120)),
          await lngLatOf(page, at(60, 40)),
        ],
      },
    );
    await settle(page);
    expect(ids.sort()).toEqual(['g', 'l', 'p']);

    await click(page, at(-120, -80));
    expect(await selectedIds(page)).toEqual(['p']);
    await click(page, at(0, -100));
    expect(await selectedIds(page)).toEqual(['l']);
    await click(page, at(110, 80));
    expect(await selectedIds(page)).toEqual(['g']);

    await click(page, at(-200, 150));
    expect(await selectedIds(page)).toEqual([]);
    await page.keyboard.down('Shift');
    await drag(page, at(-180, -160), at(200, 160));
    await page.keyboard.up('Shift');
    expect((await selectedIds(page)).sort()).toEqual(['g', 'l', 'p']);
  });
});

describe('a diffed setStyle on a real map', () => {
  afterAll(async () => {
    // Back to the empty style the other tests were written against
    await page.evaluate(() => {
      const { map } = window as unknown as E2EWindow;
      map.setStyle({ version: 8, sources: {}, layers: [] });
    });
    await clearAll(page);
  });

  it('keeps the drawing on top of the layers the new style adds, and draws it', async () => {
    await clearAll(page);
    const ring = [
      await lngLatOf(page, at(-60, -60)),
      await lngLatOf(page, at(60, -60)),
      await lngLatOf(page, at(60, 60)),
      await lngLatOf(page, at(-60, 60)),
      await lngLatOf(page, at(-60, -60)),
    ];
    const result = await page.evaluate(async (coordinates) => {
      const { map, draw } = window as unknown as E2EWindow;
      draw.features.create({
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [coordinates] },
        style: { fillColor: '#ff0000', fillOpacity: 1 },
      });
      // The default diff mode: the custom layers are not in the serialized style, so the diff
      // leaves them where they are and adds the new layers above them
      map.setStyle({
        version: 8,
        sources: {},
        layers: [
          { id: 'a-bg', type: 'background', paint: { 'background-color': '#00ff00' } },
          { id: 'a-top', type: 'background', paint: { 'background-color': '#0000ff' } },
        ],
      });
      // Two frames for the style to settle, then the pixels of the next one
      const frame = (): Promise<void> =>
        new Promise((resolve) => requestAnimationFrame(() => resolve()));
      await frame();
      await frame();
      const pixels = await new Promise<{ inside: number[]; outside: number[] }>((resolve) => {
        map.once('render', () => {
          const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
          const read = (x: number, y: number): number[] => {
            const pixel = new Uint8Array(4);
            const column = Math.round(x * ratio);
            const row = gl.drawingBufferHeight - 1 - Math.round(y * ratio);
            gl.readPixels(column, row, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
            return Array.from(pixel);
          };
          const width = map.getCanvas().clientWidth;
          const height = map.getCanvas().clientHeight;
          resolve({ inside: read(width / 2, height / 2), outside: read(10, 10) });
        });
        map.triggerRepaint();
      });
      return { order: map.getLayersOrder(), ...pixels };
    }, ring);

    // map.getStyle().layers leaves the custom layers out, so the order is read from the map
    expect(result.order).toEqual(['a-bg', 'a-top', 'maplibre-gl-draw-layer']);
    expect(result.outside.slice(0, 3)).toEqual([0, 0, 255]);
    expect(result.inside.slice(0, 3)).toEqual([255, 0, 0]);
  });
});

describe('a custom feature type that draws with the shared fill alone', () => {
  afterAll(async () => {
    await clearAll(page);
  });

  it('fills the area the renderer gives to fill.draw', async () => {
    await clearAll(page);
    const ring = [
      await lngLatOf(page, at(-60, -60)),
      await lngLatOf(page, at(60, -60)),
      await lngLatOf(page, at(0, 60)),
      await lngLatOf(page, at(-60, -60)),
    ];
    const result = await page.evaluate(async (coordinates) => {
      const { map, draw } = window as unknown as E2EWindow;
      if (!draw.extensions.featureTypes.has('E2EFillOnly')) {
        // No line, no point and no shader of its own: the fill is the only thing drawn
        draw.extensions.featureTypes.add({
          type: 'E2EFillOnly',
          geometry: 'Polygon',
          renderer: {
            onAdd() {},
            draw(feature, ctx) {
              const rings = (feature.geometry as { coordinates: number[][][] }).coordinates;
              ctx.fill.draw(rings, { color: '#ff0000', opacity: 1 });
            },
            onRemove() {},
          },
        });
      }
      draw.features.create({
        type: 'E2EFillOnly',
        geometry: { type: 'Polygon', coordinates: [coordinates] },
      });
      const frame = (): Promise<void> =>
        new Promise((resolve) => requestAnimationFrame(() => resolve()));
      await frame();
      await frame();
      return new Promise<{ inside: number[]; outside: number[] }>((resolve) => {
        map.once('render', () => {
          const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
          const read = (x: number, y: number): number[] => {
            const pixel = new Uint8Array(4);
            const column = Math.round(x * ratio);
            const row = gl.drawingBufferHeight - 1 - Math.round(y * ratio);
            gl.readPixels(column, row, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
            return Array.from(pixel);
          };
          const width = map.getCanvas().clientWidth;
          const height = map.getCanvas().clientHeight;
          resolve({ inside: read(width / 2, height / 2), outside: read(10, 10) });
        });
        map.triggerRepaint();
      });
    }, ring);

    expect(result.inside.slice(0, 3)).toEqual([255, 0, 0]);
    expect(result.outside.slice(0, 3)).not.toEqual([255, 0, 0]);
  });
});
