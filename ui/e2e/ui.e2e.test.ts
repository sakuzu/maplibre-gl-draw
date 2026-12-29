// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests of `createDrawUI` on a real map
 *
 * Each test opens the page of the harness (a point, a line and a polygon, the interface in the
 * dark theme) and does one thing the way the user would, with the real pointer and keyboard of
 * the browser, then reads the result from the draw instance: the interface keeps nothing of the
 * drawing, so what it did is what core holds.
 */

import type { Browser, Locator, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { InspectorSelection } from '../src/index.js';
import {
  buildPage,
  type E2EWindow,
  launchBrowser,
  launchWebKit,
  openPage,
  pageOf,
  type Site,
  settle,
} from './harness.js';
import { testTimeout } from './timeout.js';

let browser: Browser;
let site: Site;
let page: Page;

beforeAll(async () => {
  [browser, site] = await Promise.all([launchBrowser(), buildPage()]);
}, testTimeout(120_000));

afterAll(async () => {
  await browser?.close();
});

afterEach(async () => {
  await page?.close();
});

/** The IDs of the features the page starts with */
function ids(): Promise<E2EWindow['ids']> {
  return page.evaluate(() => (window as unknown as E2EWindow).ids);
}

/** The current mode of the draw instance */
function mode(): Promise<string> {
  return page.evaluate(() => (window as unknown as E2EWindow).draw.getMode());
}

/** Polls a value of the page until it equals the expected one */
async function until<T>(read: () => Promise<T>, expected: T): Promise<void> {
  await expect.poll(read, { timeout: testTimeout(5_000) }).toEqual(expected);
}

/** The center of an element on the page */
async function centerOf(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('the element is not on the page');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

describe('the toolbar', () => {
  it('picks a tool by a press and by its key, and Escape on the map returns to select', async () => {
    page = await openPage(browser, site);
    const bar = page.locator('[data-role="drawbar"]');

    await bar.getByRole('button', { name: 'Polygon', exact: true }).click();
    expect(await mode()).toBe('drawPolygon');

    await page.keyboard.press('l');
    expect(await mode()).toBe('drawLine');

    // The first vertex of a line, on an empty part of the map, gives the canvas the focus
    const empty = await pageOf(page, [139.79, 35.665]);
    await page.mouse.click(empty.x, empty.y);
    await settle(page);
    // Escape drops the line being drawn, then leaves the tool
    await page.keyboard.press('Escape');
    await settle(page);
    expect(await mode()).toBe('drawLine');
    await page.keyboard.press('Escape');
    await settle(page);
    expect(await mode()).toBe('select');
    expect(await page.evaluate(() => (window as unknown as E2EWindow).draw.features.count())).toBe(
      3,
    );
  });
});

describe('the snapping settings', () => {
  it('open from the magnet above the toolbar, switch snapping, and close', async () => {
    page = await openPage(browser, site);
    const bar = page.locator('[data-role="drawbar"]');
    const magnet = bar.getByRole('button', { name: 'Snapping', exact: true });
    const settings = page.locator('[data-role="snapping"] [data-role="popover"]');
    const enabled = () =>
      page.evaluate(
        () => (window as unknown as E2EWindow).draw.options.get().snapping?.enabled !== false,
      );
    expect(await enabled()).toBe(true);
    expect(await magnet.getAttribute('aria-pressed')).toBe('true');

    await magnet.click();
    await settings.waitFor();
    const popoverBox = await settings.boundingBox();
    const barBox = await bar.boundingBox();
    if (!popoverBox || !barBox) throw new Error('the settings or the bar are not on the page');
    expect(popoverBox.y + popoverBox.height).toBeLessThanOrEqual(barBox.y);

    // The overlay gives the pointer to the popover: the press reaches the switch
    await settings.getByRole('switch', { name: 'Snapping', exact: true }).click();
    await until(enabled, false);
    expect(await magnet.getAttribute('aria-pressed')).toBe('false');
    expect(await settings.getByRole('switch', { name: 'Vertices', exact: true }).isDisabled()).toBe(
      true,
    );

    // A second press on the magnet closes it, and Escape too
    const at = await centerOf(magnet);
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => settings.count()).toBe(0);
    await page.mouse.click(at.x, at.y);
    await settings.waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => settings.count()).toBe(0);
    expect(await enabled()).toBe(false);
  });
});

describe('the inspector', () => {
  it('follows the selection and writes the fill color, the name and an attribute', async () => {
    page = await openPage(browser, site);
    const { polygon } = await ids();
    const inspector = page.locator('[data-role="inspector"]');
    await expect.poll(() => inspector.count()).toBe(0);

    await page.evaluate((id) => {
      (window as unknown as E2EWindow).draw.selection.set('feature', [id]);
    }, polygon);
    await inspector.getByRole('button', { name: 'Name', exact: true }).waitFor();
    expect(await inspector.getByRole('button', { name: 'Name', exact: true }).innerText()).toBe(
      'Block',
    );

    // The color field opens kata's ColorPicker; its code input commits a hex on change
    await inspector.getByRole('button', { name: 'Fill color' }).click();
    const code = page.getByRole('textbox', { name: 'Color code' });
    await code.fill('#1a2b3c');
    await code.press('Enter');
    const fill = () =>
      page.evaluate(
        (id) => (window as unknown as E2EWindow).draw.features.get(id)?.style?.fillColor,
        polygon,
      );
    await until(fill, '#1A2B3C');
    await code.press('Escape');

    // The name, changed where it stands
    await inspector.getByRole('button', { name: 'Name', exact: true }).click();
    const name = inspector.getByRole('textbox', { name: 'Name' });
    await name.fill('Market');
    await name.press('Enter');
    await until(
      () =>
        page.evaluate(
          (id) => (window as unknown as E2EWindow).draw.features.get(id)?.properties.name,
          polygon,
        ),
      'Market',
    );

    // An attribute added in the Attributes tab
    await inspector.getByRole('button', { name: 'Attributes', exact: true }).click();
    await inspector.getByRole('button', { name: 'Add an attribute' }).click();
    await page.keyboard.type('height');
    await page.keyboard.press('Tab');
    await page.keyboard.type('12');
    await page.keyboard.press('Enter');
    await until(
      () =>
        page.evaluate(
          (id) => (window as unknown as E2EWindow).draw.features.get(id)?.properties.height,
          polygon,
        ),
      '12',
    );
  });
});

