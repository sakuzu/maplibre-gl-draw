// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The sets of IDs the layer over the Store hands out */

import type { IdSet } from '../../model.js';
import { makeIdSet } from '../id-set.js';

/** A weak reference to an object: it does not keep the object from being collected */
export interface WeakReference<T extends object> {
  deref(): T | undefined;
}

/** The global `WeakRef` of the engines the library runs on (its types come after ES2020) */
export interface WeakReferences {
  readonly WeakRef: new <T extends object>(target: T) => WeakReference<T>;
}

/** Whether a value is a set of IDs read through its methods (not an array or another iterable) */
export function isIdSet(value: Iterable<string> | IdSet): value is IdSet {
  return typeof (value as Partial<IdSet>).iterate === 'function' && !Array.isArray(value);
}

/** A set of IDs (a copy of them) without those `leaves` says leave it; the set itself for none */
export function idSetWithout(ids: IdSet, leaves: (id: string) => boolean): IdSet {
  const kept: string[] = [];
  for (const id of ids.iterate()) if (!leaves(id)) kept.push(id);
  return kept.length === ids.count() ? ids : makeIdSet(kept);
}

/** References, each once, in the order they come first (the array itself when none repeats) */
export function uniqueRefs(refs: Int32Array): Int32Array {
  if (refs.length < 2) return refs;
  let least = refs[0];
  let most = refs[0];
  for (let i = 1; i < refs.length; i++) {
    if (refs[i] < least) least = refs[i];
    else if (refs[i] > most) most = refs[i];
  }
  const seen = new Uint32Array(((most - least) >>> 5) + 1);
  const out = new Int32Array(refs.length);
  let count = 0;
  for (let i = 0; i < refs.length; i++) {
    const at = refs[i] - least;
    const bit = 1 << (at & 31);
    if ((seen[at >>> 5] & bit) !== 0) continue;
    seen[at >>> 5] |= bit;
    out[count++] = refs[i];
  }
  return count === refs.length ? refs : out.slice(0, count);
}
