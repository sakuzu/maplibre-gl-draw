// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the instances of one Store are told: each feature from the value they were told last, each
 * once, and each operation as a change of its own that ends, whichever instance wrote it and
 * whatever the listeners write as they are told
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { DocumentChange } from '../events.js';
import type { Feature, FeatureValues } from '../model.js';
import { createDraw } from './create-draw.js';

let store: Store;
/** The instance made first, whose listeners are called first */
let first: Draw;
let second: Draw;
let front: string;
let reported: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  reported = vi.spyOn(console, 'error').mockImplementation(() => {});
  store = createStore();
  first = createDraw(createMapStub().map, { store });
  front = first.layers.getOrder()[0];
  first.layers.create({ id: 'other', name: 'other' });
  second = createDraw(createMapStub().map, { store });
});

afterEach(() => {
  first.destroy();
  second.destroy();
  // No listener of the library threw
  expect(reported).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const point = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  type: 'Point' as const,
  geometry: { type: 'Point' as const, coordinates: [1, 1] },
  properties: { n: 0 },
  ...more,
});

/** What the tests compare of a feature */
const shown = ({ id, layerId, groupId, properties, geometry }: Feature) => ({
  id,
  layerId,
  groupId,
  properties,
  geometry,
});

/**
 * Keeps the features as the events of an instance tell them, checking that each one starts from
 * the value told last; `check` expects them to be those of the document
 */
function follow(draw: Draw) {
  const known = new Map(draw.features.list().map((feature) => [feature.id, shown(feature)]));
  draw.on('feature.created', ({ feature }) => {
    expect(known.has(feature.id)).toBe(false);
    known.set(feature.id, shown(feature));
  });
  draw.on('feature.updated', ({ feature, previous }) => {
    expect(shown(previous)).toEqual(known.get(feature.id));
    known.set(feature.id, shown(feature));
  });
  draw.on('feature.deleted', ({ feature }) => {
    expect(shown(feature)).toEqual(known.get(feature.id));
    known.delete(feature.id);
  });
  return {
    check: () =>
      expect([...known.values()].sort((a, b) => a.id.localeCompare(b.id))).toEqual(
        draw.features
          .list()
          .map(shown)
          .sort((a, b) => a.id.localeCompare(b.id)),
      ),
  };
}

/** The changes an instance is told from now on */
function changesOf(draw: Draw): DocumentChange[] {
  const changes: DocumentChange[] = [];
  draw.on('document.changed', (change) => changes.push(change));
  return changes;
}

/** The values before of the changes an instance writes from now on */
function valuesOf(draw: Draw): FeatureValues[] {
  const values: FeatureValues[] = [];
  draw.document.subscribe(
    ({ previousValues }) => {
      if (previousValues) values.push(previousValues);
    },
    { previousValues: ['local'] },
  );
  return values;
}

