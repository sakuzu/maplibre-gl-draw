// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for a replacement of the whole document written in parts (`clear` in the first part of an
 * operation, the new document in the parts after it), written to the Store directly
 *
 * - The selection, the features being edited and the items this client hides keep, until the
 *   operation ends, what a later part writes again with its ID, and let go only of what no part
 *   wrote again; the selection tells no change between the parts
 * - The vertex selection ends in the part with `reset`, even when that part writes its feature
 *   again
 * - A replacement in one transaction lets go at once, as before
 * - A deletion written to the Store directly in parts, without `reset`, leaves the state of this
 *   client part by part, as before
 * - An operation its writer does not close ends at a change with `reset` of another operation,
 *   letting go of what it did not write again, and when the instance is destroyed
 *   (`releaseOpenOperations`); the deletions the parts of an operation of the instance noted end
 *   at a change with `reset` of another operation as well
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub, rowWrites } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { Feature, Layer } from '../model.js';
import { createDrawOnEngine } from './create-draw.js';
import { createDocumentAccess } from './document-access.js';
import { createEngine } from './engine.js';

const draws: Draw[] = [];

afterEach(() => {
  for (const draw of draws.splice(0)) draw.destroy();
  vi.useRealTimers();
});

/** A layer of the Store, by its ID */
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

/** A point of the layer `L` */
function point(id: string): Feature {
  return {
    id,
    type: 'Point',
    geometry: { type: 'Point', coordinates: [0.5, 0.5] },
    properties: {},
    layerId: 'L',
    groupId: undefined,
    style: {},
    visible: true,
    locked: false,
  };
}

/** A line of the layer `L`, of three vertices */
function line(id: string): Feature {
  return {
    ...point(id),
    type: 'LineString',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    },
  };
}

/** Writes the layer `L` (unless it is there) and the features given, to the Store directly */
function writeAgain(store: Store, features: readonly Feature[]): void {
  if (!store.getLayer('L')) store.createLayer(layer('L'));
  const rows = rowWrites(store);
  for (const feature of features) rows.createFeature(feature);
}

/** An instance over a built-in Store that holds the layer `L` and the features given */
function instance(features: readonly Feature[] = ['a', 'b'].map(point)) {
  vi.useFakeTimers();
  const store = createStore();
  const engine = createEngine(createMapStub().map, { store }, { deferDefaultMode: true });
  const draw = createDrawOnEngine(engine, { store });
  engine.enterDefaultMode();
  draws.push(draw);
  store.transact(() => writeAgain(store, features), 'remote');
  return { store, draw };
}

/** The layer over a built-in Store that holds the layer `L` and the points `a` and `b` */
function layerOverStore() {
  vi.useFakeTimers();
  const store = createStore();
  store.transact(() => writeAgain(store, ['a', 'b'].map(point)), 'remote');
  return { store, document: createDocumentAccess(store) };
}

/** One part of an operation, written to the Store directly */
function part(store: Store, operationId: number, more: boolean, fn: () => void = () => {}): void {
  store.transact(fn, 'remote', { operationId, hasMoreParts: more });
}

/** The state of this client the tests hold IDs in */
const KINDS = [
  {
    name: 'the selection',
    hold: (draw: Draw, ids: string[]) => draw.selection.set('feature', ids),
    held: (draw: Draw) => draw.selection.get().ids.toArray(),
  },
  {
    name: 'the features being edited',
    hold: (draw: Draw, ids: string[]) => draw.editingFeatures.add(ids),
    held: (draw: Draw) => draw.editingFeatures.get().toArray(),
  },
  {
    name: 'the items this client hides',
    hold: (draw: Draw, ids: string[]) => draw.hidden.addMany(ids),
    held: (draw: Draw) => draw.hidden.list().toArray(),
  },
] as const;

describe('a replacement of the whole document written in parts to the Store', () => {
  describe.each(KINDS)('$name', ({ hold, held }) => {
    it.each([
      { again: ['a'], kept: ['a'] },
      { again: [], kept: [] },
      { again: ['a', 'b'], kept: ['a', 'b'] },
    ])(
      'keeps until the operation ends what a later part writes again ($again), and lets go of the rest',
      ({ again, kept }) => {
        const { store, draw } = instance();
        hold(draw, ['a', 'b']);
        const operationId = store.newOperationId();
        part(store, operationId, true, () => store.clear());
        expect(held(draw)).toEqual(['a', 'b']);
        part(store, operationId, true, () => writeAgain(store, again.map(point)));
        expect(held(draw)).toEqual(['a', 'b']);
        part(store, operationId, false);
        expect(held(draw)).toEqual(kept);
      },
    );
  });

  it('tells no change of the selection between the parts, and one at the end for what was not written again', () => {
    const { store, draw } = instance();
    draw.selection.set('feature', ['a', 'b']);
    const told: string[][] = [];
    draw.on('selection.changed', () => told.push(draw.selection.get().ids.toArray()));
    const operationId = store.newOperationId();
    part(store, operationId, true, () => store.clear());
    part(store, operationId, true, () => writeAgain(store, [point('a')]));
    expect(told).toEqual([]);
    part(store, operationId, false);
    expect(told).toEqual([['a']]);
  });

  it('tells no change of the selection when every ID held is written again', () => {
    const { store, draw } = instance();
    draw.selection.set('feature', ['a', 'b']);
    const told = vi.fn();
    draw.on('selection.changed', told);
    const operationId = store.newOperationId();
    part(store, operationId, true, () => store.clear());
    part(store, operationId, false, () => writeAgain(store, [point('a'), point('b')]));
    expect(told).not.toHaveBeenCalled();
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
  });

  it('ends the vertex selection in the part with reset, even when that part writes its feature again', () => {
    const { store, draw } = instance([line('ln')]);
    draw.selection.set('feature', ['ln']);
    draw.vertexSelection.set('ln', [{ ring: 0, index: 1 }]);
    expect(draw.vertexSelection.get()).not.toBeNull();
    const operationId = store.newOperationId();
    part(store, operationId, true, () => {
      store.clear();
      writeAgain(store, [line('ln')]);
    });
    expect(draw.vertexSelection.get()).toBeNull();
    // The selection of the feature is kept
    expect(draw.selection.get().ids.toArray()).toEqual(['ln']);
    part(store, operationId, false);
    expect(draw.selection.get().ids.toArray()).toEqual(['ln']);
  });

  it('lets go at once in a replacement written in one transaction, as before', () => {
    const { store, draw } = instance();
    draw.selection.set('feature', ['a', 'b']);
    store.transact(() => {
      store.clear();
      writeAgain(store, [point('a')]);
    }, 'remote');
    expect(draw.selection.get().ids.toArray()).toEqual(['a']);
  });
});

