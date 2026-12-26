// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for draw.rowFilters: the rows of the layers this client shows, by a function per layer
 *
 * - A row hidden is treated as one hidden with `draw.hidden`: it is not drawn, hit, selected (by a
 *   click, by a box, by its ID, with its layer) nor snapped to, and it leaves the selection
 * - The rows created, written, moved, deleted and brought back are asked about as the change is
 *   told, whoever wrote it, and only those the filter may answer otherwise for
 * - A replacement of the whole document, an operation written in parts, and the deletion of a layer
 * - `rowFilter.changed` names the layers whose hidden rows changed, once per change
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeatureRowField } from '../../store/built-in/types.js';
import { createCountedInstance, rowWrites } from '../../test-utils.js';
import { drapeRowsOf } from '../../view/layer/table-drape-rows.js';
import type { DrawEvents } from '../events.js';
import type { PluginContext } from '../extension/context.js';
import type { FeatureInput, FeatureValues, Layer } from '../model.js';
import type { RowFilter } from '../row-filters.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function point(id: string, x: number, kind?: string, layerId = 'L'): FeatureInput {
  return {
    id,
    type: 'Point',
    geometry: { type: 'Point', coordinates: [x, 0] },
    layerId,
    properties: kind === undefined ? {} : { kind },
  };
}

/** A filter that hides the rows whose `kind` is `x`, and the values it was asked about */
function hidesX(): { filter: RowFilter; asked: unknown[] } {
  const asked: unknown[] = [];
  return {
    asked,
    filter: {
      propertyKeys: ['kind'],
      isShown: (values) => {
        asked.push(...values);
        return values[0] !== 'x';
      },
    },
  };
}

/** An instance with the layers `L` and `M`, and `a` (kind x), `b` (kind y) and `c` (none) in `L` */
function made() {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  draw.layers.create({ id: 'L', name: 'L' });
  draw.layers.create({ id: 'M', name: 'M' });
  draw.features.createMany([point('a', 0, 'x'), point('b', 1, 'y'), point('c', 2)]);
  const events: string[][] = [];
  draw.on('rowFilter.changed', ({ layerIds }: DrawEvents['rowFilter.changed']) =>
    events.push([...layerIds]),
  );
  return { ...instance, instance, events };
}

/** The features of IDs a filter hides */
function hiddenOf({ draw }: Pick<Instance, 'draw'>, ids = ['a', 'b', 'c', 'd']): string[] {
  return ids.filter((id) => draw.rowFilters.isHidden(id));
}

function selected({ draw }: Pick<Instance, 'draw'>): string[] {
  return draw.selection.get().ids.toArray();
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 30; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 30 frames');
}

/** The features whose rows the state of the rows marks as drawn */
function drawnOf(instance: Instance, ids = ['a', 'b', 'c', 'd']): string[] {
  settle(instance);
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  const reader = renderer.rowsRead;
  const state = (
    renderer as unknown as { state: { byteWritten(group: unknown, row: number): number } }
  ).state;
  return ids.filter((id) => {
    const ref = reader.refOfId(id);
    const place = ref === undefined ? undefined : reader.placeOf(ref);
    return place !== undefined && (state.byteWritten(place.group, place.row) & 1) === 0;
  });
}

