// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pages of a builder given as its rows are decided (`RowPageBuilder.finishReady`)
 *
 * - After each part of rows, the rows of the pages given and the ids still held
 *   (`RowPageBuilder.listHeldRowIds`) are the rows added, each once; `finish` gives the rest and holds
 *   none. An id given is refused when it is added again, and a group the options do not give is
 *   named by `finishReady` as by `finish`
 * - Rows added in parts of the order of their keys, the pages of each part given to the Store as
 *   they come and the rest at the last part, are the pages of the rows finished at once: an empty
 *   layer takes them in and settles without a next version. Of 3,364 rows, 164 come after the
 *   parts of 3,200 rows: a page given there that ends where the rows after it still move the end
 *   makes other pages than the rows finished at once
 */

import { listPages, type TableWorkBudget } from '@sakuzu/kasane/render';
import { describe, expect, it } from 'vitest';
import type { Layer } from '../../api/model.js';
import { DrawError } from '../../shared/errors.js';
import { storeOf } from './create-store.js';
import { openDocument } from './document.js';
import { createRowPageBuilder, getRowPageTransferList } from './pages.js';
import type { RowInput, RowPage } from './types.js';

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

/** The `i`-th row: a point, or a line of up to 40 positions, in the order of `i` */
function rowOf(i: number): RowInput {
  const x = 139 + (i % 1000) * 1e-4;
  const y = 35 + Math.floor(i / 1000) * 1e-4;
  const positions = i % 3 === 0 ? 0 : 2 + ((i * 7) % 39);
  return {
    id: `f${i}`,
    type: positions === 0 ? 'Point' : 'LineString',
    geometry:
      positions === 0
        ? { type: 'Point', coordinates: [x, y] }
        : {
            type: 'LineString',
            coordinates: Array.from({ length: positions }, (_, k) => [x + k * 1e-6, y]),
          },
    orderKey: `k${String(i).padStart(7, '0')}`,
  };
}

/** Parts of rows in the order of their keys, of sizes that vary */
function partsOf(count: number): RowInput[][] {
  const parts: RowInput[][] = [];
  for (let from = 0, p = 0; from < count; p++) {
    const size = Math.min(count - from, p % 4 === 3 ? 37 : 1_600);
    parts.push(Array.from({ length: size }, (_, i) => rowOf(from + i)));
    from += size;
  }
  return parts;
}

/** The rows of pages */
const rowsIn = (pages: readonly RowPage[]): number =>
  pages.reduce((sum, page) => sum + (page as unknown as { length: number }).length, 0);

/** Posts pages from a Worker: what the main thread receives */
function post(pages: RowPage[]): RowPage[] {
  return structuredClone(pages, { transfer: getRowPageTransferList(pages) });
}

/** A frame of the drawing on the tables of a document: work taken in and rebuilt, then swapped */
function frame(document: ReturnType<typeof openDocument>): void {
  const pages = listPages(document.rows);
  let taken = 0;
  const budget: TableWorkBudget = {
    canStep: () => taken < 64,
    step: (work) => {
      taken++;
      return work(performance.now() + 1_000);
    },
  };
  pages.rebuild(budget);
  pages.advanceQueuedBlocks(budget);
  pages.swap();
}

describe('the pages of a builder given as its rows are decided', () => {
  it('and the ids it holds are the rows added, each once, and none is held once it finishes', () => {
    const builder = createRowPageBuilder();
    const given = new Set<string>();
    let added = 0;
    let gaveSome = 0;
    for (const part of partsOf(20_000)) {
      for (const row of part) builder.addRow(row);
      added += part.length;
      const pages = builder.finishReady();
      if (pages.length > 0) gaveSome++;
      const held = builder.listHeldRowIds();
      expect(rowsIn(pages) + held.length + given.size).toBe(added);
      for (const id of idsOf(pages)) given.add(id);
      expect(given.size + held.length).toBe(added);
      expect(held.filter((id) => given.has(id))).toEqual([]);
      expect(builder.length).toBe(added);
    }
    expect(gaveSome).toBeGreaterThan(2);
    const last = builder.finish();
    for (const id of idsOf(last)) given.add(id);
    expect(given.size).toBe(20_000);
    expect(builder.listHeldRowIds()).toEqual([]);
    expect(builder.length).toBe(20_000);
  });

  it('refuses an id given when it is added again, and names a group not given as finish does', () => {
    const builder = createRowPageBuilder();
    for (let i = 0; i < 9_000; i++) builder.addRow(rowOf(i));
    const pages = builder.finishReady();
    expect(pages.length).toBeGreaterThan(0);
    const [first] = idsOf(pages);
    const error = (() => {
      try {
        builder.addRow(rowOf(Number(first.slice(1))));
      } catch (caught) {
        return caught;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(DrawError);
    expect((error as DrawError).code).toBe('invalidInput');

    const grouped = createRowPageBuilder({ groups: [{ id: 'g', orderKey: 'k' }] });
    grouped.addRow({ ...rowOf(0), groupId: 'none' });
    for (const call of [() => grouped.finishReady(), () => grouped.finish()]) {
      expect(call).toThrow(DrawError);
      expect(call).toThrow(/names the group "none"/);
    }
  });

  // Of 3,364 rows the pages are two of 1,682 rows; the first 3,200 rows cut as they are end a page
  // at 2,261, an end the 164 rows after them move
  for (const [count, least] of [
    [20_000, 4],
    [3_364, 2],
  ]) {
    it(`are the pages of the rows finished at once, and an empty layer takes them in with no next version (${count} rows)`, async () => {
      const once = createRowPageBuilder();
      for (let i = 0; i < count; i++) once.addRow(rowOf(i));
      const lengths = once.finish().map((page) => (page as unknown as { length: number }).length);
      expect(lengths.length).toBeGreaterThanOrEqual(least);

      const document = openDocument(undefined);
      const store = storeOf(document);
      store.createLayer(layer('a'));
      const builder = createRowPageBuilder();
      const parts = partsOf(count);
      const given: number[] = [];
      for (const [p, part] of parts.entries()) {
        for (const row of part) builder.addRow(row);
        const pages = post(p === parts.length - 1 ? builder.finish() : builder.finishReady());
        for (const page of pages) given.push((page as unknown as { length: number }).length);
        if (pages.length > 0) {
          expect(store.transact(() => store.createRowsFromPages('a', pages), 'remote')).toBe(true);
        }
        // Frames between the parts, as a document opened draws between its blocks
        for (let f = 0; f < 3; f++) frame(document);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      expect(given).toEqual(lengths);
      const pages = listPages(document.rows);
      for (let f = 0; f < 32 && pages.hasPendingWork; f++) frame(document);
      expect(pages.hasPendingWork).toBe(false);
      expect(pages.versionStats().swapped).toBe(0);
      expect(store.tables.get('a')?.rowCount).toBe(count);
    });
  }
});

/** The ids of the rows of pages, in their order */
function idsOf(pages: readonly RowPage[]): string[] {
  const decoder = new TextDecoder();
  return pages.flatMap((page) => {
    const { length, ids } = page as unknown as {
      length: number;
      ids: { offsets: Int32Array; bytes: Uint8Array };
    };
    return Array.from({ length }, (_, r) =>
      decoder.decode(ids.bytes.subarray(ids.offsets[r], ids.offsets[r + 1])),
    );
  });
}