describe('the summary of the features selected', () => {
  it('is what core gives after each change of what it is read from', async () => {
    page = await openPage(browser, site);
    const wrong = await page.evaluate(async () => {
      const { draw, ui, layerId } = window as unknown as E2EWindow;
      const out: string[] = [];
      // A section of the application gets the summary the interface holds each time it is read
      let shown: InspectorSelection | undefined;
      ui.inspector?.sections.add({
        id: 'summary',
        title: 'Summary',
        appliesTo: (selection) => {
          shown = selection;
          return true;
        },
      });
      const soon = () => new Promise((resolve) => setTimeout(resolve));
      /** Makes a change once the summary before it shows, then compares it with a new one */
      const changeOf = async (name: string, change: () => unknown) => {
        const before = JSON.stringify(shown?.summary);
        await change();
        await soon();
        const { ids } = draw.selection.get();
        const now = JSON.stringify(draw.features.summarize(ids));
        if (now === before) out.push(`${name}: nothing changed`);
        if (JSON.stringify(shown?.summary) !== now) out.push(`${name}: an old summary`);
        if (shown?.ids !== ids) out.push(`${name}: old IDs`);
      };
      const squares = draw.features.createMany(
        Array.from({ length: 3000 }, (_, i) => {
          const [x, y] = [139.7 + (i % 60) * 0.001, 35.6 + Math.floor(i / 60) * 0.001];
          const ring = [
            [x, y],
            [x + 0.0005, y],
            [x + 0.0005, y + 0.0005],
            [x, y],
          ];
          return { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } } as const;
        }),
      );
      if (!squares) throw new Error('the squares were not created');
      const ids = squares.map((f) => f.id);
      const group = draw.groups.create({ featureIds: ids.slice(0, 10) });
      if (!group) throw new Error('the group was not created');

      await changeOf('the selection', () => draw.selection.set('feature', ids));
      await changeOf('the rule of a layer', () =>
        draw.layers.update(layerId, { styleRule: { kind: 'single', color: '#00ff00' } }),
      );
      await changeOf('a feature', () =>
        draw.features.update(ids[20], { style: { fillColor: '#ff0000' } }),
      );
      await changeOf('the lock of a group', () => draw.groups.update(group.id, { locked: true }));
      await changeOf('the lock of a group off', () =>
        draw.groups.update(group.id, { locked: false }),
      );
      await changeOf('the default look', () =>
        draw.options.update({ style: { polygon: { strokeWidth: 7 } } }),
      );
      let parts = 0;
      const off = draw.on('document.changed', () => parts++);
      await changeOf('an edit in parts', () =>
        draw.features.updateAll(ids, { style: { fillColor: '#0000ff' } }),
      );
      off();
      if (parts < 2) out.push(`the edit was written in ${parts} part`);
      await changeOf('a deletion of some', () => draw.features.deleteMany(ids.slice(0, 2000)));
      return out;
    });
    expect(wrong).toEqual([]);
  });
});

describe('the style of many features', () => {
  /**
   * Selects many points, presses colors of the inspector one after the other, then, while the
   * first is still being written, selects 50 of them and presses green
   */
  const recolor = (colors: string[]) =>
    page.evaluate(async (names) => {
      const { draw } = window as unknown as E2EWindow;
      const made = draw.features.createMany(
        Array.from({ length: 20_000 }, (_, i) => ({
          type: 'Point' as const,
          geometry: {
            type: 'Point' as const,
            coordinates: [139.7 + (i % 200) * 0.0005, 35.6 + Math.floor(i / 200) * 0.0005],
          },
        })),
      );
      if (!made) throw new Error('the points were not created');
      const ids = made.map((f) => f.id);
      const some = ids.slice(-50);
      const soon = () => new Promise((resolve) => setTimeout(resolve));
      const press = async (name: string) => {
        const found = [...document.querySelectorAll<HTMLElement>('.mgd-ui button')].find(
          (b) => b.getAttribute('aria-label') === name,
        );
        if (!found) throw new Error(`no button ${name}`);
        found.click();
        await soon();
      };
      /** How many of some features have each color */
      const countColors = (list: string[]) => {
        const counts: Record<string, number> = {};
        for (const id of list) {
          const color = draw.features.get(id)?.style.pointColor ?? 'none';
          counts[color] = (counts[color] ?? 0) + 1;
        }
        return counts;
      };
      draw.selection.set('feature', ids);
      await soon();
      await press('Color');
      for (const name of names) await press(name);
      draw.selection.set('feature', some);
      await soon();
      const unwritten = countColors(ids).none ?? 0;
      if (!document.querySelector('.mgd-ui button[aria-label="Green"]')) await press('Color');
      await press('Green');
      const atOnce = countColors(some);
      await draw.waitForWrites();
      const others = ids.slice(0, -50);
      return { unwritten, atOnce, some: countColors(some), others: countColors(others) };
    }, colors);

  it('keeps a color given to a few of them while a bulk edit is being written', async () => {
    page = await openPage(browser, site);
    const result = await recolor(['Red']);
    expect(result.unwritten).toBeGreaterThan(0);
    expect(result.atOnce).toEqual({ '#2E9E5B': 50 });
    expect(result.some).toEqual({ '#2E9E5B': 50 });
    expect(result.others).toEqual({ '#E5484D': 19_950 });
  });

  it('keeps it too while another bulk edit waits', async () => {
    page = await openPage(browser, site);
    const result = await recolor(['Red', 'Blue']);
    expect(result.unwritten).toBeGreaterThan(0);
    expect(result.atOnce).toEqual({ '#2E9E5B': 50 });
    expect(result.some).toEqual({ '#2E9E5B': 50 });
    expect(result.others).toEqual({ '#2D7FF9': 19_950 });
  });
});

