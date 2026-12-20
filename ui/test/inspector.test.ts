// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import type { Feature } from '@sakuzu/maplibre-gl-draw';
import { flushSync, tick } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDrawUI, createInspector, type DrawUI, type InspectorHandle } from '../src/index.js';
import { fakeDocument, makeFeature } from './fake-draw.js';

let handle: InspectorHandle | DrawUI | undefined;
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  document.body.innerHTML = '';
});

const park = makeFeature({
  id: 'a',
  type: 'Polygon',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [0.001, 0],
        [0.001, 0.001],
        [0, 0],
      ],
    ],
  },
  properties: { name: 'Park', kind: 'green' },
});
const road = makeFeature({
  id: 'b',
  type: 'LineString',
  geometry: {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [0.01, 0],
    ],
  },
});
const stop = makeFeature({
  id: 'c',
  type: 'Point',
  geometry: { type: 'Point', coordinates: [1, 2] },
});

function button(root: ParentNode, name: string): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
  );
  if (!found) throw new Error(`no button "${name}"`);
  return found;
}

function hasButton(root: ParentNode, name: string): boolean {
  return [...root.querySelectorAll('button')].some(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
  );
}

/** The titles of the sections of an inspector, in order */
function headings(root: ParentNode): string[] {
  return [...root.querySelectorAll('[data-role="section-head"]')].map(
    (h) => h.textContent?.trim() ?? '',
  );
}

function click(el: HTMLElement) {
  el.click();
  flushSync();
}

