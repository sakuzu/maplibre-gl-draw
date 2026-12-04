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
