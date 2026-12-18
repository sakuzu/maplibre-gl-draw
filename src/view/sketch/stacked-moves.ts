// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The moves stacked on a row: a sketch that moves rows, added while an earlier sketch that moves
 * them is being written (marked) and has not written them yet, moves them from where the earlier
 * one draws them, its operation over the earlier operation (`Sketches.atRow`, `DrawnEdit.under`).
 * When the write of the earlier sketch arrives, the document holds the row where the earlier
 * operation put it, and the later sketch moves it from there: the row does not jump.
 *
 * This module decides, once when the later sketch is added, which set of motion moves the rows
 * stacked so (the overlap: the rows of the earlier sketch not written yet that the later one
 * names), so that the shader moves them by both operations at once:
 *
 * - When the later sketch names every row of the earlier one not written yet (a drag of the select
 *   mode started again on the same features), the set of the earlier sketch moves them by both
 *   operations, the later one over the earlier one (it is composed over that set), and no set is
 *   taken
 * - When it names some of them (a feature of a layer moved and let go of, grabbed and moved), the
 *   overlap takes a free set of the extensions, which moves them by both operations; the set of
 *   the earlier sketch moves its other rows by its operation alone
 * - With no free set, the fewer of the overlap and of the other rows of the earlier set are drawn
 *   as written (set 0): the overlap, or the other rows when the earlier set is composed over
 * - When either sketch holds no set, the overlap is drawn as written
 *
 * The rows stacked under two earlier sketches or more are moved by the set of the oldest when the
 * sketches after it are composed over it in the same order, and drawn as written otherwise. The
 * extra set of an overlap is taken even when each of its rows is stacked under another earlier
 * sketch too: once that one has written them, the rows are stacked under this one alone, and the
 * extra set moves them.
 *
 * Every row of the later sketch stacked on rows of earlier sketches and drawn as written is kept,
 * with the earlier sketches it is stacked under, so that a change of the operation of the later
 * sketch alone tells those rows only (the other rows of its set are moved by its set), and none
 * once the earlier sketches are removed or have written them (each row kept is looked at again on
 * each move: its set may be another once some earlier sketch wrote it). A later sketch that names other
 * rows (another target, or other features left out) keeps those rows again, over the earlier
 * sketches it was stacked on when it was added.
 *
 * @internal
 */

import type { TransformOperation } from '../../store/types.js';
import { isSelectSketch } from './motion-sets.js';
import type { SketchShifts } from './sketch-shifts.js';
import type { Sketch } from './sketches.js';

/** What the module reads of a sketch shown */
export interface StackEntry {
  readonly sketch: Sketch;
  /** The set of motion it holds (0 for none) */
  readonly motion: number;
  /** The rows its write wrote since it was marked, by their references */
  readonly written: ReadonlySet<number>;
}

/** An extra set a later sketch took for its overlap with an earlier one */
interface Extra<E> {
  readonly under: E;
  readonly set: number;
}

/** The overlap of an earlier sketch and a later one, counted when the later one is added */
export interface Overlap {
  /** The rows of the earlier sketch not written yet that the later one names */
  readonly overlap: number;
  /** The rows of the earlier sketch not written yet that the later one does not name */
  readonly rest: number;
}

/** What the decisions read of the rows the sketches name */
export interface StackRows<E> {
  /** Whether a sketch names the row of a reference (whether its write wrote it or not) */
  names(entry: E, ref: number): boolean;
  /** The rows of the target of a sketch (`Sketches.targetRows`) */
  rowsOf(entry: E): Int32Array;
}

/** No sketch */
const NONE: readonly never[] = Object.freeze([]);

/** The operation on top of a set, and those under it in the order they apply */
interface Chain {
  readonly operation: TransformOperation;
  readonly under: readonly TransformOperation[];
}

/**
 * Counts the overlap of an earlier sketch with a later one over the rows of the target of the
 * earlier one: those it names and has not written, named by the later one or not
 *
 * @internal
 */
export function overlapOf(
  refs: Int32Array,
  under: (ref: number) => boolean,
  later: (ref: number) => boolean,
): Overlap {
  let overlap = 0;
  let rest = 0;
  for (const ref of refs) {
    if (!under(ref)) continue;
    if (later(ref)) overlap++;
    else rest++;
  }
  return { overlap, rest };
}

