// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `features.restore` of the features and groups moved to another layer: the place is written back
 * key by key, the layer included
 *
 * - A feature moved to another layer goes back to its layer, at its place there; one moved out of
 *   a group of another layer goes back into the group, or to the front of the layer the group was
 *   in when the group is gone
 * - A group moved to another layer goes back with its features
 * - A layer that is gone is passed over, and the rest is written back: what was deleted in it stays
 *   deleted, and what would go back into it from another layer stays where it is
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { FeatureRowField, Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { DocumentChange } from '../events.js';
import type { FeatureValues, PositionAxes } from '../model.js';
import { createDraw } from './create-draw.js';

let draw: Draw;
let first: string;
let other: string;

beforeEach(() => {
  draw = createDraw(createMapStub().map, { store: createStore() });
  first = draw.layers.list()[0].id;
  other = draw.layers.create({ name: 'other' })?.id as string;
});

afterEach(() => {
  draw.destroy();
});

const point = (id: string, x = 0, more: Record<string, unknown> = {}) => ({
  id,
  type: 'Point' as const,
  geometry: { type: 'Point' as const, coordinates: [x, 0] },
  ...more,
});

/** The values of every change a subscriber that asks for them receives from now on */
function record(): () => FeatureValues[] {
  const changes: DocumentChange[] = [];
  draw.document.subscribe((change) => changes.push(change), { previousValues: true });
  return () => changes.flatMap((change) => (change.previousValues ? [change.previousValues] : []));
}

/** The items of a layer, from the back */
const itemsOf = (layerId: string): string[] =>
  draw.layers.listItemIds(layerId, { start: 0, end: 20 });

/** The features of a group, from the back */
const membersOf = (groupId: string): string[] =>
  draw.groups.listFeatureIds(groupId, { start: 0, end: 20 });

/** Features in the first layer, a group `g` of two among them, and one in the other layer */
function scene(): void {
  draw.features.createMany([point('a'), point('b', 1), point('c', 2), point('d', 3)]);
  draw.groups.create({ id: 'g', featureIds: ['b', 'c'] });
  draw.features.createMany([point('x', 5, { layerId: other }), point('y', 6, { layerId: other })]);
}

describe('a feature moved to another layer', () => {
  it('goes back to its layer, at its place there', async () => {
    scene();
    const order = itemsOf(first);
    const otherOrder = itemsOf(other);
    const values = record();
    draw.features.move('a', { layerId: other, index: 1 });
    expect(draw.features.get('a')?.layerId).toBe(other);
    const counts = await draw.features.restore(values());
    expect(counts?.changedCount).toBe(1);
    expect(draw.features.get('a')?.layerId).toBe(first);
    expect(itemsOf(first)).toEqual(order);
    expect(itemsOf(other)).toEqual(otherOrder);
  });

  it('goes back into the group of another layer it was moved out of, at its place there', async () => {
    scene();
    const order = itemsOf(first);
    const members = membersOf('g');
    const values = record();
    draw.features.move('b', { layerId: other });
    expect(membersOf('g')).toEqual(['c']);
    await draw.features.restore(values());
    expect(draw.features.get('b')).toEqual(
      expect.objectContaining({ layerId: first, groupId: 'g' }),
    );
    expect(membersOf('g')).toEqual(members);
    expect(itemsOf(first)).toEqual(order);
    expect(itemsOf(other)).toEqual(['x', 'y']);
  });

  it('goes back to the front of the layer its group was in, when the group is gone', async () => {
    scene();
    const values = record();
    draw.features.move('b', { layerId: other });
    // Deleted by a later change, whose values are not written back
    draw.groups.delete('g');
    expect(draw.groups.has('g')).toBe(false);
    await draw.features.restore([values()[0]]);
    expect(draw.features.get('b')?.layerId).toBe(first);
    expect(draw.features.get('b')?.groupId).toBeUndefined();
    const items = itemsOf(first);
    expect(items[items.length - 1]).toBe('b');
    expect(itemsOf(other)).toEqual(['x', 'y']);
  });

  it('goes back into a group of another layer emptied and deleted by the move', async () => {
    draw.features.createMany([point('a'), point('b', 1)]);
    draw.groups.create({ id: 'h', featureIds: ['a'] });
    const order = itemsOf(first);
    const values = record();
    draw.features.move('a', { layerId: other });
    expect(draw.groups.has('h')).toBe(false);
    await draw.features.restore(values());
    expect(draw.features.get('a')).toEqual(
      expect.objectContaining({ layerId: first, groupId: 'h' }),
    );
    expect(itemsOf(first)).toEqual(order);
    expect(itemsOf(other)).toEqual([]);
  });

  it('comes back to its layer when it was moved and then deleted', async () => {
    scene();
    const order = itemsOf(first);
    const values = record();
    draw.features.move('a', { layerId: other });
    draw.features.delete('a');
    await draw.features.restore(values());
    expect(draw.features.get('a')?.layerId).toBe(first);
    expect(itemsOf(first)).toEqual(order);
    expect(itemsOf(other)).toEqual(['x', 'y']);
  });

  it('stays where it is when its layer is gone', async () => {
    scene();
    const values = record();
    draw.features.move('a', { layerId: other });
    const otherOrder = itemsOf(other);
    // The first layer is deleted with what is left in it
    await draw.layers.delete(first);
    expect(draw.layers.get(first)).toBeUndefined();
    const moveValues = values()[0];
    expect((await draw.features.restore([moveValues]))?.changedCount).toBe(0);
    expect(draw.features.get('a')?.layerId).toBe(other);
    expect(itemsOf(other)).toEqual(otherOrder);
  });

  it('stays where it is when the layer of its group is gone', async () => {
    scene();
    const values = record();
    draw.features.move('b', { layerId: other });
    const otherOrder = itemsOf(other);
    await draw.layers.delete(first);
    expect((await draw.features.restore([values()[0]]))?.changedCount).toBe(0);
    expect(draw.features.get('b')?.layerId).toBe(other);
    expect(itemsOf(other)).toEqual(otherOrder);
  });
});

describe('a group moved to another layer', () => {
  it('goes back to its layer with its features, at its place there', async () => {
    scene();
    const order = itemsOf(first);
    const members = membersOf('g');
    const values = record();
    draw.groups.move('g', { layerId: other });
    expect(draw.features.get('b')?.layerId).toBe(other);
    await draw.features.restore(values());
    expect(draw.groups.get('g')?.layerId).toBe(first);
    expect(draw.features.get('b')?.layerId).toBe(first);
    expect(draw.features.get('c')?.layerId).toBe(first);
    expect(membersOf('g')).toEqual(members);
    expect(itemsOf(first)).toEqual(order);
    expect(itemsOf(other)).toEqual(['x', 'y']);
  });

  it('goes back with its features when a feature was moved out of it to the layer since', async () => {
    scene();
    const order = itemsOf(first);
    const members = membersOf('g');
    const values = record();
    draw.groups.move('g', { layerId: other });
    draw.features.move('c', { groupId: null });
    await draw.features.restore(values());
    expect(draw.groups.get('g')?.layerId).toBe(first);
    expect(membersOf('g')).toEqual(members);
    expect(itemsOf(first)).toEqual(order);
    expect(itemsOf(other)).toEqual(['x', 'y']);
  });
});

describe('values of features of a layer deleted since', () => {
  let third: string;

  /** a and b in the first layer, x and y in the other, t and u in a third one */
  beforeEach(() => {
    third = draw.layers.create({ name: 'third' })?.id as string;
    draw.features.createMany([
      point('a'),
      point('b', 1),
      point('x', 5, { layerId: other, properties: { n: 1 } }),
      point('y', 6, { layerId: other }),
      point('t', 8, { layerId: third }),
      point('u', 9, { layerId: third }),
    ]);
  });

  const xOf = (id: string): number | undefined =>
    (draw.features.get(id)?.geometry as { coordinates: number[] } | undefined)?.coordinates[0];

  const writingBack = { source: 'back', ignoreLocks: true } as const;

  /** Runs a `restore`, and gives its counts and the values that take it back */
  async function writeBack(values: FeatureValues[]) {
    const written = record();
    const counts = await draw.features.restore(values, writingBack);
    return { counts, values: written() };
  }

  it('moves back the features of the other layers, and moves them again', async () => {
    const values = record();
    await draw.features.translate(['a', 'x'], { from: [0, 0], to: [10, 0] });
    const own = values();
    await draw.layers.delete(other);
    const back = await writeBack(own);
    expect(back.counts).toEqual(
      expect.objectContaining({ changedCount: 1, lockedCount: 0, missingCount: 0, stopped: false }),
    );
    expect(xOf('a')).toBeCloseTo(0);
    expect(draw.features.has('x')).toBe(false);
    await draw.features.restore(back.values, writingBack);
    expect(xOf('a')).toBeCloseTo(10);
  });

  it('brings back the features deleted in the other layers, and deletes them again', async () => {
    const values = record();
    await draw.features.deleteMany(['a', 'x']);
    const own = values();
    await draw.layers.delete(other);
    const back = await writeBack(own);
    expect(back.counts?.changedCount).toBe(1);
    expect(itemsOf(first)).toEqual(['a', 'b']);
    expect(draw.features.has('x')).toBe(false);
    await draw.features.restore(back.values, writingBack);
    expect(itemsOf(first)).toEqual(['b']);
  });

  it('writes nothing and tells no change when every layer is gone, and uses the values up', async () => {
    const values = record();
    await draw.features.deleteMany(['x']);
    const own = values();
    await draw.layers.delete(other);
    const back = await writeBack(own);
    expect(back.counts).toEqual(expect.objectContaining({ changedCount: 0, stopped: false }));
    expect(back.values).toEqual([]);
    draw.layers.create({ id: other });
    await expect(draw.features.restore(own)).rejects.toMatchObject({ code: 'invalidInput' });
  });

  it('gives the other values back to a feature whose layer before is gone, at its place', async () => {
    const values = record();
    draw.transact(() => {
      draw.features.move('x', { layerId: third, index: 1 });
      draw.features.update('x', {
        properties: { n: 2 },
        geometry: { type: 'Point', coordinates: [7, 0] },
      });
    });
    const own = values();
    await draw.layers.delete(other);
    expect((await draw.features.restore(own, writingBack))?.changedCount).toBe(1);
    expect(draw.features.get('x')?.properties).toEqual({ n: 1 });
    expect(xOf('x')).toBe(5);
    expect(itemsOf(third)).toEqual(['t', 'x', 'u']);
  });

  it('does so for a feature taken out of a group of the layer that is gone', async () => {
    draw.groups.create({ id: 'h', featureIds: ['x', 'y'] });
    const values = record();
    draw.transact(() => {
      draw.features.move('x', { layerId: third, index: 1 });
      draw.features.update('x', { properties: { n: 2 } });
    });
    const own = values();
    await draw.layers.delete(other);
    await draw.features.restore(own, writingBack);
    expect(draw.features.get('x')?.properties).toEqual({ n: 1 });
    expect(draw.features.get('x')?.groupId).toBeUndefined();
    expect(itemsOf(third)).toEqual(['t', 'x', 'u']);
  });

  it('keeps the place of a feature reordered in a layer that is gone, moved to another since', async () => {
    const values = record();
    draw.features.move('y', { layerId: other, index: 0 });
    const own = values();
    draw.features.move('y', { layerId: third, index: 0 });
    await draw.layers.delete(other);
    expect((await draw.features.restore(own, writingBack))?.changedCount).toBe(0);
    expect(itemsOf(third)).toEqual(['y', 't', 'u']);
  });

  it('puts back a feature reordered in a group that went to another layer since', async () => {
    draw.groups.create({ id: 'h', featureIds: ['x', 'y'] });
    const values = record();
    draw.features.move('y', { groupId: 'h', index: 0 });
    expect(membersOf('h')).toEqual(['y', 'x']);
    const own = values();
    draw.groups.move('h', { layerId: third });
    await draw.layers.delete(other);
    expect((await draw.features.restore(own, writingBack))?.changedCount).toBe(1);
    expect(membersOf('h')).toEqual(['x', 'y']);
  });

  it('puts it back at its first place when a later value takes it back into the group', async () => {
    draw.groups.create({ id: 'h', featureIds: ['x', 'y'] });
    const values = record();
    draw.features.move('y', { groupId: 'h', index: 0 });
    draw.features.move('y', { layerId: third });
    const own = values();
    draw.groups.move('h', { layerId: third });
    await draw.layers.delete(other);
    await draw.features.restore(own, writingBack);
    expect(membersOf('h')).toEqual(['x', 'y']);
  });

  it('tells a reorder in a group to every subscriber when a listener parts its features', async () => {
    draw.features.create(point('w', 7, { layerId: other }));
    draw.groups.create({ id: 'h', featureIds: ['x', 'y', 'w'] });
    let parted = false;
    draw.on('document.changed', () => {
      if (parted) return;
      parted = true;
      draw.features.move('y', { layerId: third });
    });
    const plain: DocumentChange[] = [];
    draw.document.subscribe((change) => plain.push(change));
    const values = record();
    draw.features.moveMany(['y', 'w'], { groupId: 'h', index: 0 });
    expect(plain.length).toBe(2);
    expect(values().length).toBe(2);
    await draw.features.restore(values(), writingBack);
    expect(membersOf('h')).toEqual(['x', 'y', 'w']);
  });

  it('keeps the place of a feature reordered in a group and moved out of it since', async () => {
    draw.groups.create({ id: 'h', featureIds: ['x', 'y'] });
    const values = record();
    draw.features.move('y', { groupId: 'h', index: 0 });
    const own = values();
    draw.features.move('y', { layerId: third, index: 1 });
    await draw.layers.delete(other);
    expect((await draw.features.restore(own, writingBack))?.changedCount).toBe(0);
    expect(itemsOf(third)).toEqual(['t', 'y', 'u']);
  });

  it('keeps a feature moved twice in its last layer when the first one is gone', async () => {
    const values = record();
    draw.features.move('x', { layerId: first });
    draw.features.move('x', { layerId: third, index: 1 });
    const own = values();
    await draw.layers.delete(other);
    await draw.features.restore(own, writingBack);
    expect(itemsOf(third)).toEqual(['t', 'x', 'u']);
  });

  it.each([
    ['the layer it was deleted in is there', () => [other], () => third],
    ['the layer it was deleted in is gone', () => [third], () => undefined],
    ['both are gone', () => [other, third], () => undefined],
  ])('brings back a feature moved and then deleted only when %s', async (_, gone, layer) => {
    const values = record();
    draw.features.move('x', { layerId: third });
    draw.features.delete('x');
    const own = values();
    for (const id of gone()) await draw.layers.delete(id);
    await draw.features.restore(own, writingBack);
    expect(draw.features.get('x')?.layerId).toBe(layer());
  });

  it('leaves a moved group in its layer when the one before is gone, and renames it back', async () => {
    draw.groups.create({ id: 'h', name: 'one', featureIds: ['x', 'y'] });
    const values = record();
    draw.groups.move('h', { layerId: third });
    draw.groups.update('h', { name: 'two' });
    const own = values();
    await draw.layers.delete(other);
    await draw.features.restore(own, writingBack);
    expect(draw.groups.get('h')).toEqual(expect.objectContaining({ layerId: third, name: 'one' }));
    expect(membersOf('h')).toEqual(['x', 'y']);
  });

  it.each([
    ['deleted', false],
    ['moved to the layer and then deleted', true],
  ])('leaves a group %s in a layer that is gone, and brings the rest back', async (_, moved) => {
    draw.groups.create({ id: 'h', featureIds: ['x', 'y'] });
    const values = record();
    if (moved) draw.groups.move('h', { layerId: third });
    await draw.features.deleteMany(['a', 'x', 'y']);
    const own = values();
    await draw.layers.delete(moved ? third : other);
    expect((await draw.features.restore(own, writingBack))?.changedCount).toBe(1);
    expect(draw.groups.has('h')).toBe(false);
    expect(draw.features.has('x')).toBe(false);
    expect(itemsOf(first)).toEqual(['a', 'b']);
  });

  it('counts a locked feature as locked, unless the locks are ignored', async () => {
    draw.features.update('x', { locked: true });
    const values = record();
    await draw.features.deleteMany(['a', 'x'], { ignoreLocks: true });
    const own = values();
    await draw.layers.delete(other);
    expect(await draw.features.restore(own)).toEqual(
      expect.objectContaining({ changedCount: 1, lockedCount: 1 }),
    );
  });

  it('refuses when every feature is locked, and writes nothing with the locks ignored', async () => {
    draw.features.update('x', { locked: true });
    const values = record();
    await draw.features.deleteMany(['x'], { ignoreLocks: true });
    const own = values();
    await draw.layers.delete(other);
    expect(await draw.features.restore(own)).toBeNull();
    expect(await draw.features.restore(own, writingBack)).toEqual(
      expect.objectContaining({ changedCount: 0, lockedCount: 0 }),
    );
  });
});

describe('a feature moved to another layer with a geometry of other axes', () => {
  let store: Store;

  beforeEach(() => {
    draw.destroy();
    store = createStore();
    draw = createDraw(createMapStub().map, { store });
    first = draw.layers.list()[0].id;
    const { id: _, ...values } = draw.layers.list()[0];
    store.createLayer({ ...values, id: 'z', name: 'z' });
  });

  const refOf = (id: string): number => store.tables.findRow(id)?.ref as number;

  /** The axes of positions: a height for those of three values */
  const axesOf = (positions: number[][]): PositionAxes | undefined =>
    positions[0].length === 3 ? { z: 'EPSG:6695' } : undefined;

  /** Moves points to a layer with new positions, and gives them `n: 2` in the same change */
  function moveTo(ids: string[], layerId: string, positions: number[][], writes: number): void {
    const rows = Int32Array.from(ids, refOf);
    const starts = Int32Array.from({ length: ids.length + 1 }, (_, i) => i);
    const parent: [FeatureRowField, unknown[]] = ['parent', ids.map(() => layerId)];
    const n: [FeatureRowField, unknown[]] = ['properties:n', ids.map(() => 2)];
    store.transact(() => {
      store.writeRows({
        rows,
        fields: new Map(writes === 1 ? [parent, n] : [parent]),
        geometry: {
          types: new Uint8Array(ids.length),
          axes: ids.map(() => axesOf(positions)),
          coordinates: Float64Array.from(positions.flat()),
          valuesPerPosition: positions[0].length,
          partStarts: starts,
          ringStarts: starts,
          positionStarts: starts,
        },
      });
      if (writes === 2) store.writeRows({ rows, fields: new Map([n]) });
    }, 'local');
  }

  const at = (coordinates: number[]) => ({ type: 'Point' as const, coordinates });

  const HIGH = [
    [1, 2, 3],
    [4, 5, 6],
  ];
  const FLAT = [
    [1, 2],
    [4, 5],
  ];

  /** p and q in the layer given, with `n: 1` */
  const create = (layerId: string, positions: number[][]): void => {
    draw.features.createMany(
      ['p', 'q'].map((id, i) => ({
        ...point(id, 0, { layerId, properties: { n: 1 } }),
        geometry: at(positions[i]),
        axes: axesOf(positions),
      })),
    );
  };

  const expectBoth = (layerId: string, positions: number[][]): void => {
    ['p', 'q'].forEach((id, i) => {
      const feature = draw.features.get(id);
      expect(feature).toMatchObject({ layerId, properties: { n: 1 }, geometry: at(positions[i]) });
      expect(feature?.axes).toEqual(axesOf(positions));
    });
  };

  const MOVED = [
    [7, 8],
    [9, 9],
  ];

  it('goes back to its layer with its heights', async () => {
    create('z', HIGH);
    const values = record();
    moveTo(['p', 'q'], first, MOVED, 1);
    await draw.features.restore(values());
    expectBoth('z', HIGH);
  });

  it('stays where it is when that layer is gone, and takes back its heights and its values', async () => {
    create('z', HIGH);
    const values = record();
    moveTo(['p', 'q'], first, MOVED, 1);
    const own = values();
    await draw.layers.delete('z');
    expect((await draw.features.restore(own))?.changedCount).toBe(2);
    expectBoth(first, HIGH);
  });

  it('does so without heights, when it had none and was given some', async () => {
    create(first, FLAT);
    const values = record();
    moveTo(['p', 'q'], 'z', HIGH, 1);
    const own = values();
    await draw.layers.delete(first);
    expect((await draw.features.restore(own))?.changedCount).toBe(2);
    expectBoth('z', FLAT);
  });

  it.each([1, 2])(
    'goes back to its layer without heights, moved in a change of %i writes',
    async (writes) => {
      create(first, FLAT);
      const values = record();
      moveTo(['p', 'q'], 'z', HIGH, writes);
      expect((await draw.features.restore(values()))?.changedCount).toBe(2);
      expectBoth(first, FLAT);
    },
  );

  it('takes the geometry and the axes off a feature that had none', async () => {
    const none = Int32Array.of(0);
    draw.features.create({ ...point('o', 0, { layerId: 'z' }), geometry: at([1, 2]) });
    store.createRows({
      ids: ['p'],
      fields: new Map<FeatureRowField, unknown[]>([
        ['type', ['Point']],
        ['parent', ['z']],
        ['orderKey', ['a5']],
      ]),
      geometry: {
        types: Uint8Array.of(255),
        coordinates: new Float64Array(0),
        valuesPerPosition: 3,
        partStarts: Int32Array.of(0, 0),
        ringStarts: none,
        positionStarts: none,
      },
    });
    const typeOf = () =>
      store.tables.readValues(Int32Array.of(refOf('p')), ['geometry']).geometry?.types[0];
    expect(typeOf()).toBe(255);
    const values = record();
    draw.features.update('p', { geometry: at([4, 5, 6]), axes: { z: 'h' } });
    expect(typeOf()).toBe(0);
    await draw.features.restore(values());
    expect(typeOf()).toBe(255);
    expect(draw.features.get('p')).not.toHaveProperty('axes');
  });
});
