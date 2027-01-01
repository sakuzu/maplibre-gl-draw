// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests of the layer that stands for an active layer that is gone, on a whole instance
 *
 * - It is the layer at the back, the first of `layers.list()`, whatever order the layers were
 *   created in, and stays active once it is asked for
 * - The entries of the stacking order that are not layers are passed over, and a layer the order
 *   does not name comes last
 * - A new feature goes into it
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import { createDraw } from './create-draw.js';

let store: Store;
let draw: Draw;

/** An instance with the layers a, b and c, created in that order, and b active */
beforeEach(() => {
  store = createStore();
  draw = createDraw(createMapStub().map, { store, initDefaultLayer: false });
  draw.layers.createMany([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  draw.layers.setActive('b');
});

afterEach(() => {
  draw.destroy();
});

describe('the layer that stands for an active layer deleted', () => {
  it('is the one at the back, not the first one created', async () => {
    draw.layers.reorder(['c', 'b', 'a']);
    await draw.layers.delete('b');
    expect(draw.layers.list().map((layer) => layer.id)).toEqual(['c', 'a']);
    expect(draw.layers.getActive()?.id).toBe('c');
    const made = draw.features.create({
      type: 'Point',
      geometry: { type: 'Point', coordinates: [1, 2] },
    });
    expect(made?.layerId).toBe('c');
  });

  it('stays active when the order changes after it was asked for', async () => {
    draw.layers.reorder(['c', 'b', 'a']);
    await draw.layers.delete('b');
    expect(draw.layers.getActive()?.id).toBe('c');
    draw.layers.reorder(['a', 'c']);
    expect(draw.layers.getActive()?.id).toBe('c');
  });

  it('is a layer when the entry at the back is not one', async () => {
    store.setLayerOrder(['outside', 'c', 'b', 'a']);
    await draw.layers.delete('b');
    expect(draw.layers.getActive()?.id).toBe('c');
  });

  it('is a layer of the order before one the order does not name, and that one when it names none', async () => {
    store.setLayerOrder(['c']);
    await draw.layers.delete('b');
    expect(draw.layers.list().map((layer) => layer.id)).toEqual(['c', 'a']);
    expect(draw.layers.getActive()?.id).toBe('c');
    store.setLayerOrder([]);
    await draw.layers.delete('c');
    expect(draw.layers.getActive()?.id).toBe('a');
  });
});