function typeInto(input: HTMLInputElement | HTMLTextAreaElement, text: string) {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

function mountAlone(fake: ReturnType<typeof fakeDocument>, options = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const inspector = createInspector(fake.asDraw, { target, ...options });
  handle = inspector;
  return inspector;
}

describe('createInspector', () => {
  it('says that nothing is selected, then shows what is', () => {
    const fake = fakeDocument({ features: [park, road] });
    const inspector = mountAlone(fake);
    expect(inspector.element.getAttribute('data-role')).toBe('inspector');
    expect(inspector.element.textContent).toContain('Nothing is selected');
    fake.selectItems('feature', ['a']);
    flushSync();
    expect(hasButton(inspector.element, 'Name')).toBe(true);
    expect(inspector.element.textContent).toContain('Park');
    expect(inspector.element.textContent).toContain('Polygon · Layer 1');
    fake.selectItems('feature', ['a', 'b']);
    flushSync();
    expect(inspector.element.textContent).toContain('2 selected');
    fake.selectItems('layer', ['l1']);
    flushSync();
    expect(hasButton(inspector.element, 'Delete layer')).toBe(true);
    fake.selectItems('feature', []);
    flushSync();
    expect(inspector.element.textContent).toContain('Nothing is selected');
  });

  it('writes a color picked into the style of the feature', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake);
    click(button(inspector.element, 'Fill color'));
    click(button(document.body, 'Red'));
    expect(fake.mocks.features.updateMany).toHaveBeenCalledWith([
      { id: 'a', patch: { style: { fillColor: '#E5484D' } } },
    ]);
    expect(fake.mocks.transact).not.toHaveBeenCalled();
    expect(fake.asDraw.features.get('a')?.style.fillColor).toBe('#E5484D');
  });

  it('writes a color into every feature selected', () => {
    const red = makeFeature({ ...park, style: { strokeColor: '#ff0000' } });
    const fake = fakeDocument({
      features: [red, road],
      selection: { type: 'feature', ids: ['a', 'b'] },
    });
    const inspector = mountAlone(fake);
    // Mixed: no value on the trigger of the shared stroke color
    expect(button(inspector.element, 'Line color').textContent).toContain('Mixed');
    click(button(inspector.element, 'Line color'));
    click(button(document.body, 'Blue'));
    expect(fake.mocks.features.updateMany).toHaveBeenCalledWith([
      { id: 'a', patch: { style: { strokeColor: '#2D7FF9' } } },
      { id: 'b', patch: { style: { strokeColor: '#2D7FF9' } } },
    ]);
  });

  /** Squares in number, and an inspector of them all selected */
  function squares(count: number) {
    const features = Array.from({ length: count }, (_, i) =>
      makeFeature({ ...park, id: `s${i}`, properties: {} }),
    );
    const fake = fakeDocument({
      features,
      selection: { type: 'feature', ids: features.map((f) => f.id) },
    });
    return { fake, inspector: mountAlone(fake), features };
  }

  /** Drags the plane of the color picker that is open, over the points given, and lets go */
  function drag(points: [number, number][], release = true) {
    const plane = document.body.querySelector<HTMLElement>('[role="slider"]');
    if (!plane) throw new Error('no plane');
    plane.setPointerCapture = () => {};
    plane.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    const send = (type: string, [clientX, clientY]: [number, number], buttons: number) => {
      plane.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerId: 1, clientX, clientY, buttons }),
      );
      flushSync();
    };
    send('pointerdown', points[0], 1);
    for (const point of points.slice(1)) send('pointermove', point, 1);
    if (release) send('pointerup', points.at(-1) ?? [0, 0], 0);
  }

  it('writes each color of a drag into up to 100 features, and the last one once', () => {
    const { fake, inspector } = squares(100);
    click(button(inspector.element, 'Fill color'));
    drag([
      [10, 10],
      [50, 50],
      [90, 10],
    ]);
    const { updateMany, updateAll } = fake.mocks.features;
    expect(updateMany).toHaveBeenCalledTimes(3);
    expect(updateMany.mock.lastCall?.[0]).toHaveLength(100);
    expect(updateAll).not.toHaveBeenCalled();
    const written = fake.asDraw.features.get('s0')?.style.fillColor ?? '';
    expect(button(inspector.element, 'Fill color').textContent?.toLowerCase()).toContain(
      written.toLowerCase(),
    );
  });

  it('writes the color a drag settles on when the features no longer have it', () => {
    const { fake, inspector } = squares(2);
    click(button(inspector.element, 'Fill color'));
    drag(
      [
        [10, 10],
        [50, 50],
      ],
      false,
    );
    const { updateMany } = fake.mocks.features;
    expect(updateMany).toHaveBeenCalledTimes(2);
    const dragged = fake.asDraw.features.get('s0')?.style.fillColor;
    fake.change('s0', { style: { fillColor: '#000000' } });
    flushSync();
    document.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    flushSync();
    expect(updateMany).toHaveBeenCalledTimes(3);
    expect(fake.asDraw.features.get('s0')?.style.fillColor).toBe(dragged);
  });

  it('writes a color into more than 100 features once, when it is let go', async () => {
    const { fake, inspector } = squares(101);
    click(button(inspector.element, 'Fill color'));
    const { updateMany, updateAll } = fake.mocks.features;
    drag(
      [
        [10, 10],
        [50, 50],
        [90, 10],
      ],
      false,
    );
    expect(updateAll).not.toHaveBeenCalled();
    const moving = button(inspector.element, 'Fill color').textContent?.trim();
    expect(moving).not.toBe('#3388ff');
    document.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    flushSync();
    expect(updateAll).toHaveBeenCalledOnce();
    expect(updateAll).toHaveBeenCalledWith(fake.asDraw.selection.get().ids, {
      style: { fillColor: moving },
    });
    expect(updateMany).not.toHaveBeenCalled();
    await tick();
    expect(fake.asDraw.features.get('s100')?.style.fillColor).toBe(moving);
  });

  it('shows the value on its way, then that of the features when core refuses it', async () => {
    const { fake, inspector } = squares(101);
    const select = inspector.element.querySelector<HTMLSelectElement>(
      'select[aria-label="Line style"]',
    );
    if (!select) throw new Error('no select');
    fake.mocks.features.updateAll.mockResolvedValue(null);
    select.value = 'dashed';
    // Refused before the value on its way is drawn
    select.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 5; i++) await tick();
    expect(fake.mocks.features.updateAll).toHaveBeenCalledOnce();
    expect(select.value).toBe('solid');
  });

  it('takes the style off more than 100 features in parts', async () => {
    const { fake, inspector } = squares(101);
    fake.change('s7', { style: { fillColor: '#ff0000' } });
    flushSync();
    click(button(inspector.element, 'Reset the style'));
    expect(fake.mocks.features.updateAll).toHaveBeenCalledWith(fake.asDraw.selection.get().ids, {
      style: { fillColor: undefined },
    });
    await tick();
    expect(fake.asDraw.features.get('s7')?.style).toEqual({});
  });

  it('takes off a color that is still being written to more than 100 features', async () => {
    const { fake, inspector } = squares(101);
    const { updateAll } = fake.mocks.features;
    const write = updateAll.getMockImplementation() as
      | ((...args: unknown[]) => Promise<unknown>)
      | undefined;
    let end = () => {};
    updateAll.mockImplementationOnce(async (...args: unknown[]) => {
      await new Promise<void>((resolve) => {
        end = resolve;
      });
      return write?.(...args);
    });
    // No feature has a style of its own yet
    expect(hasButton(inspector.element, 'Reset the style')).toBe(false);
    click(button(inspector.element, 'Fill color'));
    click(button(document.body, 'Red'));
    click(button(inspector.element, 'Reset the style'));
    end();
    for (let i = 0; i < 10; i++) await tick();
    expect(updateAll.mock.calls.map(([, patch]) => patch)).toEqual([
      { style: { fillColor: '#E5484D' } },
      { style: { fillColor: undefined } },
    ]);
    expect(fake.asDraw.features.get('s0')?.style).toEqual({});
  });

  it('changes the features left when one of those selected was deleted by an edit in parts', () => {
    const [b, c] = ['b', 'c'].map((id) => makeFeature({ ...park, id }));
    const fake = fakeDocument({
      features: [park, b, c],
      selection: { type: 'feature', ids: ['a', 'gone', 'b', 'c'] },
    });
    const inspector = mountAlone(fake);
    click(button(inspector.element, 'Fill color'));
    click(button(document.body, 'Red'));
    expect(['a', 'b', 'c'].map((id) => fake.asDraw.features.get(id)?.style.fillColor)).toEqual(
      Array(3).fill('#E5484D'),
    );
    click(button(inspector.element, 'Union'));
    expect(fake.mocks.features.union).toHaveBeenCalledWith(['a', 'b', 'c']);
  });

  it('changes what is selected now, while it shows what was before an edit in parts', () => {
    const others = ['b', 'c', 'd'].map((id) => makeFeature({ ...park, id }));
    const fake = fakeDocument({
      features: [park, ...others],
      selection: { type: 'feature', ids: ['a', 'b'] },
    });
    const inspector = mountAlone(fake);
    fake.selectItems('feature', ['c', 'd'], 1_000_000);
    flushSync();
    click(button(inspector.element, 'Fill color'));
    click(button(document.body, 'Red'));
    expect(fake.mocks.features.updateMany.mock.lastCall?.[0].map((p: Feature) => p.id)).toEqual([
      'c',
      'd',
    ]);
    fake.selectItems('feature', ['a', 'b']);
    flushSync();
    fake.selectItems('feature', ['c', 'd'], 1_000_000);
    flushSync();
    click(button(inspector.element, 'Intersection'));
    expect(fake.mocks.features.intersection).toHaveBeenCalledWith(['c', 'd']);
  });

  it('leaves alone a feature, a group or a layer that is no longer selected or there', () => {
    const fake = fakeDocument({
      features: [park],
      groups: [
        { id: 'g', layerId: 'l1', name: 'Block', featureIds: [], visible: true, locked: false },
      ],
      selection: { type: 'feature', ids: ['a'] },
    });
    const inspector = mountAlone(fake);
    const { features, groups, layers, hidden } = fake.mocks;
    const toggle = (name: string) => {
      const found = inspector.element.querySelector<HTMLElement>(`[aria-label="${name}"]`);
      if (!found) throw new Error(`no toggle "${name}"`);
      click(found);
    };
    const rename = () => {
      click(button(inspector.element, 'Name'));
      const input = inspector.element.querySelector('input');
      if (!input) throw new Error('no input');
      typeInto(input, 'Other');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      flushSync();
    };
    /** Takes the selection away in the middle of an operation, which leaves the old one shown */
    const deselect = () => {
      fake.selectItems('feature', [], 1_000_000);
      flushSync();
    };
    deselect();
    click(button(inspector.element, 'Lock'));
    click(button(inspector.element, 'Hide'));
    rename();
    // Deleted, and kept in the selection until the operation ends
    fake.selectItems('feature', ['a']);
    flushSync();
    features.get.mockReturnValueOnce(undefined);
    click(button(inspector.element, 'Lock'));
    expect(features.update).not.toHaveBeenCalled();
    expect(hidden.add).not.toHaveBeenCalled();
    for (const [type, id] of [
      ['group', 'g'],
      ['layer', 'l1'],
    ] as const) {
      fake.selectItems(type, [id]);
      flushSync();
      deselect();
      toggle('Locked');
      rename();
    }
    expect(groups.update).not.toHaveBeenCalled();
    expect(layers.update).not.toHaveBeenCalled();
  });

  it('leaves alone a feature that core deletes before it changes it', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake);
    const errors: unknown[] = [];
    const onerror = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener('error', onerror);
    // Another error is not hidden
    fake.mocks.features.update.mockImplementationOnce(() => {
      throw new Error('refused');
    });
    click(button(inspector.element, 'Lock'));
    fake.doom('a');
    click(button(inspector.element, 'Lock'));
    window.removeEventListener('error', onerror);
    expect(fake.mocks.features.update).toHaveBeenCalledTimes(2);
    expect(errors).toEqual([new Error('refused')]);
  });

  it('takes off a value it does not know of, when it takes the style off', () => {
    const own = makeFeature({ ...park, id: 'b', style: { strokeWidth: 4 } });
    const fake = fakeDocument({
      features: [park, own],
      selection: { type: 'feature', ids: ['a', 'b'] },
    });
    const inspector = mountAlone(fake);
    click(button(inspector.element, 'Reset the style'));
    const [patches] = fake.mocks.features.updateMany.mock.lastCall ?? [];
    expect(Object.keys(patches[0].patch.style)).toEqual([
      'fillColor',
      'fillOpacity',
      'strokeColor',
      'strokeWidth',
      'strokeOpacity',
      'lineStyle',
    ]);
    expect(Object.values(patches[0].patch.style).every((v) => v === undefined)).toBe(true);
  });

  it('groups the features of one layer only', () => {
    const other = makeFeature({ ...park, id: 'd', layerId: 'l2' });
    const fake = fakeDocument({
      features: [park, makeFeature({ ...park, id: 'b' }), other],
      layers: [{ id: 'l1' }, { id: 'l2' }],
      selection: { type: 'feature', ids: ['a', 'b'] },
    });
    const inspector = mountAlone(fake);
    expect(button(inspector.element, 'Group').disabled).toBe(false);
    fake.selectItems('feature', ['a', 'd']);
    flushSync();
    expect(button(inspector.element, 'Group').disabled).toBe(true);
  });

  it('makes no feature of many selected, and reads them once after an edit in parts', () => {
    const { fake, inspector } = squares(5000);
    expect(inspector.element.textContent).toContain('5000 selected');
    const { summarize, ...features } = fake.mocks.features;
    expect(summarize).toHaveBeenCalledOnce();
    for (let part = 0; part < 10; part++) {
      fake.tellChange({ operationId: 1_000_000, hasMoreParts: part < 9 });
      flushSync();
      expect(summarize).toHaveBeenCalledTimes(part < 9 ? 1 : 2);
    }
    for (const name of ['get', 'getMany', 'isEditable', 'getAppliedStyle', 'list', 'iterate']) {
      expect(features[name], name).not.toHaveBeenCalled();
    }
  });

  it('reads the one feature selected once after an edit in parts', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake);
    const { get } = fake.mocks.features;
    get.mockClear();
    for (let part = 0; part < 10; part++) {
      fake.tellChange({ operationId: 1_000_000, hasMoreParts: part < 9 });
      flushSync();
      expect(get).toHaveBeenCalledTimes(part < 9 ? 0 : 1);
    }
    expect(inspector.element.textContent).toContain('Park');
  });

  it('renames the feature through properties.name', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake);
    click(button(inspector.element, 'Name'));
    const input = inspector.element.querySelector<HTMLInputElement>('input[aria-label="Name"]');
    if (!input) throw new Error('no name input');
    typeInto(input, 'Lake');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    flushSync();
    expect(fake.mocks.features.update).toHaveBeenCalledWith('a', { properties: { name: 'Lake' } });
    expect(inspector.element.textContent).toContain('Lake');
  });

  it('shows a change made elsewhere', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake);
    fake.change('a', { properties: { name: 'Garden' } });
    flushSync();
    expect(inspector.element.textContent).toContain('Garden');
  });

  it('lists the attributes without the name and changes them', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake, { tabs: ['attributes'] });
    const text = inspector.element.textContent ?? '';
    expect(text).toContain('kind');
    expect(text).toContain('green');
    expect(text).toContain('Description');
    click(button(inspector.element, 'Remove kind'));
    expect(fake.mocks.features.update).toHaveBeenCalledWith('a', {
      properties: { kind: undefined },
    });
  });

  it('writes the description where it stands', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake);
    expect(inspector.element.querySelector('textarea')).toBeNull();
    click(button(inspector.element, 'Add a description'));
    const area = inspector.element.querySelector('textarea');
    if (!area) throw new Error('no textarea');
    typeInto(area, 'Open all day');
    area.dispatchEvent(new FocusEvent('blur'));
    flushSync();
    expect(fake.mocks.features.update).toHaveBeenCalledWith('a', {
      properties: { description: 'Open all day' },
    });
    expect(inspector.element.textContent).toContain('Open all day');
    expect(hasButton(inspector.element, 'Description')).toBe(true);
  });

  it('shows the measurements under the head, then the tabs, and the description on top of the content', () => {
    const described = makeFeature({
      ...park,
      properties: { ...park.properties, description: 'Gate' },
    });
    const fake = fakeDocument({
      features: [described],
      selection: { type: 'feature', ids: ['a'] },
    });
    const inspector = mountAlone(fake);
    const el = inspector.element;
    const tablist = el.querySelector('[data-role="tabs"]');
    if (!tablist) throw new Error('no tabs');
    const body = el.querySelector('[data-role="panel"] > .scroll');
    if (!body) throw new Error('no content');
    const precedes = (a: Node, b: Node) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const text = (needle: string) =>
      [...el.querySelectorAll('*')].find(
        (n) => n.children.length === 0 && n.textContent?.trim() === needle,
      );
    // The measurements under the head, which stays while the content scrolls
    for (const word of ['Area', 'Perimeter']) {
      const node = text(word);
      if (!node) throw new Error(`no ${word}`);
      expect(precedes(node, tablist)).toBe(true);
      expect(body.contains(node)).toBe(false);
    }
    // The tabs in the head too, and the description first in the content
    expect(body.contains(tablist)).toBe(false);
    const fill = button(el, 'Fill color');
    for (const word of ['Description', 'Gate']) {
      const node = text(word);
      if (!node) throw new Error(`no ${word}`);
      expect(body.contains(node)).toBe(true);
      expect(precedes(node, fill)).toBe(true);
    }
    // The Style tab: the fields and the operations, no measurements
    expect(hasButton(el, 'Buffer')).toBe(true);
    // The Attributes tab: the description, then the list of the attributes only
    click(button(tablist, 'Attributes'));
    expect(el.textContent).toContain('kind');
    expect(hasButton(el, 'Fill color')).toBe(false);
    expect(hasButton(el, 'Buffer')).toBe(false);
    expect(el.textContent).toContain('Area');
    expect(body.textContent).toContain('Gate');
  });

  it('puts the fields of the Style tab under the description, with no title', () => {
    const red = makeFeature({ ...park, style: { fillColor: '#ff0000' } });
    const fake = fakeDocument({ features: [red], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake);
    inspector.sections.add({
      id: 'extra',
      title: 'Extra',
      appliesTo: () => true,
      fields: () => [{ key: 'size', kind: 'toggle', label: 'Big', value: false }],
    });
    flushSync();
    const el = inspector.element;
    // The content of the tab is a Stack under the tabs: the description to add, then the fields
    const panel = el.querySelector('[data-role="panel"] > .scroll')?.firstElementChild;
    expect(panel?.getAttribute('data-role')).toBe('stack');
    expect(panel?.firstElementChild?.textContent).toContain('Description');
    const first = panel?.children[1];
    expect(first?.getAttribute('data-role')).toBe('block');
    expect(first?.contains(button(el, 'Fill color'))).toBe(true);
    // Only the sections after the fields have titles
    expect(headings(el)).toEqual(['Extra', 'Operations']);
    // The reset of the style is a text action after the fields
    expect(first?.contains(button(el, 'Reset the style'))).toBe(true);
    click(button(el, 'Reset the style'));
    expect(fake.mocks.features.updateMany).toHaveBeenCalledWith([
      { id: 'a', patch: { style: { fillColor: undefined } } },
    ]);
    // The Attributes tab has no title either
    click(button(el, 'Attributes'));
    expect(headings(el)).toEqual([]);
  });

  it('gives the shared fields of a selection, a group and a layer no title', () => {
    const other = makeFeature({ ...park, id: 'd', properties: {} });
    const fake = fakeDocument({
      features: [park, other],
      groups: [
        { id: 'g', layerId: 'l1', name: 'Block', featureIds: ['a'], visible: true, locked: false },
      ],
      selection: { type: 'feature', ids: ['a', 'd'] },
    });
    const inspector = mountAlone(fake);
    const el = inspector.element;
    expect(hasButton(el, 'Fill color')).toBe(true);
    expect(headings(el)).toEqual([]);
    fake.selectItems('group', ['g']);
    flushSync();
    expect(el.querySelector('[aria-label="Visible"]')).not.toBeNull();
    expect(headings(el)).toEqual([]);
    fake.selectItems('layer', ['l1']);
    flushSync();
    expect(el.querySelector('[aria-label="Visible"]')).not.toBeNull();
    expect(headings(el)).toEqual(['Style rule']);
  });

  it('opens on the first tab of the options, and keeps the tab chosen', () => {
    const current = (el: ParentNode) =>
      el.querySelector('[data-role="tabs"] [aria-current="page"]')?.textContent?.trim();
    // Style first by default
    const first = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const byDefault = mountAlone(first);
    expect(current(byDefault.element)).toBe('Style');
    expect(hasButton(byDefault.element, 'Fill color')).toBe(true);
    byDefault.destroy();
    document.body.innerHTML = '';
    // Attributes first: it opens on Attributes, and Style is still a tab
    const other = makeFeature({ ...park, id: 'd', properties: { name: 'Pond', depth: '3' } });
    const fake = fakeDocument({
      features: [park, other],
      selection: { type: 'feature', ids: ['a'] },
    });
    const inspector = mountAlone(fake, { tabs: ['attributes', 'style'] });
    const el = inspector.element;
    expect(current(el)).toBe('Attributes');
    expect(el.textContent).toContain('kind');
    expect(hasButton(el, 'Fill color')).toBe(false);
    // The tab chosen is kept for the next feature
    click(button(el, 'Style'));
    expect(hasButton(el, 'Fill color')).toBe(true);
    fake.selectItems('feature', ['d']);
    flushSync();
    expect(current(el)).toBe('Style');
    expect(hasButton(el, 'Fill color')).toBe(true);
  });

  it('shows the measurements in the units of the options', () => {
    const fake = fakeDocument({ features: [stop], selection: { type: 'feature', ids: ['c'] } });
    const inspector = mountAlone(fake);
    expect(inspector.element.textContent).toContain('1.000000°');
    expect(inspector.element.textContent).toContain('Longitude');
  });

  it('leaves out the measurements and the operations when asked', () => {
    const fake = fakeDocument({ features: [stop], selection: { type: 'feature', ids: ['c'] } });
    const inspector = mountAlone(fake, { measurements: false, operations: false });
    expect(inspector.element.textContent).not.toContain('Longitude');
    expect(hasButton(inspector.element, 'Buffer')).toBe(false);
  });

  it('locks, hides and deletes from the foot', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake);
    click(button(inspector.element, 'Hide'));
    expect(fake.mocks.hidden.add).toHaveBeenCalledWith('a');
    expect(inspector.element.textContent).toContain('Hidden');
    click(button(inspector.element, 'Show'));
    expect(fake.mocks.hidden.remove).toHaveBeenCalledWith('a');
    click(button(inspector.element, 'Lock'));
    expect(fake.mocks.features.update).toHaveBeenCalledWith('a', { locked: true });
    // Locked: no change of the style, the name or the attributes; unlocking is still possible
    expect(button(inspector.element, 'Fill color').disabled).toBe(true);
    expect(button(inspector.element, 'Delete').disabled).toBe(true);
    expect(hasButton(inspector.element, 'Name')).toBe(false);
    click(button(inspector.element, 'Unlock'));
    click(button(inspector.element, 'Delete'));
    expect(fake.mocks.selection.delete).toHaveBeenCalledOnce();
    expect(inspector.element.textContent).toContain('Nothing is selected');
  });

  it('turns every Delete off while draw is read-only', () => {
    const other = makeFeature({ ...park, id: 'd', properties: {} });
    const selections = [
      { type: 'feature', ids: ['a'] },
      { type: 'feature', ids: ['a', 'd'] },
      { type: 'layer', ids: ['l1'] },
      { type: 'layer', ids: ['l1', 'l2'] },
      { type: 'group', ids: ['g1'] },
      { type: 'group', ids: ['g1', 'g2'] },
    ] as const;
    const fake = fakeDocument({
      features: [park, other],
      layers: [
        { id: 'l1', name: 'Layer 1' },
        { id: 'l2', name: 'Layer 2' },
      ],
      groups: [
        { id: 'g1', layerId: 'l1', name: 'Block', featureIds: ['a'], visible: true, locked: false },
        {
          id: 'g2',
          layerId: 'l1',
          name: 'Street',
          featureIds: ['d'],
          visible: true,
          locked: false,
        },
      ],
      readOnly: true,
    });
    const inspector = mountAlone(fake);
    for (const { type, ids } of selections) {
      fake.selectItems(type, [...ids]);
      flushSync();
      const remove = [...inspector.element.querySelectorAll('button')].filter((b) =>
        b.textContent?.trim().startsWith('Delete'),
      );
      expect(remove.length, `${type} ${ids.join(',')}`).toBe(1);
      expect(remove[0].disabled, `${type} ${ids.join(',')}`).toBe(true);
    }
  });

  it('offers the operations that apply to the selection', () => {
    const other = makeFeature({ ...park, id: 'd', properties: {} });
    const fake = fakeDocument({
      features: [park, other],
      selection: { type: 'feature', ids: ['a', 'd'] },
    });
    const inspector = mountAlone(fake);
    for (const name of ['Union', 'Intersection', 'Difference', 'Buffer', 'Group']) {
      expect(hasButton(inspector.element, name)).toBe(true);
    }
    expect(hasButton(inspector.element, 'Split')).toBe(false);
    // Delete is in the lead of the foot, as for one feature, not among the operations
    const foot = inspector.element.querySelector('[data-role="footer"]');
    if (!foot) throw new Error('no foot');
    expect(foot.querySelector('.lead')?.contains(button(inspector.element, 'Delete'))).toBe(true);
    expect(foot.contains(button(inspector.element, 'Union'))).toBe(false);
    click(button(inspector.element, 'Union'));
    expect(fake.mocks.features.union).toHaveBeenCalledWith(['a', 'd']);
    expect(fake.mocks.selection.set).toHaveBeenLastCalledWith('feature', ['union']);
  });

  it('deletes several layers from the lead of the foot', () => {
    const fake = fakeDocument({
      features: [park],
      layers: [
        { id: 'l1', name: 'Layer 1' },
        { id: 'l2', name: 'Layer 2' },
      ],
      selection: { type: 'layer', ids: ['l1', 'l2'] },
    });
    const inspector = mountAlone(fake);
    const foot = inspector.element.querySelector('[data-role="footer"]');
    if (!foot) throw new Error('no foot');
    const remove = button(inspector.element, 'Delete');
    expect(foot.querySelector('.lead')?.contains(remove)).toBe(true);
    click(remove);
    expect(fake.mocks.selection.delete).toHaveBeenCalledOnce();
  });

  it('changes a layer', () => {
    const fake = fakeDocument({
      layers: [
        { id: 'l1', name: 'Roads' },
        { id: 'l2', name: 'Parks' },
      ],
      selection: { type: 'layer', ids: ['l1'] },
    });
    const inspector = mountAlone(fake);
    expect(inspector.element.textContent).toContain('Roads');
    const toggle = inspector.element.querySelector<HTMLElement>('[aria-label="Visible"]');
    if (!toggle) throw new Error('no toggle');
    click(toggle);
    expect(fake.mocks.layers.update).toHaveBeenCalledWith('l1', { visible: false });
    expect(button(inspector.element, 'Delete layer').disabled).toBe(false);
  });

  it('keeps the only layer', () => {
    const fake = fakeDocument({ selection: { type: 'layer', ids: ['l1'] } });
    const inspector = mountAlone(fake);
    expect(button(inspector.element, 'Delete layer').disabled).toBe(true);
  });

  it('ungroups a group', () => {
    const fake = fakeDocument({
      features: [park],
      groups: [
        { id: 'g', layerId: 'l1', name: 'Block', featureIds: ['a'], visible: true, locked: false },
      ],
      selection: { type: 'group', ids: ['g'] },
    });
    const inspector = mountAlone(fake);
    expect(inspector.element.textContent).toContain('Block');
    click(button(inspector.element, 'Ungroup'));
    expect(fake.mocks.selection.ungroup).toHaveBeenCalledOnce();
  });

  it('shows the sections an application adds', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake);
    const seen: unknown[] = [];
    const remove = inspector.sections.add({
      id: 'extra',
      title: 'Extra',
      appliesTo: ({ summary }) => summary.types.every((t) => t.type === 'Polygon'),
      fields: () => [{ key: 'size', kind: 'toggle', label: 'Big', value: false }],
      onchange: (key, value, { ids }) => seen.push(key, value, ids.toArray()),
    });
    flushSync();
    expect(inspector.sections.list().map((s) => s.id)).toEqual(['extra']);
    expect(inspector.element.textContent).toContain('Extra');
    const toggle = inspector.element.querySelector<HTMLElement>('[aria-label="Big"]');
    if (!toggle) throw new Error('no toggle');
    click(toggle);
    expect(seen).toEqual(['size', true, ['a']]);
    expect(() =>
      inspector.sections.add({ id: 'extra', title: 'X', appliesTo: () => true }),
    ).toThrow(/already/);
    remove();
    flushSync();
    expect(inspector.element.textContent).not.toContain('Extra');
  });

  it('gives a section the features selected when its field changes', () => {
    const other = makeFeature({ ...park, id: 'd' });
    const fake = fakeDocument({
      features: [park, other, road],
      groups: [
        { id: 'g', layerId: 'l1', name: 'Block', featureIds: ['a'], visible: true, locked: false },
      ],
      selection: { type: 'feature', ids: ['a'] },
    });
    const inspector = mountAlone(fake);
    const onchange = vi.fn();
    inspector.sections.add({
      id: 'extra',
      title: 'Extra',
      appliesTo: ({ summary }) => summary.types.every((t) => t.type === 'Polygon'),
      fields: () => [{ key: 'size', kind: 'toggle', label: 'Big', value: false }],
      onchange,
    });
    flushSync();
    const press = () => {
      const toggle = inspector.element.querySelector<HTMLElement>('[aria-label="Big"]');
      if (!toggle) throw new Error('no toggle');
      click(toggle);
    };
    // In the middle of an operation the section still shows, and gets what is selected now
    const selectInOperation = (type: 'feature' | 'group', ids: string[]) => {
      fake.selectItems('feature', ['a']);
      flushSync();
      fake.selectItems(type, ids, 1_000_000);
      flushSync();
    };
    selectInOperation('feature', ['d']);
    press();
    expect(onchange).toHaveBeenCalledOnce();
    const [key, value, selection] = onchange.mock.lastCall ?? [];
    expect([key, value, selection.ids.toArray()]).toEqual(['size', true, ['d']]);
    expect(selection.summary.count).toBe(1);
    // Not when it does not apply to them, or they are no features
    selectInOperation('feature', ['b']);
    press();
    selectInOperation('group', ['g']);
    press();
    expect(onchange).toHaveBeenCalledOnce();
  });

  it('shows the Japanese words', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake, { locale: 'ja' });
    expect(inspector.element.textContent).toContain('スタイル');
    expect(hasButton(inspector.element, '塗りの色')).toBe(true);
  });

  it('stops following draw when destroyed', async () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const inspector = mountAlone(fake);
    expect(fake.listenerCount()).toBeGreaterThan(0);
    inspector.destroy();
    inspector.destroy();
    await Promise.resolve();
    expect(fake.listenerCount()).toBe(0);
    handle = undefined;
  });
});

