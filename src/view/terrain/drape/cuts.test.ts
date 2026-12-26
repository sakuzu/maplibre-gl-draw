// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The places the painting of the drape is cut at
 *
 * The stacks are written from the bottom to the top: each entry is a string of its rows, `p` a
 * polygon that paints an element, `o` a row the drape does not paint, `i` an image, and `x` a row
 * that paints nothing (a transparent polygon).
 */

import { describe, expect, it } from 'vitest';
import {
  DRAPE_ENTRY_CUTS,
  type DrapeBreak,
  DrapeBreaks,
  type DrapeEntryNow,
  placeDrapeCuts,
} from './cuts.js';

/** Collects a stack: the entries are named A, B, C... and a row `<entry><number>` */
function collect(entries: readonly string[], cuts = DRAPE_ENTRY_CUTS): readonly DrapeBreak[] {
  const breaks = new DrapeBreaks();
  let elements = 0;
  for (const [index, rows] of entries.entries()) {
    const entry = String.fromCharCode(65 + index);
    breaks.beginEntry(entry, elements, null, cuts);
    for (const [row, kind] of [...rows].entries()) {
      const id = `${entry}${row}`;
      if (kind === 'o') breaks.drawn();
      if (kind === 'i') breaks.image(id, elements);
      if (kind === 'p') breaks.element(id, elements++);
    }
    breaks.endEntry();
  }
  return breaks.list;
}

const ALL: DrapeEntryNow = { draws: false, usable: () => true };
const NONE: DrapeEntryNow = { draws: false, usable: () => false };

/** The cuts of a frame: the row after each, or the name of the entry whose start it is */
function cutsOf(
  breaks: readonly DrapeBreak[],
  now: (entry: string) => DrapeEntryNow = () => ALL,
): Array<string | number> {
  return placeDrapeCuts(breaks, ({ entry }) => now(entry)).map(({ entry, cut }) =>
    cut ? cut.row : entry,
  );
}

/** `n` points, each with a polygon after it */
const pairs = (n: number): string => 'op'.repeat(n);

describe('DrapeBreaks', () => {
  it('lists the starts of the entries, the images and the places inside them in one order', () => {
    expect(collect(['poip', 'o'])).toEqual([
      {
        kind: 'entry',
        afterElements: 0,
        entry: 'A',
        paints: true,
        draws: true,
        drawsLast: false,
        contents: null,
      },
      { kind: 'cut', afterElements: 1, entry: 'A', row: 'A2' },
      { kind: 'image', afterElements: 1, featureId: 'A2' },
      {
        kind: 'entry',
        afterElements: 2,
        entry: 'B',
        paints: false,
        draws: true,
        drawsLast: true,
        contents: null,
      },
    ]);
  });

  it('makes one place for a run of rows, and none for a row that paints nothing', () => {
    const cuts = (rows: string) => collect([rows]).filter(({ kind }) => kind === 'cut');
    expect(cuts('oooppp')).toHaveLength(1);
    expect(cuts('oxo')).toHaveLength(0);
    expect(cuts('oxp')).toEqual([{ kind: 'cut', afterElements: 0, entry: 'A', row: 'A2' }]);
  });

  it('keeps 8 places inside an entry, and none of an entry with more', () => {
    const cuts = (n: number) =>
      collect(['op', pairs(n), 'op'])
        .filter((each) => each.kind === 'cut')
        .map(({ entry }) => entry);
    expect(cuts(8)).toEqual(['A', ...Array(8).fill('B'), 'C']);
    expect(cuts(9)).toEqual(['A', 'C']);
    expect(cuts(1000)).toEqual(['A', 'C']);
  });

  it('keeps the images of an entry with too many places', () => {
    const list = collect([`${pairs(9)}i`]);
    expect(list.map(({ kind }) => kind)).toEqual(['entry', 'image']);
    expect(list[1].afterElements).toBe(9);
  });

  it('keeps no place inside an entry that cannot be cut', () => {
    expect(collect(['op'], 0).map(({ kind }) => kind)).toEqual(['entry']);
  });
});

describe('placeDrapeCuts', () => {
  it('cuts nothing while no row is drawn below something painted', () => {
    expect(cutsOf(collect(['p', 'pi', 'p']))).toEqual([]);
    expect(cutsOf(collect(['ppo', 'o']))).toEqual([]);
    expect(cutsOf([])).toEqual([]);
  });

  it('cuts the first entry painted above the rows drawn, once', () => {
    expect(cutsOf(collect(['o', 'p', 'p']))).toEqual(['B']);
    expect(cutsOf(collect(['po', 'o', 'p', 'p', 'o', 'i']))).toEqual(['C', 'F']);
  });

  it('cuts inside an entry, and not again at the next one painted right after it', () => {
    expect(cutsOf(collect(['pop', 'p']))).toEqual(['A2']);
    expect(cutsOf(collect(['popo', 'p']))).toEqual(['A2', 'B']);
  });

  it('cuts at the start of the next entry when a place below it cannot be used', () => {
    const list = collect(['opop', 'p']);
    expect(cutsOf(list, () => NONE)).toEqual(['B']);
    // One of the two is used: the rows before the other are drawn over what follows them
    const first: DrapeEntryNow = { draws: false, usable: ({ row }) => row === 'A1' };
    expect(cutsOf(list, () => first)).toEqual(['A1', 'B']);
  });

  it('cuts at the start of the next entry above one with too many places', () => {
    expect(cutsOf(collect([pairs(9), 'p']))).toEqual(['B']);
  });

  it('takes an entry that draws its own polygons as one that draws rows', () => {
    const list = collect(['p', 'p']);
    const own: DrapeEntryNow = { draws: true, usable: () => false };
    expect(cutsOf(list, (entry) => (entry === 'A' ? own : ALL))).toEqual(['B']);
  });

  it('names the place in the list each cut is at', () => {
    const list = collect(['opi', 'p']);
    const places = placeDrapeCuts(list, () => NONE);
    expect(places).toEqual([{ at: 3, entry: 'B', cut: null }]);
    expect(list[places[0].at]).toMatchObject({ kind: 'entry', entry: 'B' });
  });
});
