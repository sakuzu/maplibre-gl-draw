// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import type { DocumentLayer, StyleRule } from '@sakuzu/maplibre-gl-draw';
import { flushSync } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import { testTimeout } from '../e2e/timeout.js';
import {
  createDrawUI,
  createLayerPanel,
  createLegend,
  type DrawUI,
  type LayerPanelHandle,
  type LegendHandle,
} from '../src/index.js';
import { countId } from '../src/layers/tree.js';
import { fakeDraw, feature, group, layer } from './fake-draw.js';

let handle: LayerPanelHandle | LegendHandle | DrawUI | undefined;
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  document.body.innerHTML = '';
});

function sample() {
  return fakeDraw({
    doc: {
      layers: [
        layer('l1', ['a', 'g1', 'b'], { name: 'Sketch' }),
        layer('l2', ['e'], {
          name: 'Places',
          styleRule: {
            kind: 'categorical',
            property: 'kind',
            map: { park: '#00aa00' },
            other: '#999999',
          },
        }),
      ],
      groups: [group('g1', 'l1', ['c'])],
      features: [
        feature('a', 'l1', 'Point'),
        feature('b', 'l1', 'LineString', { properties: { name: 'River' } }),
        feature('c', 'l1', 'Polygon', { groupId: 'g1' }),
        feature('e', 'l2', 'Point', { properties: { name: 'Station' } }),
      ],
      active: 'l1',
    },
  });
}

/** The names of the rows of the tree of the stack, from the top (not the basemap) */
const rowNames = (root: ParentNode) =>
  [
    ...root.querySelectorAll(
      '[role="treeitem"]:not([data-role="basemap"]) > [data-role="list-item"]',
    ),
  ].map((row) => row.querySelector('.main')?.textContent?.trim());

function row(root: ParentNode, id: string): HTMLElement {
  const found = root.querySelector<HTMLElement>(
    `[role="treeitem"][data-node="${id}"] > [data-role="list-item"]`,
  );
  if (!found) throw new Error(`no row "${id}"`);
  return found;
}

function rowButton(root: ParentNode, id: string, name: string): HTMLButtonElement {
  const found = [...row(root, id).querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`no button "${name}" in "${id}"`);
  return found;
}

