// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The origins of the rows created from pages (`createRowsFromPages(layerId, pages, { origin })`,
 * `StoreChange.origins`)
 *
 * - The change of a transaction lists the origins of its calls that created rows, in the order of
 *   the calls, one entry per call: two calls of one transaction, and two calls given the same
 *   value, are two entries, and the value is the one given
 * - A nested transaction lists its calls in the change of the outermost one; each part of an
 *   operation (`hasMoreParts`) lists the calls of its own transaction
 * - A call that creates no row, and a call without an origin, are not listed; a change of such
 *   calls alone has no origins
 * - A clear takes out the calls before it, and the calls after it are listed
 * - A call is listed only when the transaction leaves every row it created as the call made it: a
 *   call one of whose rows the transaction writes (an attribute, or `sourceKey` alone), deletes,
 *   or deletes and creates again is not listed, and its rows there are told as created rows; a
 *   call whose rows the transaction deleted all is not listed, and tells no change. A write of a
 *   later part of the operation does not take back the origin its part told
 * - The origins are not in the values before, and the changes that write a creation back (the
 *   rows deleted, then brought back) have none
 * - The options are refused when they are not an object, and nothing is created then
 */

import { describe, expect, it } from 'vitest';
import type { Layer } from '../../api/model.js';
import { DrawError } from '../../shared/errors.js';
import { createStore } from './create-store.js';
import { createRowPageBuilder } from './pages.js';
import type {
  FeatureRowField,
  GeometryColumn,
  NewRows,
  RowPage,
  Store,
  StoreChange,
  SubscribeOptions,
} from './types.js';

function layer(id: string): Layer {
  return {
    id,
    name: id,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  };
}

/** Pages of points with the ids given, at the keys of their order `k<id>` */
function pagesOf(...ids: string[]): RowPage[] {
  const builder = createRowPageBuilder();
  ids.forEach((id, i) => {
    builder.addRow({
      id,
      type: 'Point',
      geometry: { type: 'Point', coordinates: [139 + i * 1e-4, 35] },
      orderKey: `k${id}`,
    });
  });
  return builder.finish();
}

/** New points of the layer `a` with the ids given (`createRows`) */
function newRows(...ids: string[]): NewRows {
  const starts = Int32Array.from({ length: ids.length + 1 }, (_, i) => i);
  const geometry: GeometryColumn = {
    types: new Uint8Array(ids.length),
    coordinates: Float64Array.from(ids.flatMap((_, i) => [138 + i * 1e-4, 36])),
    valuesPerPosition: 2,
    partStarts: starts,
    ringStarts: starts,
    positionStarts: starts,
  };
  return {
    ids,
    fields: new Map<FeatureRowField, readonly unknown[]>([
      ['type', ids.map(() => 'Point')],
      ['parent', ids.map(() => 'a')],
      ['orderKey', ids.map((id) => `n${id}`)],
    ]),
    geometry,
  };
}

/** The ids of the rows a change lists as created, updated and deleted in the layer `a` */
function rowIdsOf(store: Store, change: StoreChange) {
  const rows = change.rows?.layers.get('a');
  const ids = (refs: Int32Array | undefined) =>
    [...(refs ?? [])].map((ref) => store.tables.getRowId(ref)).sort();
  return { created: ids(rows?.created), updated: ids(rows?.updated), deleted: ids(rows?.deleted) };
}

/** A Store with the layer `a`, and the changes it tells from now on */
function newStore(options?: SubscribeOptions) {
  const store = createStore();
  store.createLayer(layer('a'));
  const changes: StoreChange[] = [];
  store.subscribe((change) => changes.push(change), options);
  return { store, changes };
}

/** The references of rows by their ids */
function refsOf(store: Store, ids: readonly string[]): Int32Array {
  return Int32Array.from(ids, (id) => {
    const ref = store.tables.getRowRef(id);
    if (ref === undefined) throw new Error(`no row ${id}`);
    return ref;
  });
}

