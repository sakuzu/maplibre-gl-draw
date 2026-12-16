// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures of a layer of many features moved, turned and scaled by the sketch of an extension
 * on the globe (`surface-motion.ts`): the fast path against the current path
 *
 * The program of the rows draws the points, the solid lines, the areas and the Circles on the
 * globe, and reads no kind of operation there (`table-motion-reads.ts`). The dashed and dotted
 * lines, the areas with a dashed outline and the features of a custom type are drawn one at a time
 * on the globe, from the rows as drawn. Every kind draws with the set the picture it draws without
 * it, the same in every channel.
 *
 * With `DRAW_PICTURES_OUT` set to a folder, the pictures are written there
 * (`compare-pictures.ts`), as `globe-motion/<operation>/<kinds>/<path>`.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserTimeout } from '../test-utils.js';
import { unmatchedBetweenNeighbours, writePicture } from './compare-pictures.js';
import { type Bundle, bundlePage, launchBrowser } from './harness.js';
import {
  type Kind,
  motionDocument,
  openSurfacePage,
  operationsOf,
  sameWithin,
  sketchesOf,
  take,
} from './surface-motion.js';

/** The kinds the program of the rows draws on the globe */
const ROWS_KINDS: readonly Kind[] = ['point', 'line', 'area', 'circle'];

/** The kinds drawn one at a time on the globe */
const AT_ONCE_KINDS: readonly Kind[] = ['dashed', 'dotted', 'dashedArea', 'mark'];

/** The scenes: their kinds */
const SCENES: ReadonlyArray<readonly [string, readonly Kind[]]> = [
  ['drawn by the program of the rows', ROWS_KINDS],
  ['drawn one at a time', AT_ONCE_KINDS],
];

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
  for (const [scene, kinds] of SCENES) {
    for (const [name, operation] of operationsOf('globe')) {
      it(`are the same moved with a set of motion as without, ${scene}: ${name}`, {
        timeout: browserTimeout(180_000),
      }, async () => {
        const document = motionDocument('globe', kinds);
        const { move, fillers } = sketchesOf('globe', operation);
        const still = await take(page, document, []);
        const fast = await take(page, document, [move]);
        const current = await take(page, document, [...fillers, move]);
        if (OUT) {
          const path = `globe-motion/${name}/${kinds.join('-')}`;
          await writePicture(OUT, `${path}/fast`, fast);
          await writePicture(OUT, `${path}/current`, current);
        }
        // The comparison tells the operation apart
        expect(unmatchedBetweenNeighbours(fast, still)).toBeGreaterThan(1_000);
        expect(sameWithin(fast, current, 0)).toBe(true);
      });
    }
  }
});
