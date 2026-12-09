// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The sets of the IDs of rows: the references of the rows in their order, and one bit per
 * reference to find a row, read as IDs
 */

import { describe, expect, it } from 'vitest';
import { RowIdSet, type RowIds } from './row-id-set.js';

/** The rows of a document whose row `ref` has the ID `r<ref>` */
function rowsOf(deleted: ReadonlySet<number> = new Set()): RowIds {
  return {
    getRowId: (ref) => (ref >= 0 ? `r${ref}` : undefined),
    getRowRef: (id) => {
      const ref = Number(id.slice(1));
      return id.startsWith('r') && Number.isInteger(ref) && !deleted.has(ref) ? ref : undefined;
    },
  };
}

describe('RowIdSet', () => {
  it('reads the IDs in the order of its rows, and finds them', () => {
    const set = new RowIdSet(rowsOf(), Int32Array.of(40, 3, 70, 1));
    expect(set.count()).toBe(4);
    expect([...set.iterate()]).toEqual(['r40', 'r3', 'r70', 'r1']);
    expect(set.toArray()).toEqual(['r40', 'r3', 'r70', 'r1']);
    for (const id of ['r40', 'r3', 'r70', 'r1']) expect(set.has(id)).toBe(true);
    for (const id of ['r0', 'r2', 'r41', 'r71', 'x']) expect(set.has(id)).toBe(false);
  });

  it('finds the rows of a set of more rows than it looks through one by one', () => {
    const refs = Int32Array.from({ length: 100 }, (_, i) => 1_000 + i * 3);
    const set = new RowIdSet(rowsOf(), refs);
    expect(set.has('r1000')).toBe(true);
    expect(set.has('r1297')).toBe(true);
    expect(set.has('r1001')).toBe(false);
    expect(set.has('r999')).toBe(false);
    expect(set.has('r1300')).toBe(false);
  });

  it('holds 100,000 rows in less than 500,000 bytes, once it has been asked for a row', () => {
    const refs = Int32Array.from({ length: 100_000 }, (_, i) => i * 2);
    const set = new RowIdSet(rowsOf(), refs);
    expect(set.has('r199998')).toBe(true);
    expect(set.has('r199997')).toBe(false);
    expect(set.byteLength).toBeLessThan(500_000);
  });

  it('throws tooManyItems for an array of more than 10,000 IDs, and reads them one at a time', () => {
    const set = new RowIdSet(
      rowsOf(),
      Int32Array.from({ length: 10_001 }, (_, i) => i),
    );
    expect(() => set.toArray()).toThrow(expect.objectContaining({ code: 'tooManyItems' }));
    let read = 0;
    for (const _ of set.iterate()) read += 1;
    expect(read).toBe(10_001);
  });

  it('keeps the IDs of its rows deleted, and leaves them out of the rows it gives', () => {
    const deleted = new Set<number>();
    const rows = rowsOf(deleted);
    const set = new RowIdSet(rows, Int32Array.of(5, 6, 7));
    deleted.add(6);
    // Told while the row still reads its ID, as the layer tells a change
    set.rowsDeleted([Int32Array.of(6)], 1);
    expect(Array.from(set.rowRefs())).toEqual([5, 7]);
    expect([...set.iterate()]).toEqual(['r5', 'r6', 'r7']);
    expect(set.has('r6')).toBe(true);
  });

  it('gives a row deleted again once a restore wrote it back with its reference and its ID', () => {
    const deleted = new Set<number>();
    const rows = rowsOf(deleted);
    const set = new RowIdSet(rows, Int32Array.of(5, 6, 7));
    deleted.add(6);
    set.rowsDeleted([Int32Array.of(6)], 1);
    deleted.delete(6);
    expect(Array.from(set.rowRefs())).toEqual([5, 6, 7]);
    expect(set.has('r6')).toBe(true);
  });

  it('gives a row back once a restore wrote it back, read between the deletion and the restore', () => {
    const deleted = new Set<number>();
    const set = new RowIdSet(rowsOf(deleted), Int32Array.of(5, 6, 7));
    deleted.add(6);
    set.rowsDeleted([Int32Array.of(6)], 1);
    expect(Array.from(set.rowRefs())).toEqual([5, 7]);
    expect(set.holdsRow(6)).toBe(false);
    deleted.delete(6);
    expect(Array.from(set.rowRefs())).toEqual([5, 6, 7]);
    expect(set.holdsRow(6)).toBe(true);
  });

  it('does not give a row restored, deleted again and whose reference another feature took', () => {
    const deleted = new Set<number>();
    const ids = new Map<number, string>();
    const rows: RowIds = {
      getRowId: (ref) => ids.get(ref) ?? `r${ref}`,
      getRowRef: (id) => {
        if (id === 'other') return ids.get(6) === 'other' ? 6 : undefined;
        return rowsOf(deleted).getRowRef(id);
      },
    };
    const set = new RowIdSet(rows, Int32Array.of(5, 6, 7));
    deleted.add(6);
    set.rowsDeleted([Int32Array.of(6)], 1);
    deleted.delete(6);
    expect(Array.from(set.rowRefs())).toEqual([5, 6, 7]);
    // Deleted again: no ID is copied again, and its reference goes to another feature
    deleted.add(6);
    set.rowsDeleted([Int32Array.of(6)], 1);
    expect(Array.from(set.rowRefs())).toEqual([5, 7]);
    ids.set(6, 'other');
    expect(Array.from(set.rowRefs())).toEqual([5, 7]);
    expect(set.holdsRow(6)).toBe(false);
    expect(set.has('other')).toBe(false);
  });

  it('makes a set without some of its rows that holds a row deleted as it does', () => {
    const deleted = new Set<number>();
    const ids = new Map<number, string>();
    const rows: RowIds = {
      getRowId: (ref) => ids.get(ref) ?? `r${ref}`,
      getRowRef: (id) => {
        if (id === 'other') return ids.get(7) === 'other' ? 7 : undefined;
        return rowsOf(deleted).getRowRef(id);
      },
    };
    const set = new RowIdSet(rows, Int32Array.of(5, 6, 7, 8));
    deleted.add(6);
    deleted.add(7);
    set.rowsDeleted([Int32Array.of(6, 7)], 2);
    const without = new RowIdSet(rows, set.refsWithout(new RowIdSet(rows, Int32Array.of(8))));
    without.takeCopiesOf(set);
    expect(Array.from(without.rowRefs())).toEqual([5]);
    // 6 restored with its reference and its ID; the reference of 7 taken by another feature
    deleted.delete(6);
    deleted.delete(7);
    ids.set(7, 'other');
    expect(Array.from(without.rowRefs())).toEqual([5, 6]);
    expect([5, 6, 7, 8].map((ref) => without.holdsRow(ref))).toEqual([true, true, false, false]);
    expect(without.has('r7')).toBe(true);
    expect(without.has('other')).toBe(false);
  });

  it('reads the ID of a row brought back once, until it is deleted again', () => {
    const deleted = new Set<number>();
    const base = rowsOf(deleted);
    let idsRead = 0;
    const rows: RowIds = {
      getRowId: (ref) => {
        idsRead += 1;
        return base.getRowId(ref);
      },
      getRowRef: (id) => base.getRowRef(id),
    };
    const set = new RowIdSet(rows, Int32Array.of(5, 6, 7));
    deleted.add(6);
    set.rowsDeleted([Int32Array.of(6)], 1);
    deleted.delete(6);
    expect(set.holdsRow(6)).toBe(true);
    const read = idsRead;
    for (let i = 0; i < 10; i++) set.holdsRow(6);
    set.rowRefs();
    expect(idsRead).toBe(read);
    // Deleted again, then brought back again: read once more
    deleted.add(6);
    set.rowsDeleted([Int32Array.of(6)], 1);
    expect(set.holdsRow(6)).toBe(false);
    deleted.delete(6);
    expect(set.holdsRow(6)).toBe(true);
    expect(idsRead).toBe(read + 1);
  });

  it('makes a set with rows added that holds a row deleted as it does', () => {
    const deleted = new Set<number>();
    const rows = rowsOf(deleted);
    const set = new RowIdSet(rows, Int32Array.of(5, 6));
    deleted.add(6);
    set.rowsDeleted([Int32Array.of(6)], 1);
    const added = new RowIdSet(rows, set.refsWith(Int32Array.of(9, 5, 9)));
    added.takeCopiesOf(set);
    expect(Array.from(added.rowRefs())).toEqual([5, 9]);
    deleted.delete(6);
    expect(Array.from(added.rowRefs())).toEqual([5, 6, 9]);
  });

  it('holds its rows by their references alone', () => {
    const deleted = new Set<number>();
    const set = new RowIdSet(rowsOf(deleted), Int32Array.of(5, 6, 7));
    expect([5, 6, 7].map((ref) => set.holdsRow(ref))).toEqual([true, true, true]);
    expect([4, 8].map((ref) => set.holdsRow(ref))).toEqual([false, false]);
    deleted.add(7);
    set.rowsDeleted([Int32Array.of(7)], 1);
    expect(set.holdsRow(7)).toBe(false);
  });

  it('does not give the reference of a row deleted that another row took', () => {
    const deleted = new Set<number>();
    const ids = new Map<number, string>();
    const rows: RowIds = {
      getRowId: (ref) => ids.get(ref) ?? `r${ref}`,
      getRowRef: (id) => rowsOf(deleted).getRowRef(id),
    };
    const set = new RowIdSet(rows, Int32Array.of(5, 6, 7));
    deleted.add(6);
    set.rowsDeleted([Int32Array.of(6)], 1);
    // The reference given to another row, whose ID is another
    ids.set(6, 'other');
    expect(Array.from(set.rowRefs())).toEqual([5, 7]);
    expect([...set.iterate()]).toEqual(['r5', 'r6', 'r7']);
  });

  it('gives the same rows until it copies another ID, and the references of the rows it copied', () => {
    const deleted = new Set<number>();
    const set = new RowIdSet(rowsOf(deleted), Int32Array.of(5, 6, 7, 8));
    const whole = set.rowRefs();
    expect(set.rowRefs()).toBe(whole);
    deleted.add(6);
    set.rowsDeleted([Int32Array.of(6)], 1);
    const after = set.rowRefs();
    expect(after).not.toBe(whole);
    expect(Array.from(after)).toEqual([5, 7, 8]);
    expect(set.rowRefs()).toBe(after);
    deleted.add(8);
    set.rowsDeleted([Int32Array.of(8)], 1);
    expect(Array.from(set.rowRefs())).toEqual([5, 7]);
    expect(Array.from(set.copiedRefs())).toEqual([6, 8]);
  });

  it('finds and copies its rows from bits given as from bits of its own, and writes none of them', () => {
    const refs = Int32Array.from({ length: 100 }, (_, i) => 1_000 + i * 3);
    const bits = new Uint32Array((297 >>> 5) + 1);
    for (const ref of refs) bits[(ref - 1_000) >>> 5] |= 1 << ((ref - 1_000) & 31);
    const kept = bits.slice();
    const deletedGiven = new Set<number>();
    const deletedOwn = new Set<number>();
    const given = new RowIdSet(rowsOf(deletedGiven), refs, { least: 1_000, bits });
    const own = new RowIdSet(rowsOf(deletedOwn), refs);
    for (const id of ['r999', 'r1000', 'r1001', 'r1003', 'r1297', 'r1300']) {
      expect(given.has(id)).toBe(own.has(id));
    }
    for (const deleted of [deletedGiven, deletedOwn]) deleted.add(1_003);
    expect(given.rowsDeleted([Int32Array.of(1_003, 1_004)], 2)).toBe(
      own.rowsDeleted([Int32Array.of(1_003, 1_004)], 2),
    );
    expect(Array.from(given.rowRefs())).toEqual(Array.from(own.rowRefs()));
    expect(bits).toEqual(kept);
  });
});
