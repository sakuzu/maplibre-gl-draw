// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `features.summarize` gives what reading the features one at a time gives
 *
 * Random documents (types, layers with and without a rule, groups, locks, styles) are summarized
 * over every form of target, and each summary is compared with the one made from `features.get`,
 * `features.isEditable` and `features.getAppliedStyle` of each feature, over the built-in Store
 * and over a Store without its reads of many rows at once. The random numbers come from a
 * generator of a fixed seed, so a failure repeats.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import { createDraw, type Draw } from '../draw.js';
import type { FeatureTarget } from '../features.js';
import {
  createIdSet,
  type Feature,
  type FeatureInput,
  type FeatureStyle,
  type FeatureStyleResolved,
  type FeatureSummary,
  type StyleRule,
} from '../model.js';
import { mergeAppliedStyle } from './applied-style.js';
import { toAppliedDefaults } from './options.js';

const draws: Draw[] = [];

afterEach(() => {
  for (const draw of draws.splice(0)) draw.destroy();
  vi.restoreAllMocks();
});

/** The built-in Store, its tables without their reads of many rows at once */
function withoutTableReads(store: Store): Store {
  const tables: Record<PropertyKey, unknown> = {};
  for (const key of Reflect.ownKeys(store.tables)) {
    if (typeof key === 'symbol' && key.description === 'table reads') continue;
    const field = Object.getOwnPropertyDescriptor(store.tables, key) as PropertyDescriptor;
    if (typeof field.value === 'function') field.value = field.value.bind(store.tables);
    Object.defineProperty(tables, key, field);
  }
  return new Proxy(store, {
    get(target, prop) {
      if (prop === 'tables') return tables;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function instance(withReads = true, style?: Parameters<typeof createDraw>[1]): Draw {
  const store = withReads ? createStore() : withoutTableReads(createStore());
  const draw = createDraw(createMapStub().map, { ...style, store });
  draws.push(draw);
  return draw;
}

/** A generator of numbers in [0, 1) from a seed (mulberry32) */
function randomOf(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The keys of the look the library defines */
const STYLE_KEYS: readonly (keyof FeatureStyleResolved)[] = [
  'fillColor',
  'fillOpacity',
  'strokeColor',
  'strokeWidth',
  'strokeOpacity',
  'lineStyle',
  'pointColor',
  'pointRadius',
  'pointShape',
  'pointOpacity',
  'pointStrokeColor',
  'pointStrokeWidth',
  'imageOpacity',
];

const compared = (value: unknown): unknown =>
  typeof value === 'string' ? value.toLowerCase() : value;

/** The summary made from each feature read by its ID */
function oneByOne(draw: Draw, ids: readonly string[]): FeatureSummary {
  const features = [...new Set(ids)].flatMap((id) => draw.features.get(id) ?? []);
  const types = new Map<Feature['type'], number>();
  for (const { type } of features) types.set(type, (types.get(type) ?? 0) + 1);
  const looks = features.map(({ id }) => draw.features.getAppliedStyle(id) as FeatureStyleResolved);
  const shared = STYLE_KEYS.filter(
    (key) => looks.length > 0 && looks.every((l) => compared(l[key]) === compared(looks[0][key])),
  );
  return {
    count: features.length,
    types: [...types].map(([type, count]) => ({ type, count })),
    layerIds: [...new Set(features.map(({ layerId }) => layerId))],
    lockedCount: features.filter(({ id }) => !draw.features.isEditable(id)).length,
    style: Object.fromEntries(shared.map((key) => [key, looks[0][key]])),
    ownStyleKeys: [...new Set(features.flatMap(({ style }) => Object.keys(style ?? {})))].sort(),
  };
}

/** The summary of a target, the keys of the styles in an order of their own */
function summaryOf(draw: Draw, target: FeatureTarget): FeatureSummary {
  const summary = draw.features.summarize(target);
  return { ...summary, ownStyleKeys: [...summary.ownStyleKeys].sort() };
}

const RULES: readonly (StyleRule | undefined)[] = [
  undefined,
  { kind: 'single', color: '#FF0000' },
  { kind: 'categorical', property: 'kind', map: { a: '#ff0000', b: '#FF0000' }, other: 'red' },
  { kind: 'categorical', property: 'kind', map: { a: '#00ff00' }, other: '#ff0000' },
  // A panel may set the rule before its attribute is chosen
  { kind: 'categorical', property: '', map: { a: '#00ff00' }, other: '#ff0000' },
  {
    kind: 'graduated',
    property: 'size',
    breaks: [2],
    colors: ['#ff0000', '#0000ff'],
    other: '#888',
  },
  {
    kind: 'continuous',
    property: 'size',
    min: 5,
    max: 9,
    ramp: ['#ff0000', '#fff'],
    other: '#ff0000',
  },
];

const STYLES: readonly (FeatureStyle | undefined)[] = [
  undefined,
  {},
  { fillColor: '#FF0000', strokeColor: '#FF0000', pointColor: '#FF0000' },
  { fillColor: '#ff0000', strokeColor: '#ff0000', pointColor: '#ff0000' },
  { strokeWidth: 3 },
  { strokeWidth: 3, fillOpacity: 0.5 },
  { fillColor: '#00ff00', glow: 2 } as FeatureStyle,
];

function inputOf(random: () => number, i: number): Pick<FeatureInput, 'type' | 'geometry'> {
  const at: [number, number] = [i * 0.01, 0];
  if (random() < 0.4) return { type: 'Point', geometry: { type: 'Point', coordinates: at } };
  const ring = [at, [at[0] + 0.005, 0], [at[0] + 0.005, 0.005], at];
  if (random() < 0.4) {
    return { type: 'LineString', geometry: { type: 'LineString', coordinates: ring.slice(0, 2) } };
  }
  return { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } };
}

/** A random document; a small choice of each thing, so that the features often agree */
function fill(draw: Draw, random: () => number) {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
  const few = <T>(list: readonly T[]): T[] => [pick(list), pick(list)];
  const alike = random() < 0.5;
  const layerIds = [draw.layers.list()[0].id, 'second', 'third'];
  for (const id of layerIds.slice(1)) draw.layers.create({ id });
  for (const id of layerIds) {
    const styleRule = pick(RULES);
    if (styleRule) draw.layers.update(id, { styleRule });
  }
  const styles = few(STYLES);
  const kinds = few(['a', 'b', 'c', undefined]);
  const sizes = few([1, 3, 5, '7', undefined]);
  const ids: string[] = [];
  for (let i = 0; i < 30; i++) {
    const created = draw.features.create({
      ...inputOf(alike ? () => 0 : random, i),
      id: `f${i}`,
      layerId: pick(layerIds),
      properties: { kind: pick(kinds), size: pick(sizes) },
      style: pick(styles),
      visible: random() < 0.8,
    });
    if (created) ids.push(created.id);
  }
  const groupIds: string[] = [];
  for (const layerId of layerIds) {
    const members = draw.features.list({ layerId }).slice(0, 3);
    if (members.length < 2) continue;
    const group = draw.groups.create({ featureIds: members.map(({ id }) => id) });
    if (!group) continue;
    groupIds.push(group.id);
    if (random() < 0.4) draw.groups.update(group.id, { locked: true });
  }
  for (const id of ids) if (random() < 0.1) draw.features.update(id, { locked: true });
  if (random() < 0.3) draw.layers.update(pick(layerIds), { locked: true });
  return { ids, layerIds, groupIds, pick };
}

describe.each([
  ['the built-in Store', true],
  ['a Store without its reads of many rows', false],
])('features.summarize over %s', (_name, withReads) => {
  it('gives what reading each feature gives, for every form of target', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const random = randomOf(seed);
      const draw = instance(withReads, {
        style: random() < 0.5 ? { polygon: { fillColor: '#F00' }, line: { strokeWidth: 3 } } : {},
      });
      const { ids, layerIds, groupIds, pick } = fill(draw, random);
      const some = Array.from({ length: 8 }, () => pick(ids));
      const check = (target: FeatureTarget, read: readonly string[]): void => {
        expect(summaryOf(draw, target), `seed ${seed}`).toEqual(oneByOne(draw, read));
      };

      check([], []);
      check(ids, ids);
      check([...some, 'nothing', some[0]], some);
      check(createIdSet([...some, 'nothing']), some);
      const inLayers = (chosen: readonly string[]): string[] =>
        chosen.flatMap((layerId) => draw.features.list({ layerId }).map(({ id }) => id));
      check({ layerIds }, inLayers(layerIds));
      check({ layerIds: ['third', 'nothing'] }, inLayers(['third']));
      check({ selection: true }, []);
      draw.selection.set('feature', some);
      const selected = draw.selection.get().ids;
      check({ selection: true }, [...selected.iterate()]);
      check(selected, [...selected.iterate()]);
      draw.selection.set('layer', ['second']);
      check({ selection: true }, inLayers(['second']));
      if (groupIds.length > 0) {
        draw.selection.set('group', groupIds);
        const chosen = [...draw.selection.get().ids.iterate()];
        check(
          { selection: true },
          chosen.flatMap((groupId) => draw.features.list({ groupId }).map(({ id }) => id)),
        );
      }
    }
  });

  it('reads the writes of the transaction it is called in', () => {
    for (let seed = 100; seed < 130; seed++) {
      const random = randomOf(seed);
      const draw = instance(withReads);
      const { ids, layerIds, pick } = fill(draw, random);
      draw.selection.set('feature', ids);
      draw.transact(
        () => {
          const check = (): void => {
            const there = ids.filter((id) => draw.features.has(id));
            expect(summaryOf(draw, ids), `seed ${seed}`).toEqual(oneByOne(draw, there));
            const selected = [...draw.selection.get().ids.iterate()];
            expect(summaryOf(draw, { selection: true })).toEqual(oneByOne(draw, selected));
          };
          draw.features.moveMany([pick(ids), pick(ids)], { layerId: pick(layerIds) });
          check();
          draw.features.update(pick(ids), { style: { strokeWidth: 9 } });
          check();
          draw.features.delete(pick(ids));
          check();
        },
        { ignoreLocks: true },
      );
    }
  });
});

describe('mergeAppliedStyle', () => {
  it('takes the default for a key whose value is undefined, and leaves out one that has none', () => {
    const defaults = toAppliedDefaults({}, 'Point');
    const own = {
      pointRadius: undefined,
      pointOpacity: 0.5,
      glow: undefined,
      halo: 1,
    } as FeatureStyle;
    expect(mergeAppliedStyle(defaults, own)).toStrictEqual({
      ...defaults,
      pointOpacity: 0.5,
      halo: 1,
    });
    expect(mergeAppliedStyle(defaults, undefined)).toStrictEqual(defaults);
  });
});

describe('features.summarize', () => {
  const point = (id: string, more: Partial<FeatureInput> = {}): FeatureInput =>
    ({
      id,
      type: 'Point',
      geometry: { type: 'Point', coordinates: [0, 0] },
      ...more,
    }) as FeatureInput;

  it('keeps the color of the first feature as it is written, whether the rule gives it or not', () => {
    const draw = instance();
    draw.layers.update(draw.layers.list()[0].id, {
      styleRule: { kind: 'categorical', property: 'kind', map: { a: '#FF0000' }, other: '#000' },
    });
    draw.features.createMany([
      point('ruled', { properties: { kind: 'a' } }),
      point('own', { style: { pointColor: '#Ff0000' } }),
    ]);
    const colorOf = (ids: string[]) => draw.features.summarize(ids).style.pointColor;
    expect(colorOf(['ruled', 'own'])).toBe('#ff0000');
    expect(colorOf(['own', 'ruled'])).toBe('#Ff0000');
  });

  it('reads the rows of several layers once per layer over a Store that reads one layer at a time', () => {
    const store = withoutTableReads(createStore());
    const draw = createDraw(createMapStub().map, { store });
    draws.push(draw);
    const layerIds = [draw.layers.list()[0].id, draw.layers.create({})?.id as string];
    draw.features.createMany(
      Array.from({ length: 200 }, (_, i) => point(`p${i}`, { layerId: layerIds[i % 2] })),
    );
    const readValues = vi.spyOn(store.tables, 'readValues');
    expect(draw.features.summarize({ layerIds })).toEqual(
      expect.objectContaining({ count: 200, layerIds }),
    );
    expect(readValues.mock.calls.length).toBeLessThan(10);
  });

  it('counts a type an extension adds by its name', () => {
    const draw = instance();
    draw.extensions.featureTypes.add({
      type: 'pin',
      geometry: 'Point',
      renderer: { onAdd: () => {}, onRemove: () => {}, draw: () => {} },
      getBounds: () => ({ min: [0, 0], max: [1, 1] }),
    });
    draw.features.create(point('a'));
    draw.features.create(point('b', { type: 'pin' as Feature['type'] }));
    expect(summaryOf(draw, ['b', 'a'])).toEqual(oneByOne(draw, ['b', 'a']));
    expect(draw.features.summarize(['b', 'a']).types).toEqual([
      { type: 'pin', count: 1 },
      { type: 'Point', count: 1 },
    ]);
  });

  it('gives a summary that a later write does not change', () => {
    const draw = instance();
    draw.features.createMany([point('a'), point('b')]);
    const summary = draw.features.summarize(['a', 'b']);
    const before = structuredClone(summary);
    draw.features.update('a', { style: { pointRadius: 20 }, locked: true });
    draw.features.delete('b');
    expect(summary).toEqual(before);
  });

  it('counts the features of a layer being deleted as locked', async () => {
    const draw = instance();
    draw.layers.create({ id: 'going' });
    const ids = Array.from({ length: 3_000 }, (_, i) => `f${i}`);
    draw.features.createMany(ids.map((id) => point(id, { layerId: 'going' })));
    let seen = 0;
    draw.document.subscribe((change) => {
      if (!change.hasMoreParts) return;
      const { count, lockedCount } = draw.features.summarize({ layerIds: ['going'] });
      expect(count).toBeGreaterThan(0);
      expect(lockedCount).toBe(count);
      seen += 1;
    });
    await draw.layers.delete('going');
    expect(seen).toBeGreaterThan(0);
  });

  it('does not count the features as locked for a read-only instance', () => {
    const draw = instance();
    draw.features.create(point('a'));
    draw.setReadOnly(true);
    expect(draw.features.summarize(['a']).lockedCount).toBe(0);
  });

  it('refuses a target of the wrong shape', () => {
    const draw = instance();
    for (const target of [undefined, 'a', [1], {}, { selection: false }, { layerIds: 'a' }]) {
      expect(() => draw.features.summarize(target as unknown as FeatureTarget)).toThrow(
        expect.objectContaining({ code: 'invalidInput' }),
      );
    }
  });
});
