// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the bits of the rows the filters hide: read by a reference, and compared between two
 * readings whose bits start at other references
 */

import { describe, expect, it } from 'vitest';
import type { RowRefBits } from '../document-access.js';
import {
  filteredLayersChanged,
  filteredRowsChanged,
  hasRowBit,
  RowFilters,
} from './row-filters.js';

/** The rows of one layer, whose only property `n` is the reference itself */
function tablesOf(refs: number[]) {
  return {
    get: () => ({ rowCount: refs.length, listRowRefs: () => Int32Array.from(refs) }),
    getRowRef: (id: string) => (refs.includes(Number(id)) ? Number(id) : undefined),
    getRowId: (ref: number) => String(ref),
    readValues: (rows: Int32Array) => ({
      rows,
      fields: new Map([['properties:n', [...rows]]]),
      deleted: Uint8Array.from(rows, (ref) => (refs.includes(ref) ? 0 : 1)),
    }),
  } as unknown as ConstructorParameters<typeof RowFilters>[0];
}

/** The bits a filter that hides some references makes */
function bitsOf(refs: number[], hidden: number[]): ReadonlyMap<string, RowRefBits> {
  const filters = new RowFilters(tablesOf(refs));
  filters.set('L', { propertyKeys: ['n'], isShown: ([n]) => !hidden.includes(n as number) });
  return filters.hidden;
}

describe('the bits of the rows hidden', () => {
  const refs = [0, 1, 31, 32, 63, 64, 500, 100_031, 100_032];

  it.each([[[0]], [[31, 32]], [[500]], [[100_031, 100_032]], [[1, 63, 64, 100_032]], [refs], [[]]])(
    'hold %j',
    (hidden) => {
      const bits = bitsOf(refs, hidden).get('L');
      expect(refs.filter((ref) => hasRowBit(bits, ref))).toEqual(hidden);
      expect([2, 33, 499, 100_030, 2_000_000].some((ref) => hasRowBit(bits, ref))).toBe(false);
    },
  );

  it('give the rows that differ between two readings, each once', () => {
    const cases: Array<[number[], number[]]> = [
      [
        [0, 31],
        [31, 500],
      ],
      [[100_032], [1]],
      [[], [31, 63]],
      [[31, 63], []],
      [refs, [64]],
      [[64], [64]],
    ];
    for (const [a, b] of cases) {
      const differ = refs.filter((ref) => a.includes(ref) !== b.includes(ref));
      const [before, now] = [bitsOf(refs, a), bitsOf(refs, b)];
      expect([...filteredRowsChanged(before, now)]).toEqual(differ);
      expect(filteredLayersChanged(before, now)).toEqual(differ.length > 0 ? ['L'] : []);
      expect([...filteredRowsChanged(before, new Map())]).toEqual(a);
    }
  });
});