describe('set, get and remove', () => {
  it('hides the rows the function does not show, and shows them again', () => {
    const it = made();
    const { filter } = hidesX();
    it.draw.rowFilters.set('L', filter);
    expect(it.draw.rowFilters.get('L')).toBe(filter);
    expect(it.draw.rowFilters.get('M')).toBeUndefined();
    expect(hiddenOf(it)).toEqual(['a']);
    expect(it.events).toEqual([['L']]);
    expect(it.draw.rowFilters.remove('L')).toBe(true);
    expect(it.draw.rowFilters.remove('L')).toBe(false);
    expect(it.draw.rowFilters.get('L')).toBeUndefined();
    expect(hiddenOf(it)).toEqual([]);
    expect(it.events).toEqual([['L'], ['L']]);
  });

  it('gives the values in the order of the keys, a key given twice included', () => {
    const { draw } = made();
    draw.features.update('b', { properties: { size: 3 } });
    const asked: unknown[][] = [];
    draw.rowFilters.set('L', {
      propertyKeys: ['size', 'kind', 'size'],
      isShown: (values) => {
        asked.push([...values]);
        return true;
      },
    });
    expect(asked).toEqual([
      [undefined, 'x', undefined],
      [3, 'y', 3],
      [undefined, undefined, undefined],
    ]);
  });

  it('replaces the filter of the layer, and tells nothing when the same rows are hidden', () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    const again = hidesX().filter;
    it.draw.rowFilters.set('L', again);
    expect(it.draw.rowFilters.get('L')).toBe(again);
    expect(it.events).toEqual([['L']]);
    it.draw.rowFilters.set('L', { propertyKeys: ['kind'], isShown: ([kind]) => kind === 'x' });
    expect(hiddenOf(it)).toEqual(['b', 'c']);
    expect(it.events).toEqual([['L'], ['L']]);
  });

  it('refuses a layer that is not there and what is not a filter', () => {
    const { draw } = made();
    const { filter } = hidesX();
    const code = (fn: () => void) => {
      try {
        fn();
      } catch (error) {
        return (error as { code?: string }).code;
      }
      return undefined;
    };
    expect(code(() => draw.rowFilters.set('none', filter))).toBe('notFound');
    expect(code(() => draw.rowFilters.set('a', filter))).toBe('notFound');
    expect(code(() => draw.rowFilters.set('L', null as never))).toBe('invalidInput');
    expect(code(() => draw.rowFilters.set('L', { isShown: () => true } as never))).toBe(
      'invalidInput',
    );
    expect(code(() => draw.rowFilters.set('L', { propertyKeys: [] } as never))).toBe(
      'invalidInput',
    );
    expect(draw.rowFilters.isHidden('none')).toBe(false);
    expect(draw.rowFilters.isHidden('L')).toBe(false);
  });

  it('keeps the filter before when the function throws, and throws its error', () => {
    const it = made();
    const { filter } = hidesX();
    it.draw.rowFilters.set('L', filter);
    const error = new Error('no');
    expect(() =>
      it.draw.rowFilters.set('L', {
        propertyKeys: ['kind'],
        isShown: ([kind]) => {
          if (kind === 'y') throw error;
          return false;
        },
      }),
    ).toThrow(error);
    expect(it.draw.rowFilters.get('L')).toBe(filter);
    expect(hiddenOf(it)).toEqual(['a']);
    expect(it.events).toEqual([['L']]);
  });

  it('works while the instance is read-only, and writes nothing', () => {
    const it = made();
    const changes: unknown[] = [];
    it.draw.on('document.changed', (change) => changes.push(change));
    it.draw.setReadOnly(true);
    it.draw.rowFilters.set('L', hidesX().filter);
    expect(hiddenOf(it)).toEqual(['a']);
    expect(it.draw.features.get('a')?.visible).toBe(true);
    expect(it.draw.document.toJSON().features).toHaveLength(3);
    expect(changes).toEqual([]);
  });

  it('refuses a write made while the function is asked', () => {
    const it = made();
    expect(() =>
      it.draw.rowFilters.set('L', {
        propertyKeys: [],
        isShown: () => {
          it.draw.features.delete('a');
          return true;
        },
      }),
    ).toThrow(expect.objectContaining({ code: 'invalidState' }));
    expect(it.draw.features.has('a')).toBe(true);
    expect(it.draw.rowFilters.get('L')).toBeUndefined();
  });

  it('gives the references no filter hides, without those of no row', () => {
    const { draw, store } = made();
    const ref = (id: string) => store.tables.getRowRef(id) as number;
    const refs = Int32Array.of(ref('c'), ref('a'), ref('b'), 9_999);
    expect([...draw.rowFilters.listShown(refs)]).toEqual([ref('c'), ref('a'), ref('b')]);
    draw.rowFilters.set('L', hidesX().filter);
    expect([...draw.rowFilters.listShown(refs)]).toEqual([ref('c'), ref('b')]);
    // The references of rows of several layers
    draw.features.create(point('d', 3, 'x', 'M'));
    const both = Int32Array.of(ref('d'), ref('a'), ref('b'));
    expect([...draw.rowFilters.listShown(both)]).toEqual([ref('d'), ref('b')]);
    const gone = ref('c');
    draw.features.delete('c');
    expect([...draw.rowFilters.listShown(Int32Array.of(gone))]).toEqual([]);
    expect([...draw.rowFilters.listShown(Int32Array.of(-1, 1_000_000))]).toEqual([]);
  });
});