describe('the inspector of createDrawUI', () => {
  // The stand-in of fakeDocument has the members of the inspector only
  const ALONE = { layers: false, legend: false } as const;
  const region = (ui: DrawUI) => ui.element.querySelector('[data-region="right"]');

  it('opens while something is selected and closes when the selection is empty', () => {
    const fake = fakeDocument({ features: [park] });
    const ui = createDrawUI(fake.asDraw, ALONE);
    handle = ui;
    expect(ui.inspector).not.toBeNull();
    expect(region(ui)).toBeNull();
    fake.selectItems('feature', ['a']);
    flushSync();
    expect(region(ui)?.querySelector('[data-role="inspector"]')).not.toBeNull();
    fake.selectItems('feature', []);
    flushSync();
    expect(region(ui)).toBeNull();
  });

  it('clears the selection with its close button', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const ui = createDrawUI(fake.asDraw, ALONE);
    handle = ui;
    flushSync();
    const inspector = ui.inspector?.element;
    if (!inspector) throw new Error('no inspector');
    click(button(inspector, 'Close'));
    expect(fake.mocks.selection.clear).toHaveBeenCalled();
    expect(region(ui)).toBeNull();
  });

  it('has no inspector with inspector: false, and can remove it', () => {
    const fake = fakeDocument({ features: [park], selection: { type: 'feature', ids: ['a'] } });
    const ui = createDrawUI(fake.asDraw, { ...ALONE, inspector: false });
    handle = ui;
    expect(ui.inspector).toBeNull();
    expect(region(ui)).toBeNull();
    ui.destroy();
    const again = createDrawUI(fake.asDraw, ALONE);
    handle = again;
    flushSync();
    expect(region(again)).not.toBeNull();
    again.inspector?.destroy();
    flushSync();
    expect(again.inspector).toBeNull();
    expect(region(again)).toBeNull();
  });

  it('takes the units of the interface', () => {
    const fake = fakeDocument({ features: [road], selection: { type: 'feature', ids: ['b'] } });
    const ui = createDrawUI(fake.asDraw, { ...ALONE, units: 'imperial' });
    handle = ui;
    flushSync();
    expect(ui.inspector?.element.textContent).toMatch(/\d ft/);
  });
});
