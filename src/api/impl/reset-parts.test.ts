// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for a replacement of the whole document written in parts (`clear` in the first part of an
 * operation, the new document in the parts after it), and for the other operations written in
 * parts, as the state of this client follows them: the selection of features, of groups and of
 * layers, the features being edited and the items this client hides
 *
 * - What a later part writes again is kept until the operation ends; what no part wrote again is
 *   let go of at its end, and no change of the selection is told between the parts
 * - A replacement in one transaction makes the state agree with the document at once: what it
 *   wrote again that cannot be seen leaves the selection
 * - The vertex selection ends in the part with `reset`
 * - What an operation in parts deletes is let go of at the end of that operation, whoever wrote
 *   it; what another write deletes between the parts, at the end of that write
 * - What a part writes again that cannot be seen leaves the selection in that part
 * - The selection holds IDs: a feature created again with another reference is held by it, and
 *   `has`, `add`, the rows drawn and the rows Delete deletes agree
 * - The selection a box selection gives back lets go of what left the document, and is given back
 *   when a part of a replacement stops the box selection, without what cannot be seen
 * - An operation left open ends at a change with `reset` of another operation: what no part of
 *   the new replacement writes again is let go of at the end of that replacement (at once when it
 *   is one transaction); the destruction of the instance drops the operations without letting go
 * - The work of a replacement in parts of a document whose features are all selected, per
 *   feature, does not grow with the features
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DragNormalizedEvent } from '../../dispatcher/types.js';
import type { EngineModeContext } from '../../modes/handler.js';
import { handleEscapeShortcut } from '../../modes/select/shortcut-handler.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { FeatureRowField, NewRows, Store } from '../../store/built-in/types.js';
import type { InstanceDocument } from '../../store/document-access.js';
import {
  countsOf,
  createCountingStore,
  createMapStub,
  createSyntheticInput,
  expectNotProportional,
  rowWrites,
  testTimeout,
  workDuring,
} from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { Plugin } from '../extension/plugin.js';
import type { Feature, IdSet, Layer } from '../model.js';
import { createIdSet } from '../model.js';
import { createDrawOnEngine } from './create-draw.js';
import { createDocumentAccess } from './document-access.js';
import type { Engine } from './engine.js';
import { createEngine } from './engine.js';
import { RowIdSet } from './row-id-set.js';

const draws: Draw[] = [];

