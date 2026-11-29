// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A set of IDs (`IdSet`) read through a test and a listing, without an array of its IDs made when
 * it is given: what it holds is what the test answers, and what the listing gives, when it is read
 * (each ID once). Its size is counted by reading the listing, and `toArray` gives at most as many
 * IDs as the other sets of the instance do
 *
 * @internal
 */

import type { IdSet } from '../../api/model.js';
import { DrawError } from '../errors.js';

/** The most IDs `toArray` gives in one array */
const ARRAY_LIMIT = 10_000;

/**
 * Makes a set of IDs read through a test and a listing; the listing gives every ID the test holds,
 * each once
 *
 * @internal
 */
export function idSetView(
  has: (id: string) => boolean,
  iterate: () => IterableIterator<string>,
): IdSet {
  return {
    has,
    iterate,
    count() {
      let count = 0;
      for (const _ of iterate()) count++;
      return count;
    },
    toArray() {
      const out: string[] = [];
      for (const id of iterate()) {
        if (out.length === ARRAY_LIMIT) {
          throw new DrawError(
            'tooManyItems',
            `The set holds more than ${ARRAY_LIMIT} IDs for one array; read them with iterate`,
          );
        }
        out.push(id);
      }
      return out;
    },
  };
}

/**
 * Makes a set of the IDs given, in the order given, each once (a copy of them)
 *
 * @internal
 */
export function idSetOf(ids: Iterable<string>): IdSet {
  const copy = new Set(ids);
  return idSetView(
    (id) => copy.has(id),
    () => copy.values(),
  );
}