describe('createLayerPanel', () => {
  it('shows the layers, the groups and the features from the front', () => {
    const fake = sample();
    const target = document.createElement('div');
    document.body.appendChild(target);
    handle = createLayerPanel(fake.asDraw, { target });
    expect(rowNames(target)).toEqual([
      'Places',
      'Station',
      'Sketch',
      'River',
      'Group g1',
      'Polygon',
      'Point',
    ]);
    expect(handle.element.getAttribute('data-role')).toBe('layer-panel');
    expect(target.querySelector(':scope > .mgd-ui')).not.toBeNull();
  });

  it('paints the surface of a panel on its root, with the legend put alone too', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    expect(handle.element.closest('.mgd-ui')?.hasAttribute('data-surface')).toBe(true);
    handle.destroy();
    handle = createLegend(fake.asDraw, { target: fake.container });
    expect(handle.element.closest('.mgd-ui')?.hasAttribute('data-surface')).toBe(true);
  });

  it('marks no layer as the one drawn features go into', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    expect(row(fake.container, 'l1').querySelectorAll('[role="img"]')).toHaveLength(0);
    expect(row(fake.container, 'l1').textContent?.trim()).toBe('Sketch');
  });

  it('shows and hides through update({ visible })', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    rowButton(fake.container, 'l2', 'Hide').click();
    expect(fake.draw.layers.update).toHaveBeenCalledWith('l2', { visible: false });
    rowButton(fake.container, 'g1', 'Hide').click();
    expect(fake.draw.groups.update).toHaveBeenCalledWith('g1', { visible: false });
    rowButton(fake.container, 'b', 'Hide').click();
    expect(fake.draw.features.update).toHaveBeenCalledWith('b', { visible: false });
    flushSync();
    rowButton(fake.container, 'b', 'Show').click();
    expect(fake.draw.features.update).toHaveBeenLastCalledWith('b', { visible: true });
  });

  it('shows again what this client hid', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    fake.hide('a');
    flushSync();
    rowButton(fake.container, 'a', 'Show').click();
    expect(fake.draw.hidden.remove).toHaveBeenCalledWith('a');
    expect(fake.draw.features.update).not.toHaveBeenCalled();
  });

  it('locks through update({ locked })', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    rowButton(fake.container, 'c', 'Lock').click();
    expect(fake.draw.features.update).toHaveBeenCalledWith('c', { locked: true });
  });

  it('changes no name in the tree: neither a double click nor F2 opens a field', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    for (const id of ['l1', 'g1', 'b']) {
      row(fake.container, id).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      row(fake.container, id).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(fake.container.querySelector('input')).toBeNull();
    }
  });

  it('selects through selection.set, one type at a time', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    row(fake.container, 'b').click();
    expect(fake.draw.selection.set).toHaveBeenLastCalledWith('feature', ['b']);
    flushSync();
    expect(
      row(fake.container, 'b').closest('[role="treeitem"]')?.getAttribute('aria-selected'),
    ).toBe('true');
    row(fake.container, 'a').dispatchEvent(
      new MouseEvent('click', { bubbles: true, metaKey: true }),
    );
    expect(fake.draw.selection.set).toHaveBeenLastCalledWith('feature', ['b', 'a']);
    flushSync();
    // A layer pressed with ⌘ keeps its own kind
    row(fake.container, 'l2').dispatchEvent(
      new MouseEvent('click', { bubbles: true, metaKey: true }),
    );
    expect(fake.draw.selection.set).toHaveBeenLastCalledWith('layer', ['l2']);
    expect(fake.draw.layers.setActive).toHaveBeenLastCalledWith('l2');
  });

  it('follows the selection made elsewhere', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    fake.setSelection('group', ['g1']);
    flushSync();
    const selected = [
      ...fake.container.querySelectorAll('[role="treeitem"][aria-selected="true"]'),
    ];
    expect(selected.map((el) => el.getAttribute('data-node'))).toEqual(['g1']);
  });

  it('follows the document', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    fake.change(({ layers }) => {
      layers.set('l2', { ...(layers.get('l2') as DocumentLayer), name: 'Stations' });
    });
    flushSync();
    expect(rowNames(fake.container)[0]).toBe('Stations');
  });

  it('builds the tree once for the parts of a bulk edit that only write values', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    const count = fake.draw.features.count;
    const before = count.mock.calls.length;
    // One read for each of the two layers each time the tree is built
    const built = () => (count.mock.calls.length - before) / 2;
    const part = (hasMoreParts: boolean) => {
      fake.tellChange({ operationId: 900, hasMoreParts, features: { updated: ['a'] } });
      flushSync();
    };
    for (let i = 0; i < 10; i++) part(true);
    expect(built()).toBe(0);
    part(false);
    expect(built()).toBe(1);
  });

  it('counts more features with each part of a bulk edit that makes them', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container, features: 1 });
    const counted = () => rowNames(fake.container).at(-1);
    expect(counted()).toBe('3 features. Select them on the map.');
    for (let i = 0; i < 3; i++) {
      const id = `new${i}`;
      fake.put(feature(id, 'l1'));
      fake.tellChange({ operationId: 900, hasMoreParts: true, features: { created: [id] } });
      flushSync();
      expect(counted()).toBe(`${4 + i} features. Select them on the map.`);
    }
  });

  it('offers a new group for two features or more of one layer', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    /** Whether the entry can be pressed, in the add menu opened for the features */
    const offered = (ids: string[]) => {
      fake.select(ids);
      flushSync();
      const add = fake.container.querySelector<HTMLElement>('button[aria-haspopup="menu"]');
      add?.click();
      flushSync();
      const entry = [...document.querySelectorAll('[role="menuitem"]')].find(
        (el) => el.textContent?.trim() === 'New group from selection',
      );
      if (!entry) throw new Error('no entry for a new group');
      const can = entry.getAttribute('aria-disabled') !== 'true';
      add?.click();
      flushSync();
      return can;
    };
    expect(offered(['a', 'b'])).toBe(true);
    expect(offered(['a'])).toBe(false);
    expect(offered(['a', 'e'])).toBe(false);
    expect(offered([])).toBe(false);
  });

  it('shows the groups alone with features: false, and no add menu with add: false', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, {
      target: fake.container,
      features: false,
      add: false,
    });
    expect(rowNames(fake.container)).toEqual(['Places', 'Sketch', 'Group g1']);
    expect(fake.container.querySelector('[aria-haspopup="menu"]')).toBeNull();
  });

  it('shows the words of the locale', () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container, locale: 'ja' });
    expect(rowNames(fake.container).at(-1)).toBe('点');
    expect(rowButton(fake.container, 'a', '隠す')).toBeDefined();
  });

  it('stops following draw and leaves the target when destroyed', async () => {
    const fake = sample();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    expect(fake.listenerCount()).toBeGreaterThan(0);
    handle.destroy();
    handle.destroy();
    await Promise.resolve();
    expect(fake.listenerCount()).toBe(0);
    expect(fake.container.querySelector('.mgd-ui')).toBeNull();
  });
});