describe('the inspector of a point', () => {
  it('keeps the tabs in the head, and starts what the description shows pad-md under their line, then the fields with no title', async () => {
    page = await openPage(browser, site);
    const { point } = await ids();
    await page.evaluate((id) => {
      (window as unknown as E2EWindow).draw.selection.set('feature', [id]);
    }, point);
    const inspector = page.locator('[data-role="inspector"]');
    await inspector.locator('[data-role="tabs"]').waitFor();
    await settle(page);
    const measured = await inspector.evaluate((el) => {
      const tabs = el.querySelector('[data-role="tabs"]');
      const body = el.querySelector('[data-role="panel"] > .scroll');
      const content = body?.firstElementChild;
      const description = content?.firstElementChild;
      const color = el.querySelector('[aria-label="Color"]');
      if (!tabs?.parentElement || !body || !description || !color) {
        throw new Error('no tabs, no content or no color field');
      }
      // The value of the description: a control without a line, laid out as what it shows (its
      // text, or the icon and the text that add a description)
      const shown = description.querySelector('[data-role="pair"] [data-role="box"]');
      if (!shown) throw new Error('no description');
      // The step of the token, in the font of the content
      const probe = document.createElement('div');
      probe.style.height = 'var(--kata-pad-md)';
      body.append(probe);
      const step = probe.getBoundingClientRect().height;
      probe.remove();
      return {
        tabsInBody: body.contains(tabs),
        // From the line along the bottom of the head (the tabs) to the top of what the description shows
        gap: shown.getBoundingClientRect().top - body.getBoundingClientRect().top,
        description: description.textContent ?? '',
        colorAfter: !description.contains(color) && content?.children[1]?.contains(color),
        step,
        headings: [...el.querySelectorAll('[data-role="section-head"]')].map((h) =>
          h.textContent?.trim(),
        ),
      };
    });
    expect(measured.tabsInBody).toBe(false);
    expect(measured.description).toContain('Description');
    expect(measured.colorAfter).toBe(true);
    expect(measured.step).toBeGreaterThan(0);
    expect(measured.gap).toBeCloseTo(measured.step, 1);
    expect(measured.headings).toEqual(['Operations']);
  });

  it('keeps md + md from the description to the next block, and levels the name with the first line of the description (#17)', async () => {
    page = await openPage(browser, site);
    const { point } = await ids();
    await page.evaluate((id) => {
      (window as unknown as E2EWindow).draw.selection.set('feature', [id]);
    }, point);
    const inspector = page.locator('[data-role="inspector"]');
    await inspector.locator('[data-role="tabs"]').waitFor();
    await settle(page);
    const measure = () =>
      inspector.evaluate((el) => {
        const body = el.querySelector('[data-role="panel"] > .scroll');
        const pair = [...el.querySelectorAll('[data-role="pair"]')].find((p) =>
          p.textContent?.includes('Description'),
        );
        const block = pair?.closest('[data-role="block"]');
        const next = block?.nextElementSibling?.querySelector('[data-role="pair"]');
        const name = pair?.firstElementChild;
        // The value: a control without a line, laid out as what it shows (its text, or the icon
        // and the text that add a description)
        const control = pair?.querySelector('[data-role="box"]');
        const value = control?.querySelector('[data-ink]');
        if (!body || !pair || !next || !name || !control || !value) {
          throw new Error('no description');
        }
        // The baseline of the first line of an element: a box of no height sits on it
        const baseline = (e: Element) => {
          const mark = document.createElement('span');
          mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
          e.prepend(mark);
          const y = mark.getBoundingClientRect().top;
          mark.remove();
          return y;
        };
        const shown = control.getBoundingClientRect();
        const probe = document.createElement('div');
        probe.style.height = 'var(--kata-pad-md)';
        body.append(probe);
        const step = probe.getBoundingClientRect().height;
        probe.remove();
        return {
          step,
          added: !!pair.querySelector('.add'),
          // From the edge of the content to the first line of the value
          top: shown.top - body.getBoundingClientRect().top,
          // From what the value shows last (its last line, trimmed at the baseline) to the next block
          toNext: next.getBoundingClientRect().top - shown.bottom,
          nameBaseline: baseline(name),
          valueBaseline: baseline(value),
        };
      });

    // At rest with no description: the row that adds one
    const empty = await measure();
    expect(empty.added).toBe(true);
    expect(empty.step).toBeGreaterThan(0);
    expect(empty.top).toBeCloseTo(empty.step, 1);
    expect(empty.toNext).toBeCloseTo(empty.step * 2, 1);
    // The icon of the add row sits in a seat, so the row's first baseline is its text's
    expect(empty.nameBaseline).toBeCloseTo(empty.valueBaseline, 1);

    // With a description of several lines
    await inspector.getByRole('button', { name: 'Add a description' }).click();
    await page.keyboard.type(
      'A covered yard between the blocks, where the market stands on Saturdays',
    );
    await page.keyboard.press('ControlOrMeta+Enter');
    await inspector.getByRole('button', { name: 'Description', exact: true }).waitFor();
    await page.mouse.move(1, 1);
    await settle(page);
    const filled = await measure();
    expect(filled.added).toBe(false);
    expect(filled.top).toBeCloseTo(filled.step, 1);
    expect(filled.toNext).toBeCloseTo(filled.step * 2, 1);
    expect(filled.nameBaseline).toBeCloseTo(filled.valueBaseline, 1);
  });

  it('takes the width of the sheet on a narrow map', async () => {
    page = await openPage(browser, site);
    await page.setViewportSize({ width: 390, height: 667 });
    const { point } = await ids();
    await page.evaluate((id) => {
      (window as unknown as E2EWindow).draw.selection.set('feature', [id]);
    }, point);
    const inspector = page.locator('[data-role="inspector"]');
    await inspector.locator('[data-role="tabs"]').waitFor();
    await settle(page);
    const widths = await inspector.evaluate((el) => ({
      sheet: el.closest('[data-region="right"]')?.getBoundingClientRect().width ?? 0,
      panel: el.querySelector('[data-role="panel"]')?.getBoundingClientRect().width ?? 0,
      sheeted: el.hasAttribute('data-sheet'),
    }));
    expect(widths.sheeted).toBe(true);
    expect(widths.sheet).toBeGreaterThan(380);
    expect(widths.panel).toBeCloseTo(widths.sheet, 0);
  });

  it('fits the half sheet on a narrow map: its content scrolls and its foot is in view', async () => {
    page = await openPage(browser, site);
    await page.setViewportSize({ width: 390, height: 667 });
    const { point } = await ids();
    await page.evaluate((id) => {
      (window as unknown as E2EWindow).draw.selection.set('feature', [id]);
    }, point);
    const inspector = page.locator('[data-role="inspector"]');
    await inspector.locator('[data-role="tabs"]').waitFor();
    await settle(page);
    const measured = await inspector.evaluate((el) => {
      const scroll = el.querySelector('[data-role="panel"] > .scroll');
      const remove = [...el.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Delete',
      );
      if (!scroll || !remove) throw new Error('no scrolling content or no Delete');
      const box = remove.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return {
        stage: el.closest('[data-stage]')?.getAttribute('data-stage'),
        scrollHeight: scroll.scrollHeight,
        clientHeight: scroll.clientHeight,
        top: box.top,
        bottom: box.bottom,
        reached: !!hit && remove.contains(hit),
      };
    });
    expect(measured.stage).toBe('half');
    expect(measured.scrollHeight).toBeGreaterThan(measured.clientHeight);
    expect(measured.top).toBeGreaterThanOrEqual(0);
    expect(measured.bottom).toBeLessThanOrEqual(667);
    expect(measured.reached).toBe(true);
  });
});