describe('the origins of the rows created from pages', () => {
  it('are listed in the order of the calls, one entry per call, the values as given', () => {
    const { store, changes } = newStore();
    const block = { block: 'b1' };
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('p1', 'p2'), { origin: block });
      store.createRowsFromPages('a', pagesOf('p3'), { origin: 'second' });
      store.createRowsFromPages('a', pagesOf('p4'), { origin: block });
    }, 'local');
    expect(changes).toHaveLength(1);
    expect(changes[0].origins).toEqual([block, 'second', block]);
    expect(changes[0].origins?.[0]).toBe(block);
    expect(Object.isFrozen(changes[0].origins)).toBe(true);
    expect(changes[0].rows?.layers.get('a')?.created).toHaveLength(4);
  });

  it('are listed for a call outside a transaction, in its change of its own', () => {
    const { store, changes } = newStore();
    store.createRowsFromPages('a', pagesOf('p1'), { origin: 1 });
    store.createRowsFromPages('a', pagesOf('p2'), { origin: 1 });
    expect(changes.map((change) => change.origins)).toEqual([[1], [1]]);
  });

  it('of a nested transaction are listed in the change of the outermost one', () => {
    const { store, changes } = newStore();
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('p1'), { origin: 'outer' });
      store.transact(() => {
        store.createRowsFromPages('a', pagesOf('p2'), { origin: 'inner' });
      }, 'local');
      store.createRowsFromPages('a', pagesOf('p3'), { origin: 'after' });
    }, 'local');
    expect(changes).toHaveLength(1);
    expect(changes[0].origins).toEqual(['outer', 'inner', 'after']);
  });

  it('are listed by each part of an operation for the calls of its own transaction', () => {
    const { store, changes } = newStore();
    const operationId = store.createOperationId();
    store.transact(() => store.createRowsFromPages('a', pagesOf('p1'), { origin: 'one' }), 'load', {
      operationId,
      hasMoreParts: true,
    });
    store.transact(
      () => {
        store.createRowsFromPages('a', pagesOf('p2'), { origin: 'two' });
        store.createRowsFromPages('a', pagesOf('p3'), { origin: 'three' });
      },
      'load',
      { operationId, hasMoreParts: true },
    );
    store.transact(() => store.createRowsFromPages('a', pagesOf('p4')), 'load', { operationId });
    expect(changes.map((change) => [change.hasMoreParts, change.origins])).toEqual([
      [true, ['one']],
      [true, ['two', 'three']],
      [false, undefined],
    ]);
  });

  it('leave out a call that creates no row and a call without an origin', () => {
    const { store, changes } = newStore();
    store.transact(() => {
      store.createRowsFromPages('a', [], { origin: 'none' });
      store.createRowsFromPages('a', pagesOf(), { origin: 'empty' });
      store.createRowsFromPages('a', pagesOf('p1'));
      store.createRowsFromPages('a', pagesOf('p2'), { origin: undefined });
      store.createRowsFromPages('a', pagesOf('p3'), { origin: 'kept' });
    }, 'local');
    expect(changes).toHaveLength(1);
    expect(changes[0].origins).toEqual(['kept']);
    store.transact(() => {
      store.createRowsFromPages('a', [], { origin: 'none' });
      store.createRowsFromPages('a', pagesOf('p4'));
    }, 'local');
    expect(changes).toHaveLength(2);
    expect(changes[1].rows?.layers.get('a')?.created).toHaveLength(1);
    expect(changes[1]).not.toHaveProperty('origins');
    // A transaction of a call that creates nothing tells no change
    store.transact(() => store.createRowsFromPages('a', [], { origin: 'none' }), 'local');
    expect(changes).toHaveLength(2);
  });

  it('leave out the calls before a clear, and list those after it', () => {
    const { store, changes } = newStore();
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('p1'), { origin: 'before' });
      store.clear();
      store.createLayer(layer('a'));
      store.createRowsFromPages('a', pagesOf('p2'), { origin: 'after' });
    }, 'local');
    expect(changes).toHaveLength(1);
    expect(changes[0].reset).toBe(true);
    expect(changes[0].origins).toEqual(['after']);
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('p3'), { origin: 'gone' });
      store.clear();
    }, 'local');
    expect(changes).toHaveLength(2);
    expect(changes[1].reset).toBe(true);
    expect(changes[1]).not.toHaveProperty('origins');
  });

  it('leave out a call one of whose rows the transaction deleted, and list its other rows', () => {
    const { store, changes } = newStore();
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('p1', 'p2', 'p3'), { origin: 'X' });
      store.writeRows({
        rows: refsOf(store, ['p2']),
        fields: new Map(),
        deleted: Uint8Array.of(1),
      });
    }, 'local');
    expect(changes).toHaveLength(1);
    expect(changes[0]).not.toHaveProperty('origins');
    expect(rowIdsOf(store, changes[0])).toEqual({
      created: ['p1', 'p3'],
      updated: [],
      deleted: [],
    });
  });

  it('leave out a call one of whose rows the transaction deleted and created again', () => {
    const { store, changes } = newStore();
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('r1', 'r2'), { origin: 'Z' });
      store.writeRows({
        rows: refsOf(store, ['r1']),
        fields: new Map(),
        deleted: Uint8Array.of(1),
      });
      expect(store.createRows(newRows('r1'))).toBe(true);
    }, 'local');
    expect(changes).toHaveLength(1);
    expect(changes[0]).not.toHaveProperty('origins');
    expect(rowIdsOf(store, changes[0])).toEqual({
      created: ['r1', 'r2'],
      updated: [],
      deleted: [],
    });
    // The row r1 is the one createRows made
    const values = store.tables.readValues(refsOf(store, ['r1']), ['orderKey']);
    expect(values.fields.get('orderKey')).toEqual(['nr1']);
  });

  it.each<[string, FeatureRowField, unknown]>([
    ['an attribute', 'properties:name', 'P2'],
    ['sourceKey alone', 'sourceKey', 'g:p2'],
  ])('leave out a call one of whose rows the transaction wrote (%s)', (_, field, value) => {
    const { store, changes } = newStore();
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('p1', 'p2'), { origin: 'written' });
      store.writeRows({ rows: refsOf(store, ['p2']), fields: new Map([[field, [value]]]) });
    }, 'local');
    expect(changes).toHaveLength(1);
    expect(changes[0]).not.toHaveProperty('origins');
    expect(rowIdsOf(store, changes[0])).toEqual({
      created: ['p1', 'p2'],
      updated: [],
      deleted: [],
    });
  });

  it('leave out a call whose rows the transaction deleted all, which tells no change', () => {
    const { store, changes } = newStore();
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('p1', 'p2'), { origin: 'short-lived' });
      store.writeRows({
        rows: refsOf(store, ['p1', 'p2']),
        fields: new Map(),
        deleted: Uint8Array.of(1, 1),
      });
    }, 'local');
    expect(changes).toHaveLength(0);
  });

  it('list only the call the transaction left as it made it', () => {
    const { store, changes } = newStore();
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('p1', 'p2'), { origin: 'touched' });
      store.createRowsFromPages('a', pagesOf('q1', 'q2'), { origin: 'kept' });
      store.writeRows({ rows: refsOf(store, ['p1']), fields: new Map([['visible', [false]]]) });
      store.createRowsFromPages('a', pagesOf('s1'), { origin: 'after' });
      store.writeRows({
        rows: refsOf(store, ['s1']),
        fields: new Map(),
        deleted: Uint8Array.of(1),
      });
      store.createRowsFromPages('a', pagesOf('t1'), { origin: 'last' });
    }, 'local');
    expect(changes).toHaveLength(1);
    expect(changes[0].origins).toEqual(['kept', 'last']);
    expect(rowIdsOf(store, changes[0]).created).toEqual(['p1', 'p2', 'q1', 'q2', 't1']);
  });

  it('are kept by a part when a later part of the operation writes their rows', () => {
    const { store, changes } = newStore();
    const operationId = store.createOperationId();
    store.transact(
      () => store.createRowsFromPages('a', pagesOf('p1', 'p2'), { origin: 'one' }),
      'load',
      {
        operationId,
        hasMoreParts: true,
      },
    );
    store.transact(
      () => {
        store.writeRows({
          rows: refsOf(store, ['p1']),
          fields: new Map([['properties:name', ['P1']]]),
        });
        store.writeRows({
          rows: refsOf(store, ['p2']),
          fields: new Map(),
          deleted: Uint8Array.of(1),
        });
      },
      'load',
      { operationId },
    );
    expect(changes).toHaveLength(2);
    expect(changes[0].origins).toEqual(['one']);
    expect(changes[1]).not.toHaveProperty('origins');
    expect(rowIdsOf(store, changes[1])).toEqual({ created: [], updated: ['p1'], deleted: ['p2'] });
  });

  it('are not in the values before, and a change written back has none', () => {
    const { store, changes } = newStore({ previousValues: true, keepDeletedRows: true });
    store.createRowsFromPages('a', pagesOf('p0'));
    changes.length = 0;
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('p1', 'p2'), { origin: 'opened' });
      store.writeRows({
        rows: refsOf(store, ['p0']),
        fields: new Map([['properties:name', ['P0']]]),
      });
    }, 'local');
    expect(changes).toHaveLength(1);
    expect(changes[0].origins).toEqual(['opened']);
    // The values before are those of the row written, p0, and of its field alone
    const before = changes[0].previousValues?.get('a');
    expect([...(before?.rows ?? [])]).toEqual([...refsOf(store, ['p0'])]);
    expect([...(before?.fields.keys() ?? [])]).toEqual(['properties:name']);
    expect(Object.keys(before ?? {})).not.toContain('origins');
    expect([...(changes[0].previousValues?.keys() ?? [])]).toEqual(['a']);
    // The creation written back: the rows deleted, then brought back
    const rows = refsOf(store, ['p1', 'p2']);
    store.transact(
      () => store.writeRows({ rows, fields: new Map(), deleted: Uint8Array.of(1, 1) }),
      'local',
    );
    const token = changes[1].deletedRowsToken;
    expect(token).toBeDefined();
    store.transact(
      () => store.writeRows({ rows, fields: new Map(), deleted: Uint8Array.of(0, 0) }),
      'local',
    );
    if (token !== undefined) store.releaseDeletedRows(token);
    expect(changes).toHaveLength(3);
    expect(changes[1].rows?.layers.get('a')?.deleted).toHaveLength(2);
    expect(changes[2].rows?.layers.get('a')?.updated).toHaveLength(2);
    expect(changes.slice(1).map((change) => 'origins' in change)).toEqual([false, false]);
  });

  it('are refused with options that are not an object, and nothing is created', () => {
    const { store, changes } = newStore();
    for (const options of [null, 'origin', 3]) {
      expect(() => store.createRowsFromPages('a', pagesOf('p1'), options as never)).toThrow(
        DrawError,
      );
    }
    expect(store.tables.getRowRef('p1')).toBeUndefined();
    expect(changes).toHaveLength(0);
  });
});