describe('the limit of the features of the layer panel', () => {
  /** l1 holds 1,500 features, l2 holds 3 */
  function crowded() {
    const many = Array.from({ length: 1500 }, (_, i) => `f${i}`);
    const few = ['x', 'y', 'z'];
    return fakeDraw({
      doc: {
        layers: [layer('l1', many, { name: 'Town' }), layer('l2', few, { name: 'Notes' })],
        features: [...many.map((id) => feature(id, 'l1')), ...few.map((id) => feature(id, 'l2'))],
        active: 'l2',
      },
    });
  }

  it('lists up to 1,000 features in a layer, and counts those of a layer that holds more', () => {
    const fake = crowded();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    expect(rowNames(fake.container)).toEqual([
      'Notes',
      'Point',
      'Point',
      'Point',
      'Town',
      '1,500 features. Select them on the map.',
    ]);
    // The count is no item: no eye, no lock, no grip, and a press selects nothing
    const count = row(fake.container, countId('l1'));
    expect(count.querySelectorAll('button')).toHaveLength(0);
    const item = (id: string) => row(fake.container, id).closest('[role="treeitem"]');
    expect(item(countId('l1'))?.querySelector('[data-grip]')).toBeNull();
    expect(item('l1')?.querySelector('[data-grip]')).not.toBeNull();
    count.click();
    expect(fake.draw.selection.set).not.toHaveBeenCalled();
    expect(fake.draw.selection.clear).not.toHaveBeenCalled();
  });

  it('keeps the eye, the lock and the active layer of a layer that counts', () => {
    const fake = crowded();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    rowButton(fake.container, 'l1', 'Hide').click();
    expect(fake.draw.layers.update).toHaveBeenCalledWith('l1', { visible: false });
    rowButton(fake.container, 'l1', 'Lock').click();
    expect(fake.draw.layers.update).toHaveBeenCalledWith('l1', { locked: true });
    row(fake.container, 'l1').click();
    expect(fake.draw.selection.set).toHaveBeenLastCalledWith('layer', ['l1']);
    expect(fake.draw.layers.setActive).toHaveBeenLastCalledWith('l1');
  });

  it('keeps the order of more features selected than it has rows when a row is added', () => {
    const fake = crowded();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    // x was selected before z, which is in front of it; the features of l1 have no rows
    const many = Array.from({ length: 1200 }, (_, i) => `f${i}`);
    fake.select(['x', ...many, 'z']);
    flushSync();
    row(fake.container, 'y').dispatchEvent(
      new MouseEvent('click', { bubbles: true, metaKey: true }),
    );
    expect(fake.draw.selection.set).toHaveBeenLastCalledWith('feature', ['x', 'z', 'y']);
  });

  it('makes none of the features selected, and reads their summary once for every panel', () => {
    const fake = crowded();
    handle = createDrawUI(fake.asDraw);
    const { get, summarize } = fake.draw.features;
    get.mockClear();
    summarize.mockClear();
    fake.select(Array.from({ length: 1200 }, (_, i) => `f${i}`));
    flushSync();
    expect(get).not.toHaveBeenCalled();
    expect(summarize).toHaveBeenCalledOnce();
  });

  // Listing 1,500 rows in jsdom takes seconds on a slow machine (16 s seen on CI)
  it('takes the limit as a number, and lists none with false', {
    timeout: testTimeout(60_000),
  }, () => {
    const fake = crowded();
    handle = createLayerPanel(fake.asDraw, { target: fake.container, features: 2 });
    expect(rowNames(fake.container)).toEqual([
      'Notes',
      '3 features. Select them on the map.',
      'Town',
      '1,500 features. Select them on the map.',
    ]);
    handle.destroy();
    handle = createLayerPanel(fake.asDraw, { target: fake.container, features: 2000 });
    expect(rowNames(fake.container)).toHaveLength(2 + 3 + 1500);
    handle.destroy();
    handle = createLayerPanel(fake.asDraw, { target: fake.container, features: false });
    expect(rowNames(fake.container)).toEqual(['Notes', 'Town']);
  });

  it('refuses a limit less than 0', () => {
    const fake = crowded();
    expect(() => createLayerPanel(fake.asDraw, { target: fake.container, features: -1 })).toThrow(
      /0 or more/,
    );
    expect(() => createDrawUI(fake.asDraw, { layers: { features: Number.NaN } })).toThrow(
      /0 or more/,
    );
    expect(fake.container.querySelector('.mgd-ui')).toBeNull();
    expect(fake.mapListening('style.load')).toBe(0);
  });
});