describe('the layer panel', () => {
  it('lists the layer and its features, hides a feature and reorders by dragging', async () => {
    page = await openPage(browser, site);
    const { point, line, polygon } = await ids();
    const panel = page.locator('[data-role="layer-panel"]');
    const layer = await page.evaluate(() => {
      const w = window as unknown as E2EWindow;
      return w.draw.layers.get(w.layerId);
    });
    if (!layer) throw new Error('the layer is missing');

    // The layer, then its features from the front (the rows of the stack: not the basemap)
    const rows = panel.locator('[role="treeitem"][data-node]');
    await until(
      () => rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-node'))),
      [layer.id, polygon, line, point],
    );
    expect(await rows.locator('[data-role="list-item"]').allInnerTexts()).toEqual([
      layer.name,
      'Block',
      'Walk',
      'Station',
    ]);

    // The eye of the line, which shows while the row is hovered
    const lineRow = panel.locator(`[role="treeitem"][data-node="${line}"]`);
    await lineRow.hover();
    await lineRow.getByRole('button', { name: 'Hide', exact: true }).click();
    await until(
      () =>
        page.evaluate(
          (id) => (window as unknown as E2EWindow).draw.features.get(id)?.visible,
          line,
        ),
      false,
    );

    // The point (at the back) dragged by its grip above the polygon (at the front)
    const items = () =>
      page.evaluate(() => {
        const w = window as unknown as E2EWindow;
        return w.draw.layers.listItemIds(w.layerId, {
          start: 0,
          end: w.draw.layers.countItems(w.layerId),
        });
      });
    expect(await items()).toEqual([point, line, polygon]);
    const pointRow = panel.locator(`[role="treeitem"][data-node="${point}"]`);
    const polygonRow = panel.locator(`[role="treeitem"][data-node="${polygon}"]`);
    await pointRow.hover();
    const grip = await centerOf(pointRow.locator('[data-grip]'));
    const target = await polygonRow.boundingBox();
    if (!target) throw new Error('the row of the polygon is not on the page');
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    // Past the distance a drag starts at (10 px), then over the top of the polygon's row
    await page.mouse.move(grip.x, grip.y - 15, { steps: 4 });
    await page.mouse.move(grip.x, target.y + 3, { steps: 12 });
    await page.waitForTimeout(200);
    await page.mouse.move(grip.x, target.y + 2, { steps: 2 });
    await page.mouse.up();
    await until(items, [line, polygon, point]);
  });

  it('drags a dataset added with the default order among the layers', async () => {
    page = await openPage(browser, site);
    const panel = page.locator('[data-role="layer-panel"]');
    // Two datasets behind every layer (belowLayers, the default of datasets.add); the later one
    // in front
    const layerId = await page.evaluate(() => {
      const w = window as unknown as E2EWindow;
      w.draw.datasets.add({ id: 'roads', rows: [] });
      w.draw.datasets.add({ id: 'parcels', rows: [] });
      return w.layerId;
    });
    const roots = panel.locator('[role="treeitem"][aria-level="1"][data-node]');
    await until(
      () => roots.evaluateAll((els) => els.map((el) => el.getAttribute('data-node'))),
      [layerId, 'parcels', 'roads'],
    );
    // The layer folded, so that its row is one line to drop above
    const layerRow = panel.locator(`[role="treeitem"][data-node="${layerId}"]`);
    await layerRow.getByRole('button', { name: 'Collapse', exact: true }).click();

    // The dataset at the back dragged by its grip above the layer
    const roadsRow = panel.locator('[role="treeitem"][data-node="roads"]');
    await roadsRow.hover();
    const grip = await centerOf(roadsRow.locator('[data-grip]'));
    const target = await layerRow.boundingBox();
    if (!target) throw new Error('the row of the layer is not on the page');
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    // Past the distance a drag starts at (10 px), then over the top of the layer's row
    await page.mouse.move(grip.x, grip.y - 15, { steps: 4 });
    await page.mouse.move(grip.x, target.y + 3, { steps: 12 });
    await page.waitForTimeout(200);
    await page.mouse.move(grip.x, target.y + 2, { steps: 2 });
    await page.mouse.up();

    // It joined the stacking order in front of the layer; the other stays behind every layer
    const placed = () =>
      page.evaluate(() => {
        const w = window as unknown as E2EWindow;
        return {
          order: w.draw.layers.getOrder(),
          roads: w.draw.datasets.get('roads')?.order,
          parcels: w.draw.datasets.get('parcels')?.order,
        };
      });
    await until(placed, {
      order: [layerId, 'roads'],
      roads: 'layerOrder',
      parcels: 'belowLayers',
    });
    await until(
      () => roots.evaluateAll((els) => els.map((el) => el.getAttribute('data-node'))),
      ['roads', layerId, 'parcels'],
    );
  });
});

describe('a drop on a closed layer', () => {
  /** Drags a row by its name onto the middle of the row of a closed layer */
  async function dropOnClosed(id: string, target: string): Promise<void> {
    const panel = page.locator('[data-role="layer-panel"]');
    // From the name of the row, not its grip: a mouse drags a row from anywhere on it
    const from = await centerOf(
      panel.locator(`[role="treeitem"][data-node="${id}"] [data-role="list-item"]`),
    );
    const to = await centerOf(panel.locator(`[role="treeitem"][data-node="${target}"]`));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y - 15, { steps: 4 });
    await page.mouse.move(from.x, to.y, { steps: 6 });
    await page.mouse.up();
  }

  it('puts the row at the front, and the layer opens only for a row that is selected', async () => {
    page = await openPage(browser, site);
    const { point, line } = await ids();
    const closed = await page.evaluate(() => {
      const { draw } = window as unknown as E2EWindow;
      const layer = draw.layers.create({ name: 'Closed' });
      if (!layer) throw new Error('the layer was not created');
      draw.features.create({
        type: 'Point',
        layerId: layer.id,
        geometry: { type: 'Point', coordinates: [139.7, 35.6] },
      });
      draw.selection.clear();
      return layer.id;
    });
    const row = page.locator(`[role="treeitem"][data-node="${closed}"]`);
    await row.getByRole('button', { name: 'Collapse', exact: true }).click();
    const front = () =>
      page.evaluate((layerId) => {
        const { draw } = window as unknown as E2EWindow;
        const count = draw.layers.countItems(layerId);
        return draw.layers.listItemIds(layerId, { start: count - 1, end: count })[0];
      }, closed);

    await dropOnClosed(point, closed);
    await until(front, point);
    expect(await row.getAttribute('aria-expanded')).toBe('false');

    await page.evaluate((id) => {
      (window as unknown as E2EWindow).draw.selection.set('feature', [id]);
    }, line);
    await dropOnClosed(line, closed);
    await until(front, line);
    await until(() => row.getAttribute('aria-expanded'), 'true');
  });
});

describe('the layer panel beside the toolbar', () => {
  it('ends above the toolbar on a map too narrow for both', async () => {
    page = await openPage(browser, site, { width: 800, height: 700 });
    // Enough layers that the panel would take the whole height
    await page.evaluate(() => {
      const { draw } = window as unknown as E2EWindow;
      for (let i = 0; i < 40; i++) draw.layers.create({ name: `Layer ${i}` });
    });
    await settle(page);
    const pane = await page
      .locator('[data-role="floating"]:has(> [data-region="left"])')
      .boundingBox();
    const bar = await page.locator('[data-role="drawbar"]').boundingBox();
    if (!pane || !bar) throw new Error('missing the panel or the toolbar');
    // The two meet across, so the panel is above
    expect(pane.x + pane.width).toBeGreaterThan(bar.x);
    expect(pane.height).toBeGreaterThan(300);
    expect(pane.y + pane.height).toBeLessThanOrEqual(bar.y);
  });
});

