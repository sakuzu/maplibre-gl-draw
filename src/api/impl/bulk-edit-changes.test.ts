// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the changes of a bulk edit hold (the head of `FeaturesCollection`), with `updateAll`
 *
 * - Every change of the edit after the first holds what the edit wrote and nothing else: the
 *   writes of a few features and the writes to the Store made meanwhile arrive as changes of
 *   their own. The first does too, for an edit started outside `draw.transact`. So do the writes
 *   to the Store directly that the function of the looks of `updateAll` makes: it is asked
 *   outside the parts
 * - For an edit started inside `draw.transact`, the first change is that of the transaction,
 *   with its other writes, and the edit writes in the changes that follow, with its number
 * - A transaction made on the Store directly with the number of the edit is outside its
 *   promise: the edit counts and ends as without it
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { DocumentChange } from '../events.js';
import type { EditCounts } from '../features.js';
import { createDrawOnEngine } from './create-draw.js';
import { createEngine } from './engine.js';
import { toEngineOptions } from './options.js';

let clock = 0;
let store: Store;
let draw: Draw;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  store = createStore();
  // Every write to the Store takes time, so that an edit writes in several parts
  const writeRows = store.writeRows.bind(store);
  store.writeRows = (values) => {
    clock += 1;
    return writeRows(values);
  };
  const engine = createEngine(
    createMapStub().map as unknown as Parameters<typeof createEngine>[0],
    toEngineOptions({ store }, () => false),
    { deferDefaultMode: true },
  );
  draw = createDrawOnEngine(engine, { store });
  engine.enterDefaultMode();
});