describe('a write a listener of one instance makes when it is told a write of another', () => {
  it('is a change of its own for the instance that wrote first', () => {
    first.features.createMany([point('a'), point('b')]);
    const mirror = follow(second);
    const told = changesOf(second);
    const stop = first.on('document.changed', () => {
      stop();
      first.features.update('b', { properties: { n: 2 } });
    });
    second.features.update('a', { properties: { n: 1 } });
    expect(told.map(({ features }) => features.updated.toArray())).toEqual([['a'], ['b']]);
    expect(told[0].operationId).not.toBe(told[1].operationId);
    mirror.check();
  });

  it('leaves the source of each change', () => {
    first.features.createMany([point('a'), point('b')]);
    const told = changesOf(second);
    const stop = first.on('document.changed', () => {
      stop();
      first.transact(() => first.features.update('b', { properties: { n: 2 } }), {
        source: 'reply',
      });
    });
    second.transact(() => second.features.update('a', { properties: { n: 1 } }), {
      source: 'mine',
    });
    expect(told.map(({ source }) => source)).toEqual(['mine', 'reply']);
  });

  it('ends an edit of the first instance that it stops', async () => {
    const ids = Array.from({ length: 4 }, (_, i) => `p${i}`);
    first.features.createMany(ids.map((id) => point(id)));
    const told = changesOf(second);
    let edit: Promise<unknown> = Promise.resolve();
    first.transact(() => {
      first.features.update('p0', { properties: { n: 1 } });
      edit = first.features.updateAll(ids, { properties: { n: 2 } });
    });
    const stop = first.on('document.changed', () => {
      stop();
      first.setReadOnly(true);
    });
    second.features.update('p3', { properties: { n: 3 } });
    await edit;
    const [opened, written, ended] = told;
    expect(told).toHaveLength(3);
    expect([opened.hasMoreParts, opened.stopped]).toEqual([true, false]);
    expect(written.features.updated.toArray()).toEqual(['p3']);
    expect(written.operationId).not.toBe(opened.operationId);
    expect([ended.operationId, ended.hasMoreParts, ended.stopped]).toEqual([
      opened.operationId,
      false,
      true,
    ]);
  });

  it('is told after a part of a restore, which wrote its rows as columns', async () => {
    first.features.createMany([point('a'), point('b')]);
    const values = valuesOf(second);
    second.features.update('a', { properties: { n: 1 } });
    const told = changesOf(second);
    const stop = first.on('document.changed', () => {
      stop();
      first.features.update('b', { properties: { n: 2 } });
    });
    await second.features.restore(values.slice());
    expect(told.map(({ features }) => features.updated.toArray())).toEqual([['a'], ['b']]);
    expect(told[0].operationId).not.toBe(told[1].operationId);
  });

  it('keeps the values before of the first write when it moves its features to another layer', async () => {
    first.features.createMany([point('a'), point('b')]);
    const values = valuesOf(first);
    const stop = first.on('document.changed', () => {
      stop();
      first.features.moveMany(['b'], { layerId: 'other' });
    });
    const geometry = { type: 'Point' as const, coordinates: [5, 5] };
    first.features.updateMany([
      { id: 'a', patch: { geometry } },
      { id: 'b', patch: { geometry } },
    ]);
    expect(values).toHaveLength(2);
    await first.features.restore([values[0]]);
    for (const id of ['a', 'b']) {
      expect(first.features.get(id)?.geometry).toEqual({ type: 'Point', coordinates: [1, 1] });
    }
    expect(first.features.get('b')?.layerId).toBe('other');
  });
});

describe('a feature deleted by the change that wrote it', () => {
  it('is told by the other instance as it was before the change', () => {
    first.features.createMany([point('a'), point('b'), point('c')]);
    first.groups.create({ id: 'g', featureIds: ['b', 'c'] });
    // An instance that keeps none of the features made
    const third = createDraw(createMapStub().map, { store });
    const deleted: unknown[] = [];
    third.on('feature.deleted', ({ feature }) => deleted.push(shown(feature)));
    const before = shown(first.features.get('a') as Feature);
    first.transact(() => {
      first.features.update('a', { properties: { n: 1 } });
      first.features.moveMany(['a'], { groupId: 'g' });
      first.features.delete('a');
    });
    third.destroy();
    expect(deleted).toEqual([before]);
  });

  it('is told once, in the layer it was in, when its group moves after it', () => {
    first.features.createMany([point('a', { layerId: 'other' }), point('b', { layerId: 'other' })]);
    first.groups.create({ id: 'g', featureIds: ['b'] });
    const before = shown(first.features.get('a') as Feature);
    const third = createDraw(createMapStub().map, { store });
    const deleted: unknown[] = [];
    third.on('feature.deleted', ({ feature }) => deleted.push(shown(feature)));
    const listed: string[] = [];
    const a = store.tables.getRowRef('a') as number;
    store.subscribe(({ rows }) => {
      for (const [layerId, { updated, deleted }] of rows?.layers ?? []) {
        if (updated.includes(a)) listed.push(`updated in ${layerId}`);
        if (deleted.includes(a)) listed.push(`deleted in ${layerId}`);
      }
    });
    first.transact(() => {
      first.features.moveMany(['a'], { groupId: 'g' });
      first.features.delete('a');
      first.groups.move('g', { layerId: front });
    });
    third.destroy();
    expect(deleted).toEqual([before]);
    expect(listed).toEqual(['deleted in other']);
  });

  it('leaves a later change that takes it to another layer with a group of its ID, and deletes it', () => {
    first.features.createMany([point('a'), point('b', { layerId: 'other' })]);
    first.groups.create({ id: 'g', featureIds: ['a'] });
    const mirror = follow(second);
    // The values keep the row deleted, in the group that goes with it
    const values = valuesOf(first);
    first.features.delete('a');
    expect(values).toHaveLength(1);
    first.transact(() => {
      first.groups.create({ id: 'g', featureIds: ['b'] });
      first.features.moveMany(['b'], { layerId: 'other' });
      // The size of the markers is read from the rows of the change then
      first.features.update('b', { style: { pointRadius: 20 } });
    });
    expect(first.groups.has('g')).toBe(false);
    mirror.check();
  });
});

