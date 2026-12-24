// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the clear of the whole document through the layer over the Store
 *
 * - `clear` clears the document as the `clear` of the Store does, told as one change with `reset`;
 *   the features the layer keeps made are let go of, so that a feature written again with its ID
 *   in the same transaction is read with its new values, and one not written again is not read
 * - `clear` drops what the writes before it in the same transaction made in the change being
 *   built, which tells only what was there before the transaction as taken out
 * - `clear` writes nothing while read-only
 */

import { describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Feature, Layer, StoreChange } from '../../store/types.js';
import { createDocumentAccess } from './document-access.js';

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
function point(id: string, properties: Record<string, unknown>): Feature {
  return {
    id,
    type: 'Point',
    geometry: { type: 'Point', coordinates: [0.5, 0.5] },
    properties,
    layerId: 'L',
    groupId: undefined,
    style: {},
    visible: true,
    locked: false,
  };
}

/** The layer over a built-in Store that holds the layer `L` and the points `a` and `b` */
function document() {
  const store = createStore();
  const access = createDocumentAccess(store);
  access.createLayer(layer('L'));
  access.createFeature(point('a', { n: 1 }));
  access.createFeature(point('b', { n: 2 }));
  return { store, access };
}

describe('the clear of the layer over the Store', () => {
  it('clears the whole document, told as one change with reset', () => {
    const { store, access } = document();
    access.setMetadata({ title: 'before' });
    const told: StoreChange[] = [];
    access.subscribe((change) => told.push(change));
    expect(access.clear()).toBe(true);
    expect(store.listLayers()).toEqual([]);
    expect(access.getFeature('a')).toBeUndefined();
    expect(access.getMetadata()).toEqual({});
    expect(told).toHaveLength(1);
    expect(told[0].reset).toBe(true);
  });

  it('lets go of the features kept made: one written again in the same transaction is read anew', () => {
    const { access } = document();
    // Both are read, and kept made
    expect(access.getFeature('a')?.properties).toEqual({ n: 1 });
    expect(access.getFeature('b')?.properties).toEqual({ n: 2 });
    access.transact(() => {
      access.clear();
      expect(access.getFeature('a')).toBeUndefined();
      expect(access.hasFeature('b')).toBe(false);
      access.createLayer(layer('L'));
      access.createFeature(point('a', { n: 10 }));
      expect(access.getFeature('a')?.properties).toEqual({ n: 10 });
      expect(access.getFeature('b')).toBeUndefined();
    });
    expect(access.getFeature('a')?.properties).toEqual({ n: 10 });
    expect(access.getFeature('b')).toBeUndefined();
    expect(access.listFeatures().map((feature) => feature.id)).toEqual(['a']);
  });

  it('tells no write made before it in the same transaction', () => {
    const { access } = document();
    const told: StoreChange[] = [];
    access.subscribe((change) => told.push(change));
    access.transact(() => {
      access.createFeature(point('x', {}));
      access.updateFeature('a', { properties: { n: 5 } });
      access.clear();
      access.createLayer(layer('L'));
      access.createFeature(point('a', { n: 10 }));
    });
    expect(told).toHaveLength(1);
    const [change] = told;
    expect(change.reset).toBe(true);
    expect(change.features?.created?.map((feature) => feature.id)).toEqual(['a']);
    expect(change.features?.updated ?? []).toEqual([]);
    expect(change.layers?.created?.map((created) => created.id)).toEqual(['L']);
    expect(access.getFeature('x')).toBeUndefined();
  });

  it('writes nothing while read-only', () => {
    const { store, access } = document();
    access.setReadOnly(true);
    expect(access.clear()).toBe(false);
    expect(store.getLayer('L')).toBeDefined();
    expect(access.getFeature('a')?.properties).toEqual({ n: 1 });
  });
});