describe('a deletion written in parts to the Store without reset', () => {
  it('leaves the state of this client part by part, as before', () => {
    const { store, draw } = instance(['a', 'b', 'c'].map(point));
    draw.selection.set('feature', ['a', 'b', 'c']);
    draw.hidden.add('c');
    const rows = rowWrites(store);
    const operationId = store.newOperationId();
    part(store, operationId, true, () => rows.deleteFeature('b'));
    expect(draw.selection.get().ids.toArray()).toEqual(['a']);
    part(store, operationId, true, () => rows.deleteFeature('c'));
    expect(draw.hidden.list().toArray()).toEqual([]);
    part(store, operationId, false);
    expect(draw.selection.get().ids.toArray()).toEqual(['a']);
  });
});

describe('an operation that does not end', () => {
  it('ends at a replacement of another operation in one transaction', () => {
    const { store, draw } = instance(['a', 'b', 'c'].map(point));
    draw.selection.set('feature', ['a', 'b', 'c']);
    const left = store.newOperationId();
    part(store, left, true, () => store.clear());
    part(store, left, true, () => writeAgain(store, [point('a'), point('b')]));
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c']);
    // Another writer replaces the whole document, writing `a` and `b` again
    store.transact(() => {
      store.clear();
      writeAgain(store, [point('a'), point('b')]);
    }, 'remote');
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
    // The operation left open is no longer marked: what a later part of it deletes leaves at once
    part(store, left, true, () => rowWrites(store).deleteFeature('b'));
    expect(draw.selection.get().ids.toArray()).toEqual(['a']);
  });

  it('ends at the first part of a replacement of another operation written in parts', () => {
    const { store, draw } = instance(['a', 'b', 'c'].map(point));
    draw.hidden.addMany(['a', 'b', 'c']);
    const left = store.newOperationId();
    part(store, left, true, () => store.clear());
    expect(draw.hidden.list().toArray()).toEqual(['a', 'b', 'c']);
    // The operation left open wrote nothing again: what it took out is let go of as it ends,
    // before the replacement after it writes `a` and `b` anew
    const next = store.newOperationId();
    part(store, next, true, () => store.clear());
    expect(draw.hidden.list().toArray()).toEqual([]);
    part(store, next, false, () => writeAgain(store, [point('a'), point('b')]));
    expect(draw.hidden.list().toArray()).toEqual([]);
  });

  it('ends when the instance is destroyed (its open operations released)', () => {
    const { store, document } = layerOverStore();
    document.setSelection('feature', ['a', 'b']);
    const left = store.newOperationId();
    part(store, left, true, () => store.clear());
    part(store, left, true, () => writeAgain(store, [point('a'), point('b')]));
    expect(document.getSelection().ids.toArray()).toEqual(['a', 'b']);
    document.releaseOpenOperations();
    // No longer marked: what a later part deletes leaves at once
    part(store, left, true, () => rowWrites(store).deleteFeature('b'));
    expect(document.getSelection().ids.toArray()).toEqual(['a']);
  });

  it('ends the deletions an operation of the instance noted at a replacement of another operation', () => {
    const { store, document } = layerOverStore();
    document.setLocallyHidden('a', true);
    document.setLocallyHidden('b', true);
    // A part of an operation of the instance deletes `a`: it stays hidden until the end
    const own = store.newOperationId();
    document.transact(() => document.deleteFeature('a'), 'local', {
      operationId: own,
      hasMoreParts: true,
    });
    expect([...document.listHidden()]).toEqual(['a', 'b']);
    // Another writer replaces the whole document in parts: the operation of the instance ends,
    // and `a`, which it deleted, is let go of; `b` is kept to the end of the replacement
    const next = store.newOperationId();
    part(store, next, true, () => store.clear());
    expect([...document.listHidden()]).toEqual(['b']);
    part(store, next, false, () => writeAgain(store, [point('a'), point('b')]));
    expect([...document.listHidden()]).toEqual(['b']);
    // The last part of the operation of the instance, after the replacement, lets go of nothing
    document.transact(() => {}, 'local', { operationId: own });
    expect([...document.listHidden()]).toEqual(['b']);
  });
});