describe('the legend', () => {
  it('shows the rule of a layer of more features than core lists, with the shape they share', async () => {
    page = await openPage(browser, site);
    await page.evaluate(() => {
      const { draw } = window as unknown as E2EWindow;
      const layer = draw.layers.create({
        name: 'Town',
        styleRule: { kind: 'single', color: '#00aa00' },
      });
      if (!layer) throw new Error('the layer was not created');
      const made = draw.features.createMany(
        Array.from({ length: 10_001 }, (_, i) => {
          const [x, y] = [139.7 + (i % 100) * 0.001, 35.6 + Math.floor(i / 100) * 0.001];
          const ring = [
            [x, y],
            [x + 0.0005, y],
            [x + 0.0005, y + 0.0005],
            [x, y],
          ];
          return {
            type: 'Polygon',
            geometry: { type: 'Polygon', coordinates: [ring] },
            layerId: layer.id,
          } as const;
        }),
      );
      if (!made) throw new Error('the squares were not created');
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.locator('[data-region="left"]').getByRole('button', { name: 'Legend' }).click();
    await settle(page);
    expect(errors).toEqual([]);
    const legend = page.locator('[data-role="legend"]');
    await until(() => legend.locator('[data-role="mark"][data-shape="area"]').count(), 1);
    const text = await legend.innerText();
    expect(text).toContain('Town');
    expect(text).toContain('All');
  });
});

describe('operations', () => {
  it('unites two selected polygons from the selection panel', async () => {
    page = await openPage(browser, site);
    const { polygon } = await ids();
    const other = await page.evaluate(() => {
      const draw = (window as unknown as E2EWindow).draw;
      return draw.features.create({
        type: 'Polygon',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [139.778, 35.676],
              [139.788, 35.676],
              [139.788, 35.684],
              [139.778, 35.684],
              [139.778, 35.676],
            ],
          ],
        },
        properties: { name: 'Annex' },
      })?.id;
    });
    if (!other) throw new Error('the second polygon was not created');
    await page.evaluate(
      (pair) => (window as unknown as E2EWindow).draw.selection.set('feature', pair),
      [polygon, other],
    );
    const count = () => page.evaluate(() => (window as unknown as E2EWindow).draw.features.count());
    expect(await count()).toBe(4);

    // Delete is in the lead of the foot, as for one feature; the operations are in the content
    const inspector = page.locator('[data-role="inspector"]');
    const foot = inspector.locator('[data-role="panel"] > [data-role="footer"]');
    await expect
      .poll(() => foot.getByRole('button', { name: 'Delete', exact: true }).count())
      .toBe(1);
    expect(await foot.getByRole('button', { name: 'Union', exact: true }).count()).toBe(0);
    const lead = await foot.evaluate((el) => {
      const remove = [...el.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Delete',
      );
      const box = el.getBoundingClientRect();
      return remove ? remove.getBoundingClientRect().left - box.left : -1;
    });
    // At the start of the foot, inside its padding
    expect(lead).toBeGreaterThan(0);
    expect(lead).toBeLessThan(40);

    await inspector.getByRole('button', { name: 'Union', exact: true }).click();
    await until(count, 3);
    const made = await page.evaluate(() => {
      const draw = (window as unknown as E2EWindow).draw;
      const [id] = draw.selection.get().ids.toArray();
      return id ? draw.features.get(id)?.type : undefined;
    });
    expect(['Polygon', 'MultiPolygon']).toContain(made);
  });
});

describe('the overlay', () => {
  it('lets a click outside the panels reach the map', async () => {
    page = await openPage(browser, site);
    await page.evaluate(() => {
      const w = window as unknown as E2EWindow & { clicks: number };
      w.clicks = 0;
      w.draw.on('map.clicked', () => {
        w.clicks += 1;
      });
    });
    expect(await mode()).toBe('select');
    expect(
      await page.evaluate(() => (window as unknown as E2EWindow).draw.selection.get().ids.count()),
    ).toBe(0);

    // The middle of the map, right of the layer panel and above the toolbar, away from features
    const spot = await pageOf(page, [139.79, 35.665]);
    await page.mouse.click(spot.x, spot.y);
    await until(() => page.evaluate(() => (window as unknown as { clicks: number }).clicks), 1);
  });
});

describe('the basemap row', () => {
  it('opens the basemaps on the right, and the drawing comes back on top of the one chosen', async () => {
    page = await openPage(browser, site);
    // The interface again, with two basemaps: style objects, so nothing goes to the network
    await page.evaluate(() => {
      const w = window as unknown as E2EWindow & {
        e2e: { createDrawUI: typeof import('../src/index.ts').createDrawUI };
      };
      const style = (id: string, color: string) => ({
        version: 8 as const,
        sources: {},
        layers: [{ id, type: 'background' as const, paint: { 'background-color': color } }],
      });
      w.ui.destroy();
      w.ui = w.e2e.createDrawUI(w.draw, {
        theme: 'dark',
        basemaps: [
          { id: 'paper', label: 'Paper', style: style('paper-background', '#f4f1e8') },
          { id: 'night', label: 'Night', style: style('night-background', '#101820') },
        ],
        basemap: 'paper',
      });
    });
    const layers = () => page.evaluate(() => (window as unknown as E2EWindow).map.getLayersOrder());
    const drawLayers = await page.evaluate(() =>
      (window as unknown as E2EWindow).map
        .getLayersOrder()
        .filter((id) => id.startsWith('maplibre-gl-draw')),
    );
    expect(drawLayers.length).toBeGreaterThan(0);

    // The one row of the last section of the layer panel, named by the current basemap
    const row = page.locator('[data-role="layer-panel"] [role="treeitem"][data-role="basemap"]');
    expect((await row.innerText()).replace(/\s+/g, ' ').trim()).toBe('Paper');
    expect(
      await row.evaluate((el) => el.closest('[role="tree"]')?.getAttribute('aria-label')),
    ).toBe('Basemap');
    await row.getByRole('button').click();
    // On the right, in the place of the inspector
    const chooser = page.locator('[data-region="right"] [data-role="basemap-panel"]');
    await chooser.getByRole('button', { name: 'Night' }).click();
    // The new background, under the layers of the draw instance
    await until(layers, ['night-background', ...drawLayers]);
    expect(await page.evaluate(() => (window as unknown as E2EWindow).ui.getBasemap()?.id)).toBe(
      'night',
    );
    expect((await row.innerText()).replace(/\s+/g, ' ').trim()).toBe('Night');
    // It stays open, the current one marked, until Escape closes it
    expect(await chooser.locator('[aria-current="true"]').getAttribute('data-id')).toBe('night');
    await page.keyboard.press('Escape');
    expect(await chooser.count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as E2EWindow).draw.features.count())).toBe(
      3,
    );
  });
});

