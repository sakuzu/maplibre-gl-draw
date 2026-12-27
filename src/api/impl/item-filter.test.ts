// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The reads of the items of a layer and of the features of a group as a viewer sees them
 * (`ItemFilter`), and where an item is (`features.getPosition`, `groups.getPosition`)
 *
 * - The position of an item is its index in `layers.listItemIds` or `groups.listFeatureIds`: at
 *   the back, at the front and in the middle, after a write, and null for an ID of another kind,
 *   an ID that is not there and a group with no feature
 * - With `{ visible: true }`, a hidden feature and a hidden group are left out, with the features
 *   of a hidden group; a group whose features are all hidden stays an item, with no feature; the
 *   positions are counted among what is kept, and an item left out has no position. The reads
 *   follow hiding and showing again
 * - The same holds over writes drawn at random (hiding, showing, moving, grouping, deleting), in
 *   a layer of 1,000 groups, in a group that spans many sections of the order, and with deleted
 *   rows, for the built-in Store and for a Store that reads the whole order instead
 * - A filter of another shape is refused
 * - A position, and a range read deep in a layer, read as many rows at 10,000 features as at
 *   1,000; the time to read every ID of a layer of 100,000 features is written to the output
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import { tableReadsOf } from '../../store/built-in/feature-tables.js';
import type { Store as RowStore } from '../../store/built-in/types.js';
import { runClock } from '../../test-support/clock.js';
import {
  createCountedInstance,
  createCountingGL,
  createDrawingMapStub,
  expectNotProportional,
  gridPoints,
  testTimeout,
  workDuring,
} from '../../test-utils.js';
import type { Draw } from '../draw.js';
import { DrawError } from '../errors.js';
import type { ContainerPosition, Feature, ItemFilter } from '../model.js';
import { createDrawOnEngine } from './create-draw.js';
import { createEngine, type Engine } from './engine.js';
import { checkDrawOptions, toEngineOptions } from './options.js';

// It takes the time of the machine
runClock();

const VISIBLE: ItemFilter = { visible: true };

const draws: Draw[] = [];

afterEach(() => {
  for (const draw of draws.splice(0)) draw.destroy();
});

/**
 * A built-in Store whose tables do not give their reads of many rows at once, so that the layer
 * over it reads the order a viewer sees from the whole order, as it does for a Store of another
 * kind; every other field is the Store's own
 */
function withoutTableReads(store: RowStore): RowStore {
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
      if (prop === 'getTables') return () => tables;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** An instance over a built-in Store, with its reads of the order a viewer sees or without them */
function instanceOf(withReads: boolean): { draw: Draw; engine: Engine } {
  const gl = createCountingGL();
  const map = createDrawingMapStub(gl.gl);
  const own = createStore();
  const store = withReads ? own : withoutTableReads(own);
  expect(tableReadsOf(store.tables) !== undefined).toBe(withReads);
  const options = { store };
  checkDrawOptions(options);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(options, () => false),
    {
      deferDefaultMode: true,
    },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  draws.push(draw);
  return { draw, engine };
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof DrawError) return error.code;
    throw error;
  }
  return undefined;
}

/** Creates points in a layer, `prefix-0` to `prefix-(count - 1)` from the back */
function points(draw: Draw, layerId: string, prefix: string, count: number): string[] {
  const inputs = gridPoints(count).map((input, i) => ({ ...input, id: `${prefix}-${i}`, layerId }));
  return (draw.features.createMany(inputs) as Feature[]).map((feature) => feature.id);
}

/** Every item of a layer, read a range at a time */
function allItems(draw: Draw, layerId: string, filter?: ItemFilter): string[] {
  const count = draw.layers.countItems(layerId, filter);
  const out: string[] = [];
  for (let start = 0; start < count; start += 10_000) {
    out.push(...draw.layers.listItemIds(layerId, { start, end: start + 10_000 }, filter));
  }
  return out;
}

/** Every feature of a group, read a range at a time */
function allMembers(draw: Draw, groupId: string, filter?: ItemFilter): string[] {
  const count = draw.groups.countFeatures(groupId, filter);
  const out: string[] = [];
  for (let start = 0; start < count; start += 10_000) {
    out.push(...draw.groups.listFeatureIds(groupId, { start, end: start + 10_000 }, filter));
  }
  return out;
}

