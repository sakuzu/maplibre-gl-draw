// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes a reading of a selection of many features keeps (`bulk-selection-held.ts`) against
 * brute force: rows added, taken out and added again in other classes, the extents of every class
 * after each change the same as those of the rows kept, to the bit; the rows read without a box
 * kept as such. And when a reading held still holds the rows once a drag is composed over a set
 * (`composesOver`).
 */

import { describe, expect, it } from 'vitest';
import { composesOver, type HeldRows } from './bulk-selection.js';
import { NO_BOX, ReadBoxes, RowBoxes } from './bulk-selection-held.js';

/** A random number generator of a fixed seed (mulberry32) */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Box = [number, number, number, number];

interface Kept {
  readonly cls: number;
  readonly box: Box;
  readonly area: boolean;
}

/** The extents of the rows of a class, all and those with an area, by brute force */
function bruteExtents(kept: ReadonlyMap<number, Kept>, cls: number) {
  const all: Box = [Infinity, Infinity, -Infinity, -Infinity];
  const areas: Box = [Infinity, Infinity, -Infinity, -Infinity];
  let size = 0;
  const widen = (into: Box, box: Box) => {
    into[0] = Math.min(into[0], box[0]);
    into[1] = Math.min(into[1], box[1]);
    into[2] = Math.max(into[2], box[2]);
    into[3] = Math.max(into[3], box[3]);
  };
  for (const row of kept.values()) {
    if (row.cls !== cls) continue;
    size++;
    widen(all, row.box);
    if (row.area) widen(areas, row.box);
  }
  return { all, areas, size };
}

const boxOf = (extent: { minX: number; minY: number; maxX: number; maxY: number }): Box => [
  extent.minX,
  extent.minY,
  extent.maxX,
  extent.maxY,
];

describe('the boxes of the rows a reading kept', () => {
  it('give the extents of the rows of each class as they are, rows taken out and added again', () => {
    const next = random(5);
    const CLASSES = 4;
    for (let trial = 0; trial < 12; trial++) {
      const boxes = new ReadBoxes();
      const kept = new Map<number, Kept>();
      const empty = new Set<number>();
      const rows = 3_000 + Math.floor(next() * 3_000);
      const put = (ref: number) => {
        if (next() < 0.05) {
          boxes.addEmpty(ref);
          empty.add(ref);
          return;
        }
        const x = next() * 100 - 50;
        const y = next() * 80 - 40;
        const box: Box = [x, y, x + next(), y + next()];
        const row = { cls: Math.floor(next() * CLASSES), box, area: next() < 0.5 };
        boxes.add(ref, row.cls, box[0], box[1], box[2], box[3], row.area);
        kept.set(ref, row);
      };
      for (let ref = 0; ref < rows; ref++) put(ref);
      for (let step = 0; step < 2_000; step++) {
        const ref = Math.floor(next() * (rows + 50));
        const was = kept.get(ref)?.cls ?? (empty.has(ref) ? NO_BOX : -1);
        expect(boxes.classOf(ref)).toBe(was);
        expect(boxes.remove(ref)).toBe(was);
        kept.delete(ref);
        empty.delete(ref);
        if (next() < 0.6) put(ref);
        if (step % 50 !== 0) continue;
        for (let cls = 0; cls < CLASSES; cls++) {
          const want = bruteExtents(kept, cls);
          const of = boxes.of(cls);
          expect(of?.size ?? 0, `the rows of class ${cls}`).toBe(want.size);
          if (!of || want.size === 0) continue;
          const extents = of.extents();
          expect(boxOf(extents.all), `the box of class ${cls}`).toEqual(want.all);
          expect(boxOf(extents.areas), `the box of the areas of class ${cls}`).toEqual(want.areas);
        }
        expect(boxes.size).toBe(kept.size);
      }
      for (const [ref, row] of kept) {
        expect(boxes.holds(ref, row.cls, ...row.box)).toBe(true);
        expect(boxes.areaOf(ref)).toBe(row.area);
      }
      for (const ref of empty) {
        expect(boxes.classOf(ref)).toBe(NO_BOX);
        expect(boxes.areaOf(ref)).toBe(false);
      }
    }
  });

  it('keep the box of a class as the rows are while none left, and once rows left', () => {
    const boxes = new RowBoxes();
    const at = [
      boxes.add(0, 0, 1, 1, true),
      boxes.add(5, 5, 6, 6, false),
      boxes.add(-3, 2, -2, 3, true),
    ];
    expect(boxOf(boxes.extents().all)).toEqual([-3, 0, 6, 6]);
    boxes.remove(at[1]);
    expect(boxOf(boxes.extents().all), 'the box narrows').toEqual([-3, 0, 1, 3]);
    expect(boxOf(boxes.extents().areas)).toEqual([-3, 0, 1, 3]);
    boxes.remove(at[1]);
    expect(boxes.size).toBe(2);
    expect(boxes.slots).toBe(3);
  });
});

describe('a reading held when a drag is composed over a set', () => {
  /** A reading held of the rows of classes, `movable` rows of no set that may move */
  function held(rows: Record<number, number>, movable = 0): HeldRows {
    const boxes = new ReadBoxes();
    let ref = 0;
    for (const [cls, count] of Object.entries(rows)) {
      for (let k = 0; k < count; k++) boxes.add(ref++, Number(cls), 0, 0, 1, 1, true);
    }
    return { composed: 0, boxes, movable };
  }

  it('still holds rows of that set and rows of no set that stay', () => {
    expect(composesOver(held({ 1: 10 }), 1)).toBe(true);
    expect(composesOver(held({ 0: 5, 1: 10 }), 1)).toBe(true);
  });

  it('does not when a row of no set may move', () => {
    expect(composesOver(held({ 0: 5, 1: 10 }, 1), 1)).toBe(false);
  });

  it('does not when another set holds rows', () => {
    expect(composesOver(held({ 1: 10, 2: 3 }), 1)).toBe(false);
    expect(composesOver(held({ 1: 10, 7: 1 }), 1)).toBe(false);
  });

  it('does when the rows another set held all left it', () => {
    const reading = held({ 1: 10, 2: 1 });
    reading.boxes.remove(10);
    expect(composesOver(reading, 1)).toBe(true);
  });
});
