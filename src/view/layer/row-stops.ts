// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing of a run of rows that stops before some of them, so that the painting of the drape
 * goes on there (`drape-sections.ts`)
 */

import type { DrapeStop } from './drape-sections.js';

/** A stop before a row, by the number of the row */
export interface RowStop extends DrapeStop {
  readonly row: number;
}

/**
 * Draws the rows `[from, to)`, stopping before the rows of the stops
 *
 * The rows need not follow those drawn before: the rows the drape paints are in no chunk. So every
 * stop before `to` is made, and those before `from` come before anything is drawn. A stop made
 * again does nothing (the painting only goes forward), so nothing is kept from one run to the next.
 *
 * @param stops The stops, in the order of their rows
 */
export function drawThroughStops(
  stops: readonly RowStop[],
  from: number,
  to: number,
  draw: (from: number, to: number) => void,
  stop: (at: RowStop) => void,
): void {
  let at = from;
  for (const next of stops) {
    if (next.row >= to) break;
    if (next.row > at) {
      draw(at, next.row);
      at = next.row;
    }
    stop(next);
  }
  if (at < to) draw(at, to);
}

/** Makes the stops before a row, with nothing to draw */
export function passStops(
  stops: readonly RowStop[],
  before: number,
  stop: (at: RowStop) => void,
): void {
  for (const next of stops) {
    if (next.row >= before) break;
    stop(next);
  }
}