/** The rows of a later sketch drawn as written, and the earlier sketches each is stacked under */
interface WrittenRows<E> {
  readonly refs: Int32Array;
  /** Bit k for `unders[k]`, per row */
  readonly masks: Uint32Array;
  readonly unders: readonly E[];
}

/** The most earlier sketches the rows drawn as written of a later one are kept stacked under */
const UNDERS_KEPT = 32;

/** The most earlier sketches whose every combination is looked at before the rows are read */
const SUBSETS_LISTED = 4;

/**
 * Whether an earlier sketch stacks its move under a later one now: it moves rows and is being
 * written (put again otherwise since the decision, it is not stacked)
 */
function stacks(entry: StackEntry): boolean {
  return entry.sketch.edit.kind === 'transform' && entry.sketch.isBeingWritten === true;
}

/** The operation of a sketch that moves rows */
function operationOf(entry: StackEntry): TransformOperation {
  return (entry.sketch.edit as Extract<Sketch['edit'], { kind: 'transform' }>).operation;
}

/**
 * The decisions on the moves stacked on rows
 *
 * @internal
 */
export class StackedMoves<E extends StackEntry> {
  /** The earlier sketches a later one is stacked on, in the order they were added */
  readonly #below = new Map<E, E[]>();
  /** The later sketches composed over the set of an earlier one, in the order they were added */
  readonly #over = new Map<E, E[]>();
  /** The extra sets a later sketch took */
  readonly #extras = new Map<E, Extra<E>[]>();
  /**
   * For a later sketch, its rows stacked on rows of earlier sketches that are drawn as written (no
   * set moves them), read when it was decided
   */
  readonly #written = new Map<E, WrittenRows<E>>();
  /**
   * The later sketches composed over every earlier sketch they are stacked on, each of whose rows
   * not written yet they all name (`outsideOf`)
   */
  readonly #whole = new Set<E>();
  /** The operations a set moves its rows by before the operation on top, kept per decision */
  readonly #unders = new Map<
    number,
    { readonly key: unknown[]; readonly list: TransformOperation[] }
  >();

  /** Whether a row may be stacked (some decision holds) */
  get any(): boolean {
    return this.#below.size > 0;
  }

  /** The earlier sketches a later one is stacked on, in the order they were added (none: empty) */
  belowOf(later: E): readonly E[] {
    return this.#below.get(later) ?? NONE;
  }

  /**
   * The earlier sketches whose moves are stacked under those of a sketch on a row: those it is
   * stacked on that still move rows and are being written, name the row and have not written it,
   * in the order they were added
   *
   * @param ref - The reference of the row (undefined for none read)
   */
  underOf(top: E, names: (entry: E) => boolean, ref: number | undefined): readonly E[] {
    const below = this.belowOf(top);
    if (below.length === 0) return below;
    return below.filter(
      (entry) => stacks(entry) && !(ref !== undefined && entry.written.has(ref)) && names(entry),
    );
  }

