// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows of the features the sketches name: a row none names is told apart by its reference,
 * and the rows are read again when the sketches or the rows change, or when they are too many
 */

import { describe, expect, it } from 'vitest';
import type { DrawnRows } from '../../store/built-in/drawn-rows.js';
import type { Sketches } from './sketches.js';
import { createTargetRows, TARGET_ROWS_KEPT } from './target-rows.js';

/** Sketches that name `ids`, with a revision the test changes */
function fakeSketches(ids: string[]): {
  sketches: Sketches;
  state: { revision: number; ids: string[] };
} {
  const state = { revision: 1, ids };
  const sketches = {
    get revision() {
      return state.revision;
    },
    *targets() {
      yield* state.ids;
    },
  } as unknown as Sketches;
  return { sketches, state };
}

/** Rows whose references are given by ID, with a revision the test changes */
function fakeRows(refs: Map<string, number>): { reader: DrawnRows; state: { revision: number } } {
  const state = { revision: 1 };
  const reader = {
    get revision() {
      return state.revision;
    },
    refOfId: (id: string) => refs.get(id),
  } as unknown as DrawnRows;
  return { reader, state };
}

describe('the rows of the targets of the sketches', () => {
  it('tells the rows named from the others, reading the targets once while nothing changes', () => {
    const { sketches } = fakeSketches(['a', 'b', 'gone']);
    const { reader } = fakeRows(
      new Map([
        ['a', 3],
        ['b', 7],
        ['c', 9],
      ]),
    );
    const rows = createTargetRows(sketches);
    expect(rows.mayName(reader, 3)).toBe(true);
    expect(rows.mayName(reader, 7)).toBe(true);
    expect(rows.mayName(reader, 9)).toBe(false);
    for (let ref = 0; ref < 100; ref++) rows.mayName(reader, ref);
    expect(rows.readings).toBe(1);
  });

  it('reads them again when the sketches change', () => {
    const { sketches, state } = fakeSketches(['a']);
    const { reader } = fakeRows(
      new Map([
        ['a', 3],
        ['c', 9],
      ]),
    );
    const rows = createTargetRows(sketches);
    expect(rows.mayName(reader, 9)).toBe(false);
    state.ids = ['a', 'c'];
    state.revision++;
    expect(rows.mayName(reader, 9)).toBe(true);
    expect(rows.readings).toBe(2);
  });

  it('reads them again when the rows change: a feature given back has another row', () => {
    const refs = new Map([['a', 3]]);
    const { sketches } = fakeSketches(['a']);
    const { reader, state } = fakeRows(refs);
    const rows = createTargetRows(sketches);
    expect(rows.mayName(reader, 11)).toBe(false);
    refs.set('a', 11);
    state.revision++;
    expect(rows.mayName(reader, 11)).toBe(true);
    expect(rows.mayName(reader, 3)).toBe(false);
  });

  it('reads them again for another reader of the rows', () => {
    const { sketches } = fakeSketches(['a']);
    const first = fakeRows(new Map([['a', 3]])).reader;
    const second = fakeRows(new Map([['a', 5]])).reader;
    const rows = createTargetRows(sketches);
    expect(rows.mayName(first, 3)).toBe(true);
    expect(rows.mayName(second, 3)).toBe(false);
    expect(rows.mayName(second, 5)).toBe(true);
  });

  it('keeps no rows past the limit: every row may be named', () => {
    const ids = Array.from({ length: TARGET_ROWS_KEPT + 1 }, (_, i) => `f${i}`);
    const { sketches } = fakeSketches(ids);
    const { reader } = fakeRows(new Map(ids.map((id, i) => [id, i])));
    const rows = createTargetRows(sketches);
    expect(rows.mayName(reader, TARGET_ROWS_KEPT * 10)).toBe(true);
  });
});