describe('the datasets of the layer panel', () => {
  function stacked() {
    return fakeDraw({
      doc: {
        layers: [layer('l1', [], { name: 'Survey' }), layer('l2', [], { name: 'Route' })],
        datasets: [
          { id: 'buildings', rows: 12_345 },
          { id: 'places', order: 'aboveLayers', rows: 7 },
        ],
        order: ['l1', 'buildings', 'l2'],
      },
    });
  }

  it('shows each dataset as a row of the stack, in its place among the layers', () => {
    const fake = stacked();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    expect(rowNames(fake.container)).toEqual(['places', 'Route', 'buildings', 'Survey']);
    const buildings = row(fake.container, 'buildings');
    expect(buildings.querySelector('.lucide-database')).not.toBeNull();
    expect(buildings.querySelector('[aria-label="Datasets"]')).not.toBeNull();
    // Not expandable
    expect(buildings.closest('[role="treeitem"]')?.getAttribute('aria-expanded')).toBeNull();
  });

  it('has the eye, bound to setVisible, and no lock', () => {
    const fake = stacked();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    // The panel follows the datasets once its effects have run
    flushSync();
    const buildings = fake.datasets[0];
    expect(
      [...row(fake.container, 'buildings').querySelectorAll('button')].map((b) =>
        b.getAttribute('aria-label'),
      ),
    ).toEqual(['Hide']);
    rowButton(fake.container, 'buildings', 'Hide').click();
    expect(buildings.setVisible).toHaveBeenCalledWith(false);
    flushSync();
    // The dataset told of the change: the row shows it hidden
    rowButton(fake.container, 'buildings', 'Show').click();
    expect(buildings.setVisible).toHaveBeenLastCalledWith(true);
    expect(fake.draw.layers.update).not.toHaveBeenCalled();
    // A layer keeps both, after its chevron
    expect(
      [...row(fake.container, 'l1').querySelectorAll('button')].map((b) =>
        b.getAttribute('aria-label'),
      ),
    ).toEqual(['Collapse', 'Hide', 'Lock']);
  });

  it('is not selected by a press, and is not renamed', () => {
    const fake = stacked();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    fake.setSelection('layer', ['l1']);
    flushSync();
    row(fake.container, 'buildings').click();
    row(fake.container, 'buildings').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    flushSync();
    expect(fake.draw.selection.set).not.toHaveBeenCalled();
    expect({
      type: fake.draw.selection.get().type,
      ids: fake.draw.selection.get().ids.toArray(),
    }).toEqual({ type: 'layer', ids: ['l1'] });
    expect(row(fake.container, 'buildings').querySelector('input')).toBeNull();
  });

  it('is dragged among the layers wherever it is placed', () => {
    const fake = stacked();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    // The one in front of every layer too: neither is a fixed row, and both show the grip
    for (const id of ['places', 'buildings']) {
      const item = row(fake.container, id).closest('[role="treeitem"]');
      expect(item?.hasAttribute('data-fixed')).toBe(false);
      expect(item?.querySelector('[data-grip]')).not.toBeNull();
    }
  });

  it('follows the datasets that come, go and change', () => {
    const fake = stacked();
    handle = createLayerPanel(fake.asDraw, { target: fake.container });
    flushSync();
    fake.addDataset({ id: 'trees', order: 'belowLayers', rows: 2 });
    flushSync();
    expect(rowNames(fake.container).at(-1)).toBe('trees');
    fake.datasets[0].setRowCount(10);
    flushSync();
    expect(rowNames(fake.container)[2]).toBe('buildings');
    fake.datasets[0].setVisible(false);
    flushSync();
    expect(row(fake.container, 'buildings').querySelector('[aria-label="Show"]')).not.toBeNull();
    fake.removeDataset('places');
    flushSync();
    expect(rowNames(fake.container)[0]).toBe('Route');
    handle.destroy();
    handle = undefined;
    expect(fake.datasets.every((d) => d.listening() === 0)).toBe(true);
  });

  it('shows none with datasets: false', () => {
    const fake = stacked();
    handle = createLayerPanel(fake.asDraw, { target: fake.container, datasets: false });
    expect(rowNames(fake.container)).toEqual(['Route', 'Survey']);
  });
});

