// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures of a layer of many features moved, turned and scaled by the sketch of an extension
 * on the globe (`surface-motion.ts`): the fast path against the current path
 *
 * The program of the rows reads every kind of operation on the globe for the points and the
 * Circles (`table-motion-reads.ts`): their shapes on the two paths lie within a pixel of each
 * other, every pixel drawn on in either (alpha from half its coverage) with one drawn on at most a
 * pixel away in the other (`inkOff`). The shades of their antialiased edges differ by tens of
 * levels, which the comparison of the colors would count.
 *
 * The solid lines and the areas lie 2 pixels off in a few pixels near the edge of the globe seen:
 * the program does not read them, and they are drawn as the sketch draws them. The dashed and
 * dotted lines, the areas with a dashed outline and the features of a custom type are drawn one at
 * a time on the globe, from the rows as drawn. Each of these draws with the set the picture it
 * draws without it, the same in every channel.
 *
 * With `DRAW_PICTURES_OUT` set to a folder, the pictures are written there
 * (`compare-pictures.ts`), as `globe-motion/<operation>/<path>`.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../test-utils.js';
import { unmatchedBetweenNeighbours, writePicture } from './compare-pictures.js';
import { type Bundle, bundlePage, launchBrowser } from './harness.js';
import {
  inkOff,
  type Kind,
  motionDocument,
  openSurfacePage,
  operationsOf,
  sameWithin,
  sketchesOf,
  take,
} from './surface-motion.js';

/** The kinds the program of the rows moves on the globe */
const READ_KINDS: readonly Kind[] = ['point', 'circle'];

/** The kinds drawn as the sketch draws them on the globe */
const UNREAD_KINDS: readonly Kind[] = ['line', 'area', 'dashed', 'dotted', 'dashedArea', 'mark'];

const OUT = process.env.DRAW_PICTURES_OUT;

let browser: Browser;
let bundle: Bundle;
let page: Page;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
  page = await openSurfacePage(browser, bundle, 'globe');
}, browserTimeout(90_000));

afterAll(async () => {
  await browser?.close();
});

describe('the pictures of many features moved, turned and scaled on the globe', () => {
  for (const [name, operation] of operationsOf('globe')) {
    it(`are within a pixel moved by a set of motion as drawn by the sketch: ${name}`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const document = motionDocument('globe', READ_KINDS);
      const { move, fillers } = sketchesOf('globe', operation);
      const still = await take(page, document, []);
      const fast = await take(page, document, [move]);
      const current = await take(page, document, [...fillers, move]);
      if (OUT) {
        await writePicture(OUT, `globe-motion/${name}/fast`, fast);
        await writePicture(OUT, `globe-motion/${name}/current`, current);
      }
      // The comparison tells the operation apart
      expect(unmatchedBetweenNeighbours(fast, still)).toBeGreaterThan(1_000);
      expect(inkOff(fast, still, 1)).toBeGreaterThan(1_000);
      expect(inkOff(fast, current, 1)).toBe(0);
    });
  }

  for (const [name, operation] of operationsOf('globe')) {
    it(`draw the kinds not read as before the sets of motion: ${name}`, {
      timeout: browserTimeout(180_000),
    }, async () => {
      const document = motionDocument('globe', UNREAD_KINDS);
      const { move, fillers } = sketchesOf('globe', operation);
      const still = await take(page, document, []);
      const fast = await take(page, document, [move]);
      const current = await take(page, document, [...fillers, move]);
      if (OUT) {
        await writePicture(OUT, `globe-motion/${name}/unread-fast`, fast);
        await writePicture(OUT, `globe-motion/${name}/unread-current`, current);
      }
      expect(unmatchedBetweenNeighbours(fast, still)).toBeGreaterThan(1_000);
      expect(sameWithin(fast, current, 0)).toBe(true);
    });
  }
});
