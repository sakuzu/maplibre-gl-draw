// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a clear written to the Store directly tells in a transaction an instance writes in: the same
 * as the clear of the layer over the Store (`document-access-clear-told.test.ts`)
 *
 * - What the transaction made before the clear is told neither as created nor as deleted
 * - What was there before the transaction is told as deleted, once, whether its features were read
 *   before or not
 * - What is written after the clear is told as created, under an ID taken out as well, by the
 *   instance that wrote before the clear, by one that wrote nothing, and by another one
 */

import { describe, expect, it, vi } from 'vitest';
import { onClearing } from '../../store/built-in/changes.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { Feature, Group, Layer } from '../../store/types.js';
import { createDocumentAccess } from './document-access.js';
import { connectStoreEvents, createEventHub } from './events.js';

function layer(id: string): Layer {
  return {
    id,
    name: id,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  } as Layer;
}

/** A point of the layer `L` with a number in its attributes */
function point(id: string, n: number): Feature {
  return {
    id,
    type: 'Point',
    geometry: { type: 'Point', coordinates: [0.5, 0.5] },
    properties: { n },
    layerId: 'L',
    groupId: undefined,
    style: {},
    visible: true,
    locked: false,
  };
}

const group = (id: string) =>
  ({ id, layerId: 'L', name: id, visible: true, locked: false }) as Group;

/** An instance over a Store, and what it told */
interface Told {
  readonly access: InstanceDocument;
  readonly told: string[];
}

function follow(store: Store): Told {
  const access = createDocumentAccess(store);
  const hub = createEventHub();
  connectStoreEvents(hub, access);
  const told: string[] = [];
  for (const name of ['feature.created', 'feature.updated', 'feature.deleted'] as const) {
    hub.on(name, ({ feature }: { feature: Feature }) =>
      told.push(`${name} ${feature.id} ${feature.properties.n}`),
    );
  }
  for (const name of ['layer.created', 'layer.updated', 'layer.deleted'] as const) {
    hub.on(name, ({ layer: { id } }: { layer: Layer }) => told.push(`${name} ${id}`));
  }
  for (const name of ['group.created', 'group.updated', 'group.deleted'] as const) {
    hub.on(name, ({ group: { id } }: { group: Group }) => told.push(`${name} ${id}`));
  }
  hub.on('document.changed', ({ reset, features }) => {
    const ids = [features.created, features.updated, features.deleted].map((set) =>
      set.toArray().sort().join(),
    );
    told.push(`document.changed reset ${reset === true} [${ids.join('] [')}]`);
  });
  return { access, told };
}

/** Two instances over a Store that holds the layer `L`, the group `g` of `a`, and `b` */
function scene(read: boolean): { store: Store; one: Told; other: Told } {
  const store = createStore();
  const first = createDocumentAccess(store);
  first.createLayer(layer('L'));
  first.createFeatures([point('a', 1), point('b', 2)]);
  first.createGroupInFrontOf(group('g'), 'a');
  first.moveFeatures(['a'], { kind: 'group', groupId: 'g' });
  const [one, other] = [follow(store), follow(store)];
  if (read) {
    for (const { access } of [one, other]) for (const id of ['a', 'b']) access.getFeature(id);
  }
  return { store, one, other };
}

/** Without the values the features are told with */
const withoutValues = (told: string[]) =>
  told.map((line) => (line.startsWith('feature.') ? line.split(' ').slice(0, 2).join(' ') : line));

type Clear = () => void;

/** What a transaction does around its clear, by the instance `one` */
const WORK: Record<string, (access: InstanceDocument, clear: Clear) => void> = {
  'the clear alone': (_, clear) => clear(),
  'a feature, a layer and a group made before it': (access, clear) => {
    access.createLayer(layer('M'));
    access.createFeature(point('c', 3));
    access.createGroupInFrontOf(group('h'), 'b');
    clear();
  },
  'a feature written before it': (access, clear) => {
    access.updateFeature('a', { properties: { n: 10 } });
    clear();
  },
  'IDs written again after it, nothing written before': (access, clear) => {
    clear();
    access.createLayer(layer('L'));
    access.createFeature(point('a', 11));
  },
  'IDs written before it and again after it': (access, clear) => {
    access.createFeature(point('c', 3));
    clear();
    access.createLayer(layer('L'));
    access.createFeatures([point('c', 12), point('a', 13)]);
  },
  'a clear of the layer and more writes before it': (access, clear) => {
    access.clear();
    access.createLayer(layer('L'));
    access.createFeature(point('d', 4));
    clear();
    access.createLayer(layer('L'));
    access.createFeature(point('a', 14));
  },
};

for (const read of [true, false]) {
  describe(`a clear written directly, the features ${read ? '' : 'not '}read before`, () => {
    for (const [name, work] of Object.entries(WORK)) {
      it(`tells as the clear of the layer does: ${name}`, () => {
        const direct = scene(read);
        direct.one.access.transact(() => work(direct.one.access, () => direct.store.clear()));
        const own = scene(read);
        own.one.access.transact(() => work(own.one.access, () => own.one.access.clear()));

        expect(direct.one.told).toEqual(own.one.told);
        expect(direct.other.told).toEqual(own.other.told);
        // The two instances tell the same, but for the values of a feature written before
        expect(withoutValues(direct.one.told)).toEqual(withoutValues(direct.other.told));

        const deleted = direct.one.told.filter((line) => line.startsWith('feature.deleted'));
        expect(withoutValues(deleted).sort()).toEqual(['feature.deleted a', 'feature.deleted b']);
        const after = [...direct.store.listLayers()].length > 0;
        const created = direct.one.told.filter((line) => line.startsWith('feature.created'));
        expect(created.length > 0).toBe(after);
        for (const line of created) {
          const [, id, n] = line.split(' ');
          expect(direct.one.access.getFeature(id)?.properties.n).toBe(Number(n));
        }
      });
    }

    it('tells the same in a transaction opened on the Store', () => {
      const { store, one, other } = scene(read);
      store.transact(() => {
        one.access.createFeature(point('c', 3));
        store.clear();
        // Another instance than the one that wrote before it
        other.access.createLayer(layer('L'));
        other.access.createFeature(point('a', 20));
      }, 'local');
      expect(one.told).toEqual(other.told);
      expect(one.told).toContain('feature.deleted a 1');
      expect(one.told).toContain('feature.created a 20');
      expect(one.told).toContain('document.changed reset true [a] [] [a,b]');
      expect(one.told.some((line) => line.includes(' c'))).toBe(false);
    });
  });
}

describe('onClearing', () => {
  it('calls each listener while the rows are there, isolated from the errors of the others', () => {
    const { store } = scene(false);
    const seen: number[] = [];
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      onClearing(store.tables, () => {
        throw new Error('of a listener');
      });
      const stop = onClearing(store.tables, () => {
        seen.push(store.tables.getRowRef('a') === undefined ? 0 : 1);
      });
      store.clear();
      expect(seen).toEqual([1]);
      expect(error).toHaveBeenCalledTimes(1);
      expect([...store.listLayers()]).toEqual([]);
      stop();
      store.clear();
      expect(seen).toEqual([1]);
    } finally {
      error.mockRestore();
    }
  });

  it('refuses tables that are not those of a built-in Store', () => {
    expect(() => onClearing({}, () => {})).toThrow(/createStore/);
  });
});