describe('createLegend', () => {
  it('shows the rows of the rule of each layer that has one', () => {
    const fake = sample();
    handle = createLegend(fake.asDraw, { target: fake.container });
    const text = handle.element.textContent ?? '';
    expect(text).toContain('Places');
    expect(text).toContain('park');
    expect(text).toContain('Other');
    expect(text).not.toContain('Sketch');
    expect(handle.element.querySelectorAll('[data-role="mark"]')).toHaveLength(2);
  });

  it('is read again once for a bulk edit, when it ends', () => {
    const fake = sample();
    handle = createLegend(fake.asDraw, { target: fake.container });
    const { iterate } = fake.draw.features;
    iterate.mockClear();
    for (let i = 0; i < 10; i++) {
      fake.tellChange({ operationId: 900, hasMoreParts: true, features: { created: ['a'] } });
      flushSync();
    }
    expect(iterate).not.toHaveBeenCalled();
    fake.tellChange({ operationId: 900 });
    flushSync();
    expect(iterate).toHaveBeenCalledOnce();
  });

  it('says so when no layer has a rule', () => {
    const fake = sample();
    handle = createLegend(fake.asDraw, { target: fake.container });
    fake.change(({ layers }) => {
      layers.set('l2', { ...(layers.get('l2') as DocumentLayer), styleRule: undefined });
    });
    flushSync();
    expect(handle.element.textContent).toContain('No layer or dataset has a style rule.');
  });
});

describe('the datasets of the legend', () => {
  const AREA: StyleRule = {
    kind: 'graduated',
    property: 'area',
    breaks: [200],
    colors: ['#fde0dd', '#7a0177'],
    other: '#d9d9d9',
  };
  /** The titles of the blocks of the legend, from the top */
  const titles = (root: ParentNode) =>
    [...root.querySelectorAll('[data-role="legend"] [role="list"]')].map((list) =>
      list.getAttribute('aria-label'),
    );

  it('shows a block for each dataset with a rule, in its place in the stack', () => {
    const fake = fakeDraw({
      doc: {
        layers: [layer('l1', [], { name: 'Survey', styleRule: { kind: 'single', color: '#f00' } })],
        datasets: [
          { id: 'buildings', rows: 3, styleRule: AREA },
          { id: 'places', order: 'aboveLayers', rows: 2, rowType: 'Point' },
        ],
        order: ['buildings', 'l1'],
      },
    });
    handle = createLegend(fake.asDraw, { target: fake.container });
    expect(titles(fake.container)).toEqual(['Survey', 'buildings']);
    const text = handle.element.textContent ?? '';
    expect(text).toContain('Below 200');
    expect(text).toContain('200 or more');
  });

  it('follows the datasets that come and go, and the rules they are given', () => {
    const fake = fakeDraw({ doc: { layers: [layer('l1')] } });
    handle = createLegend(fake.asDraw, { target: fake.container });
    flushSync();
    expect(handle.element.textContent).toContain('No layer or dataset has a style rule.');
    const places = fake.addDataset({ id: 'places', order: 'aboveLayers', rows: 2 });
    flushSync();
    expect(titles(fake.container)).toEqual([]);
    places.setStyleRule(AREA);
    flushSync();
    expect(titles(fake.container)).toEqual(['places']);
    places.setStyleRule({ kind: 'single', color: '#123456' });
    flushSync();
    expect(handle.element.textContent).toContain('All');
    expect(handle.element.textContent).not.toContain('Below 200');
    fake.addDataset({ id: 'water', order: 'belowLayers', rows: 1, styleRule: AREA });
    flushSync();
    expect(titles(fake.container)).toEqual(['places', 'water']);
    fake.removeDataset('places');
    flushSync();
    expect(titles(fake.container)).toEqual(['water']);
    handle.destroy();
    handle = undefined;
    expect(fake.datasets.every((d) => d.listening() === 0)).toBe(true);
  });
});

