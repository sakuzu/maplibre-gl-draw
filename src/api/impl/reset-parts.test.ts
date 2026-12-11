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
 * - An operation that is left open ends at a change with `reset` of another operation, which drops
 *   its mark without letting go of anything: what no part wrote again is let go of at the end of
 *   that replacement when it is written in parts, or at once when it is one transaction; an
 *   operation left open ends as well when the instance is destroyed (`releaseOpenOperations`), and
 *   the deletions the parts of an operation of the instance noted end at a change with `reset` of
 *   another operation as well
 * - Shift and a click, and a box selection cancelled, between the parts change the selection as it
 *   is held, the features a part took out included
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DragNormalizedEvent } from '../../dispatcher/types.js';
import type { EngineModeContext } from '../../modes/handler.js';
import { handleEscapeShortcut } from '../../modes/select/shortcut-handler.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { createMapStub, createSyntheticInput, rowWrites } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { Feature, Layer } from '../model.js';
import { createDrawOnEngine } from './create-draw.js';
import { createDocumentAccess } from './document-access.js';
import type { Engine } from './engine.js';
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
  return pointAt(id, [0.5, 0.5]);
}

/** A point of the layer `L`, at the place given */
function pointAt(id: string, at: [number, number]): Feature {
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
  return { store, draw, engine, document: engine.context.store };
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

  it.each(KINDS)(
    'lets go at once in a replacement written in one transaction, as before ($name)',
    ({ hold, held }) => {
      const { store, draw } = instance();
      hold(draw, ['a', 'b']);
      store.transact(() => {
        store.clear();
        writeAgain(store, [point('a')]);
      }, 'remote');
      expect(held(draw)).toEqual(['a']);
    },
  );

  it.each([
    {
      name: 'the selection',
      hold: (doc: InstanceDocument) => doc.setSelection('feature', ['a', 'b']),
      held: (doc: InstanceDocument) => doc.getSelection().ids.toArray(),
    },
    {
      name: 'the items this client hides',
      hold: (doc: InstanceDocument) => {
        doc.setLocallyHidden('a', true);
        doc.setLocallyHidden('b', true);
      },
      held: (doc: InstanceDocument) => [...doc.listHidden()],
    },
  ])(
    'keeps $name through a clear of the layer over the Store in a part of an operation of the instance',
    ({ hold, held }) => {
      const { store, document } = layerOverStore();
      hold(document);
      const told: unknown[] = [];
      document.subscribe((change) => {
        if (change.selection || change.uiStateChanged) told.push(change);
      });
      const operationId = store.newOperationId();
      const ownPart = (more: boolean, fn: () => void) =>
        document.transact(fn, 'local', { operationId, hasMoreParts: more });
      ownPart(true, () => document.clear());
      expect(held(document)).toEqual(['a', 'b']);
      ownPart(true, () => {
        document.createLayer(layer('L'));
        document.createFeature(point('a'));
      });
      expect(held(document)).toEqual(['a', 'b']);
      expect(told).toEqual([]);
      ownPart(false, () => {});
      expect(held(document)).toEqual(['a']);
    },
  );
});

