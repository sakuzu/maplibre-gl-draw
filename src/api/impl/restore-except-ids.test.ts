// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `features.restore` with `exceptIds`: the features and the groups it names stay as they are,
 * there or deleted, they are counted nowhere, their values are used up with the rest, and the
 * changes of the `restore` say nothing of them
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { DocumentChange } from '../events.js';
import type { FeatureValues } from '../model.js';
import { createDraw } from './create-draw.js';

let store: Store;
let draw: Draw;

beforeEach(() => {
  store = createStore();
  draw = createDraw(createMapStub().map, { store });
});

afterEach(() => {
  draw.destroy();
});

/** The changes of a subscriber that asks for the values before, from now on */
function record() {
  const changes: DocumentChange[] = [];
  draw.document.subscribe((change) => changes.push(change), { previousValues: true });
  return {
    changes,
    /** The values of every change from now on, in the order they arrived */
    all: (): FeatureValues[] =>
      changes.flatMap((change) => (change.previousValues ? [change.previousValues] : [])),
  };
}

const point = (id: string, properties: Record<string, unknown> = {}) => ({
  id,
  type: 'Point' as const,
  geometry: { type: 'Point' as const, coordinates: [0, 0] },
  properties,
});

const nameOf = (id: string): unknown => draw.features.get(id)?.properties.name;

