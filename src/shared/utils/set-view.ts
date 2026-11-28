// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A set of strings read through a test and a listing, without a copy: what it holds is what the
 * test answers when it is asked, and what the listing gives when it is read (each string once).
 * Its size is counted by reading the listing.
 *
 * @internal
 */
class SetView implements ReadonlySet<string> {
  readonly #has: (value: string) => boolean;
  readonly #list: () => Iterator<string>;

  constructor(has: (value: string) => boolean, list: () => Iterator<string>) {
    this.#has = has;
    this.#list = list;
  }

  has(value: string): boolean {
    return this.#has(value);
  }

  get size(): number {
    let size = 0;
    for (const _ of this) size += 1;
    return size;
  }

  forEach(
    callback: (value: string, key: string, set: ReadonlySet<string>) => void,
    thisArg?: unknown,
  ): void {
    for (const value of this) callback.call(thisArg, value, value, this);
  }

  entries(): SetIterator<[string, string]> {
    return iteratorOf(this.#pairs());
  }

  keys(): SetIterator<string> {
    return this.values();
  }

  values(): SetIterator<string> {
    return iteratorOf(this.#values());
  }

  [Symbol.iterator](): SetIterator<string> {
    return this.values();
  }

  *#values(): Generator<string, undefined> {
    const list = this.#list();
    for (let next = list.next(); !next.done; next = list.next()) yield next.value;
    return undefined;
  }

  *#pairs(): Generator<[string, string], undefined> {
    for (const value of this.#values()) yield [value, value];
    return undefined;
  }
}

/**
 * A generator as the iterator a set gives: it reads the same (a generator is its own iterator,
 * as the iterator of a set is)
 */
function iteratorOf<T>(generator: Generator<T, undefined>): SetIterator<T> {
  return generator as unknown as SetIterator<T>;
}

/**
 * Makes a set of strings read through a test and a listing (see the class); the listing gives
 * every string the test holds, each once
 *
 * @internal
 */
export function setView(
  has: (value: string) => boolean,
  list: () => Iterator<string>,
): ReadonlySet<string> {
  return new SetView(has, list);
}
