// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The sets of IDs the instance hands out (`IdSet`): the set as it was when it was given, read
 * through its methods only
 *
 * A set keeps its own copy of the IDs, taken once when it is made, so that nothing done to the
 * state it was read from afterwards changes it. Its methods read that copy without making a new
 * one (`toArray` alone gives a new array, as the caller may change it). How the copy is kept is
 * the business of this file only: the methods are the whole of what a reader sees.
 */

import { DrawError } from '../errors.js';
import type { IdSet } from '../model.js';

/** The most IDs `toArray` gives in one array */
const ARRAY_LIMIT = 10_000;

/** A set of IDs over a copy of them, in order, each once */
class CopiedIdSet implements IdSet {
  /**
   * The IDs, in the order of the set; never changed. A `Set` keeps the order the IDs were added
   * in, so the one copy is read in order and answers `has`
   */
  readonly #ids: ReadonlySet<string>;

  constructor(ids: ReadonlySet<string>) {
    this.#ids = ids;
  }

  count(): number {
    return this.#ids.size;
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  iterate(): IterableIterator<string> {
    return this.#ids.values();
  }

  toArray(): string[] {
    if (this.#ids.size > ARRAY_LIMIT) {
      throw new DrawError(
        'tooManyItems',
        `The set holds ${this.#ids.size} IDs, more than ${ARRAY_LIMIT} for one array; read them with iterate`,
      );
    }
    return Array.from(this.#ids);
  }
}

/**
 * Makes a set of the IDs given, in the order given, each once: a copy, so that changing what
 * they were read from afterwards does not change the set
 *
 * @internal
 */
export function makeIdSet(ids: Iterable<string>): IdSet {
  return new CopiedIdSet(new Set(ids));
}
