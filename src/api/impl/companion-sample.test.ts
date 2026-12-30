// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What `has` of a provider of companions is given, and when it is asked
 *
 * - It is given the type, the style and the attributes read by key, and nothing else of the feature
 *   (no `id`, no `geometry`), wherever it is asked: the search of the document, the changes, the
 *   drawing, the hits
 * - The features that have companions are found without another feature being made, at 1,000 as at
 *   10,000 features, wherever their rows are (a row group, the delta, a hidden row or layer, a row
 *   written in the transaction under way)
 * - A write of an attribute, of the style or of the type asks it again
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import {
  countsOf,
  createCountedInstance,
  createSyntheticInput,
  gridPoints,
  workDuring,
} from '../../test-utils.js';
import { createFeatureCompanionRegistry } from '../../view/feature-companion.js';
import type { FeatureCandidate } from '../extension/feature-type.js';
import { createDocumentAccess } from './document-access.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

const hasLead = (feature: FeatureCandidate): boolean => feature.getProperty('lead') === true;

/** Adds a provider of companions, hit anywhere */
function addProvider(instance: Instance, has: (feature: FeatureCandidate) => boolean) {
  const asked = vi.fn(has);
  instance.draw.extensions.companionProviders.add({
    name: 'lead',
    has: asked,
    draw() {},
    hitTest: (feature) => ({ kind: 'companion', id: 'l', featureId: feature.id, distancePx: 0 }),
  });
  return asked;
}

/** Points of which one in `every` has a companion */
function pointsIn(instance: Instance, size: number, every: number): string[] {
  const inputs = gridPoints(size).map((each, i) => ({
    ...each,
    properties: i % every === 0 ? { lead: true } : {},
  }));
  const made = instance.draw.features.createMany(inputs as never);
  return (made as unknown as Array<{ id: string }>).map((feature) => feature.id);
}

/** The features of the document a provider has companions of, followed as the drawing follows them */
function follow({ engine }: Instance, has: (feature: FeatureCandidate) => boolean) {
  const asked = vi.fn(has);
  const registry = createFeatureCompanionRegistry();
  registry.register({
    id: 'lead',
    has: asked,
    draw() {},
    hitTest: () => null,
    onCompanionClick: () => undefined,
  });
  return { asked, holders: () => [...registry.holdersIn(engine.context.store).keys()] };
}

/** The features that have companions, by reading every feature of the document */
function readHolders({ draw }: Instance): string[] {
  return draw.features
    .list()
    .filter((feature) => feature.properties.lead === true)
    .map((feature) => feature.id)
    .sort();
}

describe('what has is given', () => {
  it('is the type, the layer, the style and the attributes alone, wherever it is asked', () => {
    const instance = instanceOf();
    const { draw } = instance;
    const ids = pointsIn(instance, 20, 4);
    const asked = addProvider(instance, hasLead);
    const givenBy = (ask: () => unknown) => {
      asked.mockClear();
      ask();
      expect(asked).toHaveBeenCalled();
      for (const [given] of asked.mock.calls) {
        expect(Object.keys(given).sort()).toEqual(['getProperty', 'layerId', 'style', 'type']);
        expect(given.type).toBe('Point');
        expect(given.style).toBeTypeOf('object');
      }
    };
    givenBy(() => settle(instance));
    givenBy(() => draw.features.update(ids[1], { properties: { lead: true } }));
    givenBy(() => instance.map.render());
    draw.setMode('select');
    givenBy(() => createSyntheticInput(instance.engine).click([5, 5]));
  });
});