  /** A sketch of the decisions by its ID (undefined for none) */
  #entryOf(id: string | null): E | undefined {
    for (const [later, below] of this.#below) {
      if (later.sketch.id === id) return later;
      for (const under of below) if (under.sketch.id === id) return under;
    }
    return undefined;
  }

  /**
   * The operations of the earlier sketches being written a sketch is stacked on, in the order they
   * were added (none: empty): those that may be stacked under its move on some of its rows
   */
  operationsBelow(id: string): TransformOperation[] {
    const later = this.any ? this.#entryOf(id) : undefined;
    return later ? this.belowOf(later).filter(stacks).map(operationOf) : [];
  }

  /**
   * The motion of a set that moves rows with moves stacked on them: the operation on top and those
   * under it, in the order they apply (null for a set that moves its rows by the operation of the
   * sketch that holds it alone)
   *
   * @param holder - The ID of the sketch that holds the set (null for none)
   */
  chainOfSet(set: number, holder: string | null): Chain | null {
    const entry = this.any ? this.#entryOf(holder) : undefined;
    return entry ? this.#chainOf(set, entry) : null;
  }

  /**
   * Decides the sets of the overlaps of a later sketch that moves rows with the earlier sketches
   * that move rows and are being written
   *
   * @param shown - The sketches shown, in the order they were added
   * @param rows - The rows the sketches name: the overlap of an earlier sketch with the later one
   *   is counted over the rows of the target of the earlier one
   * @param take - Takes a free set of the extensions for the later sketch (0 for none)
   * @returns The earlier sketches whose rows may be moved by another set now
   */
  decide(later: E, shown: readonly E[], rows: StackRows<E>, take: () => number): E[] {
    const touched: E[] = [];
    if (later.sketch.edit.kind !== 'transform') return touched;
    const namedLater = (ref: number) => rows.names(later, ref);
    const found: {
      under: E;
      unwritten: (ref: number) => boolean;
      overlap: number;
      rest: number;
    }[] = [];
    for (const under of shown) {
      const { edit, isBeingWritten } = under.sketch;
      if (under === later || edit.kind !== 'transform' || !isBeingWritten) continue;
      const unwritten = (ref: number) => rows.names(under, ref) && !under.written.has(ref);
      const { overlap, rest } = overlapOf(rows.rowsOf(under), unwritten, namedLater);
      if (overlap > 0) found.push({ under, unwritten, overlap, rest });
    }
    let whole = true;
    for (const { under, overlap, rest } of found) {
      whole &&= rest === 0 && later.motion !== 0 && under.motion !== 0;
      touched.push(under);
      const below = this.#below.get(later) ?? [];
      below.push(under);
      this.#below.set(later, below);
      if (later.motion === 0 || under.motion === 0) continue;
      if (rest === 0) {
        this.#compose(under, later);
        continue;
      }
      const set = take();
      if (set !== 0) {
        const extras = this.#extras.get(later) ?? [];
        extras.push({ under, set });
        this.#extras.set(later, extras);
      } else if (overlap > rest) this.#compose(under, later);
    }
    if (whole && touched.length > 0) this.#whole.add(later);
    this.keepWritten(later, rows);
    return touched;
  }

  /**
   * Keeps the rows of a later sketch stacked on rows of earlier sketches that no set moves (drawn
   * as written), with the earlier sketches each is stacked under: when it is decided, and again
   * when it is given another target (stacked on the same earlier sketches, decided when it was
   * added)
   */
  keepWritten(later: E, rows: StackRows<E>): void {
    this.#written.delete(later);
    const unders = this.belowOf(later).slice(0, UNDERS_KEPT);
    if (unders.length === 0) return;
    // The set of a row depends on the earlier sketches it is stacked under alone: when none of
    // those, few, moves rows by no set, no row is read
    const zero = new Map<number, boolean>();
    const zeroOf = (mask: number): boolean => {
      let is = zero.get(mask);
      if (is === undefined) {
        is =
          this.motionOf(
            later,
            unders.filter((_, k) => (mask & (1 << k)) !== 0),
          ) === 0;
        zero.set(mask, is);
      }
      return is;
    };
    if (unders.length <= SUBSETS_LISTED) {
      let any = false;
      for (let mask = 1; mask < 1 << unders.length && !any; mask++) any = zeroOf(mask);
      if (!any) return;
    }
    const refs: number[] = [];
    const masks: number[] = [];
    const keep = (ref: number): void => {
      let mask = 0;
      for (let k = 0; k < unders.length; k++) {
        const entry = unders[k] as E;
        if (rows.names(entry, ref) && !entry.written.has(ref)) mask |= 1 << k;
      }
      if (mask === 0 || !zeroOf(mask)) return;
      refs.push(ref);
      masks.push(mask);
    };
    // The rows of the later sketch, each once, or those of the earlier ones when they are fewer
    const own = rows.rowsOf(later);
    let theirs = 0;
    for (const each of unders) theirs += rows.rowsOf(each).length;
    if (own.length <= theirs) {
      for (const ref of own) if (rows.names(later, ref)) keep(ref);
    } else {
      const seen = unders.length > 1 ? new Set<number>() : null;
      for (const each of unders) {
        for (const ref of rows.rowsOf(each)) {
          if (seen?.has(ref) || !rows.names(later, ref)) continue;
          seen?.add(ref);
          keep(ref);
        }
      }
    }
    if (refs.length === 0) return;
    this.#written.set(later, {
      refs: Int32Array.from(refs),
      masks: Uint32Array.from(masks),
      unders,
    });
  }

  /**
   * The rows a later sketch names outside its overlaps, when it is composed over every earlier
   * sketch it is stacked on and names each of their rows not written yet (a drag of the select mode
   * started again while the write of the one before arrives): the rows those wrote, and the rows of
   * none of them. Only those change the set that moves them when it is added; the rows of the
   * overlaps stay in the sets composed over, whose motion alone changes. Null otherwise
   */
  outsideOf(later: E, rows: StackRows<E>): Int32Array | null {
    const below = this.#below.get(later);
    if (!below || !this.#whole.has(later)) return null;
    const out: number[] = [];
    for (const ref of rows.rowsOf(later)) {
      if (!rows.names(later, ref)) continue;
      let over = false;
      for (let k = 0; k < below.length && !over; k++) {
        over = rows.names(below[k], ref) && !below[k].written.has(ref);
      }
      if (!over) out.push(ref);
    }
    return Int32Array.from(out);
  }

  #compose(under: E, later: E): void {
    const over = this.#over.get(under) ?? [];
    over.push(later);
    this.#over.set(under, over);
  }

  /**
   * Forgets a sketch removed: the decisions it took part in
   *
   * @param release - Gives an extra set back
   * @returns The sketches whose rows may be moved by another set now
   */
  forget(entry: E, release: (set: number) => void): E[] {
    const touched = this.#forgetLater(entry, release);
    if (this.#over.delete(entry)) touched.push(entry);
    for (const [later, extras] of this.#extras) {
      const kept = extras.filter((extra) => extra.under !== entry);
      if (kept.length === extras.length) continue;
      for (const extra of extras) if (extra.under === entry) release(extra.set);
      if (kept.length > 0) this.#extras.set(later, kept);
      else this.#extras.delete(later);
      touched.push(later);
    }
    for (const [later, below] of this.#below) {
      const kept = below.filter((each) => each !== entry);
      if (kept.length === below.length) continue;
      if (kept.length > 0) this.#below.set(later, kept);
      else {
        this.#below.delete(later);
        this.#written.delete(later);
      }
      touched.push(later);
    }
    return touched;
  }

  /**
   * Forgets the decisions a sketch took as the later one: the sets it is composed over, the extra
   * sets it took (given back), the rows it draws as written, the sketches it is stacked on
   *
   * @returns The sketches whose rows may be moved by another set now
   */
  #forgetLater(entry: E, release: (set: number) => void): E[] {
    const touched: E[] = [];
    for (const [under, over] of this.#over) {
      const at = over.indexOf(entry);
      if (at < 0) continue;
      over.splice(at, 1);
      if (over.length === 0) this.#over.delete(under);
      touched.push(under);
    }
    for (const extra of this.#extras.get(entry) ?? []) {
      release(extra.set);
      touched.push(extra.under);
    }
    this.#extras.delete(entry);
    this.#written.delete(entry);
    this.#whole.delete(entry);
    this.#below.delete(entry);
    this.#unders.clear();
    return touched;
  }

  /**
   * Tells the shifts of the sets that a sketch was added (`SketchShifts`): a drag of the select mode
   * composed over the set of the one before, being written, or the sets arranged otherwise
   *
   * @param touched - The earlier sketches `decide` gave
   */
  arranged(added: E, touched: readonly E[], shifts: Pick<SketchShifts, 'compose' | 'arranged'>) {
    const under = touched.length === 1 ? touched[0] : undefined;
    const select = (entry: E) => entry.motion !== 0 && isSelectSketch(entry.sketch.id);
    if (under && select(added) && select(under) && this.composes(under, added)) {
      shifts.compose(under.motion);
    } else if (added.motion !== 0 || touched.length > 0) shifts.arranged();
  }

  /**
   * The rows of an earlier sketch not written yet, when it is removed while later sketches are
   * composed over its set, each naming every row of it not written yet, and it is stacked on no
   * sketch itself: those rows alone leave its set (for the sets of the later sketches, or as the
   * later sketches draw them); the rows it wrote are moved by the later sketches already. Null
   * otherwise (call it before `forget`)
   */
  unwrittenOf(entry: E, rows: StackRows<E>): Int32Array | null {
    const over = this.#over.get(entry);
    if (!over || over.length === 0 || this.#below.has(entry) || this.#extras.has(entry))
      return null;
    if (!over.every((later) => this.#whole.has(later))) return null;
    const out: number[] = [];
    for (const ref of rows.rowsOf(entry)) {
      if (rows.names(entry, ref) && !entry.written.has(ref)) out.push(ref);
    }
    return Int32Array.from(out);
  }

  /** Whether a later sketch is composed over the set of an earlier one */
  composes(under: E, later: E): boolean {
    return this.#over.get(under)?.includes(later) === true;
  }

  /**
   * The rows of a later sketch stacked on rows of earlier sketches that are drawn as written still:
   * stacked under earlier sketches still being written that have not written them, and moved by no
   * set. A change of the operation of the later sketch alone changes how those rows are drawn and
   * not the others (null for none)
   */
  writtenRowsOf(later: E): Int32Array | null {
    const kept = this.#written.get(later);
    if (!kept) return null;
    const below = this.belowOf(later);
    const live = kept.unders.map((each) => stacks(each) && below.includes(each));
    const out: number[] = [];
    const under: E[] = [];
    for (let i = 0; i < kept.refs.length; i++) {
      const ref = kept.refs[i] as number;
      const mask = kept.masks[i] as number;
      under.length = 0;
      for (let k = 0; k < kept.unders.length; k++) {
        const each = kept.unders[k] as E;
        if ((mask & (1 << k)) !== 0 && live[k] && !each.written.has(ref)) under.push(each);
      }
      if (under.length > 0 && this.motionOf(later, under) === 0) out.push(ref);
    }
    return out.length > 0 ? Int32Array.from(out) : null;
  }

  /**
   * The set that moves a row: `top` the sketch applied on top, `under` the earlier sketches whose
   * operations are stacked under it, in the order they were added (none: empty)
   */
  motionOf(top: E, under: readonly E[]): number {
    if (under.length === 0) return (this.#over.get(top)?.length ?? 0) > 0 ? 0 : top.motion;
    const oldest = under[0];
    const over = this.#over.get(oldest);
    if (over && oldest.motion !== 0 && over.length === under.length && over.at(-1) === top) {
      let same = true;
      for (let k = 1; k < under.length && same; k++) same = over[k - 1] === under[k];
      if (same) return oldest.motion;
    }
    if (under.length !== 1) return 0;
    for (const extra of this.#extras.get(top) ?? []) if (extra.under === oldest) return extra.set;
    return 0;
  }

  /**
   * The sets whose motion a change of the operation of a sketch alone changes besides its own: the
   * sets it is composed over, and the extra sets of the overlaps it is in (bit s for set s)
   */
  setsMovedBy(entry: E): number {
    let sets = 0;
    for (const [under, over] of this.#over) if (over.includes(entry)) sets |= 1 << under.motion;
    for (const [later, extras] of this.#extras) {
      for (const extra of extras)
        if (later === entry || extra.under === entry) sets |= 1 << extra.set;
    }
    return sets;
  }

  /**
   * The motion of a set that moves stacked rows: the operation on top and those under it, in the
   * order they apply (null for a set that moves its rows by the operation of its holder alone)
   *
   * @param holder - The sketch that holds the set
   */
  #chainOf(set: number, holder: E): Chain | null {
    let top: E | null = null;
    let below: E[] = [];
    const over = this.#over.get(holder);
    if (set === holder.motion && over && over.length > 0) {
      top = over[over.length - 1];
      below = [holder, ...over.slice(0, -1)];
    } else {
      const extra = this.#extras.get(holder)?.find((each) => each.set === set);
      if (!extra) return null;
      top = holder;
      below = [extra.under];
    }
    if (top.sketch.edit.kind !== 'transform') return null;
    if (!below.every(stacks)) return null;
    const key = below.map(operationOf);
    const kept = this.#unders.get(set);
    if (kept && kept.key.length === key.length && kept.key.every((op, k) => op === key[k])) {
      return { operation: operationOf(top), under: kept.list };
    }
    this.#unders.set(set, { key, list: key });
    return { operation: operationOf(top), under: key };
  }
}