describe('the actions', () => {
  /** The boxes of the card, the scale, the attribution, the toolbar and the map, on the page */
  function boxes() {
    return page.evaluate(() => {
      const w = window as unknown as E2EWindow;
      const box = (el: Element | null | undefined) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      };
      const root = w.ui.element;
      return {
        map: box(w.map.getContainer()),
        card: box(root.querySelector('[data-role="actions"] [data-role="floating"]')),
        scale: box(w.map.getContainer().querySelector('.maplibregl-ctrl-scale')),
        attrib: box(w.map.getContainer().querySelector('.maplibregl-ctrl-attrib')),
        bar: box(root.querySelector('[data-region="bottom"] [data-role="drawbar"]')),
      };
    });
  }

  it('show at the bottom left above the scale, run by a press and by a key, and fold on a narrow map', async () => {
    page = await openPage(browser, site);
    await page.evaluate(() => {
      const w = window as unknown as E2EWindow & { on: boolean; saved: number };
      w.on = false;
      w.saved = 0;
      w.ui.actions.add({
        id: 'switch',
        label: 'Read-only',
        kind: 'toggle',
        shortcut: 'R',
        run: () => {
          w.on = !w.on;
        },
        checked: () => w.on,
      });
      w.ui.actions.add({
        id: 'save',
        label: 'Save',
        kind: 'action',
        shortcut: 'S',
        run: () => {
          w.saved += 1;
        },
      });
    });
    await settle(page);
    const card = page.locator('.mgd-ui [data-role="actions"]');
    const wide = await boxes();
    if (!wide.card || !wide.scale || !wide.bar || !wide.map) throw new Error('missing boxes');
    // Above the scale, apart from it, and clear of the toolbar
    expect(wide.card.bottom).toBeLessThan(wide.scale.top);
    expect(wide.card.right).toBeLessThan(wide.bar.left);
    expect(wide.card.left - wide.map.left).toBeGreaterThan(0);

    // Each row is a list item of the card's width with its key at its end, inside it: the keys
    // of a switch and of a pressable row line up at the right
    const rows = await card.locator('[data-action]').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        const k = el.querySelector('kbd')?.getBoundingClientRect();
        const list = el.closest('[data-role="list"]')?.getBoundingClientRect();
        return {
          role: el.getAttribute('data-role'),
          width: r.width,
          list: list?.width,
          inside: !!k && k.left >= r.left && k.right <= r.right,
          right: k?.right,
          button: el.querySelector('button') !== null,
        };
      }),
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.role).toBe('list-item');
      expect(row.width).toBeCloseTo(row.list ?? Number.NaN, 0);
      expect(row.inside).toBe(true);
      expect(row.button).toBe(false);
    }
    expect(rows[0]?.right).toBeCloseTo(rows[1]?.right ?? Number.NaN, 0);

    // A press on the switch's text, and the key
    await card.getByText('Read-only').click();
    await until(() => page.evaluate(() => (window as unknown as { on: boolean }).on), true);
    expect(await card.locator('input[role="switch"]').isChecked()).toBe(true);
    await card.getByRole('button', { name: /Save/ }).click();
    await page.mouse.move(640, 300);
    await page.keyboard.press('s');
    await until(() => page.evaluate(() => (window as unknown as { saved: number }).saved), 2);
    await page.keyboard.press('r');
    await until(() => page.evaluate(() => (window as unknown as { on: boolean }).on), false);
    expect(await card.locator('input[role="switch"]').isChecked()).toBe(false);

    // Narrow: folded into one button, which opens the card clear of the toolbar
    await page.setViewportSize({ width: 700, height: 800 });
    await settle(page);
    // The layer panel opens as a sheet over the bottom; Escape closes it
    await page.keyboard.press('Escape');
    await settle(page);
    await expect.poll(() => card.locator('input[role="switch"]').count()).toBe(0);
    await card.getByRole('button', { name: 'Actions' }).click();
    await settle(page);
    const narrow = await boxes();
    if (!narrow.card || !narrow.bar || !narrow.scale) throw new Error('missing boxes');
    const across = narrow.card.right > narrow.bar.left && narrow.card.left < narrow.bar.right;
    if (across) expect(narrow.card.bottom).toBeLessThanOrEqual(narrow.bar.top);
    expect(narrow.card.bottom).toBeLessThan(narrow.scale.top);
    await card.getByText('Read-only').click();
    await until(() => page.evaluate(() => (window as unknown as { on: boolean }).on), true);
  });

  it('leave the layer panel above them scrolling with its scrollbar while the card is open', async () => {
    // A browser that draws the scrollbars, as on a desktop
    const desktop = await launchBrowser({ scrollbars: true });
    try {
      page = await openPage(desktop, site, { width: 1440, height: 900 });
      await scrollingPanel();
    } finally {
      await page.close();
      await desktop.close();
    }
  });

  /** Checks the layer panel above a tall card: it scrolls, and shows the track of kata */
  async function scrollingPanel() {
    // A card tall enough that the layer panel above it cannot keep its own height
    await page.evaluate(() => {
      const w = window as unknown as E2EWindow;
      for (let i = 0; i < 12; i++) {
        w.ui.actions.add({ id: `run-${i}`, label: `Action ${i}`, kind: 'action', run: () => {} });
      }
    });
    await settle(page);
    const measured = await page.evaluate(() => {
      const root = (window as unknown as E2EWindow).ui.element;
      const scroll = root.querySelector<HTMLElement>(
        '[data-region="left"] [data-role="panel"] > .scroll',
      );
      const card = root.querySelector('[data-role="actions"] [data-role="floating"]');
      if (!scroll || !card) return null;
      // The thickness of kata's track, resolved where the panel is
      const probe = document.createElement('div');
      probe.style.width = 'var(--kata-size-sm-rem)';
      scroll.appendChild(probe);
      const track = probe.getBoundingClientRect().width;
      probe.remove();
      const style = getComputedStyle(scroll);
      const borders = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
      return {
        card: card.getBoundingClientRect().height,
        scrolls: scroll.scrollHeight > scroll.clientHeight,
        bar: scroll.offsetWidth - scroll.clientWidth - borders,
        track,
      };
    });
    if (!measured) throw new Error('missing the panel or the card');
    expect(measured.card).toBeGreaterThan(0);
    expect(measured.scrolls).toBe(true);
    expect(measured.track).toBeGreaterThan(0);
    // The track of kata (not the browser's own), within the whole pixels of clientWidth
    expect(Math.abs(measured.bar - measured.track)).toBeLessThan(1);
  }

  it('stand above the scale on a narrow map, with the attribution folded and no globe or compass, and fit the map open', async () => {
    page = await openPage(browser, site);
    await page.setViewportSize({ width: 390, height: 667 });
    // A credit long enough to wrap when open: a source drawn by a layer, and many actions
    await page.evaluate(() => {
      const w = window as unknown as E2EWindow;
      w.map.addSource('credit', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
        attribution: 'The survey of the city, the data of the transport authority and the walks',
      });
      w.map.addLayer({ id: 'credit', type: 'circle', source: 'credit' });
      for (let i = 0; i < 16; i++) {
        w.ui.actions.add({ id: `run-${i}`, label: `Action ${i}`, kind: 'action', run: () => {} });
      }
    });
    const attribution = page.locator('.maplibregl-ctrl-attrib');
    await expect.poll(() => attribution.textContent()).toContain('transport authority');
    // The layer panel opens as a sheet over the bottom; Escape closes it
    await page.keyboard.press('Escape');
    await settle(page);
    const card = page.locator('.mgd-ui [data-role="actions"]');
    await card.getByRole('button', { name: 'Actions' }).click();
    await settle(page);

    /** The controls of the bottom right, from the top */
    const stack = () =>
      page.evaluate(() =>
        [
          ...(window as unknown as E2EWindow).map
            .getContainer()
            .querySelectorAll('.maplibregl-ctrl-bottom-right > .maplibregl-ctrl'),
        ].map((el) =>
          el.querySelector('.maplibregl-ctrl-globe, .maplibregl-ctrl-globe-enabled')
            ? 'globe'
            : el.querySelector('.maplibregl-ctrl-compass')
              ? 'compass'
              : el.querySelector('.maplibregl-ctrl-zoom-in')
                ? 'zoom'
                : el.classList.contains('maplibregl-ctrl-attrib')
                  ? 'attribution'
                  : 'other',
        ),
      );
    expect(await stack()).toEqual(['zoom', 'attribution']);

    await expect
      .poll(async () => {
        const b = await boxes();
        const attrib = b.attrib;
        if (!b.card || !b.scale || !attrib || !b.map) return 'missing boxes';
        // The attribution folded to its (i) button, at the corner
        if (attrib.right - attrib.left > 40) return 'open';
        // The card above the scale, and inside the map
        if (b.card.bottom > b.scale.top) return 'card too low';
        if (b.card.top < b.map.top) return 'card past the top';
        // The attribution's box keeps the margin of the corner: 10px from the right of the map,
        // and 10px above the toolbar it is lifted over
        if (Math.abs(b.map.right - 10 - attrib.right) > 0.5) return 'no margin at the right';
        const across = attrib.left < (b.bar?.right ?? 0) && (b.bar?.left ?? 0) < attrib.right;
        if (b.bar && across && attrib.bottom > b.bar.top - 10 + 0.5) {
          return 'no margin above the toolbar';
        }
        return 'ok';
      })
      .toBe('ok');
    // The rows that do not fit scroll inside the card
    const scrolls = await card
      .locator('.card')
      .evaluate((el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY);
    expect(scrolls).toBe('auto');

    // The (i) button opens the band, which the scale does not move for
    const scaleTop = (await boxes()).scale?.top;
    await attribution.locator('summary').click();
    await settle(page);
    await expect.poll(async () => (await boxes()).attrib?.right ?? 0).toBeGreaterThan(0);
    const opened = await boxes();
    if (!opened.attrib || !opened.scale) throw new Error('missing boxes');
    expect(opened.attrib.right - opened.attrib.left).toBeGreaterThan(40);
    expect(opened.scale.top).toBeCloseTo(scaleTop ?? Number.NaN, 0);

    // A rebuild of the attribution comes folded: the page adds one, which maplibre-gl builds open;
    // the one opened by the (i) button stays open
    const rebuilt = await page.evaluate(async () => {
      const w = window as unknown as E2EWindow & {
        e2e: { maplibregl: typeof import('maplibre-gl') };
      };
      const before = w.map.getContainer().querySelector('.maplibregl-ctrl-attrib');
      const control = new w.e2e.maplibregl.AttributionControl({ compact: true });
      w.map.addControl(control);
      const added = control._container;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const folded = {
        added: added.classList.contains('maplibregl-compact'),
        addedOpen: added.classList.contains('maplibregl-compact-show'),
        beforeOpen: !!before?.classList.contains('maplibregl-compact-show'),
      };
      w.map.removeControl(control);
      return folded;
    });
    expect(rebuilt).toEqual({ added: true, addedOpen: false, beforeOpen: true });

    // Wider, the globe and the compass come back above the zoom
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(stack).toEqual(['globe', 'compass', 'zoom', 'attribution']);
  });
});