/** Whether a feature is visible itself */
const featureVisible = (draw: Draw, id: string): boolean => draw.features.get(id)?.visible === true;

/**
 * Checks every read of the layers given against the whole order read without a filter: the items
 * and the features of each group, with the filter and without it, and where each of them is
 */
function checkLayers(draw: Draw, layerIds: readonly string[]): void {
  for (const layerId of layerIds) {
    const items = allItems(draw, layerId);
    const kept = items.filter((id) =>
      draw.groups.has(id) ? draw.groups.get(id)?.visible === true : featureVisible(draw, id),
    );
    expect(draw.layers.countItems(layerId, VISIBLE)).toBe(kept.length);
    expect(allItems(draw, layerId, VISIBLE)).toEqual(kept);
    const keptAt = new Map(kept.map((id, index) => [id, index]));
    items.forEach((id, index) => {
      const isGroup = draw.groups.has(id);
      const positionOf = (filter?: ItemFilter): ContainerPosition | null =>
        isGroup ? draw.groups.getPosition(id, filter) : draw.features.getPosition(id, filter);
      expect(positionOf()).toEqual({ containerId: layerId, index });
      const at = keptAt.get(id);
      expect(positionOf(VISIBLE)).toEqual(
        at === undefined ? null : { containerId: layerId, index: at },
      );
      if (!isGroup) return;
      const group = draw.groups.get(id);
      const members = allMembers(draw, id);
      const keptMembers = group?.visible ? members.filter((m) => featureVisible(draw, m)) : [];
      expect(draw.groups.countFeatures(id, VISIBLE)).toBe(keptMembers.length);
      expect(allMembers(draw, id, VISIBLE)).toEqual(keptMembers);
      const memberAt = new Map(keptMembers.map((m, index) => [m, index]));
      members.forEach((member, index) => {
        expect(draw.features.getPosition(member)).toEqual({ containerId: id, index });
        const kept = memberAt.get(member);
        expect(draw.features.getPosition(member, VISIBLE)).toEqual(
          kept === undefined ? null : { containerId: id, index: kept },
        );
      });
    });
  }
}

describe('where an item is', () => {
  it('is its position among the items of its container, at the back, the front and between', () => {
    const { draw } = instanceOf(true);
    draw.layers.create({ id: 'l', name: 'l' });
    const ids = points(draw, 'l', 'f', 9);
    draw.groups.create({ id: 'g', name: 'g', featureIds: ids.slice(3, 6) });
    // The items: f-0, f-1, f-2, g (f-3, f-4, f-5), f-6, f-7, f-8
    expect(draw.features.getPosition('f-0')).toEqual({ containerId: 'l', index: 0 });
    expect(draw.features.getPosition('f-8')).toEqual({ containerId: 'l', index: 6 });
    expect(draw.groups.getPosition('g')).toEqual({ containerId: 'l', index: 3 });
    expect(draw.features.getPosition('f-3')).toEqual({ containerId: 'g', index: 0 });
    expect(draw.features.getPosition('f-4')).toEqual({ containerId: 'g', index: 1 });
    expect(draw.features.getPosition('f-5')).toEqual({ containerId: 'g', index: 2 });
    expect(Object.isFrozen(draw.features.getPosition('f-0'))).toBe(true);
    checkLayers(draw, ['l']);
  });

  it('is null for an ID of the other kind, an ID not there and a group with no feature', () => {
    const { draw, engine } = instanceOf(true);
    draw.layers.create({ id: 'l', name: 'l' });
    const ids = points(draw, 'l', 'f', 4);
    draw.groups.create({ id: 'g', name: 'g', featureIds: ids.slice(0, 2) });
    expect(draw.features.getPosition('g')).toBeNull();
    expect(draw.groups.getPosition('f-0')).toBeNull();
    expect(draw.features.getPosition('nothing')).toBeNull();
    expect(draw.groups.getPosition('nothing')).toBeNull();
    expect(draw.features.getPosition('l')).toBeNull();
    // A group written with no feature (as a change of the document may bring one) is no item of
    // its layer
    engine.context.store.createGroup({
      id: 'empty',
      layerId: 'l',
      name: 'empty',
      visible: true,
      locked: false,
    });
    expect(draw.groups.has('empty')).toBe(true);
    expect(draw.groups.getPosition('empty')).toBeNull();
    expect(draw.groups.getPosition('empty', VISIBLE)).toBeNull();
    expect(draw.groups.countFeatures('empty', VISIBLE)).toBe(0);
    checkLayers(draw, ['l']);
  });

  it('follows a write: a move, a creation and a deletion', async () => {
    const { draw } = instanceOf(true);
    draw.layers.create({ id: 'l', name: 'l' });
    draw.layers.create({ id: 'm', name: 'm' });
    const ids = points(draw, 'l', 'f', 6);
    draw.features.move('f-5', { layerId: 'l', index: 0 });
    expect(draw.features.getPosition('f-5')).toEqual({ containerId: 'l', index: 0 });
    expect(draw.features.getPosition('f-0')).toEqual({ containerId: 'l', index: 1 });
    draw.features.move('f-0', { layerId: 'm' });
    expect(draw.features.getPosition('f-0')).toEqual({ containerId: 'm', index: 0 });
    draw.features.create({
      id: 'new',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [0, 0] },
      layerId: 'l',
    });
    expect(draw.features.getPosition('new')).toEqual({ containerId: 'l', index: 5 });
    await draw.features.deleteMany([ids[1]]);
    expect(draw.features.getPosition(ids[1])).toBeNull();
    expect(draw.features.getPosition('new')).toEqual({ containerId: 'l', index: 4 });
    checkLayers(draw, ['l', 'm']);
  });
});

