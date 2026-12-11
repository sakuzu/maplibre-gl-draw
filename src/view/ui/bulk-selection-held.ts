// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the rows of a set of motion as a reading of a selection of many features read them
 * (`bulk-selection.ts`), kept so that a row can leave them: what a reading held while the sketches
 * hold the same sets follows when a row written by the write of one sketch is moved by the set of
 * another from its place written (a drag started again while the write of the one before arrives,
 * `SketchShifts.cross`)
 *
 * The box of each row read is kept with its reference. The boxes of every block of rows, and of
 * every block of blocks, are made once a row first leaves; a row that leaves has the boxes of its
 * block and of its block of blocks made again, and the box of the rows is that of the blocks of
 * blocks and of the boxes put in since. The work of a row that leaves is that of a block and of a
 * block of blocks, whatever the number of the rows read, and the box is that of the rows as they
 * are, to the bit: it is not left wider than the rows where rows left.
 *
 * @internal
 */

/** An extent being widened, in degrees */
export interface Extent {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The extents of all of the rows of a set and of those with an area */
export interface SetExtents {
  readonly all: Extent;
  readonly areas: Extent;
}

/** An extent of nothing */
export function newExtent(): Extent {
  return {
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  };
}

/** Widens an extent by a box */
export function widen(extent: Extent, x0: number, y0: number, x1: number, y1: number): void {
  if (x0 < extent.minX) extent.minX = x0;
  if (y0 < extent.minY) extent.minY = y0;
  if (x1 > extent.maxX) extent.maxX = x1;
  if (y1 > extent.maxY) extent.maxY = y1;
}

/** The rows of a block, and the blocks of a block of blocks */
const BLOCK_SHIFT = 6;
const BLOCK = 1 << BLOCK_SHIFT;
/** The floats of the boxes of a block: all of its rows, then those with an area */
const FLOATS = 8;

/** Writes the box of nothing to the floats of a block at an offset */
function clear(out: Float64Array, at: number): void {
  for (let k = 0; k < FLOATS; k += 4) {
    out[at + k] = out[at + k + 1] = Number.POSITIVE_INFINITY;
    out[at + k + 2] = out[at + k + 3] = Number.NEGATIVE_INFINITY;
  }
}

/** Widens the floats of a block at an offset by a box (at `from` in `boxes`) */
function widenAt(out: Float64Array, at: number, boxes: Float64Array, from: number): void {
  out[at] = Math.min(out[at], boxes[from]);
  out[at + 1] = Math.min(out[at + 1], boxes[from + 1]);
  out[at + 2] = Math.max(out[at + 2], boxes[from + 2]);
  out[at + 3] = Math.max(out[at + 3], boxes[from + 3]);
}

/**
 * The boxes of the rows of a set read, that rows can leave and boxes join
 *
 * @internal
 */
export class SetRowBoxes {
  /** The place of the box of each row read, by its reference */
  readonly #at = new Map<number, number>();
  /** The boxes of the rows read, `[minX, minY, maxX, maxY]` each */
  #boxes = new Float64Array(4 * BLOCK);
  /** Whether the row of each box has an area */
  #areas = new Uint8Array(BLOCK);
  #count = 0;
  /** The rows that left, and the boxes of the blocks and of the blocks of blocks (none before) */
  #left: Uint8Array | null = null;
  #blocks: Float64Array | null = null;
  #tops: Float64Array | null = null;
  /** The boxes put in since */
  readonly #added: SetExtents = { all: newExtent(), areas: newExtent() };
  /** The extents of the rows as they are (null until they are asked again) */
  #extents: SetExtents | null = null;

  /** The number of the rows read */
  get size(): number {
    return this.#count;
  }