describe('createDrawUI on the left', () => {
  it('has the layers and the legend in two tabs', () => {
    const fake = sample();
    const ui = createDrawUI(fake.asDraw);
    handle = ui;
    const tabs = [...ui.element.querySelectorAll('[data-region="left"] button')].filter((b) =>
      ['Layers', 'Legend'].includes(b.textContent?.trim() ?? ''),
    );
    expect(tabs.map((b) => b.textContent?.trim())).toEqual(['Layers', 'Legend']);
    expect(ui.layers?.element.getAttribute('data-role')).toBe('layer-panel');
    expect(rowNames(ui.element)).toContain('River');
    (tabs[1] as HTMLElement).click();
    flushSync();
    expect(ui.element.querySelector('[data-role="legend"]')?.textContent).toContain('park');
  });

  it('has no left region with layers: false and legend: false', () => {
    const fake = sample();
    const ui = createDrawUI(fake.asDraw, { layers: false, legend: false });
    handle = ui;
    expect(ui.layers).toBeNull();
    expect(ui.legend).toBeNull();
    expect(ui.element.querySelector('[data-region="left"]')).toBeNull();
  });

  it('removes the layer panel alone, and then the legend', () => {
    const fake = sample();
    const ui = createDrawUI(fake.asDraw);
    handle = ui;
    ui.layers?.destroy();
    flushSync();
    expect(ui.layers).toBeNull();
    expect(ui.legend).not.toBeNull();
    expect(ui.element.querySelector('[data-role="legend"]')).not.toBeNull();
    ui.legend?.destroy();
    flushSync();
    expect(ui.element.querySelector('[data-region="left"]')).toBeNull();
  });

  it('opens and closes the left region with Shift+L', () => {
    const fake = sample();
    const ui = createDrawUI(fake.asDraw);
    handle = ui;
    const press = () => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'L', shiftKey: true, bubbles: true, cancelable: true }),
      );
      flushSync();
    };
    press();
    expect(ui.element.querySelector('[data-region="left"]')).toBeNull();
    press();
    expect(ui.element.querySelector('[data-region="left"]')).not.toBeNull();
  });

  it('opens the closed left region again from a button over the map', () => {
    const fake = sample();
    const ui = createDrawUI(fake.asDraw);
    handle = ui;
    const reopen = () => ui.element.querySelector<HTMLElement>('[data-role="reopen"]');
    // Open: no button
    expect(reopen()).toBeNull();
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'L', shiftKey: true, bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(ui.element.querySelector('[data-region="left"]')).toBeNull();
    // Closed: the button lies over the map, a child of the root, outside the shell's regions
    const place = reopen();
    expect(place?.parentElement).toBe(ui.element);
    const button = place?.querySelector<HTMLButtonElement>('button[aria-label="Layers"]');
    if (!button) throw new Error('no button');
    expect(place?.querySelector('[data-role="floating"]')).not.toBeNull();
    button.click();
    flushSync();
    expect(ui.element.querySelector('[data-region="left"]')).not.toBeNull();
    expect(reopen()).toBeNull();
  });

  it('starts with the left region closed with layersOpen: false, and its button and Shift+L open it', () => {
    const left = (ui: DrawUI) => ui.element.querySelector('[data-region="left"]');
    const button = (ui: DrawUI) =>
      ui.element.querySelector<HTMLButtonElement>('[data-role="reopen"] button');
    const opened: Array<[string, (ui: DrawUI) => void]> = [
      ['the button', (ui) => button(ui)?.click()],
      [
        'Shift+L',
        () =>
          document.body.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'L',
              shiftKey: true,
              bubbles: true,
              cancelable: true,
            }),
          ),
      ],
    ];
    for (const [name, open] of opened) {
      const ui = createDrawUI(sample().asDraw, { layersOpen: false });
      flushSync();
      expect(left(ui), name).toBeNull();
      expect(button(ui), name).not.toBeNull();
      open(ui);
      flushSync();
      expect(left(ui), name).not.toBeNull();
      expect(button(ui), name).toBeNull();
      ui.destroy();
    }
  });

  it('has no button to open a left region it does not have', () => {
    const fake = sample();
    const ui = createDrawUI(fake.asDraw, { layers: false, legend: false, layersOpen: false });
    handle = ui;
    flushSync();
    expect(ui.element.querySelector('[data-role="reopen"]')).toBeNull();
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'L', shiftKey: true, bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(ui.element.querySelector('[data-role="reopen"]')).toBeNull();
  });
});