describe('a selection made with the pointer between the parts of a replacement', () => {
  /** An instance with `a` and `b` selected, after the first part of a replacement writes `c` */
  function betweenParts() {
    const made = instance([point('a'), point('b'), pointAt('c', [1.5, 1.5])]);
    made.draw.selection.set('feature', ['a', 'b']);
    const operationId = made.store.newOperationId();
    part(made.store, operationId, true, () => {
      made.store.clear();
      writeAgain(made.store, [pointAt('c', [1.5, 1.5])]);
    });
    const end = () =>
      part(made.store, operationId, false, () => writeAgain(made.store, [point('a'), point('b')]));
    return { ...made, end };
  }

  it('adds with Shift and a click to what is held', () => {
    const { draw, engine, end } = betweenParts();
    createSyntheticInput(engine).click([1.5, 1.5], { modifiers: { shift: true } });
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c']);
    end();
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c']);
  });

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
    // Another operation replaces the whole document, writing `a` and `b` again
    store.transact(() => {
      store.clear();
      writeAgain(store, [point('a'), point('b')]);
    }, 'remote');
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b']);
    // The operation left open is no longer marked: what a later part of it deletes leaves at once
    part(store, left, true, () => rowWrites(store).deleteFeature('b'));
    expect(draw.selection.get().ids.toArray()).toEqual(['a']);
  });

  it('ends at a replacement of another operation written in parts, which lets go at its end', () => {
    const { store, draw } = instance(['a', 'b', 'c'].map(point));
    draw.hidden.addMany(['a', 'b', 'c']);
    const left = store.newOperationId();
    part(store, left, true, () => store.clear());
    expect(draw.hidden.list().toArray()).toEqual(['a', 'b', 'c']);
    // The operation left open wrote nothing again; the replacement after it writes `a` and `b`
    const next = store.newOperationId();
    part(store, next, true, () => store.clear());
    expect(draw.hidden.list().toArray()).toEqual(['a', 'b', 'c']);
    part(store, next, false, () => writeAgain(store, [point('a'), point('b')]));
    expect(draw.hidden.list().toArray()).toEqual(['a', 'b']);
  });

  it('lets go of a selected feature whose ID comes back as another row', () => {
    const { store, draw, document } = instance(['a', 'b', 'c'].map(point));
    draw.selection.set('feature', ['a', 'b', 'c']);
    const left = store.newOperationId();
    part(store, left, true, () => store.clear());
    // The operation left open ends here: the rows it took out never come back, and `a` and `b`
    // are written as new rows
    const next = store.newOperationId();
    part(store, next, true, () => store.clear());
    part(store, next, false, () => writeAgain(store, [point('a'), point('b')]));
    // The selection lists the IDs of the rows it holds, and no other (a row given the reference
    // of a row taken out may be held again as the row of its ID)
    const { ids } = draw.selection.get();
    const rows = document.rowsOfFeatureSet(ids);
    const tables = document.getTables();
    expect(ids.toArray()).toEqual(Array.from(rows, (ref) => tables.getRowId(ref)));
    expect(ids.has('c')).toBe(false);
  });

  describe.each(KINDS.slice(1))('$name', ({ hold, held }) => {
    it('keeps what an operation left open wrote again and a replacement in parts after it writes again', () => {
      const { store, draw } = instance(['a', 'b', 'c'].map(point));
      hold(draw, ['a', 'b', 'c']);
      const left = store.newOperationId();
      part(store, left, true, () => store.clear());
      part(store, left, true, () => writeAgain(store, [point('a'), point('b')]));
      const next = store.newOperationId();
      part(store, next, true, () => store.clear());
      expect(held(draw)).toEqual(['a', 'b', 'c']);
      part(store, next, false, () => writeAgain(store, [point('a'), point('b')]));
      expect(held(draw)).toEqual(['a', 'b']);
    });
  });

  it('keeps the selection without telling a change in the first part of a replacement after an operation left open', () => {
    const { store, draw } = instance(['a', 'b', 'c'].map(point));
    draw.selection.set('feature', ['a', 'b', 'c']);
    const left = store.newOperationId();
    part(store, left, true, () => store.clear());
    part(store, left, true, () => writeAgain(store, [point('a'), point('b')]));
    const told = vi.fn();
    draw.on('selection.changed', told);
    const next = store.newOperationId();
    part(store, next, true, () => store.clear());
    expect(told).not.toHaveBeenCalled();
    expect(draw.selection.get().ids.toArray()).toEqual(['a', 'b', 'c']);
  });

  it('ends when the instance is destroyed', () => {
    const { store, draw, document } = instance();
    draw.hidden.addMany(['a', 'b']);
    const left = store.newOperationId();
    part(store, left, true, () => store.clear());
    part(store, left, true, () => writeAgain(store, [point('a'), point('b')]));
    draw.destroy();
    // No longer marked: what a later part deletes leaves at once (the layer over the Store still
    // follows the Store; the instance no longer reads it)
    part(store, left, true, () => rowWrites(store).deleteFeature('b'));
    expect([...document.listHidden()]).toEqual(['a']);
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
    // Another operation replaces the whole document in parts: the operation of the instance ends,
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

describe('another write between the parts of a replacement', () => {
  it.each([
    {
      name: 'a deletion of the instance',
      between: (draw: Draw) => draw.features.delete('c'),
      kept: ['a', 'b'],
      told: 0,
    },
    {
      name: 'a deletion written to the Store directly in a transaction of its own',
      between: (_draw: Draw, store: Store) =>
        store.transact(() => rowWrites(store).deleteFeature('c'), 'remote'),
      kept: ['a', 'b'],
      told: 0,
    },
    {
      name: 'an item this client hides',
      between: (draw: Draw) => draw.hidden.add('c'),
      kept: ['a', 'b'],
      told: 0,
    },
    {
      name: 'a deletion of the instance written as an operation of its own',
      between: async (draw: Draw) => {
        await draw.features.deleteMany(['c']);
      },
      kept: ['a', 'b'],
      told: 0,
    },
    {
      name: 'a part of the replacement that hides another feature',
      between: (_draw: Draw, store: Store, operationId: number) =>
        part(store, operationId, true, () =>
          rowWrites(store).updateFeature('c', { visible: false }),
        ),
      kept: ['a', 'b'],
      told: 0,
    },
    {
      name: 'a feature added to the selection',
      between: (draw: Draw) => draw.selection.add(['c']),
      kept: ['a', 'b', 'c'],
      told: 1,
    },
    {
      name: 'a feature taken out of the selection before it is written back',
      between: (draw: Draw) => draw.selection.remove(['b']),
      kept: ['a'],
      told: 1,
    },
  ])(
    'keeps the selection the replacement writes back through $name',
    async ({ between, kept, told }) => {
      const { store, draw } = instance(['a', 'b', 'c'].map(point));
      draw.selection.set('feature', ['a', 'b']);
      const changes = vi.fn();
      draw.on('selection.changed', changes);
      const operationId = store.newOperationId();
      part(store, operationId, true, () => {
        store.clear();
        writeAgain(store, [point('c')]);
      });
      const written = between(draw, store, operationId);
      await vi.runAllTimersAsync();
      await written;
      expect(changes).toHaveBeenCalledTimes(told);
      part(store, operationId, false, () => writeAgain(store, [point('a'), point('b')]));
      expect(draw.selection.get().ids.toArray()).toEqual(kept);
      expect(changes).toHaveBeenCalledTimes(told);
    },
  );
});

describe('an item hidden between the parts of a replacement', () => {
  it('leaves the selection, the rows a part took out and the others kept in their order', () => {
    const { store, draw } = instance(['a', 'b', 'c', 'd'].map(point));
    draw.selection.set('feature', ['a', 'b', 'c', 'd']);
    const operationId = store.newOperationId();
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
