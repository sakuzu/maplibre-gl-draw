// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The caches of the shapes of the features drop the entries of the features of a set without
 * listing the set (a set of rows reads the ID of each of its rows to list them): the entries kept
 * are walked and the set is asked whether it holds each, whether the set is smaller or larger than
 * what is kept
 */

import { describe, expect, it } from 'vitest';
import type { IdSet } from '../../api/model.js';
import { EarcutCache } from './earcut.js';
import { TerrainFillCache } from './terrain-fill.js';

/** A set of IDs that refuses to be listed, of a number of features given */
function unlisted(ids: readonly string[], count: number): IdSet {
  const held = new Set(ids);
  return {
    count: () => count,
    has: (id: string) => held.has(id),
    iterate: () => {
      throw new Error('the set is listed');
    },
  } as unknown as IdSet;
}

/** The caches, each with the features `a`, `b` and `c` kept, and whether each keeps a feature */
const CACHES = {
  earcut: () => {
    const cache = new EarcutCache();
    for (const id of ['a', 'b', 'c']) cache.set(id, [0, 1, 2]);
    return { cache, keeps: (id: string) => cache.get(id) !== null };
  },
  'terrain fill': () => {
    const cache = new TerrainFillCache();
    const source = [0, 0, 1, 0, 1, 1];
    for (const id of ['a', 'b', 'c']) cache.set(id, 0, 's', source, [], [], 1);
    return { cache, keeps: (id: string) => cache.get(id, 0, 's', source) !== null };
  },
};

describe('the entries of the features of a set dropped from a cache', () => {
  for (const [name, make] of Object.entries(CACHES)) {
    for (const count of [1, 100_000]) {
      it(`are dropped without the set listed: ${name}, a set of ${count}`, () => {
        const { cache, keeps } = make();
        cache.deleteIn(unlisted(['b', 'x'], count));
        expect(['a', 'b', 'c'].map(keeps)).toEqual([true, false, true]);
      });
    }
  }
});
