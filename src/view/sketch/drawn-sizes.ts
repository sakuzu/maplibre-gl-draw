// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows of the target of a sketch that moves features, by the sizes of their features
 * (`drawn-bend.ts`), as the index of the shapes as they are drawn keeps them (`drawn-hits.ts`): how
 * many rows of each size, and the rows of a size in the order of the target, made when they are
 * asked. The size of each row is kept by its reference, so that a row updated since is read again
 * alone (`update`): after a change that only updated rows, the work is that of the rows it updated,
 * not of the target.
 *
 * @internal
 */

import { SIZE_COUNT } from './drawn-bend.js';

/** A reference that is not of the target, in the array of the sizes */
const NOT_OF = 255;
/** The widest span of references the array is made over, past eight bytes per row of the target */
const SPAN_SLACK = 65_536;

/**
 * The sizes of the rows of a target
 *
 * @internal
 */
export class TargetSizes {
  /** The rows of each size */
  readonly counts = new Int32Array(SIZE_COUNT);
  /** The rows of the target, in its order, each once */
  readonly #refs: Int32Array;
  /** The sizes by reference from `#least` (null for a span too wide), else in `#alone` */
  #least = 0;
  #of: Uint8Array | null = null;
  readonly #alone = new Map<number, number>();
  /** The rows by sizes (`rowsOf`), made when asked, until a size changes */
  #sorted: { readonly starts: Int32Array; readonly refs: Int32Array } | null = null;

  /**
   * @param refs - The references of the rows of the target (not written)
   * @param sizeOf - The size of the row of a reference
   */
  constructor(refs: Int32Array, sizeOf: (ref: number) => number) {
    let least = Number.POSITIVE_INFINITY;
    let most = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < refs.length; i++) {
      if (refs[i] < least) least = refs[i];
      if (refs[i] > most) most = refs[i];
    }
    if (refs.length > 0 && most - least + 1 <= 8 * refs.length + SPAN_SLACK) {
      this.#least = least;
      this.#of = new Uint8Array(most - least + 1).fill(NOT_OF);
    }
    let twice = 0;
    for (let i = 0; i < refs.length; i++) {
      if (this.#sizeAt(refs[i]) !== NOT_OF) {
        twice++;
        continue;
      }
      const size = sizeOf(refs[i]);
      this.#setSize(refs[i], size);
      this.counts[size]++;
    }
    this.#refs = twice === 0 ? refs : TargetSizes.#once(refs);
  }

  /** The number of rows of the target */
  get size(): number {
    return this.#refs.length;
  }

  /**
   * Reads the size of a row again, when it is of the target
   *
   * @returns Whether it is of the target
   */
  update(ref: number, sizeOf: (ref: number) => number): boolean {
    const before = this.#sizeAt(ref);
    if (before === NOT_OF) return false;
    const size = sizeOf(ref);
    if (size === before) return true;
    this.counts[before]--;
    this.counts[size]++;
    this.#setSize(ref, size);
    this.#sorted = null;
    return true;
  }

  /** The rows of a size, in the order of the target */
  rowsOf(size: number): Int32Array {
    if (!this.#sorted) {
      const refs = this.#refs;
      const starts = new Int32Array(SIZE_COUNT + 1);
      for (let s = 0; s < SIZE_COUNT; s++) starts[s + 1] = starts[s] + this.counts[s];
      const at = starts.slice(0, SIZE_COUNT);
      const sorted = new Int32Array(refs.length);
      for (let i = 0; i < refs.length; i++) sorted[at[this.#sizeAt(refs[i])]++] = refs[i];
      this.#sorted = { starts, refs: sorted };
    }
    const { starts, refs } = this.#sorted;
    return refs.subarray(starts[size], starts[size + 1]);
  }

  #sizeAt(ref: number): number {
    const of = this.#of;
    if (!of) return this.#alone.get(ref) ?? NOT_OF;
    const at = ref - this.#least;
    return at >= 0 && at < of.length ? of[at] : NOT_OF;
  }

  #setSize(ref: number, size: number): void {
    if (this.#of) this.#of[ref - this.#least] = size;
    else this.#alone.set(ref, size);
  }

  /** The references given, each once, in their order */
  static #once(refs: Int32Array): Int32Array {
    const seen = new Set<number>();
    const out: number[] = [];
    for (const ref of refs) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      out.push(ref);
    }
    return Int32Array.from(out);
  }
}