afterEach(() => {
  draw.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Records what a promise settles with */
function settled<T>(promise: Promise<T>): { value?: T; error?: unknown; done: boolean } {
  const out: { value?: T; error?: unknown; done: boolean } = { done: false };
  promise.then(
    (value) => {
      out.value = value;
      out.done = true;
    },
    (error: unknown) => {
      out.error = error;
      out.done = true;
    },
  );
  return out;
}

/** Points of the target, and one point outside it */
function documentOf(count: number): { ids: string[]; other: string } {
  const inputs = [];
  for (let i = 0; i <= count; i++) {
    inputs.push({
      id: i === count ? 'other' : `p${i}`,
      type: 'Point' as const,
      geometry: { type: 'Point' as const, coordinates: [i * 0.0001, 0] },
    });
  }
  draw.features.createMany(inputs);
  return { ids: inputs.slice(0, count).map((input) => input.id), other: 'other' };
}

/** The changes `document.changed` gives from now on */
function documentChanges(): DocumentChange[] {
  const out: DocumentChange[] = [];
  draw.on('document.changed', (change) => out.push(change));
  return out;
}

/** The IDs a change names, by what happened to them */
const idsOf = (change: DocumentChange) => ({
  created: [...change.features.created.iterate()],
  updated: [...change.features.updated.iterate()],
  deleted: [...change.features.deleted.iterate()],
  moved: [...change.features.moved.iterate()],
});

/** Hides a feature with a transaction made on the Store directly */
function hideOnStore(id: string, options?: { operationId: number }): void {
  const ref = store.tables.getRowRef(id) as number;
  store.transact(
    () => store.writeRows({ rows: Int32Array.of(ref), fields: new Map([['visible', [false]]]) }),
    'remote',
    options,
  );
}

describe('the changes of a bulk edit', () => {
  it('hold what the edit wrote and nothing else, the first one included', async () => {
    const { ids, other } = documentOf(600);
    const target = new Set(ids);
    const changes = documentChanges();
    const run = settled(draw.features.updateAll(ids, { properties: { tagged: true } }));
    // Between the parts, a write of a few features and a write to the Store directly
    for (let n = 0; !run.done; n++) {
      draw.features.update(other, { properties: { n } });
      if (n === 1) hideOnStore(other);
      await vi.runOnlyPendingTimersAsync();
    }
    const counts = run.value as EditCounts;
    const own = changes.filter((change) => change.operationId === counts.operationId);
    expect(own.length).toBeGreaterThan(2);
    for (const change of own) {
      const { created, updated, deleted, moved } = idsOf(change);
      expect([created, deleted, moved]).toEqual([[], [], []]);
      expect(updated.length).toBeGreaterThan(0);
      expect(updated.every((id) => target.has(id))).toBe(true);
    }
    expect(own.reduce((sum, change) => sum + change.features.updated.count(), 0)).toBe(600);
    // The other writes arrived as changes of their own
    const others = changes.filter((change) => change.operationId !== counts.operationId);
    expect(others.length).toBeGreaterThan(2);
    expect(others.every((change) => idsOf(change).updated.join() === other)).toBe(true);
    expect(draw.features.get(other)?.visible).toBe(false);
    expect(counts.changedCount).toBe(600);
  });

  it('hold what the edit wrote and nothing else when the function of the looks writes to the Store directly', async () => {
    const { ids, other } = documentOf(600);
    const target = new Set(ids);
    // Four looks, one after another, so that the function is asked before several parts
    draw.features.updateMany(
      ids.map((id, i) => ({ id, patch: { style: { strokeWidth: 1 + Math.floor(i / 150) } } })),
    );
    const changes = documentChanges();
    let calls = 0;
    const run = settled(
      draw.features.updateAll(ids, (sample) => {
        calls += 1;
        // A write to the Store directly, of the source of the edit
        const ref = store.tables.getRowRef(other) as number;
        store.transact(
          () =>
            store.writeRows({
              rows: Int32Array.of(ref),
              fields: new Map([['visible', [calls % 2 === 0]]]),
            }),
          'local',
        );
        return { style: { strokeColor: `#00000${sample.style.strokeWidth}` } };
      }),
    );
    await vi.runAllTimersAsync();
    const counts = run.value as EditCounts;
    expect(calls).toBe(4);
    const own = changes.filter((change) => change.operationId === counts.operationId);
    expect(own.length).toBeGreaterThan(4);
    for (const change of own) {
      expect(idsOf(change).updated.every((id) => target.has(id))).toBe(true);
    }
    expect(own.reduce((sum, change) => sum + change.features.updated.count(), 0)).toBe(600);
    expect(own.slice(0, -1).every((change) => change.hasMoreParts)).toBe(true);
    // Each write of the function arrived as a change of its own
    const direct = changes.filter((change) => change.operationId !== counts.operationId);
    expect(direct.map((change) => idsOf(change).updated)).toEqual([
      [other],
      [other],
      [other],
      [other],
    ]);
    expect(counts.changedCount).toBe(600);
  });

  it('started in draw.transact, has the change of the transaction as its first part', async () => {
    const { ids } = documentOf(600);
    const target = new Set(ids);
    const changes = documentChanges();
    let promise: Promise<EditCounts | null> | undefined;
    draw.transact(() => {
      draw.features.create({
        id: 'extra',
        type: 'Point',
        geometry: { type: 'Point', coordinates: [1, 1] },
      });
      draw.features.update(ids[0], { properties: { first: true } });
      promise = draw.features.updateAll(ids, { properties: { tagged: true } });
    });
    const run = settled(promise as Promise<EditCounts | null>);
    await vi.runAllTimersAsync();
    const counts = run.value as EditCounts;
    expect(changes[0].operationId).toBe(counts.operationId);
    expect(changes[0].hasMoreParts).toBe(true);
    expect(idsOf(changes[0])).toEqual({
      created: ['extra'],
      updated: [ids[0]],
      deleted: [],
      moved: [],
    });
    // The parts that follow hold what the edit wrote, with its number
    const rest = changes.slice(1);
    expect(rest.length).toBeGreaterThan(1);
    expect(rest.every((change) => change.operationId === counts.operationId)).toBe(true);
    expect(rest.every((change) => idsOf(change).updated.every((id) => target.has(id)))).toBe(true);
    expect(rest.every((change) => idsOf(change).created.length === 0)).toBe(true);
    expect(draw.features.get(ids[0])?.properties).toEqual({ first: true, tagged: true });
    expect(counts.changedCount).toBe(600);
  });

  it('leaves out of its promise a transaction on the Store with its number', async () => {
    const { ids, other } = documentOf(600);
    const changes = documentChanges();
    const run = settled(draw.features.updateAll(ids, { properties: { tagged: true } }));
    await vi.runOnlyPendingTimersAsync();
    const operationId = changes[0].operationId;
    hideOnStore(other, { operationId });
    expect(run.done).toBe(false);
    await vi.runAllTimersAsync();
    const counts = run.value as EditCounts;
    expect(counts).toEqual({
      operationId,
      changedCount: 600,
      lockedCount: 0,
      missingCount: 0,
      stopped: false,
    });
    expect(draw.features.get(other)?.visible).toBe(false);
    expect(ids.every((id) => draw.features.get(id)?.properties.tagged === true)).toBe(true);
    const own = changes.filter((change) => change.operationId === operationId);
    // The transaction arrives with the number, as a change of its own that the edit does not
    // wait for; the parts of the edit go on to their own last one
    const direct = own.filter((change) => idsOf(change).updated.includes(other));
    expect(direct.map((change) => [idsOf(change).updated, change.hasMoreParts])).toEqual([
      [[other], false],
    ]);
    const parts = own.filter((change) => !direct.includes(change));
    expect(parts.map((change) => change.hasMoreParts).lastIndexOf(false)).toBe(parts.length - 1);
    expect(parts.slice(0, -1).every((change) => change.hasMoreParts)).toBe(true);
    expect(parts.reduce((sum, change) => sum + change.features.updated.count(), 0)).toBe(600);
  });
});
