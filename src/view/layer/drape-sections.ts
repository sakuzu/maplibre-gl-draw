// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The painting of the analytic drape in sections, between what the layers draw
 *
 * The drape paints the polygons and the lines as one list of elements, and the layers draw the
 * rest. So that a point is seen behind the polygons over it, the painting is cut at the places of
 * the frame (`placeDrapeCuts` in terrain/drape/cuts.ts), and goes on when the drawing of the
 * layers comes to them.
 *
 * There is one operation, painting through a section, and it only goes forward: how far a copy of
 * the world is painted is kept through the slots of the frame (`DrapeCursor`). While the pack drawn
 * is of an order before, an entry may come sooner or later than its elements: they are then painted
 * at another place of the order for some frames, but never twice, and never left out.
 */

import type { Feature } from '../../store/types.js';
import type { DrapeBreak, DrapeCutPlace, DrapeMark } from '../terrain/drape/cuts.js';
import type { PendingQuad } from './drape-planner.js';

/** A place the painting of a slot stops at: the section after it */
export interface DrapeStop {
  readonly index: number;
}

/** A place inside an entry: something painted that comes after a row the drape does not paint */
export interface InsideStop extends DrapeStop {
  /** The row painted next: the ID of its feature (a dataset: the number of the row) */
  readonly before: string | number;
}

/** The places the painting stops at for an entry of the stack */
export interface EntryStops {
  /** The one before the entry */
  readonly start?: DrapeStop;
  /** Those inside it, in the drawing order */
  readonly inside: readonly InsideStop[];
}

/** The painting of the drape among the entries of a slot, on one copy of the world */
export interface DrapeSections {
  /** The stops of an entry in this frame (undefined: none) */
  of(entry: string): EntryStops | undefined;
  /** Paints what is not painted yet, through the section after the stop */
  paintThrough(stop: DrapeStop): void;
}

/** Goes on with the painting up to an entry of the stack, about to be drawn */
export function paintUpTo(sections: DrapeSections | undefined, entry: string): void {
  const start = sections?.of(entry)?.start;
  if (start) sections?.paintThrough(start);
}

/** Goes on with the painting through all that is of an entry, once its rows are drawn */
export function paintThroughEntry(sections: DrapeSections | undefined, entry: string): void {
  const last = sections?.of(entry)?.inside.at(-1);
  if (last) sections?.paintThrough(last);
}

/** How far the drape is painted on a copy of the world in a frame */
export interface DrapeCursor {
  mark: DrapeMark;
  /** The number of the images passed */
  quads: number;
}

/** The start of the painting of a frame */
export function newDrapeCursor(): DrapeCursor {
  return { mark: { elements: 0, at: 0 }, quads: 0 };
}

/** The part of the painting a slot does */
export interface DrapeSlot {
  /** Where each of its sections ends, in the drawing order (one at least) */
  readonly ends: readonly DrapeMark[];
  readonly stops: ReadonlyMap<string, EntryStops>;
  /** Whether it ends the painting of the frame: the highlight of the selection is painted last */
  readonly closes: boolean;
}

/**
 * Cuts the range of a slot into its sections
 *
 * @param places The places the frame is cut at. One at the start of the range cuts nothing
 */
export function drapeSlotOf(
  breaks: readonly DrapeBreak[],
  places: readonly DrapeCutPlace[],
  range: { readonly from: DrapeMark; readonly to: DrapeMark },
  closes: boolean,
): DrapeSlot {
  const ends: DrapeMark[] = [];
  const stops = new Map<string, { start?: DrapeStop; inside: InsideStop[] }>();
  for (const { at, entry, cut } of places) {
    if (at <= range.from.at || at >= range.to.at) continue;
    ends.push({ elements: breaks[at].afterElements, at });
    const index = ends.length;
    let held = stops.get(entry);
    if (!held) {
      held = { inside: [] };
      stops.set(entry, held);
    }
    if (cut) held.inside.push({ index, before: cut.row });
    else held.start = { index };
  }
  ends.push(range.to);
  return { ends, stops, closes };
}

/** What the sections are painted with, on one copy of the world */
export interface DrapePainter {
  /** Sets up the painting, out of the drawing of the layers */
  begin(): void;
  /** Paints the elements `[from, to)`, and with `closes` the highlight of the selection */
  elements(from: number, to: number, closes: boolean): void;
  image(feature: Feature): void;
  /** Goes back to the drawing of the layers */
  end(): void;
  /** Whether an element is selected */
  readonly hasSelection: boolean;
}

/** The painting of a slot, which the drawing of the slot starts and finishes */
export interface DrapeSlotSections extends DrapeSections {
  /** Paints all that is left of the slot */
  finish(): void;
}

/**
 * Starts the painting of a slot on one copy of the world
 *
 * @param quads The images, in the drawing order
 * @param cursor How far the copy is painted; it is moved on
 */
export function createDrapeSections(
  slot: DrapeSlot,
  quads: readonly PendingQuad[],
  cursor: DrapeCursor,
  painter: DrapePainter,
): DrapeSlotSections {
  const last = slot.ends.length - 1;
  let next = 0;

  const paintThrough = (index: number): void => {
    if (index < next) return;
    next = index + 1;
    const closes = slot.closes && index === last;
    const end = slot.ends[index];
    let from = cursor.mark.elements;
    let begun = false;
    const begin = (): void => {
      if (!begun) painter.begin();
      begun = true;
    };
    // An image is pasted between the elements below it and those above it
    for (; cursor.quads < quads.length && quads[cursor.quads].order < end.at; cursor.quads++) {
      const { at, feature } = quads[cursor.quads];
      begin();
      if (at > from) {
        painter.elements(from, at, false);
        from = at;
      }
      painter.image(feature);
    }
    // The highlight covers every element selected whatever the range, so it is painted once, over
    // the last section. Without it an empty section is not painted (it would be evaluated for every
    // pixel for nothing)
    if (end.elements > from || (closes && painter.hasSelection)) {
      begin();
      painter.elements(from, Math.max(from, end.elements), closes);
    }
    if (end.at > cursor.mark.at || end.elements > cursor.mark.elements) cursor.mark = end;
    if (begun) painter.end();
  };

  return {
    of: (entry) => slot.stops.get(entry),
    paintThrough: ({ index }) => paintThrough(index),
    finish: () => paintThrough(last),
  };
}

/**
 * Moves the start of the painting to the range of a slot, when the slot before it was not drawn:
 * what is of that slot is not painted in this one
 */
export function skipTo(cursor: DrapeCursor, mark: DrapeMark, quads: readonly PendingQuad[]): void {
  if (mark.at <= cursor.mark.at) return;
  cursor.mark = mark;
  while (cursor.quads < quads.length && quads[cursor.quads].order < mark.at) cursor.quads++;
}
