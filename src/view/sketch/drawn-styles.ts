// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The numbers of the looks the sketches put over rows: the table the reader of the rows as drawn
 * gives the drawing (`drawn-shapes.ts`), with the numbers of the looks of the document
 *
 * The rows of one look share a number of it (`DrawnRows.styleNumberOf`), which the drawing keeps
 * what it made of until the number is given to another look (`styleEpochOf`). A row a sketch puts
 * a look over is drawn with a number of its own here: one per pair of the number of the look of
 * the row and the list of the looks put over it (`StyleOverlays`, compared by their values),
 * taken from -2 down (-1 is the number of no look, which the built-in Store uses). What a number
 * holds is the pair alone: its look and its epoch are made when they are read, from the look and
 * the epoch the number of the document has now and the times the number was taken again, so that
 * no path of the writes of the document moves them on by hand. A number no sketch uses any more
 * is let go of
 * (`retain`), and taken again by another pair with another epoch. The look of a number is merged
 * once, and again only when the epoch of its number of the document or the times it was taken
 * change.
 *
 * A number is let go of only once the list of looks it was made for is no longer shown, not when
 * no row reads it any more: a feature under a sketch shown for long whose look the document
 * writes again and again leaves a number of its look before each time, until the sketch goes.
 * This is accepted: telling which numbers the rows read would read every row the sketches name
 * at each change of the document, where the numbers left are a few per write of the look of a
 * feature under a sketch, each an entry of the table and no work of the drawing.
 *
 * @internal
 */

import type { FeatureStyle } from '../../shared/types/model.js';
import { mergedRecord } from '../../shared/utils/feature-patch.js';

/** A look put over a row: the keys it gives, a key given as undefined removed */
export type StyleOverlay = Readonly<Partial<FeatureStyle>>;

/**
 * The looks put over a row, in the order they are put, a later one over an earlier: those of the
 * sketches applied to the row in the order of their kinds (the sketch of a patch, the sketches of
 * vertices in the order they were added, then the sketch that moves it), and for each sketch that
 * of its patch, then its own. The list is the key of the table: the sketches give one list per set
 * of sketches applied to rows, kept while their looks are kept
 */
export type StyleOverlays = readonly StyleOverlay[];

/**
 * What the numbers are read over: the looks of the numbers of the document
 *
 * @internal
 */
export interface StyleBase {
  /** The look of a number of the document (undefined for a number of no look) */
  styleOf(number: number): Readonly<FeatureStyle> | undefined;
  /** The times a number of the document was given to another look */
  epochOf(number: number): number;
}

/**
 * The numbers of the looks put over rows
 *
 * @internal
 */
export interface DrawnStyles {
  /** The number of a row of a number of the document with looks put over it */
  numberOf(base: number, overlays: StyleOverlays): number;
  /** Whether a number is one of this table (-2 and below) */
  owns(number: number): boolean;
  /** The look of a number of this table: that of its number of the document, with its looks put */
  styleOf(number: number): Readonly<FeatureStyle> | undefined;
  /** The epoch of a number of this table, made from that of its number of the document */
  epochOf(number: number): number;
  /**
   * Lets go of the numbers of the lists of looks that are none of those given (the lists of the
   * sketches shown, and of the sketches put together over rows): they are taken again by other
   * pairs
   */
  retain(overlays: Iterable<StyleOverlays>): void;
}

/** Whether two looks hold the same keys with the same values */
function sameOverlay(a: StyleOverlay, b: StyleOverlay): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  const record = (style: object) => style as Record<string, unknown>;
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key in b && Object.is(record(a)[key], record(b)[key]))
  );
}

/** Whether two lists of looks are the same looks in the same order */
function sameOverlays(a: StyleOverlays, b: StyleOverlays): boolean {
  return a === b || (a.length === b.length && a.every((overlay, i) => sameOverlay(overlay, b[i])));
}

/** A pairing of two numbers from 0 into one, a different number for every pair */
function pair(a: number, b: number): number {
  return ((a + b) * (a + b + 1)) / 2 + b;
}

/** What a number of the table holds */
interface Slot {
  /** The number of the document */
  base: number;
  /** The looks put over it (the list the sketches gave first) */
  overlays: StyleOverlays;
  /** The times the number was taken */
  taken: number;
  /** Whether a pair holds it */
  used: boolean;
  /**
   * Its look as last merged, with the epoch of its number of the document and the times it was
   * taken then (null before it is read)
   */
  merged: { readonly epoch: number; readonly taken: number; readonly style: FeatureStyle } | null;
}

/**
 * Makes the table of the numbers of the looks put over rows, over the looks of the document
 *
 * @internal
 */
export function createDrawnStyles(base: StyleBase): DrawnStyles {
  /** The numbers, from -2 down: the slot of number `-2 - i` at `i` */
  const slots: Slot[] = [];
  /** The numbers of the lists of looks given, by the list, then by the number of the document */
  const byOverlays = new Map<StyleOverlays, Map<number, number>>();
  /** The numbers let go of, taken again first */
  const free: number[] = [];

  /** The list of looks the table knows that holds the same looks (the one given when none) */
  const knownOf = (overlays: StyleOverlays): StyleOverlays => {
    if (byOverlays.has(overlays)) return overlays;
    for (const known of byOverlays.keys()) if (sameOverlays(known, overlays)) return known;
    return overlays;
  };

  const slotOf = (number: number): Slot | undefined => slots[-2 - number];

  return {
    numberOf(baseNumber, given) {
      const overlays = knownOf(given);
      let numbers = byOverlays.get(overlays);
      if (!numbers) {
        numbers = new Map();
        byOverlays.set(overlays, numbers);
      }
      const known = numbers.get(baseNumber);
      if (known !== undefined) return known;
      let number = free.pop();
      if (number === undefined) {
        number = -2 - slots.length;
        slots.push({ base: baseNumber, overlays, taken: 0, used: false, merged: null });
      }
      const slot = slotOf(number) as Slot;
      slot.base = baseNumber;
      slot.overlays = overlays;
      slot.taken += 1;
      slot.used = true;
      numbers.set(baseNumber, number);
      return number;
    },
    owns: (number) => number <= -2 && slotOf(number) !== undefined,
    styleOf(number) {
      const slot = slotOf(number);
      if (!slot) return undefined;
      const epoch = slot.base < 0 ? 0 : base.epochOf(slot.base);
      const { merged } = slot;
      if (merged && merged.epoch === epoch && merged.taken === slot.taken) return merged.style;
      let style = (base.styleOf(slot.base) ?? {}) as Record<string, unknown>;
      for (const overlay of slot.overlays) {
        style = mergedRecord(style, overlay as Record<string, unknown>);
      }
      slot.merged = { epoch, taken: slot.taken, style: style as FeatureStyle };
      return style as Readonly<FeatureStyle>;
    },
    epochOf(number) {
      const slot = slotOf(number);
      if (!slot) return 0;
      const baseEpoch = slot.base < 0 ? 0 : base.epochOf(slot.base);
      return pair(slot.taken, baseEpoch);
    },
    retain(shown) {
      const kept = new Set<StyleOverlays>();
      for (const overlays of shown) kept.add(knownOf(overlays));
      for (const [overlays, numbers] of byOverlays) {
        if (kept.has(overlays)) continue;
        for (const number of numbers.values()) {
          const slot = slotOf(number);
          if (slot) slot.used = false;
          free.push(number);
        }
        byOverlays.delete(overlays);
      }
    },
  };
}
