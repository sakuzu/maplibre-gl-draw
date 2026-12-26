// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests: what is on the far side of the globe is not grabbed through the globe
 *
 * maplibre projects a coordinate of the far side to a place on the disc of the globe, where the
 * near side is seen. The point is not drawn there, so neither a click nor a drag there takes it
 * (#25), and the same point is taken once it is on the near side.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../test-utils.js';
import {
  type Bundle,
  bundlePage,
  click,
  drag,
  type E2EWindow,
  features,
  launchBrowser,
  openMapPage,
  pageOf,
  selectedIds,
  settle,
} from './harness.js';

/** On the far side of a globe seen from [0, 20], and inside its disc when projected */
const POINT: [number, number] = [170, 10];

interface TerrainWindow extends E2EWindow {
  e2e: {
    terrain: {
      addTestTerrain(map: import('maplibre-gl').Map, exaggeration: number): Promise<void>;
    };
  };
}

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

/** Opens a globe seen from a longitude, with one point, selected or not */
async function openGlobe(lng: number, selected: boolean, terrain = false): Promise<Page> {
  const page = await openMapPage(browser, bundle, { center: [lng, 20], zoom: 1.2 });
  if (terrain) {
    await page.evaluate(async () => {
      const { map, e2e } = window as unknown as TerrainWindow;
      await e2e.terrain.addTestTerrain(map, 1);
    });
  }
  await page.evaluate(
    ([coordinates, select]) => {
      const { map, draw } = window as unknown as E2EWindow;
      map.setProjection({ type: 'globe' });
      const point = draw.features.create({
        type: 'Point',
        geometry: { type: 'Point', coordinates: coordinates as [number, number] },
      });
      if (select && point) draw.selection.set('feature', [point.id]);
    },
    [POINT, selected] as const,
  );
  await settle(page);
  return page;
}

/** Drags from where maplibre projects the point, and tells where the point is afterwards */
async function dragPoint(page: Page): Promise<number[]> {
  const from = await pageOf(page, POINT);
  await drag(page, from, { x: from.x + 40, y: from.y });
  await settle(page);
  const [point] = await features(page);
  return (point.geometry as { coordinates: number[] }).coordinates;
}

describe('a point on the far side of the globe', () => {
  it('is not moved by a drag on the near side, selected', {
    timeout: browserTimeout(60_000),
  }, async () => {
    const page = await openGlobe(0, true);
    expect(await dragPoint(page)).toEqual(POINT);
    await page.close();
  });

  it('is not selected by a click on the near side', {
    timeout: browserTimeout(60_000),
  }, async () => {
    const page = await openGlobe(0, false);
    await click(page, await pageOf(page, POINT));
    expect(await selectedIds(page)).toEqual([]);
    await page.close();
  });

  it('is not selected or moved with terrain either, where points are hit on the screen', {
    timeout: browserTimeout(60_000),
  }, async () => {
    const page = await openGlobe(0, false, true);
    await click(page, await pageOf(page, POINT));
    expect(await selectedIds(page)).toEqual([]);
    expect(await dragPoint(page)).toEqual(POINT);
    await page.close();
  });

  it('is moved and selected once it is on the near side', {
    timeout: browserTimeout(60_000),
  }, async () => {
    const page = await openGlobe(170, false);
    await click(page, await pageOf(page, POINT));
    expect(await selectedIds(page)).toHaveLength(1);
    expect(await dragPoint(page)).not.toEqual(POINT);
    await page.close();
  });
});

/** An area on the far side of a globe seen from [0, 20], its corners inside the disc when projected */
const AREA: [number, number][] = [
  [160, 0],
  [180, 0],
  [180, 20],
  [160, 20],
  [160, 0],
];

describe('an area on the far side of the globe, selected', () => {
  /** Drags from where maplibre projects a corner, and tells whether the area changed */
  async function dragCorner(lng: number): Promise<boolean> {
    const page = await openMapPage(browser, bundle, { center: [lng, 20], zoom: 1.2 });
    await page.evaluate((ring) => {
      const { map, draw } = window as unknown as E2EWindow;
      map.setProjection({ type: 'globe' });
      const area = draw.features.create({
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [ring] },
      });
      if (area) draw.selection.set('feature', [area.id]);
    }, AREA);
    await settle(page);
    const from = await pageOf(page, AREA[0]);
    await drag(page, from, { x: from.x + 40, y: from.y });
    await settle(page);
    const [area] = await features(page);
    await page.close();
    return (
      JSON.stringify(area.geometry) !== JSON.stringify({ type: 'Polygon', coordinates: [AREA] })
    );
  }

  it('is not changed by a drag of the near side where a corner is projected', {
    timeout: browserTimeout(60_000),
  }, async () => {
    expect(await dragCorner(0)).toBe(false);
  });

  it('is changed by the same drag once it is on the near side', {
    timeout: browserTimeout(60_000),
  }, async () => {
    expect(await dragCorner(170)).toBe(true);
  });
});

describe('two areas on the far side of the globe, selected', () => {
  it('are not changed by a drag of the near side between their longitudes', {
    timeout: browserTimeout(60_000),
  }, async () => {
    const page = await openMapPage(browser, bundle, { center: [175, 10], zoom: 1.2 });
    await page.evaluate(() => {
      const { map, draw } = window as unknown as E2EWindow;
      map.setProjection({ type: 'globe' });
      const ids = [-25, 20].map((west) => {
        const ring = [
          [west, 0],
          [west + 10, 0],
          [west + 10, 20],
          [west, 20],
          [west, 0],
        ] as [number, number][];
        const geometry = { type: 'Polygon' as const, coordinates: [ring] };
        return draw.features.create({ type: 'Polygon', geometry })?.id ?? '';
      });
      draw.selection.set('feature', ids);
    });
    await settle(page);
    const before = JSON.stringify(await features(page));
    const from = await pageOf(page, [175, 10]);
    await drag(page, from, { x: from.x + 40, y: from.y });
    await settle(page);
    expect(JSON.stringify(await features(page))).toBe(before);
    await page.close();
  });
});
