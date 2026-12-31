// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The edits of a whole selection, and the taking back of the last edits, run in the browser as an
 * application runs them: with the drawing of the map between their parts
 *
 * What each writes is tested without a browser (`src/api/impl/`); here they run on a real map:
 * a copy of the selection, one style on every feature of it, the selection of every feature of
 * the layers (those in a group too), and the values before an edit written back a step at a time.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FeatureValues } from '../index.js';
import { bundlePage, type E2EWindow, launchBrowser, openMapPage, settle } from './harness.js';

const CAMERA = { center: [139.77, 35.68] as [number, number], zoom: 14 };

let browser: Browser;
let page: Page;

beforeAll(async () => {
  const [launched, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
  browser = launched;
  page = await openMapPage(browser, bundle, CAMERA);
});

afterAll(async () => {
  await browser?.close();
});

describe('edits of a whole selection', () => {
  it('selects every feature of the layers, copies them, and writes one style to the selection', async () => {
    const made = await page.evaluate(() => {
      const { draw } = window as unknown as E2EWindow;
      const first = draw.layers.create({ name: 'first' });
      const second = draw.layers.create({ name: 'second' });
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) {
        const west = 139.765 + i * 0.0015;
        const feature = draw.features.create({
          type: 'Polygon',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [west, 35.68],
                [west + 0.001, 35.68],
                [west + 0.001, 35.681],
                [west, 35.68],
              ],
            ],
          },
          layerId: (i >= 4 ? second : first)?.id,
        });
        if (feature) ids.push(feature.id);
      }
      // Two of them in a group, whose features are selected with those of their layer
      draw.groups.create({ name: 'pair', featureIds: ids.slice(0, 2) });
      draw.selection.set('feature', { layerIds: draw.layers.getOrder() });
      return { ids, selected: draw.selection.get().ids.toArray() };
    });
    expect(made.ids).toHaveLength(6);
    expect([...made.selected].sort()).toEqual([...made.ids].sort());

    const copied = await page.evaluate(async () => {
      const { draw } = window as unknown as E2EWindow;
      const counts = await draw.features.duplicate(
        { selection: true },
        { offset: { from: [139.77, 35.68], to: [139.77, 35.683] } },
      );
      return {
        changed: counts?.changedCount,
        features: draw.features.count(),
        selected: draw.selection.get().ids.toArray(),
      };
    });
    await settle(page);
    expect(copied.changed).toBe(6);
    expect(copied.features).toBe(12);
    // The selection stays on the originals
    expect([...copied.selected].sort()).toEqual([...made.ids].sort());

    const colored = await page.evaluate(async () => {
      const { draw } = window as unknown as E2EWindow;
      await draw.features.updateAll({ selection: true }, { style: { fillColor: '#f08c00' } });
      return draw.features
        .list()
        .filter((feature) => feature.style.fillColor === '#f08c00')
        .map((feature) => feature.id);
    });
    await settle(page);
    expect([...colored].sort()).toEqual([...made.ids].sort());
  });

  it('takes the last edits back a step at a time with the values before them', async () => {
    const seen = await page.evaluate(async () => {
      const { draw } = window as unknown as E2EWindow;
      const edits: FeatureValues[] = [];
      const stop = draw.document.subscribe(
        ({ source, previousValues }) => {
          if (source === 'local' && previousValues) edits.push(previousValues);
        },
        { previousValues: ['local'] },
      );
      const before = draw.features.count();
      const id = draw.features.create({
        type: 'Point',
        geometry: { type: 'Point', coordinates: [139.77, 35.678] },
        properties: { name: 'one' },
      })?.id as string;
      draw.features.update(id, { properties: { name: 'two' } });
      const name = () => draw.features.get(id)?.properties.name ?? null;
      const names = [name()];
      const count = edits.length;
      for (const edit of edits.reverse()) {
        await draw.features.restore([edit], { source: 'back' });
        names.push(name());
        draw.features.releaseValues([edit]);
      }
      stop();
      return { count, names, left: draw.features.count() - before };
    });
    await settle(page);
    expect(seen).toEqual({ count: 2, names: ['two', 'one', null], left: 0 });
  });
});