describe("maplibre-gl's controls and the padding of the map", () => {
  it('keep the controls of the bottom right clear of the inspector, and pad the map at the left', async () => {
    page = await openPage(browser, site);
    const { polygon } = await ids();
    /** The boxes of the controls of the bottom right, the attribution and the right pane */
    const read = () =>
      page.evaluate(() => {
        const w = window as unknown as E2EWindow;
        const box = (el: Element | null | undefined) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        };
        const corner = w.map
          .getContainer()
          .querySelector('.maplibregl-ctrl-bottom-right') as HTMLElement;
        return {
          zoom: box(corner.querySelector('.maplibregl-ctrl-zoom-in')?.parentElement),
          attrib: box(corner.querySelector('.maplibregl-ctrl-attrib')),
          pane: box(w.ui.element.querySelector('[data-role="shell"] [data-region="right"]')),
          padding: w.map.getPadding(),
        };
      });
    const before = await read();
    if (!before.zoom || !before.attrib) throw new Error('missing boxes');
    // The left panel floats over the map: its room is the padding at the left, none at the right
    expect(before.padding.left).toBeGreaterThan(0);
    expect(before.padding.right).toBe(0);

    await page.evaluate(
      (id) => (window as unknown as E2EWindow).draw.selection.set('feature', [id]),
      polygon,
    );
    await expect
      .poll(async () => {
        const now = await read();
        if (!now.zoom || !now.pane || !now.attrib) return 'missing boxes';
        return now.zoom.right < now.pane.left ? 'clear' : 'under the pane';
      })
      .toBe('clear');
    const open = await read();
    // The attribution stays at the corner, and the padding does not change with the selection
    expect(open.attrib?.right).toBeCloseTo(before.attrib.right, 0);
    expect(open.padding).toEqual(before.padding);

    await page.evaluate(() => (window as unknown as E2EWindow).draw.selection.clear());
    await expect.poll(async () => (await read()).zoom?.right).toBeCloseTo(before.zoom.right, 0);
  });
});

