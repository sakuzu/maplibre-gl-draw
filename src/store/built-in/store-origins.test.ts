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
 * - A call whose rows the transaction deleted again is listed, and its change is told
 * - The origins are not in the values before, and the changes that write a creation back (the
 *   rows deleted, then brought back) have none
 * - The options are refused when they are not an object, and nothing is created then
 */

import { describe, expect, it } from 'vitest';
import type { Layer } from '../../api/model.js';
import { DrawError } from '../../shared/errors.js';
import { createStore } from './create-store.js';
import { createRowPageBuilder } from './pages.js';
import type { RowPage, Store, StoreChange, SubscribeOptions } from './types.js';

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
    const operationId = store.newOperationId();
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

  it('list a call whose rows the transaction deleted again, in a change that is told', () => {
    const { store, changes } = newStore();
    store.transact(() => {
      store.createRowsFromPages('a', pagesOf('p1', 'p2'), { origin: 'short-lived' });
      store.writeRows({
        rows: refsOf(store, ['p1', 'p2']),
        fields: new Map(),
        deleted: Uint8Array.of(1, 1),
      });
    }, 'local');
    expect(changes).toHaveLength(1);
    expect(changes[0].origins).toEqual(['short-lived']);
    // The rows created and deleted again are not listed
    expect(changes[0].rows).toBeUndefined();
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