afterEach(() => {
  for (const draw of draws.splice(0)) draw.destroy();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------------------------
// The document

/** A layer of the Store, by its ID */
function layer(id: string, visible = true): Layer {
  return {
    id,
    name: id,
    visible,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  } as Layer;
}

/** A point of a layer, at a place */
function pointAt(id: string, at: [number, number], extra: Partial<Feature> = {}): Feature {
  return {
    id,
    type: 'Point',
    geometry: { type: 'Point', coordinates: at },
    properties: {},
    layerId: 'L',
    groupId: undefined,
    style: {},
    visible: true,
    locked: false,
    ...extra,
  };
}

/** A point of the layer `L` */
function point(id: string, extra: Partial<Feature> = {}): Feature {
  return pointAt(id, [0.5, 0.5], extra);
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

/** The kind of the items a state holds */
type ItemKind = 'feature' | 'group' | 'layer';

/** The order keys of the groups the tests write */
const GROUP_KEYS = ['a1', 'a2', 'a3', 'a4'];

/**
 * Writes the layer `L` (unless it is there) and items of a kind, to the Store directly: features
 * and groups of the layer `L`, or layers
 */
function writeItems(store: Store, kind: ItemKind, ids: readonly string[], visible = true): void {
  if (!store.getLayer('L')) store.createLayer(layer('L'));
  ids.forEach((id, i) => {
    if (kind === 'layer') store.createLayer(layer(id, visible));
    else if (kind === 'group') {
      store.createGroup({
        id,
        layerId: 'L',
        name: id,
        visible,
        locked: false,
        orderKey: GROUP_KEYS[i],
      });
    } else rowWrites(store).createFeature(point(id, { visible }));
  });
}

/** Writes the layer `L` (unless it is there) and the features given, to the Store directly */
function writeAgain(store: Store, features: readonly Feature[]): void {
  if (!store.getLayer('L')) store.createLayer(layer('L'));
  const rows = rowWrites(store);
  for (const feature of features) rows.createFeature(feature);
}

/** Deletes an item of a kind, to the Store directly */
function deleteItem(store: Store, kind: ItemKind, id: string): void {
  if (kind === 'layer') store.deleteLayer(id);
  else if (kind === 'group') store.deleteGroup(id);
  else rowWrites(store).deleteFeature(id);
}

/** Writes the layer `L` (unless it is there) and items of a kind, through the layer over the Store */
function writeItemsIn(document: InstanceDocument, kind: ItemKind, ids: readonly string[]): void {
  if (!document.getLayer('L')) document.createLayer(layer('L'));
  for (const id of ids) {
    if (kind === 'layer') document.createLayer(layer(id));
    else if (kind === 'group') {
      document.createGroup({ id, layerId: 'L', name: id, visible: true, locked: false });
    } else document.createFeature(point(id));
  }
}

/** Deletes an item of a kind through the layer over the Store */
function deleteItemIn(document: InstanceDocument, kind: ItemKind, id: string): void {
  if (kind === 'layer') document.deleteLayer(id);
  else if (kind === 'group') document.deleteGroup(id);
  else document.deleteFeature(id);
}

/** Hides an item of a kind by its own visible flag, to the Store directly */
function hideItem(store: Store, kind: ItemKind, id: string): void {
  if (kind === 'layer') store.updateLayer(id, { visible: false });
  else if (kind === 'group') store.updateGroup(id, { visible: false });
  else rowWrites(store).updateFeature(id, { visible: false });
}

/** An instance over a built-in Store that holds the layer `L` and the features given */
function instance(features: readonly Feature[] = ['a', 'b'].map((id) => point(id))) {
  return instanceOver((store) => writeAgain(store, features));
}

/** An instance over a built-in Store that holds the layer `L` and items of a kind */
function instanceOf(kind: ItemKind, ids: readonly string[] = ['a', 'b', 'c']) {
  return instanceOver((store) => writeItems(store, kind, ids));
}

/** An instance over a built-in Store that `fill` writes */
function instanceOver(fill: (store: Store) => void) {
  vi.useFakeTimers();
  const store = createStore();
  const engine = createEngine(createMapStub().map, { store }, { deferDefaultMode: true });
  const draw = createDrawOnEngine(engine, { store });
  engine.enterDefaultMode();
  draws.push(draw);
  store.transact(() => fill(store), 'remote');
  return { store, draw, engine, document: engine.context.store };
}

/** The layer over a built-in Store that holds the layer `L` and the points `a` and `b` */
function layerOverStore() {
  vi.useFakeTimers();
  const store = createStore();
  store.transact(
    () =>
      writeAgain(
        store,
        ['a', 'b'].map((id) => point(id)),
      ),
    'remote',
  );
  return { store, document: createDocumentAccess(store) };
}

/** One part of an operation, written to the Store directly */
function part(store: Store, operationId: number, more: boolean, fn: () => void = () => {}): void {
  store.transact(fn, 'remote', { operationId, hasMoreParts: more });
}

/** The IDs of the rows of the selection of features, as they are drawn */
function drawnOf(draw: Draw, document: InstanceDocument): string[] {
  const tables = document.getTables();
  return Array.from(document.rowsOfFeatureSet(draw.selection.get().ids), (ref) =>
    String(tables.getRowId(ref)),
  ).sort();
}

/** A Shift-drag event at a position, of a drag that starts at `from`, through the input router */
function shiftDrag(
  engine: Engine,
  type: DragNormalizedEvent['type'],
  from: [number, number],
  lngLat: [number, number],
): void {
  const point = engine.map.project(lngLat);
  const start = engine.map.project(from);
  engine.inputRouter.dispatch({
    type,
    point: { x: point.x, y: point.y },
    lngLat: { lng: lngLat[0], lat: lngLat[1] },
    originalEvent: {} as MouseEvent,
    modifiers: { shift: true, ctrl: false, alt: false, meta: false },
    dragStartPoint: { x: start.x, y: start.y },
    dragStartLngLat: { lng: from[0], lat: from[1] },
  });
}

/** The state of this client the tests hold IDs in, with the kind of the items each holds */
const KINDS = [
  {
    name: 'the selection of features',
    items: 'feature' as ItemKind,
    selects: true,
    hold: (draw: Draw, ids: string[]) => draw.selection.set('feature', ids),
    held: (draw: Draw) => draw.selection.get().ids.toArray(),
    heldIn: (document: InstanceDocument) => document.getSelection().ids.toArray(),
  },
  {
    name: 'the selection of groups',
    items: 'group' as ItemKind,
    selects: true,
    hold: (draw: Draw, ids: string[]) => draw.selection.set('group', ids),
    held: (draw: Draw) => draw.selection.get().ids.toArray(),
    heldIn: (document: InstanceDocument) => document.getSelection().ids.toArray(),
  },
  {
    name: 'the selection of layers',
    items: 'layer' as ItemKind,
    selects: true,
    hold: (draw: Draw, ids: string[]) => draw.selection.set('layer', ids),
    held: (draw: Draw) => draw.selection.get().ids.toArray(),
    heldIn: (document: InstanceDocument) => document.getSelection().ids.toArray(),
  },
  {
    name: 'the features being edited',
    items: 'feature' as ItemKind,
    selects: false,
    hold: (draw: Draw, ids: string[]) => draw.editingFeatures.add(ids),
    held: (draw: Draw) => draw.editingFeatures.get().toArray(),
    heldIn: (document: InstanceDocument) => [...document.getEditingIds()],
  },
  {
    name: 'the items this client hides',
    items: 'feature' as ItemKind,
    selects: false,
    hold: (draw: Draw, ids: string[]) => draw.hidden.addMany(ids),
    held: (draw: Draw) => draw.hidden.list().toArray(),
    heldIn: (document: InstanceDocument) => [...document.listHidden()],
  },
] as const;

/** The new rows of points of a layer (`L` by default), for a large document written as rows */
function pointRows(ids: readonly string[], layerId = 'L'): NewRows {
  const coordinates = new Float64Array(ids.length * 2);
  for (let i = 0; i < ids.length; i++) {
    coordinates[i * 2] = (i % 1_000) * 1e-3;
    coordinates[i * 2 + 1] = Math.floor(i / 1_000) * 1e-3;
  }
  const starts = Int32Array.from({ length: ids.length + 1 }, (_, i) => i);
  return {
    ids,
    fields: new Map<FeatureRowField, readonly unknown[]>([
      ['type', ids.map(() => 'Point')],
      ['parent', ids.map(() => layerId)],
      ['orderKey', ids.map((id) => `k${id}`)],
    ]),
    geometry: {
      types: new Uint8Array(ids.length),
      coordinates,
      valuesPerPosition: 2,
      partStarts: starts,
      ringStarts: starts,
      positionStarts: starts,
    },
  };
}

// ---------------------------------------------------------------------------------------------

describe('a replacement of the whole document written in parts to the Store', () => {
  describe.each(KINDS)('$name', ({ items, selects, hold, held }) => {
    it('keeps until the operation ends what a later part writes again, and lets go of the rest', () => {
      const { store, draw } = instanceOf(items);
      hold(draw, ['a', 'b', 'c']);
      const told = vi.fn();
      draw.on('selection.changed', told);
      const operationId = store.createOperationId();
      part(store, operationId, true, () => store.clear());
      expect(held(draw)).toEqual(['a', 'b', 'c']);
      part(store, operationId, true, () => writeItems(store, items, ['a']));
      expect(held(draw)).toEqual(['a', 'b', 'c']);
      expect(told).not.toHaveBeenCalled();
      part(store, operationId, false, () => writeItems(store, items, ['b']));
      expect(held(draw)).toEqual(['a', 'b']);
      expect(told).toHaveBeenCalledTimes(selects ? 1 : 0);
    });

    it('makes the state agree with the document at once in a replacement in one transaction', () => {
      const { store, draw } = instanceOf(items);
      hold(draw, ['a', 'b', 'c']);
      store.transact(() => {
        store.clear();
        writeItems(store, items, ['a']);
        // Written again, but not to be seen
        if (items === 'layer') store.createLayer(layer('b', false));
        else writeItems(store, items, ['b'], false);
      }, 'remote');
      expect(held(draw)).toEqual(selects ? ['a'] : ['a', 'b']);
    });

    it('lets go of what an operation in parts written to the Store directly deletes at its end', () => {
      const { store, draw } = instanceOf(items);
      hold(draw, ['a', 'b', 'c']);
      const operationId = store.createOperationId();
      part(store, operationId, true, () => deleteItem(store, items, 'b'));
      expect(held(draw)).toEqual(['a', 'b', 'c']);
      part(store, operationId, true, () => deleteItem(store, items, 'c'));
      expect(held(draw)).toEqual(['a', 'b', 'c']);
      part(store, operationId, false);
      expect(held(draw)).toEqual(['a']);
    });

    it('ends an operation left open at a replacement of another operation in one transaction', () => {
      const { store, draw } = instanceOf(items);
      hold(draw, ['a', 'b', 'c']);
      const left = store.createOperationId();
      part(store, left, true, () => store.clear());
      expect(held(draw)).toEqual(['a', 'b', 'c']);
      store.transact(() => {
        store.clear();
        writeItems(store, items, ['a', 'b']);
      }, 'remote');
      expect(held(draw)).toEqual(['a', 'b']);
    });

    it('ends an operation left open at a replacement in parts, which lets go at its end', () => {
      const { store, draw } = instanceOf(items);
      hold(draw, ['a', 'b', 'c']);
      const left = store.createOperationId();
      part(store, left, true, () => store.clear());
      const next = store.createOperationId();
      part(store, next, true, () => store.clear());
      expect(held(draw)).toEqual(['a', 'b', 'c']);
      part(store, next, false, () => writeItems(store, items, ['a', 'b']));
      expect(held(draw)).toEqual(['a', 'b']);
    });

    it.each([{ listening: false }, { listening: true }])(
      'keeps what an operation left open and a replacement in parts after it both write again (listening to deletions: $listening)',
      ({ listening }) => {
        const { store, draw } = instanceOf(items);
        if (listening) draw.on('feature.deleted', () => {});
        hold(draw, ['a', 'b', 'c']);
        const left = store.createOperationId();
        part(store, left, true, () => store.clear());
        part(store, left, true, () => writeItems(store, items, ['a', 'b']));
        const next = store.createOperationId();
        part(store, next, true, () => store.clear());
        expect(held(draw)).toEqual(['a', 'b', 'c']);
        part(store, next, true, () => writeItems(store, items, ['b']));
        part(store, next, false, () => writeItems(store, items, ['a']));
        expect(held(draw)).toEqual(['a', 'b']);
      },
    );
  });

  it('ends the vertex selection in the part with reset, even when that part writes its feature again', () => {
    const { store, draw } = instance([line('ln')]);
    draw.selection.set('feature', ['ln']);
    draw.vertexSelection.set('ln', [{ ring: 0, index: 1 }]);
    expect(draw.vertexSelection.get()).not.toBeNull();
    const operationId = store.createOperationId();
    part(store, operationId, true, () => {
      store.clear();
      writeAgain(store, [line('ln')]);
    });
    expect(draw.vertexSelection.get()).toBeNull();
    expect(draw.selection.get().ids.toArray()).toEqual(['ln']);
    part(store, operationId, false);
    expect(draw.selection.get().ids.toArray()).toEqual(['ln']);
  });

  describe.each(KINDS)('$name', ({ items, selects, hold, held }) => {
    it('keeps it through a clear of the layer over the Store in a part of an operation of the instance', () => {
      const { store, draw, document } = instanceOf(items);
      hold(draw, ['a', 'b', 'c']);
      const changes = vi.fn();
      draw.on('selection.changed', changes);
      const operationId = store.createOperationId();
      const ownPart = (more: boolean, fn: () => void) =>
        document.transact(fn, 'local', { operationId, hasMoreParts: more });
      ownPart(true, () => document.clear());
      expect(held(draw)).toEqual(['a', 'b', 'c']);
      ownPart(true, () => writeItemsIn(document, items, ['a']));
      expect(held(draw)).toEqual(['a', 'b', 'c']);
      expect(changes).not.toHaveBeenCalled();
      ownPart(false, () => {});
      expect(held(draw)).toEqual(['a']);
      expect(changes).toHaveBeenCalledTimes(selects ? 1 : 0);
    });
  });

  it('keeps the selection when the instance writes in the first and the last part of a transaction opened on the Store directly', () => {
    const { store, draw } = instance(['a', 'b', 'c'].map((id) => point(id)));
    draw.selection.set('feature', ['a', 'b', 'c']);
    const operationId = store.createOperationId();
    part(store, operationId, true, () => {
      store.clear();
      store.createLayer(layer('L'));
      draw.features.create({ id: 'a', type: 'Point', geometry: point('a').geometry, layerId: 'L' });
    });
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c']);
    part(store, operationId, false, () => {
      draw.features.create({ id: 'b', type: 'Point', geometry: point('b').geometry, layerId: 'L' });
    });
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
  });

  it('gives the IDs not written yet to the application, which cannot select them again', () => {
    const { store, draw } = instance(['a', 'b', 'c'].map((id) => point(id)));
    draw.selection.set('feature', ['a', 'b', 'c']);
    const operationId = store.createOperationId();
    part(store, operationId, true, () => store.clear());
    const { ids } = draw.selection.get();
    expect(ids.toArray()).toEqual(['a', 'b', 'c']);
    expect(ids.has('a')).toBe(true);
    expect(draw.features.get('a')).toBeUndefined();
    expect(() => draw.selection.add(['a'])).toThrow(expect.objectContaining({ code: 'notFound' }));
  });
});

describe('what a part writes again that cannot be seen', () => {
  it('leaves the selection in that part, and is not deleted with it', async () => {
    const { store, draw } = instance(['a', 'b', 'c'].map((id) => point(id)));
    draw.selection.set('feature', ['a', 'b', 'c']);
    const operationId = store.createOperationId();
    part(store, operationId, true, () => store.clear());
    part(store, operationId, true, () =>
      writeAgain(store, [point('a', { visible: false }), point('b')]),
    );
    expect(draw.selection.get().ids.toArray()).toEqual(['b', 'c']);
    const deleted = draw.selection.delete();
    await vi.runAllTimersAsync();
    await deleted;
    expect(draw.features.get('a')).toBeDefined();
    expect(draw.features.get('b')).toBeUndefined();
    expect(draw.features.get('c')).toBeUndefined();
  });

  it('leaves the selection when its layer is hidden between the parts', () => {
    const { store, draw } = instance(['a', 'b', 'c'].map((id) => point(id)));
    draw.selection.set('feature', ['a', 'b', 'c']);
    const operationId = store.createOperationId();
    part(store, operationId, true, () => store.clear());
    part(store, operationId, true, () => {
      store.createLayer(layer('M'));
      writeAgain(store, [point('a'), point('b', { layerId: 'M' })]);
    });
    draw.layers.update('M', { visible: false });
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'c']);
    part(store, operationId, false, () => writeAgain(store, [point('c')]));
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'c']);
  });

  it('leaves the selection of groups when a part moves a group selected into a hidden layer', () => {
    const { store, draw } = instanceOf('group', ['a', 'b']);
    draw.selection.set('group', ['a', 'b']);
    const operationId = store.createOperationId();
    part(store, operationId, true, () => store.clear());
    part(store, operationId, true, () => {
      writeItems(store, 'group', ['a', 'b']);
      store.createLayer(layer('H', false));
    });
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
    part(store, operationId, false, () => store.updateGroup('a', { layerId: 'H' }));
    expect(draw.selection.get().ids.toArray()).toEqual(['b']);
  });
});