describe('the selection of drawn features', () => {
  /**
   * The box of a feature and the part of the map the interface leaves visible, on the map's
   * container: less the left and the right panes, above the toolbar and the attribution
   */
  function read(id: string) {
    return page.evaluate((featureId) => {
      const w = window as unknown as E2EWindow;
      const map = w.map.getContainer().getBoundingClientRect();
      const boxOf = (selector: string, within: Element) => {
        const el = within.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 ? r : null;
      };
      const root = w.ui.element;
      const left = boxOf('[data-role="shell"] [data-region="left"]', root);
      const right = boxOf('[data-role="shell"] [data-region="right"]', root);
      const bar = boxOf('[data-region="bottom"] [data-role="drawbar"]', root);
      const attrib = boxOf('.maplibregl-ctrl-attrib', w.map.getContainer());
      const geometry = w.draw.features.get(featureId)?.geometry;
      if (geometry?.type !== 'Polygon') throw new Error('no polygon');
      const points = geometry.coordinates[0].map((p) =>
        w.map.project([p[0] as number, p[1] as number]),
      );
      return {
        box: {
          left: Math.min(...points.map((p) => p.x)),
          top: Math.min(...points.map((p) => p.y)),
          right: Math.max(...points.map((p) => p.x)),
          bottom: Math.max(...points.map((p) => p.y)),
        },
        visible: {
          left: left ? left.right - map.left : 0,
          top: 0,
          right: right ? right.left - map.left : map.width,
          bottom: Math.min(
            map.height,
            bar ? bar.top - map.top : map.height,
            attrib ? attrib.top - map.top : map.height,
          ),
        },
        rightOpen: !!right,
        center: w.map.getCenter().toArray(),
      };
    }, id);
  }

  const inside = (r: Awaited<ReturnType<typeof read>>) =>
    r.box.left >= r.visible.left - 0.5 &&
    r.box.right <= r.visible.right + 0.5 &&
    r.box.top >= r.visible.top - 0.5 &&
    r.box.bottom <= r.visible.bottom + 0.5;

  it('pans into the part of the map left visible when the right pane opens over it, and stays where it shows', async () => {
    page = await openPage(browser, site, { width: 768, height: 800 });
    const { polygon } = await ids();
    // The left pane closed (Shift+L), so that the polygon fits beside the right one, and the
    // polygon where the right pane opens
    await page.mouse.move(300, 300);
    await page.keyboard.press('Shift+L');
    await page.evaluate(() =>
      (window as unknown as E2EWindow).map.jumpTo({ center: [139.758, 35.676] }),
    );
    await settle(page);
    const before = await read(polygon);
    expect(before.rightOpen).toBe(false);
    expect(before.visible.left).toBe(0);
    const zoom = await page.evaluate(() => (window as unknown as E2EWindow).map.getZoom());

    await page.evaluate(
      (id) => (window as unknown as E2EWindow).draw.selection.set('feature', [id]),
      polygon,
    );
    await expect
      .poll(
        async () => {
          const now = await read(polygon);
          if (!now.rightOpen) return 'closed';
          return inside(now) ? 'inside' : 'outside';
        },
        { timeout: testTimeout(10_000) },
      )
      .toBe('inside');
    // The polygon can come inside while the pan is still easing; read the centre where it ends
    await expect
      .poll(() => page.evaluate(() => (window as unknown as E2EWindow).map.isMoving()), {
        timeout: testTimeout(10_000),
      })
      .toBe(false);
    const revealed = await read(polygon);
    expect(revealed.center).not.toEqual(before.center);
    expect(await page.evaluate(() => (window as unknown as E2EWindow).map.getZoom())).toBe(zoom);

    // Selected again where it shows, it does not move the map
    await page.evaluate(() => (window as unknown as E2EWindow).draw.selection.clear());
    await expect.poll(async () => (await read(polygon)).rightOpen).toBe(false);
    await page.evaluate(
      (id) => (window as unknown as E2EWindow).draw.selection.set('feature', [id]),
      polygon,
    );
    await expect.poll(async () => (await read(polygon)).rightOpen).toBe(true);
    await page.waitForTimeout(300);
    expect((await read(polygon)).center).toEqual(revealed.center);
  });
});

describe("the look of maplibre-gl's controls", () => {
  it('follows the theme of the interface', async () => {
    page = await openPage(browser, site);
    /** The background of a group of buttons, and the panel color of the interface */
    const colors = () =>
      page.evaluate(() => {
        const w = window as unknown as E2EWindow;
        const group = w.map.getContainer().querySelector('.maplibregl-ctrl-group');
        const icon = w.map.getContainer().querySelector('.maplibregl-ctrl-icon');
        const attrib = w.map.getContainer().querySelector('.maplibregl-ctrl-attrib');
        const probe = document.createElement('div');
        probe.style.background = 'var(--kata-color-panel)';
        w.ui.element.append(probe);
        const panel = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return {
          group: group ? getComputedStyle(group).backgroundColor : '',
          icon: icon ? getComputedStyle(icon).filter : '',
          attrib: attrib
            ? {
                background: getComputedStyle(attrib).backgroundColor,
                radius: getComputedStyle(attrib).borderRadius,
                line: getComputedStyle(attrib).boxShadow,
                group: group ? getComputedStyle(group).boxShadow : '',
              }
            : null,
          panel,
        };
      });
    // Dark, the theme of the page
    const dark = await colors();
    expect(dark.group).toBe(dark.panel);
    expect(dark.group).not.toBe('rgb(255, 255, 255)');
    expect(dark.icon).toBe('invert(1)');
    // The attribution is a box as the groups are: the panel, square, with their line
    expect(dark.attrib).toEqual({
      background: dark.panel,
      radius: '0px',
      line: dark.attrib?.group,
      group: dark.attrib?.group,
    });
    expect(dark.attrib?.line).not.toBe('none');
    await page.evaluate(() => (window as unknown as E2EWindow).ui.setTheme('light'));
    const light = await colors();
    expect(light.group).toBe(light.panel);
    expect(light.group).not.toBe(dark.group);
    expect(light.icon).toBe('none');
  });
});

describe('WebKit on a narrow map', () => {
  let webkit: Browser | null = null;

  beforeAll(async () => {
    webkit = await launchWebKit();
  }, testTimeout(120_000));

  afterAll(async () => {
    await webkit?.close();
  });

  it('measures the interface without a ResizeObserver loop', async (ctx) => {
    if (!webkit) {
      ctx.skip();
      return;
    }
    page = await openPage(webkit, site, { width: 390, height: 667 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => {
      if (message.text().includes('ResizeObserver')) errors.push(message.text());
    });
    // As the playground: a credit long enough to wrap, actions in the card at the bottom left,
    // then a feature selected, which opens the inspector as a sheet
    await page.evaluate(() => {
      const w = window as unknown as E2EWindow;
      w.map.addSource('credit', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
        attribution: 'The survey of the city, the data of the transport authority and the walks',
      });
      w.map.addLayer({ id: 'credit', type: 'circle', source: 'credit' });
      for (let i = 0; i < 4; i++) {
        w.ui.actions.add({ id: `run-${i}`, label: `Action ${i}`, kind: 'action', run: () => {} });
      }
    });
    await settle(page);
    const { polygon } = await ids();
    await page.evaluate((id) => {
      (window as unknown as E2EWindow).draw.selection.set('feature', [id]);
    }, polygon);
    await page.locator('[data-role="inspector"] [data-role="tabs"]').waitFor();
    await settle(page);
    await page.waitForTimeout(500);
    await settle(page);
    expect(errors).toEqual([]);
  });
});