  /** Keeps the box of a row read */
  add(ref: number, x0: number, y0: number, x1: number, y1: number, area: boolean): void {
    if (this.#count * 4 === this.#boxes.length) {
      const boxes = new Float64Array(this.#boxes.length * 2);
      boxes.set(this.#boxes);
      this.#boxes = boxes;
      const areas = new Uint8Array(this.#areas.length * 2);
      areas.set(this.#areas);
      this.#areas = areas;
    }
    const at = this.#count++;
    const boxes = this.#boxes;
    boxes[at * 4] = x0;
    boxes[at * 4 + 1] = y0;
    boxes[at * 4 + 2] = x1;
    boxes[at * 4 + 3] = y1;
    this.#areas[at] = area ? 1 : 0;
    this.#at.set(ref, at);
    this.#extents = null;
  }

  /**
   * Takes the box of the row of a reference out
   *
   * @returns False for a row not read (or that left)
   */
  remove(ref: number): boolean {
    const at = this.#at.get(ref);
    if (at === undefined) return false;
    this.#at.delete(ref);
    const left = this.#built();
    left[at] = 1;
    const block = at >> BLOCK_SHIFT;
    this.#remake(
      this.#blocks as Float64Array,
      block,
      this.#boxes,
      block * BLOCK,
      this.#count,
      left,
    );
    const top = block >> BLOCK_SHIFT;
    const blocks = Math.ceil(this.#count / BLOCK);
    this.#remake(
      this.#tops as Float64Array,
      top,
      this.#blocks as Float64Array,
      top * BLOCK,
      blocks,
    );
    this.#extents = null;
    return true;
  }

  /** Puts in the box of a row (written where it now is) */
  widen(x0: number, y0: number, x1: number, y1: number, area: boolean): void {
    widen(this.#added.all, x0, y0, x1, y1);
    if (area) widen(this.#added.areas, x0, y0, x1, y1);
    this.#extents = null;
  }

  /** The extents of the rows as they are: those read that did not leave, and those put in */
  extents(): SetExtents {
    if (this.#extents) return this.#extents;
    const all = { ...this.#added.all };
    const areas = { ...this.#added.areas };
    const tops = this.#tops;
    if (tops) {
      for (let at = 0; at < tops.length; at += FLOATS) {
        widen(all, tops[at], tops[at + 1], tops[at + 2], tops[at + 3]);
        widen(areas, tops[at + 4], tops[at + 5], tops[at + 6], tops[at + 7]);
      }
    } else {
      const boxes = this.#boxes;
      for (let i = 0; i < this.#count; i++) {
        const b = i * 4;
        widen(all, boxes[b], boxes[b + 1], boxes[b + 2], boxes[b + 3]);
        if (this.#areas[i]) widen(areas, boxes[b], boxes[b + 1], boxes[b + 2], boxes[b + 3]);
      }
    }
    this.#extents = { all, areas };
    return this.#extents;
  }

  /** The rows that left, the boxes of the blocks made when a row first leaves */
  #built(): Uint8Array {
    if (this.#left) return this.#left;
    const left = new Uint8Array(this.#count);
    const blocks = Math.ceil(this.#count / BLOCK);
    this.#blocks = new Float64Array(blocks * FLOATS);
    this.#tops = new Float64Array(Math.ceil(blocks / BLOCK) * FLOATS);
    for (let b = 0; b < blocks; b++) {
      this.#remake(this.#blocks, b, this.#boxes, b * BLOCK, this.#count, left);
    }
    for (let t = 0; t * BLOCK < blocks; t++) {
      this.#remake(this.#tops, t, this.#blocks, t * BLOCK, blocks);
    }
    this.#left = left;
    return left;
  }

  /**
   * Makes the boxes of a block again from what it holds: the boxes of its rows (those that did not
   * leave, `left` given), or the boxes of its blocks
   */
  #remake(
    out: Float64Array,
    block: number,
    from: Float64Array,
    first: number,
    count: number,
    left?: Uint8Array,
  ): void {
    const at = block * FLOATS;
    clear(out, at);
    const end = Math.min(first + BLOCK, count);
    for (let i = first; i < end; i++) {
      if (left) {
        if (left[i]) continue;
        widenAt(out, at, from, i * 4);
        if (this.#areas[i]) widenAt(out, at + 4, from, i * 4);
        continue;
      }
      widenAt(out, at, from, i * FLOATS);
      widenAt(out, at + 4, from, i * FLOATS + 4);
    }
  }
}