describe('the reads as a viewer sees them', () => {
  for (const withReads of [true, false]) {
    const store = withReads ? 'the built-in Store' : 'a Store that reads the whole order';
    it(`leave out what is hidden, and follow hiding and showing again (${store})`, () => {
      const { draw } = instanceOf(withReads);
      draw.layers.create({ id: 'l', name: 'l' });
      const ids = points(draw, 'l', 'f', 12);
      draw.groups.create({ id: 'g', name: 'g', featureIds: ids.slice(3, 6) });
      draw.groups.create({ id: 'h', name: 'h', featureIds: ids.slice(6, 9) });
      // Items: f-0, f-1, f-2, g, h, f-9, f-10, f-11
      draw.features.update('f-1', { visible: false });
      draw.features.update('f-4', { visible: false });
      draw.groups.update('h', { visible: false });
      expect(allItems(draw, 'l', VISIBLE)).toEqual(['f-0', 'f-2', 'g', 'f-9', 'f-10', 'f-11']);
      expect(draw.features.getPosition('f-9', VISIBLE)).toEqual({ containerId: 'l', index: 3 });
      expect(draw.features.getPosition('f-1', VISIBLE)).toBeNull();
      expect(draw.groups.getPosition('h', VISIBLE)).toBeNull();
      expect(draw.groups.getPosition('h')).toEqual({ containerId: 'l', index: 4 });
      expect(allMembers(draw, 'g', VISIBLE)).toEqual(['f-3', 'f-5']);
      expect(draw.features.getPosition('f-5', VISIBLE)).toEqual({ containerId: 'g', index: 1 });
      // A feature of a hidden group is left out, though it is visible itself
      expect(draw.features.get('f-7')?.visible).toBe(true);
      expect(draw.features.getPosition('f-7', VISIBLE)).toBeNull();
      expect(draw.groups.countFeatures('h', VISIBLE)).toBe(0);
      expect(allMembers(draw, 'h', VISIBLE)).toEqual([]);
      checkLayers(draw, ['l']);

      // A group whose features are all hidden stays an item, with no feature
      draw.features.updateMany(ids.slice(3, 6).map((id) => ({ id, patch: { visible: false } })));
      expect(allItems(draw, 'l', VISIBLE)).toEqual(['f-0', 'f-2', 'g', 'f-9', 'f-10', 'f-11']);
      expect(draw.groups.getPosition('g', VISIBLE)).toEqual({ containerId: 'l', index: 2 });
      expect(draw.groups.countFeatures('g', VISIBLE)).toBe(0);
      expect(allMembers(draw, 'g', VISIBLE)).toEqual([]);
      checkLayers(draw, ['l']);

      // Shown again
      draw.groups.update('h', { visible: true });
      draw.features.update('f-1', { visible: true });
      draw.features.update('f-4', { visible: true });
      expect(allItems(draw, 'l', VISIBLE)).toEqual([
        'f-0',
        'f-1',
        'f-2',
        'g',
        'h',
        'f-9',
        'f-10',
        'f-11',
      ]);
      expect(allMembers(draw, 'h', VISIBLE)).toEqual(['f-6', 'f-7', 'f-8']);
      expect(allMembers(draw, 'g', VISIBLE)).toEqual(['f-4']);
      checkLayers(draw, ['l']);
    });

    it(`hold over writes drawn at random (${store})`, {
      timeout: testTimeout(60_000),
    }, async () => {
      const { draw } = instanceOf(withReads);
      const layers = ['l1', 'l2'];
      for (const id of layers) draw.layers.create({ id, name: id });
      const ids = [...points(draw, 'l1', 'a', 120), ...points(draw, 'l2', 'b', 80)];
      let next = 0;
      let random = 7;
      const pick = (n: number): number => {
        random = (random * 1_103_515_245 + 12_345) % 2_147_483_648;
        return random % n;
      };
      const living = (): string[] => ids.filter((id) => draw.features.has(id));
      for (let step = 0; step < 60; step++) {
        const alive = living();
        const id = alive[pick(alive.length)];
        const groups = draw.groups.list();
        switch (pick(7)) {
          case 0:
          case 1:
            draw.features.update(id, { visible: !draw.features.get(id)?.visible });
            break;
          case 2:
            if (groups.length > 0) {
              const group = groups[pick(groups.length)];
              draw.groups.update(group.id, { visible: !group.visible });
            }
            break;
          case 3: {
            const layerId = draw.features.get(id)?.layerId as string;
            const same = alive.filter((other) => draw.features.get(other)?.layerId === layerId);
            const start = pick(Math.max(1, same.length - 6));
            draw.groups.create({
              id: `g${next++}`,
              name: 'g',
              featureIds: same.slice(start, start + 2 + pick(5)),
            });
            break;
          }
          case 4:
            draw.features.move(id, { layerId: layers[pick(2)], index: pick(20) });
            break;
          case 5:
            if (groups.length > 0)
              draw.features.move(id, { groupId: groups[pick(groups.length)].id });
            break;
          default:
            await draw.features.deleteMany([id]);
        }
        if (step % 6 === 5) checkLayers(draw, layers);
      }
      checkLayers(draw, layers);
    });
  }

  it('are the same for the built-in Store and for a Store that reads the whole order', {
    timeout: testTimeout(60_000),
  }, async () => {
    const reads = [];
    for (const withReads of [true, false]) {
      const { draw } = instanceOf(withReads);
      draw.layers.create({ id: 'l', name: 'l' });
      const ids = points(draw, 'l', 'f', 300);
      for (let i = 0; i < 20; i++) {
        draw.groups.create({ id: `g${i}`, name: 'g', featureIds: ids.slice(i * 10, i * 10 + 6) });
      }
      draw.features.updateMany(
        ids.filter((_, i) => i % 7 === 0).map((id) => ({ id, patch: { visible: false } })),
      );
      draw.groups.updateMany(['g3', 'g11'].map((id) => ({ id, patch: { visible: false } })));
      await draw.features.deleteMany(ids.filter((_, i) => i % 11 === 0));
      reads.push({
        items: allItems(draw, 'l', VISIBLE),
        members: draw.groups.list().map((group) => allMembers(draw, group.id, VISIBLE)),
        places: ids.map((id) => draw.features.getPosition(id, VISIBLE)),
      });
    }
    expect(reads[0].items.length).toBeGreaterThan(100);
    expect(reads[0]).toEqual(reads[1]);
  });

  it('read a layer of 1,000 groups', { timeout: testTimeout(60_000) }, () => {
    const { draw } = instanceOf(true);
    draw.layers.create({ id: 'l', name: 'l' });
    const ids = points(draw, 'l', 'f', 3_000);
    draw.groups.createMany(
      Array.from({ length: 1_000 }, (_, i) => ({
        id: `g${i}`,
        name: 'g',
        featureIds: ids.slice(i * 3, i * 3 + 3),
      })),
    );
    // Every third group hidden from g0, and all the features of every fifth group from g1
    draw.groups.updateMany(
      Array.from({ length: 334 }, (_, i) => ({ id: `g${i * 3}`, patch: { visible: false } })),
    );
    draw.features.updateMany(
      ids
        .filter((_, i) => Math.floor(i / 3) % 5 === 1)
        .map((id) => ({ id, patch: { visible: false } })),
    );
    expect(draw.layers.countItems('l')).toBe(1_000);
    expect(draw.layers.countItems('l', VISIBLE)).toBe(666);
    // g1 is the first group kept, with no visible feature
    expect(draw.groups.getPosition('g1', VISIBLE)).toEqual({ containerId: 'l', index: 0 });
    expect(draw.groups.countFeatures('g1', VISIBLE)).toBe(0);
    expect(draw.groups.getPosition('g998', VISIBLE)).toEqual({ containerId: 'l', index: 665 });
    expect(draw.layers.listItemIds('l', { start: 600, end: 604 }, VISIBLE)).toEqual([
      'g901',
      'g902',
      'g904',
      'g905',
    ]);
    checkLayers(draw, ['l']);
  });

  it('read deep in a group that spans many sections of the order, with deleted features', {
    timeout: testTimeout(60_000),
  }, async () => {
    const { draw } = instanceOf(true);
    draw.layers.create({ id: 'l', name: 'l' });
    const ids = points(draw, 'l', 'f', 12_000);
    draw.groups.create({ id: 'g', name: 'g', featureIds: ids.slice(1_000, 11_000) });
    draw.features.updateMany(
      ids.filter((_, i) => i % 4 === 1).map((id) => ({ id, patch: { visible: false } })),
    );
    await draw.features.deleteMany(ids.filter((_, i) => i % 10 === 3));
    const members = allMembers(draw, 'g');
    const kept = members.filter((id) => featureVisible(draw, id));
    expect(kept.length).toBeGreaterThan(6_000);
    expect(draw.groups.countFeatures('g', VISIBLE)).toBe(kept.length);
    expect(draw.groups.listFeatureIds('g', { start: 6_000, end: 6_050 }, VISIBLE)).toEqual(
      kept.slice(6_000, 6_050),
    );
    for (const at of [0, 1, 3_001, kept.length - 1]) {
      expect(draw.features.getPosition(kept[at], VISIBLE)).toEqual({ containerId: 'g', index: at });
    }
    const items = allItems(draw, 'l');
    const keptItems = items.filter((id) => id === 'g' || featureVisible(draw, id));
    expect(draw.layers.listItemIds('l', { start: 700, end: 760 }, VISIBLE)).toEqual(
      keptItems.slice(700, 760),
    );
    expect(draw.groups.getPosition('g', VISIBLE)).toEqual({
      containerId: 'l',
      index: keptItems.indexOf('g'),
    });
  });

  it('refuse a filter of another shape', () => {
    const { draw } = instanceOf(true);
    draw.layers.create({ id: 'l', name: 'l' });
    points(draw, 'l', 'f', 3);
    draw.groups.create({ id: 'g', name: 'g', featureIds: ['f-0'] });
    const range = { start: 0, end: 3 };
    for (const filter of [
      { visible: false },
      {},
      { visible: true, locked: true },
      'visible',
      null,
    ]) {
      const given = filter as unknown as ItemFilter;
      expect(codeOf(() => draw.layers.countItems('l', given))).toBe('invalidInput');
      expect(codeOf(() => draw.layers.listItemIds('l', range, given))).toBe('invalidInput');
      expect(codeOf(() => draw.groups.countFeatures('g', given))).toBe('invalidInput');
      expect(codeOf(() => draw.groups.listFeatureIds('g', range, given))).toBe('invalidInput');
      expect(codeOf(() => draw.groups.getPosition('g', given))).toBe('invalidInput');
      expect(codeOf(() => draw.features.getPosition('f-1', given))).toBe('invalidInput');
      // An ID of the other kind, or none, does not let the filter through
      expect(codeOf(() => draw.groups.getPosition('f-1', given))).toBe('invalidInput');
      expect(codeOf(() => draw.features.getPosition('g', given))).toBe('invalidInput');
      expect(codeOf(() => draw.features.getPosition('nothing', given))).toBe('invalidInput');
    }
    expect(codeOf(() => draw.layers.countItems('nothing', VISIBLE))).toBe('notFound');
    expect(codeOf(() => draw.groups.countFeatures('nothing', VISIBLE))).toBe('notFound');
  });
});

