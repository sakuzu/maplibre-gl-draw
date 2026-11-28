// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The features of groups and of layers read from the rows of the tables, without the places a
 * write of many places takes being written first: they are written before that write ends, so
 * that a read made when the change is told, or later in the same transaction, lists the features
 * where the write put them, in the order the reads of the layer by position give
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createDocumentAccess } from '../../api/impl/document-access.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { Feature } from '../../store/types.js';
import { membersOf } from './selected-members.js';

let store: InstanceDocument;

/** A point of a layer */
function point(id: string, layerId: string, x: number): Feature {
  return {
    id,
    type: 'Point',
    geometry: { type: 'Point', coordinates: [x, 0] },
    layerId,
    groupId: undefined,
    properties: {},
    locked: false,
    visible: true,
    style: {},
  };
}

/** A set of one ID */
function one(id: string) {
  return { has: (other: string) => other === id, iterate: () => [id][Symbol.iterator]() };
}

/**
 * The members read from the rows, then those the reads by position give (which write the places
 * taken first): read in this order, so that the first read is not helped by the second
 */
function bothReads(type: 'group' | 'layer', id: string) {
  const members = membersOf(store, type, one(id));
  const rows = { ids: [...members.iterate()], count: members.count() };
  const byPosition =
    type === 'group'
      ? store.listGroupFeatureIds(id, 0, store.countGroupFeatures(id))
      : [...store.iterateFeatures({ layerId: id })].map((feature) => feature.id);
  return { rows, byPosition };
}

beforeEach(() => {
  store = createDocumentAccess(createStore());
  for (const id of ['l1', 'l2']) {
    store.createLayer({
      id,
      name: id,
      visible: true,
      locked: false,
      opacity: 1,
      styleRule: undefined,
      metadata: undefined,
    });
  }
  for (let i = 0; i < 8; i++) store.createFeature(point(`p${i}`, 'l1', i));
  store.createGroupWith({ id: 'g1', layerId: 'l1', name: 'g1', locked: false, visible: true }, [
    'p1',
    'p2',
  ]);
});

describe('the members of groups and of layers read from the rows', () => {
  const writes: Array<[string, () => void]> = [
    [
      'features moved into a group',
      () => store.moveFeatures(['p5', 'p3', 'p6'], { kind: 'group', groupId: 'g1' }),
    ],
    [
      'features moved to another layer',
      () => store.moveFeatures(['p4', 'p0', 'p2'], { kind: 'layer', layerId: 'l2' }),
    ],
    [
      'a group made of features',
      () =>
        store.createGroupWith(
          { id: 'g2', layerId: 'l1', name: 'g2', locked: false, visible: true },
          ['p7', 'p0'],
        ),
    ],
  ];

  for (const [name, write] of writes) {
    it(`list ${name} where the write put them, read when the change is told`, () => {
      const read: Array<ReturnType<typeof bothReads>> = [];
      const stop = store.subscribe(() => {
        for (const [type, id] of [
          ['group', 'g1'],
          ['group', 'g2'],
          ['layer', 'l1'],
          ['layer', 'l2'],
        ] as const) {
          read.push(bothReads(type, id));
        }
      });
      write();
      stop();
      expect(read.length).toBeGreaterThan(0);
      for (const { rows, byPosition } of read) {
        expect(rows.ids).toEqual(byPosition);
        expect(rows.count).toBe(byPosition.length);
      }
    });

    it(`list ${name} where the write put them, read later in the same transaction`, () => {
      let read: ReturnType<typeof bothReads>[] = [];
      store.transact(() => {
        write();
        read = [bothReads('group', 'g1'), bothReads('layer', 'l1'), bothReads('layer', 'l2')];
      });
      for (const { rows, byPosition } of read) {
        expect(rows.ids).toEqual(byPosition);
        expect(rows.count).toBe(byPosition.length);
      }
    });
  }

  it('list nothing of a layer that is not there', () => {
    const members = membersOf(store, 'layer', one('no such layer'));
    expect([...members.iterate()]).toEqual([]);
    expect(members.count()).toBe(0);
    expect(members.has('p0')).toBe(false);
  });
});
