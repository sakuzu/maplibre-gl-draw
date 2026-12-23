// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The draws of the chunks of rows on a page of the end-to-end tests, for the scenes that hold only
 * when a chunk is packed or drawn as they need: where the chunks are packed from, on which turns
 * their rows are, and what each pass of a frame draws of them
 *
 * They are read through the class of the renderer the page carries (`page-entry.ts`), which every
 * draw instance of the page draws its rows with.
 */

import type { Page } from 'playwright-core';

/** A draw of a chunk of rows */
export interface RowsDraw {
  /** The rows the chunk holds */
  readonly rows: number;
  /** The longitude of the origin the chunk is packed from */
  readonly origin: number;
  /** The turn each row of the chunk is packed on */
  readonly turns: readonly number[];
  /** The turn the chunk is drawn on */
  readonly turn: number;
  /** Whether the frame draws the world in copies or once (null for a draw without a pass) */
  readonly mode: 'copies' | 'once' | null;
  /** The side of the antimeridian the draw keeps (0: everything) */
  readonly side: number;
  /** Whether the program of the rows moves rows of the chunk */
  readonly moved: boolean;
}

/** What the page keeps of the draws */
interface RowsDrawsWindow {
  e2e: {
    internals: {
      RowsRenderer: { prototype: { drawRange: (...args: unknown[]) => boolean } };
    };
  };
  rowsDraws?: RowsDraw[];
}

/** Forgets the draws of the chunks of rows so far, and keeps those from now on */
export async function watchRowsDraws(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as RowsDrawsWindow;
    const watched = w.rowsDraws !== undefined;
    w.rowsDraws = [];
    if (watched) return;
    const { prototype } = w.e2e.internals.RowsRenderer;
    const { drawRange } = prototype;
    prototype.drawRange = function (this: unknown, ...args: unknown[]): boolean {
      const drawn = drawRange.apply(this, args);
      const { data } = args[0] as {
        data: { rows: number; origin: [number, number]; turns: Int8Array };
      };
      const motion = args[9] as { sets: number } | undefined;
      const pass = args[10] as
        | { origin: [number, number]; mode: 'copies' | 'once'; side: number }
        | undefined;
      if (drawn) {
        w.rowsDraws?.push({
          rows: data.rows,
          origin: data.origin[0],
          turns: [...data.turns],
          turn: pass ? Math.round((pass.origin[0] - data.origin[0]) / 360) : 0,
          mode: pass?.mode ?? null,
          side: pass?.side ?? 0,
          moved: (motion?.sets ?? 0) !== 0,
        });
      }
      return drawn;
    };
  });
}

/** The draws of the chunks of rows since `watchRowsDraws` was called last */
export async function rowsDraws(page: Page): Promise<RowsDraw[]> {
  return page.evaluate(() => (window as unknown as RowsDrawsWindow).rowsDraws ?? []);
}
