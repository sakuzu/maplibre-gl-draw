// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The values of the pages of the built-in Store as the drawing and a Worker read them
 *
 * - The drawing reads the type of every row of the pages (`DrawnRows.typeOf`), the same string
 *   each time
 * - A merge of pages handed to a Worker is refused without the columns of the tables, and taken
 *   with them
 */

import type { TableWorkBudget } from '@sakuzu/kasane/render';
import { describe, expect, it } from 'vitest';
import { DrawError } from '../../shared/errors.js';
import { createStore } from './create-store.js';
import { type DrawnRows, drawnRowsOf } from './drawn-rows.js';
import { mergeRowPages } from './pages.js';
import { ROW_COLUMNS } from './row-columns.js';
import type { FeatureRowField, RowPageMergeTask, Store } from './types.js';

/** A budget that lets every step run */
const UNBOUNDED: TableWorkBudget = {
  canStep: () => true,
  step: (work) => work(Number.POSITIVE_INFINITY),
};

/** A Store with the layer `a` and a point per type given, of that type */
function storeOf(types: readonly string[]): Store {
  const store = createStore();
  store.createLayer({
    id: 'a',
    name: 'a',
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  const count = types.length;
  const starts = Int32Array.from({ length: count + 1 }, (_, i) => i);
  const coordinates = new Float64Array(count * 2);
  for (let i = 0; i < count; i++) coordinates[i * 2] = i * 1e-4;
  store.createRows({
    ids: types.map((_, i) => `p${i}`),
    fields: new Map<FeatureRowField, unknown[]>([
      ['type', [...types]],
      ['parent', types.map(() => 'a')],
      ['orderKey', types.map((_, i) => `k${String(i).padStart(5, '0')}`)],
    ]),
    geometry: {
      types: Uint8Array.from(types, (type) => (type === 'MultiPoint' ? 3 : 0)),
      coordinates,
      valuesPerPosition: 2,
      partStarts: starts,
      ringStarts: starts,
      positionStarts: starts,
    },
  });
  return store;
}

/** The reader of the drawing, the rows taken into the pages */
function drawnOf(store: Store): DrawnRows {
  const drawn = drawnRowsOf(store.tables) as DrawnRows;
  for (let i = 0; i < 64; i++) {
    const more = drawn.advance(UNBOUNDED);
    drawn.swap();
    if (!more) break;
  }
  return drawn;
}

/** The type of every row of the pages of the layer `a`, as the drawing reads it, by id */
function typesOf(drawn: DrawnRows): Map<string, string> {
  const table = drawn.table('a');
  const out = new Map<string, string>();
  for (let g = 0; g < (table?.groupCount ?? 0); g++) {
    const group = table?.groupAt(g);
    if (!group) continue;
    for (let r = 0; r < group.data.length; r++) {
      const type = drawn.typeOf(group, r);
      expect(drawn.typeOf(group, r)).toBe(type);
      out.set(drawn.idOf(drawn.refOf(group, r)) as string, type);
    }
  }
  return out;
}

describe('the values of the pages of the built-in Store', () => {
  it('are read by the drawing as written: the type of every row', () => {
    const types = Array.from({ length: 300 }, (_, i) => (i % 3 === 0 ? 'MultiPoint' : 'Point'));
    const store = storeOf(types);
    const drawn = drawnOf(store);
    const read = typesOf(drawn);
    expect(read.size).toBe(300);
    expect(types.every((type, i) => read.get(`p${i}`) === type)).toBe(true);
  });

  it('are merged in a Worker with the columns of the tables, and not without them', () => {
    const task = { columns: ROW_COLUMNS, sources: [], sourceRows: new Int32Array(0) };
    expect(mergeRowPages(structuredClone(task) as unknown as RowPageMergeTask)).toEqual([]);
    const { columns: _, ...without } = task;
    expect(() => mergeRowPages(without as unknown as RowPageMergeTask)).toThrow(DrawError);
    expect(() => mergeRowPages(without as unknown as RowPageMergeTask)).toThrow(
      expect.objectContaining({ code: 'invalidInput' }),
    );
  });
});
