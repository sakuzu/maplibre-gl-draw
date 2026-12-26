// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Where the painting of the drape is cut, so that what it does not paint is drawn in its order
 *
 * The drape paints the polygons and the lines of the whole map as one list of elements. The points,
 * the circles and the shapes of the extensions are drawn by the layers, and the images are pasted
 * onto the ground, so the list is painted in sections, with those drawn between them.
 *
 * While the elements are collected, `DrapeBreaks` writes down one list in the drawing order: the
 * start of each entry of the stack (a layer or a dataset), the images, and the places inside an
 * entry where something painted comes right after a row the drape does not paint. The list says
 * only what the entries hold. Which places the painting is cut at is decided once per frame from
 * it (`placeDrapeCuts`), since a place inside an entry cannot always be used: its row may be gone,
 * or the dataset may still draw its own polygons.
 */

/** The most places inside one entry the painting is cut at. An entry with more is not cut inside */
export const DRAPE_ENTRY_CUTS = 8;

/** The start of an entry of the stack, with what the entry holds */
export interface DrapeEntryBreak {
  readonly kind: 'entry';
  /** The number of the elements before it */
  readonly afterElements: number;
  /** The ID of the layer or of the dataset */
  readonly entry: string;
  /** Whether it has an element or an image */
  readonly paints: boolean;
  /** Whether it has a row the drape does not paint */
  readonly draws: boolean;
  /** Whether such a row comes after the last thing painted */
  readonly drawsLast: boolean;
  /** The number of the contents of the dataset (null: a layer) */
  readonly contents: number | null;
}

/** The place of an image among the elements */
export interface DrapeImageBreak {
  readonly kind: 'image';
  readonly afterElements: number;
  readonly featureId: string;
}

/** A place inside an entry, between a row the drape does not paint and something painted */
export interface DrapeCutBreak {
  readonly kind: 'cut';
  readonly afterElements: number;
  readonly entry: string;
  /** The row after the place: the ID of its feature (a dataset: the number of the row) */
  readonly row: string | number;
}

/**
 * Something at a place among the elements, in the drawing order
 *
 * The place is a number of elements, so the list belongs to the elements it was collected with:
 * `bin-store.ts` holds the two in the same version, and the drawing takes both from the version
 * it draws. An old index drawn with new places would paint other elements, or none.
 */
export type DrapeBreak = DrapeEntryBreak | DrapeImageBreak | DrapeCutBreak;

/** A place in the painting of the drape: what is before it is painted before what is after it */
export interface DrapeMark {
  /** The number of the elements before it */
  readonly elements: number;
  /** The number of the breaks before it (it tells the images at the same place apart) */
  readonly at: number;
}

/** An entry whose rows are being collected */
interface OpenEntry {
  readonly id: string;
  /** Where its start is in the list */
  readonly at: number;
  readonly contents: number | null;
  /** The most places inside it */
  readonly cuts: number;
  /** The places inside it found so far (one more than `cuts` at most) */
  found: number;
  paints: boolean;
  draws: boolean;
  /** Whether a row not painted was found after the last thing painted */
  drawsLast: boolean;
}

/** Builds the list of the breaks while the elements are collected */
export class DrapeBreaks {
  private breaks: DrapeBreak[] = [];
  private open: OpenEntry | null = null;

  /** The list, in the drawing order */
  get list(): readonly DrapeBreak[] {
    return this.breaks;
  }

  /**
   * Starts an entry of the stack
   *
   * @param contents The number of the contents of the dataset (null: a layer)
   * @param cuts The most places inside it (0 when it cannot be cut inside)
   */
  beginEntry(entry: string, afterElements: number, contents: number | null, cuts: number): void {
    this.open = {
      id: entry,
      at: this.breaks.length,
      contents,
      cuts,
      found: 0,
      paints: false,
      draws: false,
      drawsLast: false,
    };
    // Written again with what it holds once its rows are read
    this.breaks.push(entryBreakOf(this.open, afterElements));
  }

  /** A row the drape does not paint */
  drawn(): void {
    const { open } = this;
    if (!open) return;
    open.draws = true;
    open.drawsLast = true;
  }

  /** An element is about to be added for a row (its feature ID, or its number in the dataset) */
  element(row: string | number, afterElements: number): void {
    this.painted(row, afterElements);
  }

  /** An image */
  image(featureId: string, afterElements: number): void {
    this.painted(featureId, afterElements);
    this.breaks.push({ kind: 'image', afterElements, featureId });
  }

  /** Ends the entry */
  endEntry(): void {
    const { open } = this;
    if (!open) return;
    this.open = null;
    this.breaks[open.at] = entryBreakOf(open, this.breaks[open.at].afterElements);
    if (open.found <= open.cuts) return;
    this.breaks = this.breaks.filter((each, at) => at < open.at || each.kind !== 'cut');
  }

  private painted(row: string | number, afterElements: number): void {
    const { open } = this;
    if (!open) return;
    if (open.drawsLast && open.found <= open.cuts) {
      open.found++;
      if (open.found <= open.cuts) {
        this.breaks.push({ kind: 'cut', afterElements, entry: open.id, row });
      }
    }
    open.paints = true;
    open.drawsLast = false;
  }
}

function entryBreakOf(open: OpenEntry, afterElements: number): DrapeEntryBreak {
  const { id, paints, draws, drawsLast, contents } = open;
  return { kind: 'entry', afterElements, entry: id, paints, draws, drawsLast, contents };
}

/** What is known of an entry in the frame drawn */
export interface DrapeEntryNow {
  /** Whether it is taken to hold a row the drape does not paint, whatever the list says */
  readonly draws: boolean;
  /** Whether a place inside it can be used */
  usable(cut: DrapeCutBreak): boolean;
}

/** A place the painting of the frame is cut at */
export interface DrapeCutPlace {
  /** The place in the list: what the list has from here on is painted after the cut */
  readonly at: number;
  readonly entry: string;
  /** The place inside the entry (null: the start of the entry) */
  readonly cut: DrapeCutBreak | null;
}

/**
 * The places the painting of a frame is cut at, in the drawing order
 *
 * The start of an entry with something to paint is cut when a row drawn below it comes after the
 * last cut. A place inside an entry that cannot be used is left out: what it parts is painted with
 * the section before it, so the rows drawn before it are in front of it, and the next entry is cut
 * at its start since the last thing the entry draws is then a row.
 *
 * The work is that of the list, not that of the rows.
 */
export function placeDrapeCuts(
  breaks: readonly DrapeBreak[],
  now: (entry: DrapeEntryBreak) => DrapeEntryNow,
): DrapeCutPlace[] {
  const places: DrapeCutPlace[] = [];
  // Whether a row was drawn since the last cut
  let drawn = false;
  let at = 0;
  while (at < breaks.length) {
    const entry = breaks[at];
    if (entry.kind !== 'entry') {
      at++;
      continue;
    }
    if (entry.paints && drawn) {
      places.push({ at, entry: entry.entry, cut: null });
      drawn = false;
    }
    const { draws, usable } = now(entry);
    let used = 0;
    let left = 0;
    for (at++; at < breaks.length; at++) {
      const cut = breaks[at];
      if (cut.kind === 'entry') break;
      if (cut.kind !== 'cut') continue;
      if (usable(cut)) {
        places.push({ at, entry: entry.entry, cut });
        used++;
      } else left++;
    }
    if (draws || left > 0) drawn = true;
    else if (used > 0) drawn = entry.drawsLast;
    else if (entry.draws) drawn = true;
  }
  return places;
}
