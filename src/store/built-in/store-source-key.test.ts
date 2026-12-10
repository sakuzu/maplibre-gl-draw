// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The key of a row in the data it came from (`FeatureRowField` `sourceKey`), in a built-in Store
 * without a map:
 *
 * - It is created, read, written and taken off (`undefined`); a new row has none unless it is
 *   given one, and `undefined` given to a new row is none
 * - It comes from pages (`RowInput.sourceKey`), built on the main thread and by a Worker
 * - A row keeps it when its geometry, its attributes or its place are written, when it is put in
 *   another layer, and when its group is
 * - A row created again with the id of a row the transaction deleted has none unless it is given
 *   one, and the values before of the change hold the key it had; a row created after the
 *   transaction with an id freed has none
 * - The values before of a clear hold it
 * - A value that is not a well-formed string of 1 to 256 bytes in UTF-8 is refused, by
 *   `createRows`, `writeRows`, the builder of pages and `validateRowValues`
 * - 10,000 rows of as many keys are built into pages (a page holds more keys than a byte
 *   numbers) and read, and a key written to one of them afterwards is read, before and after the
 *   pages are built again
 */

import { listPages, type TableWorkBudget } from '@sakuzu/kasane/render';
import { describe, expect, it } from 'vitest';
import type { Layer } from '../../api/model.js';
import { storeOf } from './create-store.js';
import { openDocument } from './document.js';
import { createRowPageBuilder, getRowPageTransferList, mergeRowPages } from './pages.js';
import type {
  FeatureRowField,
  GeometryColumn,
  NewRows,
  RowInput,
  RowPage,
  RowPageBuilderOptions,
  RowPageWorker,
  Store,
  StoreChange,
} from './types.js';
import { validateRowValues } from './validate.js';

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

/** Points, one per row, in a layer of two values per position */
function points(count: number): GeometryColumn {
  const starts = Int32Array.from({ length: count + 1 }, (_, i) => i);
  return {
    types: new Uint8Array(count),
    coordinates: Float64Array.from({ length: count * 2 }, (_, i) => i / 10),
    valuesPerPosition: 2,
    partStarts: starts,
    ringStarts: starts,
    positionStarts: starts,
  };
}

/** New point rows of a parent, with the keys of their sources given (none for `undefined`) */
function newRows(ids: readonly string[], keys?: readonly unknown[], parent = 'a'): NewRows {
  const fields = new Map<FeatureRowField, unknown[]>([
    ['type', ids.map(() => 'Point')],
    ['parent', ids.map(() => parent)],
    ['orderKey', ids.map((_, i) => `k${String(i).padStart(6, '0')}`)],
  ]);
  if (keys) fields.set('sourceKey', [...keys]);
  return { ids, fields, geometry: points(ids.length) };
}

/** A Store with the layers `a` and `b`, and the changes it tells with their values before */
function newStore(worker?: RowPageWorker) {
  const document = openDocument(undefined, worker);
  const store = storeOf(document);
  store.createLayer(layer('a'));
  store.createLayer(layer('b'));
  const changes: StoreChange[] = [];
  store.subscribe((change) => changes.push(change), { previousValues: true });
  return { document, store, changes };
}

/** The reference of a row, which must be there */
function refOf(store: Store, id: string): number {
  const ref = store.tables.getRowRef(id);
  if (ref === undefined) throw new Error(`no row ${id}`);
  return ref;
}

/** The keys of the sources of rows, read through the tables, each row in its own layer */
function keysOf(store: Store, ids: readonly string[]): unknown[] {
  return ids.map(
    (id) =>
      store.tables
        .readValues(Int32Array.of(refOf(store, id)), ['sourceKey'])
        .fields.get('sourceKey')?.[0],
  );
}

/** Writes the keys of the sources of rows */
function writeKeys(store: Store, ids: readonly string[], keys: readonly unknown[]): boolean {
  return store.writeRows({
    rows: Int32Array.from(ids, (id) => refOf(store, id)),
    fields: new Map<FeatureRowField, unknown[]>([['sourceKey', [...keys]]]),
  });
}

/** A point row of a page */
function pointRow(i: number, more: Partial<RowInput> = {}): RowInput {
  return {
    id: `p${String(i).padStart(6, '0')}`,
    type: 'Point',
    geometry: {
      type: 'Point',
      coordinates: [139 + (i % 100) * 1e-3, 35 + Math.floor(i / 100) * 1e-3],
    },
    orderKey: `k${String(i).padStart(6, '0')}`,
    ...more,
  };
}

