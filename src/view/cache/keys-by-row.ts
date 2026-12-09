// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The features a cache keyed by feature ID keeps, by the references of their rows: so that the
 * entries of the features of a set of rows are dropped by walking the references of its rows, with
 * no ID of a row read, when the set is smaller than what is kept
 */

/** What is read of a set of features (an `IdSet`): its count, whether it holds one, its IDs */
interface FeatureSet {
  count(): number;
  has(id: string): boolean;
  iterate(): Iterable<string>;
}

/** Past this many references more than the entries kept, those of no entry are let go of */
const SLACK = 1_024;

/**
 * The keys of a cache of the features of the document by the references of their rows
 *
 * A reference is noted when the entry of its feature is made (the reference its feature has then).
 * A reference noted may be stale (its feature deleted, its reference taken by another feature):
 * dropping by it then drops an entry that is kept still, which is made again when it is next
 * asked, never keeps an entry of a feature of the set
 *
 * @internal
 */
export class KeysByRow {
  /** What reads the reference of the row of a feature of the document (null until it is given) */
  #refOf: ((id: string) => number | undefined) | null = null;
  /** The IDs of the entries made, by the references their features had then */
  readonly #ids = new Map<number, string>();

  /** Gives what reads the reference of the row of a feature of the document */
  readRowsWith(refOf: (id: string) => number | undefined): void {
    this.#refOf = refOf;
  }

  /**
   * Notes the entry made of a feature, by the reference of its row (none for a feature that is not
   * of the document)
   *
   * @param kept - The entries kept, for letting go of the references of no entry
   */
  made(id: string, kept: ReadonlyMap<string, unknown>): void {
    const ref = this.#refOf?.(id);
    if (ref === undefined) return;
    this.#ids.set(ref, id);
    if (this.#ids.size <= 2 * kept.size + SLACK) return;
    for (const [at, held] of this.#ids) if (!kept.has(held)) this.#ids.delete(at);
  }

  /** Forgets every reference noted */
  clear(): void {
    this.#ids.clear();
  }

  /**
   * Drops the entries of the features of a set, walking the smaller of the set and the entries
   * kept: a set of rows given with the references of its rows is walked by them (no ID of a row
   * read), another set by its IDs, and the entries kept asking the set whether it holds each
   *
   * @param kept - The entries kept
   * @param ids - The set
   * @param refs - The references of the rows of a set of rows (null for another set)
   */
  deleteIn(
    kept: Map<string, unknown>,
    ids: FeatureSet,
    refs: Int32Array | null,
  ): void {
    if (kept.size === 0) return;
    if (refs) {
      if (refs.length < kept.size && this.#refOf) {
        for (let i = 0; i < refs.length; i++) {
          const id = this.#ids.get(refs[i]);
          if (id !== undefined) kept.delete(id);
        }
        return;
      }
    } else if (ids.count() < kept.size) {
      for (const id of ids.iterate()) kept.delete(id);
      return;
    }
    for (const id of kept.keys()) if (ids.has(id)) kept.delete(id);
  }
}
