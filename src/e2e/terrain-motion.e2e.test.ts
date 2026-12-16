// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures of a layer of many features moved, turned and scaled by the sketch of an extension
 * on the terrain (`surface-motion.ts`): the fast path against the current path
 *
 * Seen from far, below the band of the drape (kept off it by a layer of many edges out of the
 * view), the program of the rows draws the points, the solid lines, the areas and the Circles on
 * the terrain, and reads no kind of operation there (`table-motion-reads.ts`). The dashed and
 * dotted lines, the areas with a dashed outline and the features of a custom type are drawn one at
 * a time on the terrain, from the rows as drawn. Every kind draws with the set the picture it
 * draws without it, the same in every channel.
 *
 * In the band of the drape, the drape paints the lines and the areas on the ground from the rows as
 * drawn, and reads no set: the picture with the set is the picture without it.
 *
 * With `DRAW_PICTURES_OUT` set to a folder, the pictures are written there
 * (`compare-pictures.ts`), as `terrain-motion/<surface>/<operation>/<path>`.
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
  type SurfaceName,
  sameWithin,
  sketchesOf,
  take,
} from './surface-motion.js';

/** The kinds the program of the rows draws on the terrain seen from far */
const ROWS_KINDS: readonly Kind[] = ['point', 'line', 'area', 'circle'];

/** The kinds drawn one at a time on the terrain */
const AT_ONCE_KINDS: readonly Kind[] = ['dashed', 'dotted', 'dashedArea', 'mark'];

/** The kinds the drape paints in its band */
const DRAPED_KINDS: readonly Kind[] = ['line', 'area'];

/** The scenes: the surface, its kinds, and whether the drape paints them */
const SCENES: ReadonlyArray<readonly [string, SurfaceName, readonly Kind[], boolean]> = [
  ['drawn by the program of the rows', 'terrain', ROWS_KINDS, false],
  ['drawn one at a time', 'terrain', AT_ONCE_KINDS, false],
  ['painted by the drape', 'drape', DRAPED_KINDS, true],
];

const OUT = process.env.DRAW_PICTURES_OUT;

let browser: Browser;
let bundle: Bundle;
const pages = new Map<SurfaceName, Page>();

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(90_000));

afterAll(async () => {
  await browser?.close();
});

/** The page of a surface, opened once */
async function pageOf(surface: SurfaceName): Promise<Page> {
  let page = pages.get(surface);
  if (!page) {
    page = await openSurfacePage(browser, bundle, surface);
    pages.set(surface, page);
  }
  return page;
}

describe('the pictures of many features moved, turned and scaled on the terrain', () => {
  for (const [scene, surface, kinds, draped] of SCENES) {
    for (const [name, operation] of operationsOf(surface)) {
      it(`are the same moved with a set of motion as without, ${scene}: ${name}`, {
        timeout: browserTimeout(240_000),
      }, async () => {
        const page = await pageOf(surface);
        const document = motionDocument(surface, kinds);
        const { move, fillers } = sketchesOf(surface, operation);
        const still = await take(page, document, []);
        const fast = await take(page, document, [move]);
        const current = await take(page, document, [...fillers, move]);
        if (OUT) {
          const path = `terrain-motion/${surface}/${name}/${kinds.join('-')}`;
          await writePicture(OUT, `${path}/fast`, fast);
          await writePicture(OUT, `${path}/current`, current);
        }
        expect([still.draped, fast.draped, current.draped]).toEqual([draped, draped, draped]);
        // The comparison tells the operation apart
        expect(unmatchedBetweenNeighbours(fast, still)).toBeGreaterThan(1_000);
        expect(sameWithin(fast, current, 0)).toBe(true);
      });
    }
  }
});
