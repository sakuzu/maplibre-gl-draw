// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The caches of the shapes of the features drop the entries of the features of a set, walking the
 * smaller of the set and the entries kept, and never list a set of rows (a set of rows reads the
 * ID of each of its rows to list them)
 *
 * - A set of rows given with the references of its rows, smaller than the entries kept, is walked
 *   by those references (the set is not asked), through the references the entries were made with;
 *   the entry of a feature that took the reference of one let go of is dropped by that reference
 * - A set of rows as large as the entries kept, or larger, is asked whether it holds each entry
 * - Another set, smaller than the entries kept, is listed by its IDs; larger, it is asked
 */

import { describe, expect, it } from 'vitest';
import type { IdSet } from '../../api/model.js';
import { EarcutCache } from './earcut.js';
import { TerrainFillCache } from './terrain-fill.js';

/** The features kept: `f0` to `f99`, the row of `fN` at the reference `N` */
const KEPT = Array.from({ length: 100 }, (_, i) => `f${i}`);

/** A set of features of a number given that counts how it is read, and may refuse to be listed */
function counted(ids: readonly string[], count: number, listed: boolean) {
  const held = new Set(ids);
  const reads = { has: 0, listed: 0 };
  const set = {
    count: () => count,
    has: (id: string) => {
      reads.has += 1;
      return held.has(id);
    },
    iterate: function* () {
      if (!listed) throw new Error('the set is listed');
      for (const id of ids) {
        reads.listed += 1;
        yield id;
      }
    },
  } as unknown as IdSet;
  return { set, reads };
}

/** The reference of the row of a feature: `N` for `fN`, 5 for `g` (which took the row of `f5`) */
const refOf = (id: string): number | undefined =>
  id === 'g' ? 5 : id.startsWith('f') ? Number(id.slice(1)) : undefined;

/** The caches, each with the features of `KEPT` kept, whether each keeps one, and how one is put */
const CACHES = {
  earcut: () => {
    const cache = new EarcutCache();
    cache.readRowsWith(refOf);
    const put = (id: string) => cache.set(id, [0, 1, 2]);
    for (const id of KEPT) put(id);
    return { cache, put, keeps: (id: string) => cache.get(id) !== null };
  },
  'terrain fill': () => {
    const cache = new TerrainFillCache();
    cache.readRowsWith(refOf);
    const source = [0, 0, 1, 0, 1, 1];
    const put = (id: string) => cache.set(id, 0, 's', source, [], [], 1);
    for (const id of KEPT) put(id);
    return { cache, put, keeps: (id: string) => cache.get(id, 0, 's', source) !== null };
  },
};

describe('the entries of the features of a set dropped from a cache', () => {
  for (const [name, make] of Object.entries(CACHES)) {
    it(`walk the references of a small set of rows, not the entries: ${name}`, () => {
      const { cache, keeps } = make();
      const { set, reads } = counted(['f3', 'f7'], 2, false);
      cache.deleteIn(set, Int32Array.of(3, 7));
      expect(KEPT.filter((id) => !keeps(id))).toEqual(['f3', 'f7']);
      expect(reads).toEqual({ has: 0, listed: 0 });
    });

    it(`ask a large set of rows about each entry, without listing it: ${name}`, () => {
      const { cache, keeps } = make();
      const refs = Int32Array.from({ length: 1_000 }, (_, i) => 50 + i);
      const { set, reads } = counted(
        Array.from(refs, (ref) => `f${ref}`),
        refs.length,
        false,
      );
      cache.deleteIn(set, refs);
      expect(KEPT.filter((id) => !keeps(id))).toEqual(KEPT.slice(50));
      expect(reads).toEqual({ has: KEPT.length, listed: 0 });
    });

    it(`list a small set of IDs, and ask a large one: ${name}`, () => {
      const small = make();
      const few = counted(['f1', 'x'], 2, true);
      small.cache.deleteIn(few.set);
      expect(KEPT.filter((id) => !small.keeps(id))).toEqual(['f1']);
      expect(few.reads).toEqual({ has: 0, listed: 2 });
      const large = make();
      const many = counted(['f2'], 100_000, false);
      large.cache.deleteIn(many.set);
      expect(KEPT.filter((id) => !large.keeps(id))).toEqual(['f2']);
      expect(many.reads.listed).toBe(0);
    });

    it(`drop the entry of the feature that took the reference of one let go of: ${name}`, () => {
      const { cache, put, keeps } = make();
      cache.delete('f5');
      put('g');
      const { set, reads } = counted(['g'], 1, false);
      cache.deleteIn(set, Int32Array.of(5));
      expect(keeps('g')).toBe(false);
      expect(KEPT.filter((id) => !keeps(id))).toEqual(['f5']);
      expect(reads).toEqual({ has: 0, listed: 0 });
    });
  }
});
