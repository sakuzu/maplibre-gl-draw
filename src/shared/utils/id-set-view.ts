// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Sets of IDs read through a JavaScript set, for the modules inside the instance that name
 * features by a set (`IdSet`) and are not handed out: the sketches and the shapes as they are
 * drawn. A set the instance hands out is made by the layer over the Store, not here.
 *
 * @internal
 */

import type { IdSet } from '../../api/model.js';

/**
 * The IDs of a JavaScript set as an `IdSet` read through it, without a copy: what it holds when
 * it is read
 *
 * @internal
 */
export function idSetView(ids: ReadonlySet<string>): IdSet {
  return {
    count: () => ids.size,
    has: (id) => ids.has(id),
    iterate: () => ids.values(),
    toArray: () => [...ids],
  };
}

/**
 * The IDs given as an `IdSet`, in the order given, each once (a copy of them)
 *
 * @internal
 */
export function idSetOfIds(ids: Iterable<string>): IdSet {
  return idSetView(new Set(ids));
}

/**
 * The IDs of two sets, read through them (either one when the other is none)
 *
 * @internal
 */
export function eitherOf(a: IdSet | null, b: IdSet | null): IdSet | null {
  if (!a || !b) return a ?? b;
  function* both(): IterableIterator<string> {
    yield* (a as IdSet).iterate();
    for (const id of (b as IdSet).iterate()) if (!(a as IdSet).has(id)) yield id;
  }
  return {
    count: () => {
      let count = 0;
      for (const _ of both()) count += 1;
      return count;
    },
    has: (id) => a.has(id) || b.has(id),
    iterate: both,
    toArray: () => [...both()],
  };
}