describe('a row a filter hides', () => {
  it('is not drawn, and is drawn again', () => {
    const it = made();
    expect(drawnOf(it.instance)).toEqual(['a', 'b', 'c']);
    it.draw.rowFilters.set('L', hidesX().filter);
    expect(drawnOf(it.instance)).toEqual(['b', 'c']);
    it.draw.features.update('b', { properties: { kind: 'x' } });
    it.draw.features.create(point('d', 3, 'x'));
    expect(drawnOf(it.instance)).toEqual(['c']);
    it.draw.rowFilters.remove('L');
    expect(drawnOf(it.instance)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('is not given to the drape', () => {
    const it = made();
    it.draw.features.create({
      id: 'd',
      type: 'Polygon',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
      layerId: 'L',
      properties: { kind: 'x' },
    });
    settle(it.instance);
    const reader = it.engine.customLayer.getTableRenderer()?.rowsRead;
    if (!reader) throw new Error('the instance draws no rows');
    const given = () => {
      const ids: string[] = [];
      const rows = drapeRowsOf(reader, it.engine.context.store, {} as never);
      rows.forEachRow('L', (row) => ids.push(row.id));
      return ids;
    };
    expect(given()).toEqual(['a', 'b', 'c', 'd']);
    it.draw.rowFilters.set('L', hidesX().filter);
    expect(given()).toEqual(['b', 'c']);
  });

  it('is not hit nor snapped to', () => {
    const it = made();
    let ctx: PluginContext | null = null;
    it.draw.extensions.plugins.add({
      name: 'asker',
      onAdd: (given) => {
        ctx = given;
      },
    });
    const ask = ctx as unknown as PluginContext;
    const at: [number, number] = [400, 300];
    settle(it.instance);
    expect(ask.hitTest(at)?.featureId).toBe('a');
    expect(ask.snap(at).target?.featureId).toBe('a');
    it.draw.rowFilters.set('L', hidesX().filter);
    expect(ask.hitTest(at)).toBeNull();
    expect(ask.snap(at).target).toBeUndefined();
  });

  it('is selected neither by a click, by its ID, by a box nor with its layer', () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    it.input.click([0, 0]);
    expect(selected(it)).toEqual([]);
    it.input.click([1, 0]);
    expect(selected(it)).toEqual(['b']);
    it.draw.selection.set('feature', ['a', 'c']);
    expect(selected(it)).toEqual(['c']);
    const { store } = it.engine.context;
    const world = { minX: -10, minY: -10, maxX: 10, maxY: 10 };
    const { refs } = store.listSelectableRows(['a', 'b', 'c'], [world], () => true);
    expect([...refs].map((ref) => it.store.tables.getRowId(ref))).toEqual(['b', 'c']);
    expect(store.shownFeatureSetOfLayers(['L']).toArray()).toEqual(['b', 'c']);
    expect(store.listShownInOrder(['a', 'b', 'c']).ids).toEqual(['b', 'c']);
  });

  it('leaves the selection when it is hidden, by the filter or by a write', () => {
    const it = made();
    it.draw.selection.set('feature', ['a', 'b', 'c']);
    it.draw.rowFilters.set('L', hidesX().filter);
    expect(selected(it)).toEqual(['b', 'c']);
    it.draw.features.update('b', { properties: { kind: 'x' } });
    expect(selected(it)).toEqual(['c']);
    it.draw.features.update('b', { properties: { kind: 'y' } });
    expect(selected(it)).toEqual(['c']);
  });

  it('stays hidden while either of the filter and draw.hidden hides it', () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    it.draw.hidden.add('a');
    expect(it.draw.hidden.has('a')).toBe(true);
    it.draw.hidden.remove('a');
    expect(it.draw.hidden.has('a')).toBe(false);
    expect(drawnOf(it.instance)).toEqual(['b', 'c']);
    it.draw.hidden.add('a');
    it.draw.rowFilters.remove('L');
    expect(it.draw.rowFilters.isHidden('a')).toBe(false);
    expect(drawnOf(it.instance)).toEqual(['b', 'c']);
    it.draw.selection.set('feature', ['a']);
    expect(selected(it)).toEqual([]);
    it.draw.hidden.clear();
    expect(drawnOf(it.instance)).toEqual(['a', 'b', 'c']);
  });
});

describe('the changes of the document', () => {
  it('asks about the rows created and those one of the properties was written of, and no other', () => {
    const it = made();
    const { filter, asked } = hidesX();
    it.draw.rowFilters.set('L', filter);
    asked.length = 0;
    it.events.length = 0;
    it.draw.features.create(point('d', 3, 'x'));
    expect(asked.splice(0)).toEqual(['x']);
    it.draw.features.update('d', { properties: { other: 1 } });
    it.draw.features.update('d', { style: { fillColor: '#ff0000' } });
    it.draw.features.update('d', { geometry: { type: 'Point', coordinates: [4, 0] } });
    expect(asked).toEqual([]);
    it.draw.features.update('d', { properties: { kind: 'z' } });
    expect(asked.splice(0)).toEqual(['z']);
    expect(hiddenOf(it)).toEqual(['a']);
    // A write that hides no other row tells nothing
    it.draw.features.update('d', { properties: { kind: 'w' } });
    expect(it.events).toEqual([['L'], ['L']]);
  });

  it('tells one event for a change of several layers, and one for a transaction', () => {
    const it = made();
    it.draw.features.create(point('d', 3, 'y', 'M'));
    it.draw.rowFilters.set('L', hidesX().filter);
    it.draw.rowFilters.set('M', hidesX().filter);
    it.events.length = 0;
    it.draw.transact(() => {
      it.draw.features.update('d', { properties: { kind: 'x' } });
      it.draw.features.update('b', { properties: { kind: 'x' } });
    });
    expect(it.events.map((ids) => [...ids].sort())).toEqual([['L', 'M']]);
    expect(hiddenOf(it)).toEqual(['a', 'b', 'd']);
  });

  it('asks about the rows written to the Store from elsewhere', () => {
    const it = made();
    it.draw.selection.set('feature', ['b']);
    it.draw.rowFilters.set('L', hidesX().filter);
    it.events.length = 0;
    it.store.writeRows({
      rows: Int32Array.of(it.store.tables.getRowRef('b') as number),
      fields: new Map<FeatureRowField, unknown[]>([['properties:kind', ['x']]]),
    });
    expect(hiddenOf(it)).toEqual(['a', 'b']);
    expect(selected(it)).toEqual([]);
    expect(it.events).toEqual([['L']]);
  });

  it('follows a row to another layer, alone and with its group', () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    it.draw.features.move('a', { layerId: 'M' });
    expect(hiddenOf(it)).toEqual([]);
    it.draw.features.move('a', { layerId: 'L' });
    expect(hiddenOf(it)).toEqual(['a']);
    const group = it.draw.groups.create({ featureIds: ['a', 'b'] }) as { id: string };
    expect(hiddenOf(it)).toEqual(['a']);
    it.draw.groups.move(group.id, { layerId: 'M' });
    expect(it.draw.features.get('a')?.layerId).toBe('M');
    expect(hiddenOf(it)).toEqual([]);
    it.draw.groups.move(group.id, { layerId: 'L' });
    expect(hiddenOf(it)).toEqual(['a']);
  });

  it('hides no row given the reference of a row deleted', () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    const ref = it.store.tables.getRowRef('a');
    it.draw.features.delete('a');
    it.draw.features.create(point('d', 0, 'y'));
    it.draw.features.create(point('e', 0, 'y', 'M'));
    // The case the test is of: the number is given again
    expect([it.store.tables.getRowRef('d'), it.store.tables.getRowRef('e')]).toContain(ref);
    expect(hiddenOf(it, ['b', 'c', 'd', 'e'])).toEqual([]);
  });

  it('asks about a row brought back', () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    let token: unknown;
    const stop = it.store.subscribe(
      (change) => {
        token ??= change.deletedRowsToken;
      },
      { keepDeletedRows: true },
    );
    const ref = it.store.tables.getRowRef('a') as number;
    it.draw.features.delete('a');
    expect(token).toBeDefined();
    it.store.writeRows({ rows: Int32Array.of(ref), fields: new Map(), deleted: Uint8Array.of(0) });
    expect(it.draw.features.has('a')).toBe(true);
    expect(hiddenOf(it)).toEqual(['a']);
    // With a field the filter does not read written along
    it.draw.features.delete('a');
    it.store.writeRows({
      rows: Int32Array.of(ref),
      fields: new Map<FeatureRowField, unknown[]>([['properties:other', [1]]]),
      deleted: Uint8Array.of(0),
    });
    expect(hiddenOf(it)).toEqual(['a']);
    stop();
  });

  it('shows a row the function throws for, and logs the error once per change', () => {
    const it = made();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let throws = false;
    it.draw.rowFilters.set('L', {
      propertyKeys: ['kind'],
      isShown: ([kind]) => {
        if (throws) throw new Error('no');
        return kind !== 'x';
      },
    });
    throws = true;
    it.draw.features.updateMany([
      { id: 'a', patch: { properties: { kind: 'x', n: 1 } } },
      { id: 'b', patch: { properties: { kind: 'x' } } },
      { id: 'c', patch: { properties: { kind: 'x' } } },
    ]);
    expect(hiddenOf(it)).not.toContain('b');
    expect(hiddenOf(it)).not.toContain('c');
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('forgets the filter of a layer deleted, without an event', async () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    it.events.length = 0;
    await it.draw.layers.delete('L');
    expect(it.draw.rowFilters.get('L')).toBeUndefined();
    expect(it.events).toEqual([]);
    it.draw.layers.create({ id: 'L', name: 'L' });
    it.draw.features.create(point('a', 0, 'x'));
    expect(hiddenOf(it)).toEqual([]);
  });

  it('tells the parts of the deletion of a layer while the layer is there, and not its end', async () => {
    const it = made();
    const count = 50;
    it.draw.features.createMany(
      Array.from({ length: count }, (_, i) => point(`p${i}`, i / count, 'x')),
    );
    it.draw.rowFilters.set('L', hidesX().filter);
    it.events.length = 0;
    // The clock goes on by more than a part takes at every reading, so that each part is small
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 100;
      return clock;
    });
    const there: boolean[] = [];
    it.draw.on('rowFilter.changed', () => there.push(it.draw.layers.has('L')));
    await it.draw.layers.delete('L');
    expect(it.draw.layers.has('L')).toBe(false);
    expect(it.draw.rowFilters.get('L')).toBeUndefined();
    expect(there.length).toBeGreaterThan(0);
    expect(there.every(Boolean)).toBe(true);
  });

  it('has told every change of the rows hidden when the deletion of a layer stops', async () => {
    const it = made();
    const count = 50;
    const ids = Array.from({ length: count }, (_, i) => `p${i}`);
    it.draw.features.createMany(ids.map((id, i) => point(id, i / count, 'x')));
    it.draw.rowFilters.set('L', hidesX().filter);
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 100;
      return clock;
    });
    let told = hiddenOf(it, ids).length;
    it.draw.on('rowFilter.changed', () => {
      told = hiddenOf(it, ids).length;
      if (told < count / 2) it.draw.setReadOnly(true);
    });
    await it.draw.layers.delete('L');
    expect(it.draw.layers.has('L')).toBe(true);
    const left = hiddenOf(it, ids).length;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(count);
    expect(told).toBe(left);
  });

  it('asks about the rows a restore of the instance brings back', async () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    const values: FeatureValues[] = [];
    const stop = it.draw.document.subscribe(
      (change) => {
        if (change.previousValues) values.push(change.previousValues);
      },
      { previousValues: true },
    );
    await it.draw.features.deleteMany(['a', 'b']);
    stop();
    expect(hiddenOf(it)).toEqual([]);
    await it.draw.features.restore(values);
    expect(it.draw.features.has('a')).toBe(true);
    expect(it.draw.features.has('b')).toBe(true);
    expect(hiddenOf(it)).toEqual(['a']);
  });

  it('asks the filter of the layer a row moved to, when both layers have one', () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    it.draw.rowFilters.set('M', { propertyKeys: ['kind'], isShown: ([kind]) => kind !== 'y' });
    it.draw.features.moveMany(['a', 'b'], { layerId: 'M' });
    expect(hiddenOf(it)).toEqual(['b']);
    it.draw.features.moveMany(['a', 'b'], { layerId: 'L' });
    expect(hiddenOf(it)).toEqual(['a']);
  });

  it('asks about every row again when the whole document is replaced', () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    it.draw.rowFilters.set('M', hidesX().filter);
    it.events.length = 0;
    const layer = it.store.getLayer('L') as Layer;
    it.store.transact(() => {
      it.store.clear();
      it.store.createLayer(layer);
      rowWrites(it.store).createFeature({
        ...point('a', 0, 'y'),
        groupId: undefined,
        style: {},
        visible: true,
        locked: false,
      } as never);
      rowWrites(it.store).createFeature({
        ...point('b', 1, 'x'),
        groupId: undefined,
        style: {},
        visible: true,
        locked: false,
      } as never);
    }, 'local');
    expect(hiddenOf(it)).toEqual(['b']);
    expect(it.draw.rowFilters.get('L')).toBeDefined();
    expect(it.draw.rowFilters.get('M')).toBeUndefined();
    expect(it.events).toEqual([['L']]);
  });

  it('asks in each part of a replacement written in parts, and keeps the filter to its end', () => {
    const it = made();
    it.draw.rowFilters.set('L', hidesX().filter);
    it.draw.rowFilters.set('M', hidesX().filter);
    const layer = it.store.getLayer('L') as Layer;
    const operationId = it.store.createOperationId();
    const part = (hasMoreParts: boolean, fn: () => void) =>
      it.store.transact(fn, 'remote', { operationId, hasMoreParts });
    part(true, () => it.store.clear());
    expect(it.draw.rowFilters.get('L')).toBeDefined();
    // Another write between the parts does not take the filter away
    it.draw.layers.create({ id: 'N', name: 'N' });
    expect(it.draw.rowFilters.get('L')).toBeDefined();
    const feature = (id: string, x: number, kind: string) =>
      ({
        ...point(id, x, kind),
        groupId: undefined,
        style: {},
        visible: true,
        locked: false,
      }) as never;
    part(true, () => {
      it.store.createLayer(layer);
      rowWrites(it.store).createFeature(feature('b', 1, 'x'));
    });
    expect(hiddenOf(it)).toEqual(['b']);
    part(false, () => rowWrites(it.store).createFeature(feature('d', 1, 'x')));
    expect(hiddenOf(it)).toEqual(['b', 'd']);
    expect(it.draw.rowFilters.get('L')).toBeDefined();
    expect(it.draw.rowFilters.get('M')).toBeUndefined();
  });

  it('asks in each part of a bulk edit', async () => {
    const it = made();
    it.draw.features.createMany(
      Array.from({ length: 3_000 }, (_, i) => point(`p${i}`, i / 3_000, 'y')),
    );
    it.draw.rowFilters.set('L', hidesX().filter);
    it.draw.selection.set('feature', ['p0', 'p1', 'b']);
    await it.draw.features.updateAll({ layerIds: ['L'] }, { properties: { kind: 'x' } });
    expect(hiddenOf(it, ['a', 'b', 'c', 'p0', 'p2999'])).toEqual(['a', 'b', 'c', 'p0', 'p2999']);
    expect(selected(it)).toEqual([]);
  });

  it('tells the work of a write, not of the rows of the layer', () => {
    const it = made();
    it.draw.features.createMany(
      Array.from({ length: 2_000 }, (_, i) => point(`p${i}`, i / 2_000, 'y')),
    );
    const { filter, asked } = hidesX();
    it.draw.rowFilters.set('L', filter);
    expect(asked).toHaveLength(2_003);
    asked.length = 0;
    it.draw.features.update('p7', { properties: { kind: 'x' } });
    expect(asked).toEqual(['x']);
  });
});