describe('a feature selected deleted and created again', () => {
  it('in a later part of a replacement: has, add, the rows drawn and the rows Delete deletes agree', async () => {
    const { store, draw, document } = instance(['a', 'b', 'c'].map((id) => point(id)));
    draw.selection.set('feature', ['a', 'b', 'c']);
    const operationId = store.createOperationId();
    part(store, operationId, true, () => store.clear());
    part(store, operationId, true, () => writeAgain(store, [point('a'), point('b')]));
    // Deleted in a part, then created again after another row
    part(store, operationId, true, () => rowWrites(store).deleteFeature('a'));
    part(store, operationId, true, () => writeAgain(store, [point('z'), point('a')]));
    const { ids } = draw.selection.get();
    expect(ids.has('a')).toBe(true);
    expect(ids.has('z')).toBe(false);
    expect(drawnOf(draw, document)).toEqual(['a', 'b']);
    expect(draw.selection.add(['a'])).toBe(false);
    expect(draw.selection.add(['z'])).toBe(true);
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c', 'z']);
    expect(drawnOf(draw, document)).toEqual(['a', 'b', 'z']);
    const deleted = draw.selection.delete();
    await vi.runAllTimersAsync();
    await deleted;
    expect(['a', 'b', 'z'].map((id) => draw.features.get(id))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    part(store, operationId, false, () => writeAgain(store, [point('c')]));
    expect(draw.features.get('c')).toBeDefined();
  });

  it('stays selected when an operation in parts without reset deletes it and creates it again', () => {
    const { store, draw, document } = instance(['a', 'b'].map((id) => point(id)));
    draw.selection.set('feature', ['a', 'b']);
    const operationId = store.createOperationId();
    part(store, operationId, true, () => rowWrites(store).deleteFeature('a'));
    expect(drawnOf(draw, document)).toEqual(['b']);
    part(store, operationId, true, () => writeAgain(store, [point('z')]));
    part(store, operationId, false, () => writeAgain(store, [point('a')]));
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
    expect(drawnOf(draw, document)).toEqual(['a', 'b']);
  });

  it('with another reference, the reference of one of them given to a new row: has, add, the rows drawn and the rows Delete deletes agree', async () => {
    const { store, draw, document } = instance(['a', 'b', 'c'].map((id) => point(id)));
    draw.selection.set('feature', ['a', 'b', 'c']);
    const before = ['a', 'b', 'c'].map((id) => document.getTables().getRowRef(id));
    // An operation left open takes them out; a replacement after it ends it, and the references
    // of the rows taken out are given again
    const left = store.createOperationId();
    part(store, left, true, () => store.clear());
    const next = store.createOperationId();
    part(store, next, true, () => store.clear());
    part(store, next, true, () => writeAgain(store, [point('z'), point('a')]));
    const tables = document.getTables();
    expect(before).toContain(tables.getRowRef('z'));
    expect(tables.getRowRef('a')).not.toBe(before[0]);
    const { ids } = draw.selection.get();
    expect([ids.has('a'), ids.has('z')]).toEqual([true, false]);
    expect(drawnOf(draw, document)).toEqual(['a']);
    expect(draw.selection.add(['a'])).toBe(false);
    expect(draw.selection.add(['z'])).toBe(true);
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c', 'z']);
    expect(drawnOf(draw, document)).toEqual(['a', 'z']);
    const deleted = draw.selection.delete();
    await vi.runAllTimersAsync();
    await deleted;
    expect(draw.features.count()).toBe(0);
    part(store, next, false, () => writeAgain(store, [point('b')]));
    expect(draw.features.get('b')).toBeDefined();
  });

  it('given back to the selection in a set the application kept, is selected by its new reference', () => {
    const { store, draw, document } = instance(['a', 'b', 'c'].map((id) => point(id)));
    draw.selection.set('feature', ['a']);
    // A set the application keeps, which the selection holds no more
    const given = draw.selection.get().ids;
    draw.selection.clear();
    const before = ['a', 'b', 'c'].map((id) => document.getTables().getRowRef(id));
    const left = store.createOperationId();
    part(store, left, true, () => store.clear());
    const next = store.createOperationId();
    part(store, next, true, () => store.clear());
    part(store, next, false, () => writeAgain(store, [point('z'), point('a')]));
    const tables = document.getTables();
    expect(before).toContain(tables.getRowRef('z'));
    expect(tables.getRowRef('a')).not.toBe(before[0]);
    expect(draw.selection.set('feature', given)).toBe(true);
    expect(draw.selection.get().ids.toArray()).toEqual(['a']);
    expect(drawnOf(draw, document)).toEqual(['a']);
  });

  it.each([
    { order: ['z', 'a', 'b'] },
    { order: ['a', 'z', 'b'] },
    { order: ['b', 'z', 'y', 'a'] },
    { order: ['z', 'y', 'x', 'a', 'b'] },
  ])(
    'ends the selection as the features being edited, whatever reference each gets ($order)',
    ({ order }) => {
      const ends = [KINDS[0], KINDS[3]].map(({ hold, held }) => {
        const { store, draw, document } = instance(['a', 'b', 'c'].map((id) => point(id)));
        hold(draw, ['a', 'b', 'c']);
        const left = store.createOperationId();
        part(store, left, true, () => store.clear());
        const next = store.createOperationId();
        part(store, next, true, () => store.clear());
        part(store, next, true, () =>
          writeAgain(
            store,
            order.map((id) => point(id)),
          ),
        );
        part(store, next, false);
        return { held: held(draw), drawn: drawnOf(draw, document) };
      });
      expect(ends[0]).toEqual({ held: ['a', 'b'], drawn: ['a', 'b'] });
      expect(ends[1].held).toEqual(['a', 'b']);
    },
  );
});

describe('another write between the parts of a replacement', () => {
  /** The writes between the parts that delete `c`, for each kind of item */
  const DELETIONS = [
    {
      name: 'a deletion of the instance',
      between: (draw: Draw, _store: Store, kind: ItemKind) =>
        kind === 'feature'
          ? draw.features.delete('c')
          : kind === 'group'
            ? draw.groups.delete('c')
            : draw.layers.delete('c'),
    },
    {
      name: 'a deletion of several items of the instance',
      between: (draw: Draw, _store: Store, kind: ItemKind) =>
        kind === 'feature'
          ? draw.features.deleteMany(['c'])
          : kind === 'group'
            ? draw.groups.deleteMany(['c'])
            : draw.layers.deleteMany(['c']),
    },
    {
      name: 'a deletion written to the Store directly in a transaction of its own',
      between: (_draw: Draw, store: Store, kind: ItemKind) =>
        store.transact(() => deleteItem(store, kind, 'c'), 'remote'),
    },
    {
      name: 'a deletion written to the Store directly in an operation in parts of its own',
      between: (_draw: Draw, store: Store, kind: ItemKind) => {
        const other = store.createOperationId();
        part(store, other, true, () => deleteItem(store, kind, 'c'));
        part(store, other, false);
      },
    },
  ];

  describe.each(KINDS)('$name', ({ items, selects, hold, held }) => {
    it.each(DELETIONS)(
      'lets go at its end of what $name deletes, and keeps what the replacement writes back',
      async ({ between }) => {
        const { store, draw } = instanceOf(items);
        hold(draw, ['a', 'b', 'c']);
        const changes = vi.fn();
        draw.on('selection.changed', changes);
        const operationId = store.createOperationId();
        part(store, operationId, true, () => {
          store.clear();
          writeItems(store, items, ['c']);
        });
        expect(held(draw)).toEqual(['a', 'b', 'c']);
        const written = between(draw, store, items);
        await vi.runAllTimersAsync();
        await written;
        // `c` leaves at the end of the write that deleted it
        expect(held(draw)).toEqual(['a', 'b']);
        expect(changes).toHaveBeenCalledTimes(selects ? 1 : 0);
        part(store, operationId, false, () => writeItems(store, items, ['a', 'b']));
        expect(held(draw)).toEqual(['a', 'b']);
        expect(changes).toHaveBeenCalledTimes(selects ? 1 : 0);
      },
    );
  });

  describe.each(KINDS.filter(({ selects }) => selects))('$name', ({ items, hold, held }) => {
    it.each([
      {
        name: 'an item this client hides',
        between: (draw: Draw) => draw.hidden.add('c'),
      },
      {
        name: 'a part of the replacement that hides it',
        between: (_draw: Draw, store: Store, operationId: number) =>
          part(store, operationId, true, () => hideItem(store, items, 'c')),
      },
    ])(
      'takes out at once what $name, and keeps what the replacement writes back',
      ({ between }) => {
        const { store, draw } = instanceOf(items);
        hold(draw, ['a', 'b', 'c']);
        const changes = vi.fn();
        draw.on('selection.changed', changes);
        const operationId = store.createOperationId();
        part(store, operationId, true, () => {
          store.clear();
          writeItems(store, items, ['c']);
        });
        between(draw, store, operationId);
        expect(held(draw)).toEqual(['a', 'b']);
        expect(changes).toHaveBeenCalledTimes(1);
        part(store, operationId, false, () => writeItems(store, items, ['a', 'b']));
        expect(held(draw)).toEqual(['a', 'b']);
        expect(changes).toHaveBeenCalledTimes(1);
      },
    );
  });

  it.each([
    {
      name: 'a feature added to the selection',
      between: (draw: Draw) => draw.selection.add(['d']),
      kept: ['a', 'b', 'c', 'd'],
    },
    {
      name: 'a feature taken out of the selection before it is written back',
      between: (draw: Draw) => draw.selection.remove(['b']),
      kept: ['a', 'c'],
    },
  ])('keeps the selection the replacement writes back through $name', ({ between, kept }) => {
    const { store, draw } = instance(['a', 'b', 'c', 'd'].map((id) => point(id)));
    draw.selection.set('feature', ['a', 'b', 'c']);
    const changes = vi.fn();
    draw.on('selection.changed', changes);
    const operationId = store.createOperationId();
    part(store, operationId, true, () => {
      store.clear();
      writeAgain(store, [point('c'), point('d')]);
    });
    between(draw);
    expect(changes).toHaveBeenCalledTimes(1);
    part(store, operationId, false, () => writeAgain(store, [point('a'), point('b')]));
    expect(draw.selection.get().ids.toArray()).toEqual(kept);
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it('leaves the selection with an item hidden, the rows a part took out and the others kept in their order', () => {
    const { store, draw } = instance(['a', 'b', 'c', 'd'].map((id) => point(id)));
    draw.selection.set('feature', ['a', 'b', 'c', 'd']);
    const operationId = store.createOperationId();
    part(store, operationId, true, () => {
      store.clear();
      writeAgain(store, [point('c'), point('d')]);
    });
    draw.hidden.add('d');
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c']);
    part(store, operationId, false, () => writeAgain(store, [point('a'), point('b')]));
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c']);
  });
});

describe('a selection made with the pointer between the parts of a replacement', () => {
  /** An instance with `a` and `b` selected, after the first part of a replacement writes `c` */
  function betweenParts() {
    const made = instance([point('a'), point('b'), pointAt('c', [1.5, 1.5])]);
    made.draw.selection.set('feature', ['a', 'b']);
    const operationId = made.store.createOperationId();
    part(made.store, operationId, true, () => {
      made.store.clear();
      writeAgain(made.store, [pointAt('c', [1.5, 1.5])]);
    });
    const end = () =>
      part(made.store, operationId, false, () => writeAgain(made.store, [point('a'), point('b')]));
    return { ...made, operationId, end };
  }

  it('adds with Shift and a click to what is held', () => {
    const { draw, engine, end } = betweenParts();
    createSyntheticInput(engine).click([1.5, 1.5], { modifiers: { shift: true } });
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c']);
    end();
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c']);
  });

  it.each([
    { name: 'keeps every candidate', leaves: [] as string[], kept: ['a', 'b', 'c'] },
    { name: 'takes one out', leaves: ['b'], kept: ['a', 'c'] },
  ])(
    'adds with Shift and a click to what is held when a plugin that $name narrows the candidates',
    ({ leaves, kept }) => {
      const { draw, engine, end } = betweenParts();
      // A plugin that gives a set of its own, of the IDs it keeps
      const filterSelection = (ids: IdSet) =>
        createIdSet([...ids.iterate()].filter((id) => !leaves.includes(id)));
      const plugin: Plugin = { name: 'narrows', onAdd() {}, interaction: { filterSelection } };
      engine.extensions.collections.plugins.add(plugin);
      createSyntheticInput(engine).click([1.5, 1.5], { modifiers: { shift: true } });
      expect(draw.selection.get().ids.toArray()).toEqual(kept);
      end();
      expect(draw.selection.get().ids.toArray()).toEqual(kept);
    },
  );

  it('takes out with Shift and a click only what is clicked', () => {
    const { draw, engine, end } = betweenParts();
    const input = createSyntheticInput(engine);
    input.click([1.5, 1.5], { modifiers: { shift: true } });
    input.click([1.5, 1.5], { modifiers: { shift: true } });
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
    end();
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
  });

  it('gives back what is held when a box selection is cancelled with Escape', () => {
    const { draw, engine, end } = betweenParts();
    shiftDrag(engine, 'dragstart', [2, 2], [2, 2]);
    shiftDrag(engine, 'dragmove', [2, 2], [1, 1]);
    expect(draw.selection.get().ids.toArray()).toEqual(['c']);
    createSyntheticInput(engine).key('Escape');
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
    end();
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
  });

  it('gives back what is held when the Escape shortcut cancels a box selection', () => {
    const { draw, engine, document, end } = betweenParts();
    shiftDrag(engine, 'dragstart', [2, 2], [2, 2]);
    shiftDrag(engine, 'dragmove', [2, 2], [1, 1]);
    // The handler of the shortcut, called as the mode calls it, with what it reads
    handleEscapeShortcut({ store: document, map: engine.map } as unknown as EngineModeContext);
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
    end();
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
  });

  it('gives back what is held when a box selection is cancelled', () => {
    const { draw, engine, end } = betweenParts();
    shiftDrag(engine, 'dragstart', [2, 2], [2, 2]);
    shiftDrag(engine, 'dragmove', [2, 2], [1, 1]);
    shiftDrag(engine, 'dragcancel', [2, 2], [1, 1]);
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
    end();
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
  });

  it('looks up no ID the selection copied when a part comes while a box selection starts from it', () => {
    // The selection is then held twice (as the selection and as what the box gives back): it is
    // told the part once, with no look up of the IDs it copied
    const touched = (boxing: boolean) => {
      const { store, draw, engine, operationId } = betweenParts();
      if (boxing) shiftDrag(engine, 'dragstart', [2, 2], [2, 2]);
      const work = workDuring(countsOf(store), () =>
        part(store, operationId, true, () => writeAgain(store, [pointAt('z', [1.5, 1.5])])),
      );
      expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
      return work.rowsTouched;
    };
    expect(touched(true)).toBe(touched(false));
  });

  it('gives back, once the replacement ended, only what came back', () => {
    const { store, draw, engine, operationId } = betweenParts();
    shiftDrag(engine, 'dragstart', [2, 2], [2, 2]);
    shiftDrag(engine, 'dragmove', [2, 2], [1, 1]);
    // `b` does not come back
    part(store, operationId, false, () => writeAgain(store, [point('a')]));
    createSyntheticInput(engine).key('Escape');
    expect(draw.selection.get().ids.toArray()).toEqual(['a']);
  });
});

describe('a box selection when a part of a replacement comes', () => {
  it('gives back the selection it started from', () => {
    const { store, draw, engine, document } = instance([
      point('a'),
      point('b'),
      pointAt('c', [1.5, 1.5]),
    ]);
    draw.selection.set('feature', ['a', 'b']);
    shiftDrag(engine, 'dragstart', [2, 2], [2, 2]);
    shiftDrag(engine, 'dragmove', [2, 2], [1, 1]);
    expect(draw.selection.get().ids.toArray()).toEqual(['c']);
    const operationId = store.createOperationId();
    part(store, operationId, true, () => store.clear());
    expect(document.getBoxSelection()).toBeNull();
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
    part(store, operationId, false, () => writeAgain(store, [point('a'), point('b')]));
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
  });

  it('gives back a selection of groups', () => {
    const { store, draw, engine } = instanceOver((s) => {
      writeItems(s, 'group', ['g']);
      writeAgain(s, [pointAt('c', [1.5, 1.5])]);
    });
    draw.selection.set('group', ['g']);
    shiftDrag(engine, 'dragstart', [2, 2], [2, 2]);
    shiftDrag(engine, 'dragmove', [2, 2], [1, 1]);
    expect(draw.selection.get().type).toBe('feature');
    const operationId = store.createOperationId();
    part(store, operationId, true, () => store.clear());
    expect(draw.selection.get()).toMatchObject({ type: 'group' });
    expect(draw.selection.get().ids.toArray()).toEqual(['g']);
    part(store, operationId, false, () => writeItems(store, 'group', ['g']));
    expect(draw.selection.get().ids.toArray()).toEqual(['g']);
  });

  it('does not give back what was hidden while the box selection went on', () => {
    const { draw, engine } = instance([point('a'), point('b'), pointAt('c', [1.5, 1.5])]);
    draw.selection.set('feature', ['a', 'b']);
    shiftDrag(engine, 'dragstart', [2, 2], [2, 2]);
    shiftDrag(engine, 'dragmove', [2, 2], [1, 1]);
    draw.hidden.add('a');
    createSyntheticInput(engine).key('Escape');
    expect(draw.selection.get().ids.toArray()).toEqual(['b']);
  });
});

describe('an operation that does not end', () => {
  describe.each(KINDS)('$name', ({ items, hold, held }) => {
    it('ends with the operation of the instance at a replacement of another operation', () => {
      const { store, draw, document } = instanceOf(items);
      hold(draw, ['a', 'b', 'c']);
      // A part of an operation of the instance deletes `a`: it is held until the end
      const own = store.createOperationId();
      document.transact(() => deleteItemIn(document, items, 'a'), 'local', {
        operationId: own,
        hasMoreParts: true,
      });
      expect(held(draw)).toEqual(['a', 'b', 'c']);
      // Another operation replaces the whole document in parts: the operation of the instance
      // ends, and `a`, which it deleted, is let go of; `b` and `c` are kept to the end of the
      // replacement, which writes back `b`
      const next = store.createOperationId();
      part(store, next, true, () => store.clear());
      expect(held(draw)).toEqual(['b', 'c']);
      part(store, next, false, () => writeItems(store, items, ['b']));
      expect(held(draw)).toEqual(['b']);
    });
  });

  describe.each(KINDS)('$name', ({ items, selects, hold, heldIn }) => {
    it('is dropped without letting go of anything when the instance is destroyed in an edit in parts of the instance', async () => {
      // Enough features that the edit is written in more than one part
      const filler = Array.from({ length: 20_000 }, (_, i) => `f${i}`);
      const fillerLayer = items === 'layer' ? 'a' : 'L';
      const { store, draw, document } = instanceOver((s) => {
        writeItems(s, items, ['a', 'b', 'c']);
        s.createRows(pointRows(filler, fillerLayer));
      });
      hold(draw, ['a', 'b', 'c']);
      const changes = vi.fn();
      draw.on('selection.changed', changes);
      // What the state of this client tells besides what the select mode clears as it stops
      // ('silent')
      const told: unknown[] = [];
      document.subscribe((change) => {
        const held = change.selection || change.editing || change.uiStateChanged;
        if (held && change.source !== 'silent') told.push(change);
      });
      const parts: boolean[] = [];
      store.subscribe((change) => parts.push(change.hasMoreParts === true));
      // An edit of the instance that deletes `a`, `b` and `c`
      const edit = (
        items === 'feature'
          ? draw.features.deleteMany(['a', 'b', 'c', ...filler])
          : items === 'group'
            ? draw.layers.delete('L')
            : draw.layers.deleteMany(['a', 'b', 'c'])
      ).catch((error: { code?: string }) => error.code);
      for (let step = 0; step < 50 && parts.length === 0; step++) {
        await vi.advanceTimersToNextTimerAsync();
      }
      expect(parts).toEqual([true]);
      expect(heldIn(document)).toEqual(['a', 'b', 'c']);
      draw.destroy();
      // Nothing is let go of: the one change of the selection is the select mode clearing it as
      // it stops, from the selection held
      expect(
        changes.mock.calls.map(([event]) => [event.previous.ids.toArray(), event.selection.type]),
      ).toEqual([[selects ? ['a', 'b', 'c'] : [], null]]);
      expect(told).toEqual([]);
      if (!selects) expect(heldIn(document)).toEqual(['a', 'b', 'c']);
      expect(await edit).toBe('invalidState');
    });
  });

  it('is dropped without letting go of anything when the instance is destroyed', () => {
    const { store, document } = layerOverStore();
    document.setSelection('feature', ['a', 'b']);
    const told: unknown[] = [];
    document.subscribe((change) => {
      if (change.selection) told.push(change);
    });
    const left = store.createOperationId();
    part(store, left, true, () => store.clear());
    part(store, left, true, () => writeAgain(store, [point('a')]));
    document.releaseOpenOperations();
    expect(told).toEqual([]);
    // The operation was dropped: its last part does not make the state agree with the document
    part(store, left, false);
    expect(document.getSelection().ids.toArray()).toEqual(['a', 'b']);
    expect(told).toEqual([]);
  });
});

/** Writes back a deleted row a token keeps, with its reference (`deleted` 0), to the Store directly */
function writeBack(store: Store, id: string): void {
  const row = store.tables.findRow(id);
  if (!row?.deleted) throw new Error(`No deleted row of ${id}`);
  store.writeRows({ rows: Int32Array.of(row.ref), fields: new Map(), deleted: Uint8Array.of(0) });
}

describe('a feature deleted in an operation in parts and written back with its reference', () => {
  const WHEN = [
    {
      name: 'in a transaction of its own',
      back: (store: Store) => store.transact(() => writeBack(store, 'a'), 'remote'),
    },
    {
      name: 'in a later part of the operation',
      back: (store: Store, operationId: number) =>
        part(store, operationId, true, () => writeBack(store, 'a')),
    },
  ];

  describe.each(KINDS.filter(({ items }) => items === 'feature'))('$name', ({ hold, held }) => {
    it.each(WHEN)('is held through it and after the end, written back $name', ({ back }) => {
      const { store, draw } = instance();
      // A listener that keeps the rows deleted, so that they can be written back
      store.subscribe(() => {}, { keepDeletedRows: true });
      hold(draw, ['a', 'b']);
      const operationId = store.createOperationId();
      part(store, operationId, true, () => rowWrites(store).deleteFeature('a'));
      expect(held(draw)).toEqual(['a', 'b']);
      back(store, operationId);
      expect(held(draw)).toEqual(['a', 'b']);
      part(store, operationId, false);
      expect(held(draw)).toEqual(['a', 'b']);
    });
  });

  it.each(WHEN)(
    'agrees in has, the rows drawn, add and Delete, written back $name',
    async ({ back }) => {
      const { store, draw, document } = instance();
      store.subscribe(() => {}, { keepDeletedRows: true });
      draw.selection.set('feature', ['a', 'b']);
      const operationId = store.createOperationId();
      part(store, operationId, true, () => rowWrites(store).deleteFeature('a'));
      back(store, operationId);
      const agrees = () => {
        const { ids } = draw.selection.get();
        expect([ids.has('a'), ids.has('b')]).toEqual([true, true]);
        expect(drawnOf(draw, document)).toEqual(['a', 'b']);
        // Held already: nothing to add
        expect(draw.selection.add(['a'])).toBe(false);
      };
      agrees();
      part(store, operationId, false);
      agrees();
      // An unrelated change after it
      store.transact(() => writeAgain(store, [point('z')]), 'remote');
      agrees();
      const deleted = draw.selection.delete();
      await vi.runAllTimersAsync();
      await deleted;
      expect([draw.features.get('a'), draw.features.get('b')]).toEqual([undefined, undefined]);
      expect(draw.features.get('z')).toBeDefined();
    },
  );
});

describe('the rows of the selection read while a replacement in parts goes on', () => {
  it('are read without looking up an ID after each part, and as the set holds them at its end', () => {
    vi.useFakeTimers();
    const ids = Array.from({ length: 2_000 }, (_, i) => `f${i}`);
    const store = createStore();
    store.transact(() => {
      store.createLayer(layer('L'));
      store.createRows(pointRows(ids));
    }, 'remote');
    const counting = createCountingStore(store);
    const engine = createEngine(
      createMapStub().map,
      { store: counting.store },
      { deferDefaultMode: true },
    );
    const draw = createDrawOnEngine(engine, { store: counting.store });
    engine.enterDefaultMode();
    draws.push(draw);
    const document = engine.context.store;
    draw.selection.set('feature', { layerIds: ['L'] });
    /** The rows of the selection as a frame reads them, with the IDs and rows looked up */
    const read = () => {
      const lookups = () =>
        (counting.work.calls.get('getRowRef') ?? 0) + (counting.work.calls.get('getRowId') ?? 0);
      const before = lookups();
      const rows = document.rowsOfFeatureSet(draw.selection.get().ids);
      return { rows: rows.length, lookups: lookups() - before };
    };
    const operationId = store.createOperationId();
    part(store, operationId, true, () => {
      store.clear();
      store.createLayer(layer('L'));
    });
    expect(read()).toEqual({ rows: 0, lookups: 0 });
    for (let at = 0; at < ids.length; at += 500) {
      const more = at + 500 < ids.length;
      part(store, operationId, more, () => store.createRows(pointRows(ids.slice(at, at + 500))));
      // Read as many times as frames are drawn: the rows that came back were found in the part
      for (let frame = 0; frame < 3; frame++) {
        expect(read()).toEqual({ rows: at + 500, lookups: 0 });
      }
    }
    const held = draw.selection.get().ids;
    expect(held.count()).toBe(ids.length);
    // Every row back with its reference: the set holds no ID copied, and gives its rows as they are
    expect(held instanceof RowIdSet && held.holdsCopies).toBe(false);
    expect(read()).toEqual({ rows: ids.length, lookups: 0 });
  });
});

describe('the work of a replacement in parts of a document whose features are all selected', () => {
  it('does not grow per feature with the features', { timeout: testTimeout(60_000) }, () => {
    // 10,000 and 100,000 features, written back in parts of 1,000: the work per feature compared
    // (times 1,000, so that it is counted in whole numbers)
    const perFeature = (size: number): number => {
      const count = size * 10;
      const ids = Array.from({ length: count }, (_, i) => `f${i}`);
      const { store, draw } = instanceOver((s) => {
        s.createLayer(layer('L'));
        s.createRows(pointRows(ids));
      });
      draw.selection.set('feature', { layerIds: ['L'] });
      const work = workDuring(countsOf(store), () => {
        const operationId = store.createOperationId();
        part(store, operationId, true, () => {
          store.clear();
          store.createLayer(layer('L'));
        });
        for (let at = 0; at < count; at += 1_000) {
          const more = at + 1_000 < count;
          part(store, operationId, more, () =>
            store.createRows(pointRows(ids.slice(at, at + 1_000))),
          );
        }
      });
      expect(draw.selection.get().ids.count()).toBe(count);
      const total =
        work.rowsTouched +
        work.objectsCreated +
        work.rowsWritten +
        work.notifications +
        work.changeLookups;
      return Math.round((1_000 * total) / count);
    };
    expectNotProportional(perFeature, 'the work per feature of a replacement in parts');
  });
});