describe('the features that have companions', () => {
  it('are the only ones made to find them, at 1,000 as at 10,000 features', () => {
    for (const size of [1_000, 10_000]) {
      const instance = instanceOf();
      const ids = pointsIn(instance, size, size / 10);
      settle(instance);
      const { asked, holders } = follow(instance, hasLead);
      let found: string[] = [];
      const work = workDuring(countsOf(instance.draw.getStore()), () => {
        found = holders();
      });
      expect(found).toEqual(ids.filter((_, i) => i % (size / 10) === 0));
      // The objects of the ten features made, whatever the number of the others
      expect(work.objectsCreated).toBeLessThan(10 * 20);
      expect(asked).toHaveBeenCalledTimes(size);
    }
  });

  it('are found in a row group, in the delta, hidden, in a hidden layer and in a transaction', () => {
    const instance = instanceOf();
    const { draw } = instance;
    const ids = pointsIn(instance, 200, 50);
    settle(instance);
    const at = { type: 'Point' as const, coordinates: [0, 0] };
    const lead = { type: 'Point' as const, geometry: at, properties: { lead: true } };
    // Few enough to be read from the delta
    draw.features.create(lead);
    draw.features.update(ids[50], { visible: false });
    const hidden = draw.layers.create({ name: 'hidden', visible: false });
    draw.features.create({ ...lead, layerId: hidden?.id });
    const expected = readHolders(instance);
    expect(expected).toHaveLength(6);
    expect(follow(instance, hasLead).holders().sort()).toEqual(expected);

    // Asked for the first time in a transaction, of the rows it has written so far
    const other = instanceOf();
    const otherIds = pointsIn(other, 10, 5);
    const { holders } = follow(other, hasLead);
    other.draw.transact(() => {
      other.draw.features.update(otherIds[1], { properties: { lead: true } });
      other.draw.features.create(lead);
      expect(holders().sort()).toEqual(readHolders(other));
    });
    expect(holders().sort()).toEqual(readHolders(other));
    expect(readHolders(other)).toHaveLength(4);
  });

  it('are asked of again after a write of an attribute, of the style or of the type', () => {
    const instance = instanceOf();
    const { draw } = instance;
    const [first, second, third] = pointsIn(instance, 3, 100);
    const followed = follow(
      instance,
      (feature) =>
        hasLead(feature) || feature.style.pointColor === '#ff0000' || feature.type === 'LineString',
    );
    const holders = () => followed.holders().sort();
    expect(holders()).toEqual([first]);
    draw.features.update(second, { style: { pointColor: '#ff0000' } });
    expect(holders()).toEqual([first, second].sort());
    draw.features.update(first, { properties: { lead: false } });
    expect(holders()).toEqual([second]);
    // Below the public API, which keeps the type of a feature
    const { store } = instance.engine.context;
    const line = {
      type: 'LineString' as const,
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    };
    store.updateFeature(third, { type: 'LineString', geometry: line });
    expect(holders()).toEqual([second, third].sort());
    const point = { type: 'Point' as const, coordinates: [0, 0] };
    store.updateFeature(third, { type: 'Point', geometry: point });
    expect(holders()).toEqual([second]);
  });

  it('are found of a Store whose rows are not read by their columns', () => {
    const instance = instanceOf();
    const ids = pointsIn(instance, 3, 100);
    const rows = instance.store;
    const hide = <T extends object>(of: T, over: Partial<T> = {}): T =>
      new Proxy({} as T, {
        get(_, key) {
          if (typeof key === 'symbol' && key.description === 'drawn rows') return undefined;
          if (key in over) return over[key as keyof T];
          const value = Reflect.get(of, key, of);
          return typeof value === 'function' ? value.bind(of) : value;
        },
      });
    const hidden = createDocumentAccess(hide(rows, { tables: hide(rows.tables) }));
    expect(drawnRowsOf(rows.tables)).toBeDefined();
    const given: unknown[] = [];
    const found = hidden.featuresMatchingSample((sample) => {
      given.push(sample.getProperty('lead'));
      return hasLead(sample);
    });
    expect([...found].map(({ id }) => id)).toEqual([ids[0]]);
    expect(given).toHaveLength(3);
  });

  it('are the same found in the document as asked of a feature changed, for any key', () => {
    const instance = instanceOf();
    const { draw } = instance;
    const [first] = pointsIn(instance, 3, 100);
    for (const key of ['constructor', 'toString', 'lead']) {
      const { holders } = follow(instance, (feature) => feature.getProperty(key) !== undefined);
      const found = holders();
      expect(found).toEqual(key === 'lead' ? [first] : []);
      draw.features.update(first, { properties: { name: `after ${key}` } });
      expect(holders()).toEqual(found);
    }
  });
});
