// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The references of the rows a clear takes out, across two operations: one left open (no last
 * part) that a change with `reset` of another operation ends
 *
 * - A row the operation left open wrote back and the later operation took out again keeps its
 *   reference until the later operation ends: written back by it, it has the reference it had
 *   before
 * - The reference of a row neither operation keeps (not written back by the operation left open)
 *   is let go of once the operation left open ends
 * - The work of ending the operation left open is that of the rows of the two operations, not of
 *   the one times the other
 */

import { describe, expect, it } from 'vitest';
import type { Layer } from '../../api/model.js';
import { countsOf, expectNotProportional, testTimeout, workDuring } from '../../test-utils.js';
import { createStore } from './create-store.js';
import type { FeatureRowField, GeometryColumn, NewRows, Store } from './types.js';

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

/** The points of rows as one column, one point each */
function pointsOf(count: number): GeometryColumn {
  const coordinates = new Float64Array(count * 2);
  for (let i = 0; i < count; i++) {
    coordinates[i * 2] = 139 + i * 1e-6;
    coordinates[i * 2 + 1] = 35;
  }
  const starts = Int32Array.from({ length: count + 1 }, (_, i) => i);
  return {
    types: new Uint8Array(count),
    coordinates,
    valuesPerPosition: 2,
    partStarts: starts,
    ringStarts: starts,
    positionStarts: starts,
  };
}

/** New points of the layer `a` */
function newRows(ids: readonly string[]): NewRows {
  return {
    ids,
    fields: new Map<FeatureRowField, readonly unknown[]>([
      ['type', ids.map(() => 'Point')],
      ['parent', ids.map(() => 'a')],
      ['orderKey', ids.map((id) => `k${id}`)],
    ]),
    geometry: pointsOf(ids.length),
  };
}

function refOf(store: Store, id: string): number {
  const ref = store.tables.getRowRef(id);
  if (ref === undefined) throw new Error(`no row ${id}`);
  return ref;
}

/** A Store with the layer `a` and its rows */
function storeWith(ids: readonly string[]): Store {
  const store = createStore();
  store.transact(() => {
    store.createLayer(layer('a'));
    store.createRows(newRows(ids));
  }, 'remote');
  return store;
}

/** One part of an operation */
function part(store: Store, operationId: number, more: boolean, fn: () => void = () => {}): void {
  store.transact(fn, 'remote', { operationId, hasMoreParts: more });
}

/** Clears the Store and writes the layer `a` again */
function clearAgain(store: Store): void {
  store.clear();
  store.createLayer(layer('a'));
}

describe('the rows a clear takes out, when an operation left open is ended by a replacement', () => {
  it('keeps the references of the rows the later operation writes back, and lets go of the rest', () => {
    const store = storeWith(['a', 'b', 'c']);
    const before = { a: refOf(store, 'a'), b: refOf(store, 'b'), c: refOf(store, 'c') };
    // L clears and writes `a` and `b` back, and is left open
    const left = store.createOperationId();
    part(store, left, true, () => clearAgain(store));
    part(store, left, true, () => store.createRows(newRows(['a', 'b'])));
    expect([refOf(store, 'a'), refOf(store, 'b')]).toEqual([before.a, before.b]);
    // N clears (which ends L) and writes `a` and `b` back in later parts
    const next = store.createOperationId();
    part(store, next, true, () => clearAgain(store));
    part(store, next, true, () => store.createRows(newRows(['b'])));
    part(store, next, false, () => store.createRows(newRows(['a'])));
    expect([refOf(store, 'a'), refOf(store, 'b')]).toEqual([before.a, before.b]);
    // The reference of `c`, which neither keeps, was let go of: a new row may take it, and the
    // ID `c` is a new row
    store.createRows(newRows(['z']));
    expect([before.a, before.b]).not.toContain(refOf(store, 'z'));
    expect(store.createRows(newRows(['c']))).toBe(true);
  });

  it('lets go of the references the later operation keeps once it ends', () => {
    const store = storeWith(['a', 'b']);
    const before = [refOf(store, 'a'), refOf(store, 'b')];
    const left = store.createOperationId();
    part(store, left, true, () => clearAgain(store));
    part(store, left, true, () => store.createRows(newRows(['a', 'b'])));
    const next = store.createOperationId();
    part(store, next, true, () => clearAgain(store));
    part(store, next, false);
    // Neither came back: their references are free once the later operation has ended
    store.createRows(newRows(['x', 'y']));
    expect([refOf(store, 'x'), refOf(store, 'y')].sort()).toEqual([...before].sort());
  });

  it('keeps them in a replacement in one transaction after the operation left open too', () => {
    const store = storeWith(['a', 'b', 'c']);
    const a = refOf(store, 'a');
    const left = store.createOperationId();
    part(store, left, true, () => clearAgain(store));
    part(store, left, true, () => store.createRows(newRows(['a'])));
    store.transact(() => {
      clearAgain(store);
      store.createRows(newRows(['a']));
    }, 'remote');
    expect(refOf(store, 'a')).toBe(a);
  });

  it('does work that is not that of the rows of the one operation times those of the other', {
    timeout: testTimeout(60_000),
  }, () => {
    // 10,000 and 100,000 rows, written back by the later operation in parts of 1,000 rows: the
    // work per row compared (times 1,000, so that it is counted in whole numbers)
    const perRow = (size: number): number => {
      const count = size * 10;
      const ids = Array.from({ length: count }, (_, i) => `f${i}`);
      const store = storeWith(ids);
      const left = store.createOperationId();
      part(store, left, true, () => clearAgain(store));
      part(store, left, true, () => store.createRows(newRows(ids)));
      const work = workDuring(countsOf(store), () => {
        const next = store.createOperationId();
        part(store, next, true, () => clearAgain(store));
        for (let at = 0; at < count; at += 1_000) {
          const more = at + 1_000 < count;
          part(store, next, more, () => store.createRows(newRows(ids.slice(at, at + 1_000))));
        }
      });
      const total =
        work.rowsTouched +
        work.objectsCreated +
        work.rowsWritten +
        work.notifications +
        work.changeLookups;
      return Math.round((1_000 * total) / count);
    };
    expectNotProportional(perRow, 'the work per row of ending an operation left open');
  });
});