describe('the features left as they are', () => {
  it('writes the others of the same change back, whatever the change wrote', async () => {
    for (const id of ['a', 'b']) draw.features.create(point(id, { name: 'one' }));
    const mine = record();
    draw.transact(() => {
      for (const id of ['a', 'b']) {
        draw.features.update(id, {
          geometry: { type: 'Point', coordinates: [1, 1] },
          style: { pointColor: '#f00' },
          properties: { name: 'two' },
        });
      }
    });
    const counts = await draw.features.restore(mine.all(), { exceptIds: ['a'] });
    expect(counts?.changedCount).toBe(1);
    expect(draw.features.get('a')).toMatchObject({
      geometry: { type: 'Point', coordinates: [1, 1] },
      style: { pointColor: '#f00' },
      properties: { name: 'two' },
    });
    expect(draw.features.get('b')).toMatchObject({
      geometry: { type: 'Point', coordinates: [0, 0] },
      properties: { name: 'one' },
    });
    expect(draw.features.get('b')?.style.pointColor).toBeUndefined();
  });

  it('leaves one the change deleted deleted, and one it created there', async () => {
    for (const id of ['a', 'b']) draw.features.create(point(id));
    const mine = record();
    draw.transact(() => {
      for (const id of ['a', 'b']) draw.features.delete(id);
      draw.features.create(point('c'));
      draw.features.create(point('d'));
    });
    await draw.features.restore(mine.all(), { exceptIds: ['a', 'c'] });
    expect(['a', 'b', 'c', 'd'].map((id) => draw.features.get(id) !== undefined)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  it('leaves the vertices of one as they are', async () => {
    const line = (id: string) => ({
      id,
      type: 'LineString' as const,
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
      },
    });
    for (const id of ['a', 'b']) draw.features.create(line(id));
    const mine = record();
    const moved = [
      [0, 0],
      [1, 5],
      [2, 0],
    ];
    for (const id of ['a', 'b']) {
      draw.features.update(id, { geometry: { type: 'LineString', coordinates: moved } });
    }
    await draw.features.restore(mine.all(), { exceptIds: ['a'] });
    expect(draw.features.get('a')?.geometry).toMatchObject({ coordinates: moved });
    expect(draw.features.get('b')?.geometry).toEqual(line('b').geometry);
  });

  it('writes nothing when every feature is named, counts 0, and uses the values up', async () => {
    draw.features.create(point('a', { name: 'one' }));
    const mine = record();
    draw.features.update('a', { properties: { name: 'two' } });
    const [values] = mine.all();
    const after = record();
    const counts = await draw.features.restore([values], { exceptIds: ['a'] });
    expect(counts?.changedCount).toBe(0);
    expect(after.changes).toEqual([]);
    expect(nameOf('a')).toBe('two');
    await expect(draw.features.restore([values])).rejects.toMatchObject({ code: 'invalidInput' });
    expect(nameOf('a')).toBe('two');
  });

  it('counts a locked one nowhere', async () => {
    for (const id of ['a', 'b']) draw.features.create(point(id, { name: 'one' }));
    const mine = record();
    for (const id of ['a', 'b']) draw.features.update(id, { properties: { name: 'two' } });
    const values = mine.all();
    draw.features.update('a', { locked: true });
    const counts = await draw.features.restore(values, { exceptIds: ['a'] });
    expect(counts).toMatchObject({ changedCount: 1, lockedCount: 0 });
  });

  it('says nothing of them in its changes, so that making the change again leaves them', async () => {
    for (const id of ['a', 'b']) draw.features.create(point(id, { name: 'one' }));
    const mine = record();
    draw.transact(() => {
      for (const id of ['a', 'b']) draw.features.update(id, { properties: { name: 'two' } });
    });
    const given = mine.all();
    await draw.features.restore(given, { exceptIds: ['a'] });
    const again = mine.all().slice(given.length);
    draw.features.update('a', { properties: { name: 'three' } });
    await draw.features.restore(again);
    expect([nameOf('a'), nameOf('b')]).toEqual(['three', 'two']);
  });

  it('takes the IDs beside the keys, and those of one call only', async () => {
    for (const id of ['a', 'b']) draw.features.create(point(id, { name: 'one', text: 'first' }));
    const mine = record();
    for (const id of ['a', 'b']) {
      draw.features.update(id, { properties: { name: 'two', text: 'second' } });
    }
    const [ofA, ofB] = mine.all();
    await draw.features.restore([ofB], { exceptIds: ['a', 'none'], exceptProperties: ['text'] });
    await draw.features.restore([ofA], { exceptIds: [] });
    expect(draw.features.get('a')?.properties).toEqual({ name: 'one', text: 'first' });
    expect(draw.features.get('b')?.properties).toEqual({ name: 'one', text: 'second' });
  });

  it('reads the IDs when it is called', async () => {
    for (const id of ['a', 'b']) draw.features.create(point(id, { name: 'one' }));
    const mine = record();
    for (const id of ['a', 'b']) draw.features.update(id, { properties: { name: 'two' } });
    const exceptIds = ['a'];
    const started = draw.features.restore(mine.all(), { exceptIds });
    exceptIds[0] = 'b';
    await started;
    expect([nameOf('a'), nameOf('b')]).toEqual(['two', 'one']);
  });
});

describe('the groups left as they are', () => {
  beforeEach(() => {
    for (const id of ['a', 'b', 'c', 'd']) draw.features.create(point(id));
    draw.groups.create({ id: 'g', name: 'one', featureIds: ['a', 'b'] });
    draw.groups.create({ id: 'h', name: 'one', featureIds: ['c', 'd'] });
  });

  it('leaves the values and the place of a group', async () => {
    const first = draw.layers.getActive()?.id;
    const other = draw.layers.create({ name: 'other' })?.id as string;
    const mine = record();
    for (const id of ['g', 'h']) {
      draw.groups.update(id, { name: 'two' });
      draw.groups.move(id, { layerId: other });
    }
    await draw.features.restore(mine.all(), { exceptIds: ['g'] });
    expect(draw.groups.get('g')).toMatchObject({ name: 'two', layerId: other });
    expect(draw.groups.get('h')).toMatchObject({ name: 'one', layerId: first });
  });

  it('leaves a deleted group deleted, its features back in the layer', async () => {
    const mine = record();
    draw.transact(() => {
      draw.groups.delete('g');
      draw.groups.delete('h');
      for (const id of ['a', 'b', 'c', 'd']) draw.features.delete(id);
    });
    await draw.features.restore(mine.all(), { exceptIds: ['g'] });
    expect(draw.groups.get('g')).toBeUndefined();
    expect(draw.groups.get('h')).toBeDefined();
    for (const id of ['a', 'b']) {
      expect(draw.features.get(id)).toBeDefined();
      expect(draw.features.get(id)?.groupId).toBeUndefined();
    }
    for (const id of ['c', 'd']) expect(draw.features.get(id)?.groupId).toBe('h');
  });

  it('leaves a group the change created, with its features when they are named too', async () => {
    for (const id of ['x', 'y']) draw.features.create(point(id));
    const mine = record();
    draw.groups.create({ id: 'k', featureIds: ['x', 'y'] });
    await draw.features.restore(mine.all(), { exceptIds: ['k', 'x', 'y'] });
    expect(draw.groups.get('k')).toBeDefined();
    expect(draw.features.get('x')?.groupId).toBe('k');
  });
});

describe('the IDs of the wrong shape', () => {
  it('rejects IDs that are not an array, or not strings, and uses nothing', async () => {
    draw.features.create(point('a', { name: 'one' }));
    const mine = record();
    draw.features.update('a', { properties: { name: 'two' } });
    const values = mine.all();
    for (const exceptIds of ['a', { a: true }, ['a', 1], [null], null]) {
      await expect(draw.features.restore(values, { exceptIds } as never)).rejects.toMatchObject({
        code: 'invalidInput',
      });
    }
    expect(nameOf('a')).toBe('two');
    await draw.features.restore(values);
    expect(nameOf('a')).toBe('one');
  });
});

describe('whether anything is left to take back', () => {
  it('tells it of the features, whatever the change did to them', async () => {
    for (const id of ['a', 'b']) draw.features.create(point(id, { name: 'one' }));
    const mine = record();
    draw.features.update('a', { properties: { name: 'two' } });
    draw.features.delete('b');
    draw.features.create(point('c'));
    const values = mine.all();
    expect(draw.features.canRestore(values)).toBe(true);
    for (const left of ['a', 'b', 'c']) {
      const exceptIds = ['a', 'b', 'c'].filter((id) => id !== left);
      expect(draw.features.canRestore(values, { exceptIds })).toBe(true);
    }
    expect(draw.features.canRestore(values, { exceptIds: ['a', 'b', 'c'] })).toBe(false);
    expect(draw.features.canRestore([])).toBe(false);
    await draw.features.restore(values, { exceptIds: ['a'] });
    expect(draw.features.canRestore(values)).toBe(false);
  });

  it('tells it of the groups', () => {
    for (const id of ['a', 'b', 'c']) draw.features.create(point(id));
    draw.groups.create({ id: 'g', featureIds: ['a'] });
    draw.groups.create({ id: 'h', featureIds: ['b'] });
    const mine = record();
    draw.groups.update('g', { name: 'two' });
    draw.groups.delete('h');
    draw.groups.create({ id: 'i', featureIds: ['c'] });
    const values = mine.all();
    const all = ['a', 'b', 'c', 'g', 'h', 'i'];
    for (const left of ['g', 'h', 'i']) {
      const exceptIds = all.filter((id) => id !== left);
      expect(draw.features.canRestore(values, { exceptIds })).toBe(true);
    }
    expect(draw.features.canRestore(values, { exceptIds: all })).toBe(false);
  });

  it('counts values let go of as holding nothing, and refuses what is no value', () => {
    draw.features.create(point('a'));
    const mine = record();
    draw.features.delete('a');
    const values = mine.all();
    draw.features.releaseValues(values);
    expect(draw.features.canRestore(values)).toBe(false);
    expect(() => draw.features.canRestore([{} as FeatureValues])).toThrow(/not one this instance/);
  });
});