describe('a restore that deletes a group the changes created', () => {
  it('tells the features it writes back into it once, as they were before', async () => {
    first.features.createMany(['a', 'b', 'c', 'd'].map((id) => point(id)));
    first.groups.create({ id: 'g', featureIds: ['a'] });
    const mirrors = [follow(first), follow(second)];
    const values = valuesOf(first);
    // `a` goes with its group; a group of the same ID is made of others
    first.features.delete('a');
    first.groups.create({ id: 'g', featureIds: ['b', 'c'] });
    const deletion = vi.fn();
    first.on('feature.deleted', deletion);
    await first.features.restore(values.slice());
    for (const mirror of mirrors) mirror.check();
    expect(deletion).not.toHaveBeenCalled();
  });

  it('tells a feature moved to it and back as moved from where it was', async () => {
    first.features.createMany(['a', 'b'].map((id) => point(id, { layerId: 'other' })));
    first.groups.create({ id: 'g', featureIds: ['a', 'b'] });
    const values = valuesOf(first);
    first.groups.delete('g');
    first.groups.create({ id: 'g', featureIds: ['a'] });
    first.groups.move('g', { layerId: front });
    first.features.moveMany(['a'], { layerId: 'other' });
    first.groups.create({ id: 'h', featureIds: ['b'] });
    const mirrors = [follow(first), follow(second)];
    await first.features.restore(values.slice());
    for (const mirror of mirrors) mirror.check();
  });

  it('tells a feature put in it by another change, with a value written back, as it was in it', async () => {
    first.features.createMany([point('z'), point('a'), point('b')]);
    const values = valuesOf(first);
    first.groups.create({ id: 'g', featureIds: ['a'] });
    first.features.moveMany(['b'], { groupId: 'g' });
    first.features.update('b', { properties: { n: 1 } });
    // No place is written back: the first value holds that of `a` alone
    first.transact(() => first.features.delete('a'), { source: 'elsewhere' });
    const mirrors = [follow(first), follow(second)];
    const moves: unknown[] = [];
    first.on('feature.moved', ({ feature, from }) => {
      if (feature.id === 'b') moves.push(from);
    });
    // No subscriber asks for the values before of this one
    await first.features.restore([values[0], values[2]], { source: 'back' });
    expect(first.groups.has('g')).toBe(false);
    for (const mirror of mirrors) mirror.check();
    expect(first.features.get('b')).toMatchObject({ layerId: front, properties: { n: 0 } });
    expect(moves).toEqual([{ groupId: 'g', index: 0 }]);
  });
});

describe('a write to a feature the edits that wait delete', () => {
  const writes: ReadonlyArray<[string, () => unknown]> = [
    ['deletion', () => first.features.delete('a')],
    [
      'geometry',
      () =>
        first.features.update('a', { geometry: { type: 'Point' as const, coordinates: [2, 2] } }),
    ],
  ];
  it.each(writes)('finds no feature behind a restore that refuses (%s)', async (_, write) => {
    first.features.createMany([point('a'), point('b')]);
    first.groups.create({ id: 'g', featureIds: ['a', 'b'] });
    const values = valuesOf(first);
    first.features.update('a', { properties: { n: 1 } });
    const [value] = values;
    const used = first.features.restore([value]);
    let again: Promise<unknown> = Promise.resolve();
    first.transact(() => {
      first.features.update('b', { properties: { n: 2 } });
      // The value is used up by the time it is its turn
      again = first.features.restore([value]);
    });
    const refused = expect(again).rejects.toThrow();
    await used;
    const removed = first.features.deleteMany(['a']);
    expect(write).toThrow(expect.objectContaining({ code: 'notFound' }));
    await refused;
    await removed;
    expect(first.features.has('a')).toBe(false);
  });
});

describe('the copies of a group', () => {
  it('are in the layer of their own group when the first group moves between two parts', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `p${i}`);
    first.features.createMany(ids.map((id) => point(id, { layerId: 'other' })));
    first.groups.create({ id: 'g', featureIds: ids });
    let made: ReturnType<Draw['features']['duplicate']> | undefined;
    first.transact(() => {
      made = first.features.duplicate(ids);
    });
    // Has the copy of one feature, and the group of the copies, made first
    first.features.update('p0', { properties: { n: 1 } });
    first.groups.move('g', { layerId: front });
    const counts = await made;
    for (const id of counts?.createdIds?.toArray() ?? []) {
      const copy = first.features.get(id) as Feature;
      expect(copy.layerId).toBe(first.groups.get(copy.groupId as string)?.layerId);
    }
    expect(counts?.createdIds?.count()).toBe(40);
  });
});