describe('the work of the reads', () => {
  /** A layer of `size` points, every third one hidden, and a group of the last half of them */
  function counted(size: number) {
    const instance = createCountedInstance();
    draws.push(instance.draw);
    const { draw } = instance;
    const ids = (draw.features.createMany(gridPoints(size)) as Feature[]).map((f) => f.id);
    const layerId = draw.layers.list()[0].id;
    draw.groups.create({ id: 'g', name: 'g', featureIds: ids.slice(size / 2) });
    draw.features.updateMany(
      ids.filter((_, i) => i % 3 === 0).map((id) => ({ id, patch: { visible: false } })),
    );
    // The orders read once, as a list on the screen reads them before it reads them again
    draw.layers.countItems(layerId, VISIBLE);
    draw.groups.countFeatures('g', VISIBLE);
    return { ...instance, ids, layerId };
  }

  for (const filter of [undefined, VISIBLE]) {
    const which = filter ? 'as a viewer sees them' : 'as they stand';
    it(`read as many rows for a position and a range deep in a layer at any size (${which})`, () => {
      for (const kind of ['rowsTouched', 'objectsCreated'] as const) {
        expectNotProportional((size) => {
          const { draw, counts, ids, layerId } = counted(size);
          return workDuring(counts, () => {
            // A feature in no group, and kept: every third one from the first is hidden
            expect(draw.features.getPosition(ids[size / 2 - 1], filter)).not.toBeNull();
            draw.features.getPosition(ids[size - 2], filter);
            draw.groups.getPosition('g', filter);
            const deep = Math.floor(draw.layers.countItems(layerId, filter) * 0.4);
            draw.layers.listItemIds(layerId, { start: deep, end: deep + 100 }, filter);
            draw.groups.listFeatureIds('g', { start: size / 4, end: size / 4 + 100 }, filter);
          })[kind];
        }, `the ${kind} of the reads ${which}`);
      }
    });
  }

  it('writes the time to read every ID of a layer of 100,000 features to the output', {
    timeout: testTimeout(120_000),
  }, () => {
    const { draw } = instanceOf(true);
    draw.layers.create({ id: 'l', name: 'l' });
    const ids = points(draw, 'l', 'f', 100_000);
    draw.features.updateMany(
      ids.filter((_, i) => i % 10 === 0).map((id) => ({ id, patch: { visible: false } })),
    );
    const time = (fn: () => unknown): number => {
      const start = performance.now();
      fn();
      return performance.now() - start;
    };
    let read: string[] = [];
    let readKept: string[] = [];
    // Each read twice: the first builds the orders after the writes, the second reads them
    const all = [time(() => allItems(draw, 'l')), time(() => (read = allItems(draw, 'l')))];
    const kept = [
      time(() => allItems(draw, 'l', VISIBLE)),
      time(() => (readKept = allItems(draw, 'l', VISIBLE))),
    ];
    const positions = time(() => {
      for (let i = 0; i < 100; i++) draw.features.getPosition(ids[i * 997 + 1], VISIBLE);
    });
    expect(read.length).toBe(100_000);
    expect(readKept.length).toBe(90_000);
    console.log(
      '[item positions] every ID of a layer of 100,000 features, read 10,000 at a time: ' +
        `${all.map((ms) => ms.toFixed(1)).join(' ms, then ')} ms; ` +
        `as a viewer sees them (90,000): ${kept.map((ms) => ms.toFixed(1)).join(' ms, then ')} ms; ` +
        `100 positions as a viewer sees them: ${positions.toFixed(1)} ms`,
    );
  });
});