/** Builds rows into pages, as a Worker does */
function build(rows: readonly RowInput[], options?: RowPageBuilderOptions): RowPage[] {
  const builder = createRowPageBuilder(options);
  for (const row of rows) builder.addRow(row);
  return builder.finish();
}

/** Posts pages from a Worker: what the main thread receives */
function post(pages: RowPage[]): RowPage[] {
  return structuredClone(pages, { transfer: getRowPageTransferList(pages) });
}

/** A Worker of the application: what it is given and what it gives back are posted */
function postingWorker() {
  const builds: number[] = [];
  const worker: RowPageWorker = {
    merge: async (task) => post(mergeRowPages(structuredClone(task))),
    build: async (rows, options) => {
      builds.push(rows.length);
      return post(build(structuredClone(rows), structuredClone(options)));
    },
  };
  return { worker, builds };
}

/** Runs frames of the drawing on the tables of a document, one step of work each */
async function runFrames(document: ReturnType<typeof openDocument>, frames: number) {
  const pages = listPages(document.rows);
  for (let f = 0; f < frames; f++) {
    const budget: TableWorkBudget = {
      canStep: () => true,
      step: (work) => work(performance.now() + 1_000),
    };
    pages.rebuild(budget);
    pages.advanceQueuedBlocks(budget);
    pages.swap();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** The key of the source a change held before it for a row, by the layer of the row */
function keyBefore(change: StoreChange | undefined, layerId: string, ref: number): unknown {
  const before = change?.previousValues?.get(layerId);
  if (!before) return 'no values before';
  const at = [...before.rows].indexOf(ref);
  if (at < 0) return 'no values before of the row';
  const keys = before.fields.get('sourceKey');
  return keys ? keys[at] : 'no key before';
}

describe('the key of the source of a row', () => {
  it('is created, read, written and taken off; a new row has none unless it is given one', () => {
    const { store } = newStore();
    expect(store.createRows(newRows(['r', 's', 't'], ['m:map:r', undefined, 'g:abc']))).toBe(true);
    expect(store.createRows(newRows(['u']))).toBe(true);
    expect(keysOf(store, ['r', 's', 't', 'u'])).toEqual(['m:map:r', undefined, 'g:abc', undefined]);
    expect(writeKeys(store, ['s', 'r'], ['g:s', 'g:r'])).toBe(true);
    expect(keysOf(store, ['r', 's'])).toEqual(['g:r', 'g:s']);
    // undefined takes it off
    expect(writeKeys(store, ['r', 't'], [undefined, undefined])).toBe(true);
    expect(keysOf(store, ['r', 's', 't'])).toEqual([undefined, 'g:s', undefined]);
  });

  it('is told as written, with the key before in the values before', () => {
    const { store, changes } = newStore();
    store.createRows(newRows(['r'], ['g:one']));
    const count = changes.length;
    writeKeys(store, ['r'], ['g:two']);
    expect(changes).toHaveLength(count + 1);
    const rows = changes[count]?.rows?.layers.get('a');
    expect([...(rows?.fields ?? [])]).toEqual(['sourceKey']);
    expect([...(rows?.updated ?? [])]).toEqual([refOf(store, 'r')]);
    expect(keyBefore(changes[count], 'a', refOf(store, 'r'))).toBe('g:one');
  });

  it('comes from pages built on the main thread', () => {
    const { store } = newStore();
    const pages = post(
      build([
        pointRow(0, { sourceKey: 'g:zero' }),
        pointRow(1),
        pointRow(2, { sourceKey: 'g:two' }),
      ]),
    );
    expect(store.createRowsFromPages('a', pages)).toBe(true);
    expect(keysOf(store, ['p000000', 'p000001', 'p000002'])).toEqual([
      'g:zero',
      undefined,
      'g:two',
    ]);
  });

  it('comes from the pages a Worker builds of many new rows', async () => {
    const { worker, builds } = postingWorker();
    const { document, store } = newStore(worker);
    const ids = Array.from({ length: 200 }, (_, i) => `n${i}`);
    store.createRows(
      newRows(
        ids,
        ids.map((id, i) => (i % 3 === 0 ? undefined : `g:${id}`)),
      ),
    );
    await runFrames(document, 10);
    expect(builds).toEqual([200]);
    expect(keysOf(store, ['n0', 'n1', 'n2', 'n3', 'n199'])).toEqual([
      undefined,
      'g:n1',
      'g:n2',
      undefined,
      'g:n199',
    ]);
  });

  it('is kept when the geometry, the attributes or the place are written, in another layer and with its group', () => {
    const { store } = newStore();
    store.createRows(newRows(['r', 's'], ['g:r', 'g:s']));
    const [r, s] = [refOf(store, 'r'), refOf(store, 's')];
    // The geometry and an attribute
    store.writeRows({
      rows: Int32Array.of(r),
      fields: new Map<FeatureRowField, unknown[]>([['properties:name', ['R']]]),
      geometry: points(1),
    });
    // Another place, then another layer
    store.writeRows({
      rows: Int32Array.of(r, s),
      fields: new Map<FeatureRowField, unknown[]>([['orderKey', ['z0', 'z1']]]),
    });
    store.writeRows({
      rows: Int32Array.of(r),
      fields: new Map<FeatureRowField, unknown[]>([['parent', ['b']]]),
    });
    expect(store.tables.get('b')?.rowCount).toBe(1);
    expect(keysOf(store, ['r', 's'])).toEqual(['g:r', 'g:s']);
    // A group put in another layer takes its rows with it
    store.createGroup({
      id: 'g',
      layerId: 'a',
      orderKey: 'y',
      name: 'g',
      visible: true,
      locked: false,
    });
    store.writeRows({
      rows: Int32Array.of(s),
      fields: new Map<FeatureRowField, unknown[]>([['parent', ['g']]]),
    });
    store.updateGroup('g', { layerId: 'b' });
    expect(store.tables.get('b')?.rowCount).toBe(2);
    expect(keysOf(store, ['r', 's'])).toEqual(['g:r', 'g:s']);
  });

  it('is not had by a row created again with the id of a row the transaction deleted, and stays in the values before', () => {
    const { store, changes } = newStore();
    store.createRows(newRows(['r'], ['g:old']));
    const ref = refOf(store, 'r');
    const count = changes.length;
    store.transact(() => {
      store.writeRows({ rows: Int32Array.of(ref), fields: new Map(), deleted: Uint8Array.of(1) });
      expect(store.createRows(newRows(['r']))).toBe(true);
    }, 'local');
    expect(refOf(store, 'r')).toBe(ref);
    expect(keysOf(store, ['r'])).toEqual([undefined]);
    expect(changes).toHaveLength(count + 1);
    expect(keyBefore(changes[count], 'a', ref)).toBe('g:old');
    // Given one, it has that one
    store.transact(() => {
      store.writeRows({ rows: Int32Array.of(ref), fields: new Map(), deleted: Uint8Array.of(1) });
      store.createRows(newRows(['r'], ['g:new']));
    }, 'local');
    expect(keysOf(store, ['r'])).toEqual(['g:new']);
  });

  it('is not had by a row created after the transaction that deleted the row of its id', () => {
    const { store } = newStore();
    store.createRows(newRows(['r'], ['g:old']));
    store.writeRows({
      rows: Int32Array.of(refOf(store, 'r')),
      fields: new Map(),
      deleted: Uint8Array.of(1),
    });
    expect(store.createRows(newRows(['r']))).toBe(true);
    expect(keysOf(store, ['r'])).toEqual([undefined]);
  });

  it('is in the values before of a clear', () => {
    const { store, changes } = newStore();
    store.createRows(newRows(['r', 's'], ['g:r', undefined]));
    const [r, s] = [refOf(store, 'r'), refOf(store, 's')];
    const count = changes.length;
    store.clear();
    expect(keyBefore(changes[count], 'a', r)).toBe('g:r');
    expect(keyBefore(changes[count], 'a', s)).toBe(undefined);
  });
});

describe('a value that is not a key of a source', () => {
  /** Values refused: not a string, empty, longer than 256 bytes in UTF-8, a lone surrogate */
  const REFUSED: readonly [string, unknown][] = [
    ['a number', 7],
    ['null', null],
    ['the empty string', ''],
    ['257 bytes of ASCII', 'a'.repeat(257)],
    ['258 bytes of characters of 3 bytes', 'あ'.repeat(86)],
    ['260 bytes of characters of 4 bytes', '😀'.repeat(65)],
    ['a lone high surrogate', 'g:\ud800'],
    ['a lone low surrogate', '\udc00g'],
  ];

  /** Values taken: 1 byte, and 256 bytes in each width of UTF-8 */
  const TAKEN: readonly string[] = [
    'k',
    'a'.repeat(256),
    'é'.repeat(128),
    `${'あ'.repeat(85)}a`,
    '😀'.repeat(64),
  ];

  it.each(REFUSED)('is refused by createRows and writeRows: %s', (_, value) => {
    const { store } = newStore();
    expect(() => store.createRows(newRows(['r'], [value]))).toThrow(
      expect.objectContaining({ code: 'invalidInput' }),
    );
    expect(store.tables.getRowRef('r')).toBe(undefined);
    store.createRows(newRows(['r'], ['g:r']));
    expect(() => writeKeys(store, ['r'], [value])).toThrow(
      expect.objectContaining({ code: 'invalidInput' }),
    );
    expect(keysOf(store, ['r'])).toEqual(['g:r']);
  });

  it.each(REFUSED)('is refused by the builder of pages: %s', (_, value) => {
    const builder = createRowPageBuilder();
    expect(() => builder.addRow(pointRow(0, { sourceKey: value as string }))).toThrow(
      expect.objectContaining({ code: 'invalidInput' }),
    );
  });

  it.each(REFUSED)('is a problem of validateRowValues: %s', (_, value) => {
    const problem = validateRowValues(
      {
        rows: Int32Array.of(0),
        fields: new Map<FeatureRowField, unknown[]>([['sourceKey', [value]]]),
      },
      2,
    );
    expect(problem).toMatchObject({ row: 0, field: 'sourceKey' });
  });

  it('is none of the keys of 1 byte to 256 bytes in UTF-8, nor undefined', () => {
    const { store } = newStore();
    const ids = TAKEN.map((_, i) => `r${i}`);
    expect(store.createRows(newRows(ids, TAKEN))).toBe(true);
    expect(keysOf(store, ids)).toEqual(TAKEN);
    expect(() => build(TAKEN.map((key, i) => pointRow(i, { sourceKey: key })))).not.toThrow();
    for (const keys of [TAKEN, TAKEN.map(() => undefined)]) {
      const values = {
        rows: Int32Array.from(ids, () => 0),
        fields: new Map<FeatureRowField, unknown[]>([['sourceKey', [...keys]]]),
      };
      expect(validateRowValues(values, 2)).toBe(null);
    }
  });
});

describe('a page of many keys', () => {
  it('builds 10,000 rows of as many keys, reads them, and reads a key written afterwards once the pages are built again', async () => {
    const { document, store } = newStore();
    const count = 10_000;
    const keyAt = (i: number) => `g:${String(i).padStart(26, '0')}`;
    const pages = post(
      build(Array.from({ length: count }, (_, i) => pointRow(i, { sourceKey: keyAt(i) }))),
    );
    // A page holds more keys than a byte numbers
    expect(Math.max(...pages.map((page) => page.length))).toBeGreaterThan(256);
    expect(store.createRowsFromPages('a', pages)).toBe(true);
    const ids = Array.from({ length: count }, (_, i) => pointRow(i).id);
    const keys = keysOf(store, ids);
    expect(keys).toHaveLength(count);
    expect(keys.every((key, i) => key === keyAt(i))).toBe(true);
    expect(new Set(keys).size).toBe(count);
    // A key no page holds yet
    expect(writeKeys(store, [ids[5_000]], ['g:new'])).toBe(true);
    const near = [ids[4_999], ids[5_000], ids[5_001]];
    expect(keysOf(store, near)).toEqual([keyAt(4_999), 'g:new', keyAt(5_001)]);
    // The pages built again hold it
    await runFrames(document, 50);
    expect(listPages(document.rows).versionStats().pending).toBe(0);
    expect(keysOf(store, near)).toEqual([keyAt(4_999), 'g:new', keyAt(5_001)]);
    expect(keysOf(store, ids).every((key, i) => key === (i === 5_000 ? 'g:new' : keyAt(i)))).toBe(
      true,
    );
  });
});
