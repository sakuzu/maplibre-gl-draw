// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a clear of the layer over the Store in a transaction of the instance tells, when the same
 * transaction writes some of its IDs again, as a clear written to the Store directly tells it:
 *
 * - Every feature it took out is told as deleted, with the values it had before the transaction,
 *   and one written again is told as deleted and created, not as updated
 * - Every layer and group it took out is told as deleted, and one written again as deleted and
 *   created, not as updated, the deleted ones first
 */

import { describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import type { Feature, Group, Layer } from '../../store/types.js';
import type { DocumentChange } from '../events.js';
import { createDocumentAccess } from './document-access.js';
import { connectStoreEvents, createEventHub } from './events.js';

/** A layer, by its ID */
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

/** A point of the layer `L`, with the attributes given */
function point(id: string, properties: Record<string, unknown>, groupId?: string): Feature {
  return {
    id,
    type: 'Point',
    geometry: { type: 'Point', coordinates: [0.5, 0.5] },
    properties,
    layerId: 'L',
    groupId,
    style: {},
    visible: true,
    locked: false,
  };
}

/**
 * The layer over a built-in Store holding the layers `L` and `M`, the group `g` of `a` and the
 * points `a` and `b` in `L`, with the events of an instance followed
 */
function document(store: Store = createStore()) {
  const access = createDocumentAccess(store);
  access.createLayer(layer('L'));
  access.createLayer(layer('M'));
  access.createFeature(point('a', { n: 1 }));
  access.createGroupInFrontOf(
    { id: 'g', layerId: 'L', name: 'g', visible: true, locked: false } as Group,
    'a',
  );
  access.moveFeatures(['a'], { kind: 'group', groupId: 'g' });
  expect(access.getFeature('a')?.groupId).toBe('g');
  access.createFeature(point('b', { n: 2 }));
  access.setMetadata({ title: 'kept' });
  access.createFile({ id: 'f', mimeType: 'image/png', dataURL: 'data:image/png;base64,AA==' });
  const hub = createEventHub();
  connectStoreEvents(hub, access);
  const told: string[] = [];
  const deleted: Feature[] = [];
  hub.on('feature.deleted', ({ feature }) => {
    told.push(`feature.deleted ${feature.id}`);
    deleted.push(feature);
  });
  hub.on('feature.created', ({ feature }) => told.push(`feature.created ${feature.id}`));
  hub.on('feature.updated', ({ feature }) => told.push(`feature.updated ${feature.id}`));
  for (const name of ['layer.created', 'layer.updated', 'layer.deleted'] as const) {
    hub.on(name, ({ layer: told_ }) => told.push(`${name} ${told_.id}`));
  }
  for (const name of ['group.created', 'group.updated', 'group.deleted'] as const) {
    hub.on(name, ({ group }) => told.push(`${name} ${group.id}`));
  }
  const changes: DocumentChange[] = [];
  hub.on('document.changed', (change) => changes.push(change));
  return { store, access, told, deleted, changes };
}

describe('a clear in a transaction of the instance that writes IDs again', () => {
  it('tells what it took out as deleted, and what it wrote again as created', () => {
    const { access, told, deleted, changes } = document();
    access.transact(() => {
      access.clear();
      access.createLayer(layer('L'));
      access.createFeature(point('a', { n: 10 }));
      access.setMetadata({ title: 'kept' });
      access.createFile({ id: 'f', mimeType: 'image/png', dataURL: 'data:image/png;base64,AA==' });
    }, 'load');
    expect(changes).toHaveLength(1);
    const [change] = changes;
    expect(change.reset).toBe(true);
    expect(change.features.deleted.toArray().sort()).toEqual(['a', 'b']);
    expect(change.features.created.toArray()).toEqual(['a']);
    expect(change.features.updated.toArray()).toEqual([]);
    expect(change.layers?.deleted?.map((gone) => gone.id).sort()).toEqual(['L', 'M']);
    expect(change.layers?.created?.map((made) => made.id)).toEqual(['L']);
    expect(change.layers?.updated ?? []).toEqual([]);
    expect(change.groups?.deleted?.map((gone) => gone.id)).toEqual(['g']);
    // The metadata and the files written again are told against what was there before
    expect(change.metadata).toMatchObject({
      metadata: { title: 'kept' },
      previous: { title: 'kept' },
    });
    expect(change.files?.deleted?.map((file) => file.id)).toEqual(['f']);
    expect(change.files?.created?.map((file) => file.id)).toEqual(['f']);
    // The features taken out are told first, with the values they had before
    expect(told.filter((entry) => entry.startsWith('feature.'))).toEqual([
      'feature.deleted a',
      'feature.deleted b',
      'feature.created a',
    ]);
    expect(deleted.find((feature) => feature.id === 'a')?.properties).toEqual({ n: 1 });
    expect(deleted.find((feature) => feature.id === 'a')?.groupId).toBe('g');
    expect(told).not.toContain('layer.updated L');
    expect(told).toContain('layer.deleted M');
    expect(told).toContain('group.deleted g');
    expect(access.getFeature('a')?.properties).toEqual({ n: 10 });
    expect(access.getFeature('b')).toBeUndefined();
  });

  it('tells the layers and groups it took out before those it wrote again', () => {
    const { access, told } = document();
    access.transact(() => {
      access.clear();
      access.createLayer(layer('L'));
      access.createFeature(point('a', { n: 10 }));
      access.createGroupInFrontOf(
        { id: 'g', layerId: 'L', name: 'g', visible: true, locked: false } as Group,
        'a',
      );
      access.moveFeatures(['a'], { kind: 'group', groupId: 'g' });
    }, 'load');
    // A listener that applies the events in the order they arrive keeps L and g
    expect(told.filter((entry) => entry.startsWith('layer.'))).toEqual([
      'layer.deleted L',
      'layer.deleted M',
      'layer.created L',
    ]);
    expect(told.filter((entry) => entry.startsWith('group.'))).toEqual([
      'group.deleted g',
      'group.created g',
    ]);
  });

  it('tells the values a feature has at the clear, after an earlier clear the Store refused', () => {
    const base = createStore();
    let refuse = true;
    const store: Store = {
      ...base,
      clear() {
        if (refuse) throw new Error('refused');
        return base.clear();
      },
    };
    const { access, deleted } = document(store);
    expect(() => access.transact(() => access.clear(), 'load')).toThrow('refused');
    refuse = false;
    access.transact(() => {
      access.deleteFeature('a');
      access.createFeature(point('a', { n: 5 }));
    }, 'local');
    deleted.length = 0;
    access.transact(() => access.clear(), 'load');
    expect(deleted.find((feature) => feature.id === 'a')?.properties).toEqual({ n: 5 });
  });

  it('tells the same as a clear written to the Store directly with the same writes', () => {
    const own = document();
    own.access.transact(() => {
      own.access.clear();
      own.access.createLayer(layer('L'));
      own.access.createFeature(point('a', { n: 10 }));
    }, 'load');
    const direct = document();
    direct.store.transact(() => {
      direct.store.clear();
      direct.store.createLayer(layer('L') as Parameters<Store['createLayer']>[0]);
    }, 'remote');
    direct.access.transact(() => direct.access.createFeature(point('a', { n: 10 })), 'load');
    const deletedOf = (told: string[]) => told.filter((entry) => entry.includes('.deleted'));
    expect(deletedOf(own.told).sort()).toEqual(deletedOf(direct.told).sort());
  });
});
