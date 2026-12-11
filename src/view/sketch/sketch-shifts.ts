// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the sketches changed of where they move rows, for what reads many rows once and keeps what
 * it read while the same sketches hold the same sets of motion (the whole box of a selection of
 * many features, `ui/bulk-selection.ts`)
 *
 * - The arrangement advances whenever which sketch of a set moves a row may have changed: a sketch
 *   with a set added or removed, any sketch put again over other rows, and a row written by one
 *   sketch that a sketch without a set (or a patch, or vertices placed) draws from then. What was
 *   read is read again then
 * - The rows crossed: a row the write of a sketch wrote that a sketch of another set moves from then
 *   (a drag started again while the write of the one before arrives). Its box as read is taken out
 *   and its box as written put in, its work that of the rows written
 * - The rows touched: the target of a sketch without a set added, put again over the same rows (its
 *   operation or its patch changed) or removed. What was read is read again only when such a target
 *   holds a row it read, so that a sketch elsewhere (a small drag of another person) reads nothing
 *
 * The rows crossed and touched are kept from the arrangement on, up to a number: what reads them
 * after more were dropped reads again.
 *
 * @internal
 */

import type { RowSketches } from './sketch-kinds.js';

/** The most references of rows crossed kept */
const CROSSED_KEPT = 1 << 16;
/** The most targets touched kept */
const TOUCHED_KEPT = 64;

/**
 * What was kept of a change since the arrangement: its entries from the number of the first of them
 * (the numbers go on from one arrangement to the next)
 *
 * @internal
 */
export interface ShiftLog<T> {
  /** The number of the first entry kept */
  readonly from: number;
  readonly entries: readonly T[];
}

/** A log that keeps its last entries */
class Log<T> implements ShiftLog<T> {
  from = 0;
  entries: T[] = [];

  constructor(private readonly kept: number) {}

  /** The number of the entry to come */
  get end(): number {
    return this.from + this.entries.length;
  }

  add(entry: T): void {
    this.entries.push(entry);
    if (this.entries.length <= this.kept) return;
    const dropped = this.entries.length - (this.kept >> 1);
    this.entries = this.entries.slice(dropped);
    this.from += dropped;
  }

  clear(): void {
    this.from = this.end;
    this.entries = [];
  }
}

/**
 * The references of the rows of the target of a sketch, as it names them (null when they cannot
 * be read)
 *
 * @internal
 */
export type TargetRefs = () => Int32Array | null;

/**
 * What the sketches changed of where they move rows
 *
 * @internal
 */
export class SketchShifts {
  #arrangement = 0;
  readonly #crossed = new Log<number>(CROSSED_KEPT);
  readonly #touched = new Log<TargetRefs>(TOUCHED_KEPT);

  /** Advances whenever which sketch of a set moves a row may have changed */
  get arrangement(): number {
    return this.#arrangement;
  }

  /** The rows crossed since the arrangement, by their references */
  get crossed(): ShiftLog<number> {
    return this.#crossed;
  }

  /** The targets of the sketches without a set touched since the arrangement */
  get touched(): ShiftLog<TargetRefs> {
    return this.#touched;
  }

  /** Which sketch of a set moves a row may have changed */
  arranged(): void {
    this.#arrangement++;
    this.#crossed.clear();
    this.#touched.clear();
  }

  /**
   * A sketch was added, removed or put again: which sketch of a set moves its rows may have
   * changed (`arranges`: it holds a set, or it was put again over other rows), or the rows of the
   * target of a sketch without a set are touched
   */
  shifted(arranges: boolean, refs: TargetRefs): void {
    if (arranges) this.arranged();
    else this.#touched.add(refs);
  }

  /**
   * A row the write of a sketch wrote is named by another sketch, drawn by the sketches applied to
   * it now (`Sketches.atRow`): moved by a set, it is crossed; drawn by a sketch without a set, a
   * patch or vertices placed, which sketch moves it changed; drawn as written, nothing changed (it
   * is where the set of the sketch that wrote it drew it)
   */
  cross(ref: number, now: Readonly<RowSketches>): void {
    if (now.motion !== 0) this.#crossed.add(ref);
    else if (now.transform || now.update || now.places) this.arranged();
  }
}
