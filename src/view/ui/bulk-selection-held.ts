// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the rows a reading of a selection of many features read (`bulk-selection.ts`), kept
 * so that a row can leave them and join them again: what a reading held while the sketches hold
 * the same sets follows when a row it read is told written (a write of the document, a sketch
 * without a set that moves it, a row written by the write of one sketch that the set of another
 * moves from then): its box as it was read, in the class it was read in (the set of motion of its
 * row then, 0 for none), is taken out, and its box as it is now put in, in the class of its row now.
 *
 * The box of each row read is kept in the slot of its class, with its reference in one index (an
 * array by the reference of the row, no map). The boxes of every block of slots, and of every
 * block of blocks, of a class are made once a row first leaves it; a slot that leaves or comes has
 * the boxes of its block and of its block of blocks made again, and the box of the class is that of
 * its blocks of blocks. The work of a row that leaves or comes is that of a block and of a block of
 * blocks, whatever the number of the rows read, and the box is that of the rows as they are, to
 * the bit: it is not left wider than the rows where rows left. The boxes of the rows that keep their
 * shape (a scaling moves them by `sizeFactor`) are kept apart from those of the others, so that
 * each can be moved as its rows are.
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

/**
 * The extents of the rows of a class: of all of them, and of those that keep their shape and of
 * the others apart
 */
export interface ClassExtents extends SetExtents {
  /** Of the rows that do not keep their shape */
  readonly shaped: SetExtents;
  /** Of the rows that keep their shape */
  readonly kept: SetExtents;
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

/** The slots of a block, and the blocks of a block of blocks */
const BLOCK_SHIFT = 6;
const BLOCK = 1 << BLOCK_SHIFT;
/**
 * The floats of the boxes of a block: all of its rows that do not keep their shape, those of them
 * with an area, then all of its rows that keep their shape, those of them with an area
 */
const FLOATS = 16;
/** The bits of the kind of a slot: whether its row has an area, and whether it keeps its shape */
const AREA = 1;
const KEEPS = 2;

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

/** Widens an extent by the box at an offset of some floats (`[minX, minY, maxX, maxY]`) */
function widenFrom(extent: Extent, floats: ArrayLike<number>, at: number): void {
  widen(extent, floats[at], floats[at + 1], floats[at + 2], floats[at + 3]);
}

/** An array of floats at least `size` long, the floats of `from` kept */
function grown(from: Float64Array<ArrayBuffer>, size: number): Float64Array<ArrayBuffer> {
  if (from.length >= size) return from;
  const out = new Float64Array(Math.max(size, from.length * 2));
  out.set(from);
  return out;
}

/** An array of bytes at least `size` long, the bytes of `from` kept */
function grownBytes(from: Uint8Array<ArrayBuffer>, size: number): Uint8Array<ArrayBuffer> {
  if (from.length >= size) return from;
  const out = new Uint8Array(Math.max(size, from.length * 2));
  out.set(from);
  return out;
}

/**
 * The boxes of the rows of a class, by slot: rows can leave it and come in
 *
 * @internal
 */
export class RowBoxes {
  /** The boxes of the slots, `[minX, minY, maxX, maxY]` each */
  #boxes = new Float64Array(4 * BLOCK);
  /** The kind of the row of each slot (`AREA`, `KEEPS`), and whether it left */
  #kinds = new Uint8Array(BLOCK);
  #left = new Uint8Array(BLOCK);
  #count = 0;
  #live = 0;
  /** The boxes of the blocks and of the blocks of blocks (none before a row first leaves) */
  #blocks: Float64Array<ArrayBuffer> | null = null;
  #tops: Float64Array<ArrayBuffer> | null = null;
  /**
   * The extents of the slots while no row left (the blocks are not made then): of the rows that do
   * not keep their shape, then of those that do
   */
  readonly #running: readonly [SetExtents, SetExtents] = [
    { all: newExtent(), areas: newExtent() },
    { all: newExtent(), areas: newExtent() },
  ];
  /** The extents of the rows as they are (null until they are asked again) */
  #extents: ClassExtents | null = null;

  /** The number of the rows in it */
  get size(): number {
    return this.#live;
  }

  /** The number of the slots taken (those of the rows that left included) */
  get slots(): number {
    return this.#count;
  }

  /**
   * Puts in the box of a row
   *
   * @param keeps - Whether the row keeps its shape when it is scaled
   * @returns Its slot
   */
  add(x0: number, y0: number, x1: number, y1: number, area: boolean, keeps = false): number {
    const at = this.#count++;
    if (at * 4 === this.#boxes.length) {
      this.#boxes = grown(this.#boxes, this.#boxes.length * 2);
      this.#kinds = grownBytes(this.#kinds, this.#kinds.length * 2);
      this.#left = grownBytes(this.#left, this.#left.length * 2);
    }
    const boxes = this.#boxes;
    boxes[at * 4] = x0;
    boxes[at * 4 + 1] = y0;
    boxes[at * 4 + 2] = x1;
    boxes[at * 4 + 3] = y1;
    this.#kinds[at] = (area ? AREA : 0) | (keeps ? KEEPS : 0);
    this.#live++;
    this.#extents = null;
    if (!this.#blocks) {
      const running = this.#running[keeps ? 1 : 0];
      widen(running.all, x0, y0, x1, y1);
      if (area) widen(running.areas, x0, y0, x1, y1);
      return at;
    }
    this.#remakeAround(at);
    return at;
  }

  /** Whether the box of the row of a slot is the box given */
  isAt(at: number, x0: number, y0: number, x1: number, y1: number): boolean {
    const b = this.#boxes;
    const i = at * 4;
    return b[i] === x0 && b[i + 1] === y0 && b[i + 2] === x1 && b[i + 3] === y1;
  }

  /** Whether the row of a slot has an area */
  areaAt(at: number): boolean {
    return (this.#kinds[at] & AREA) !== 0;
  }

  /** Whether the row of a slot keeps its shape */
  keepsAt(at: number): boolean {
    return (this.#kinds[at] & KEEPS) !== 0;
  }

  /** Takes the box of the row of a slot out */
  remove(at: number): void {
    if (at >= this.#count || this.#left[at] === 1) return;
    this.#built();
    this.#left[at] = 1;
    this.#live--;
    this.#remakeAround(at);
    this.#extents = null;
  }

  /** The extents of the rows as they are */
  extents(): ClassExtents {
    if (this.#extents) return this.#extents;
    const tops = this.#tops;
    let shaped: SetExtents;
    let kept: SetExtents;
    if (!tops) {
      const [s, k] = this.#running;
      shaped = { all: { ...s.all }, areas: { ...s.areas } };
      kept = { all: { ...k.all }, areas: { ...k.areas } };
    } else {
      shaped = { all: newExtent(), areas: newExtent() };
      kept = { all: newExtent(), areas: newExtent() };
      const used = Math.ceil(Math.ceil(this.#count / BLOCK) / BLOCK) * FLOATS;
      for (let at = 0; at < used; at += FLOATS) {
        widenFrom(shaped.all, tops, at);
        widenFrom(shaped.areas, tops, at + 4);
        widenFrom(kept.all, tops, at + 8);
        widenFrom(kept.areas, tops, at + 12);
      }
    }
    const all = { ...shaped.all };
    const areas = { ...shaped.areas };
    widen(all, kept.all.minX, kept.all.minY, kept.all.maxX, kept.all.maxY);
    widen(areas, kept.areas.minX, kept.areas.minY, kept.areas.maxX, kept.areas.maxY);
    this.#extents = { all, areas, shaped, kept };
    return this.#extents;
  }

  /** The boxes of the blocks and of the blocks of blocks, made when a row first leaves */
  #built(): void {
    if (this.#blocks) return;
    const blocks = Math.ceil(this.#count / BLOCK);
    this.#blocks = new Float64Array(Math.max(1, blocks) * FLOATS);
    this.#tops = new Float64Array(Math.max(1, Math.ceil(blocks / BLOCK)) * FLOATS);
    for (let b = 0; b < blocks; b++) this.#remakeBlock(b);
    for (let t = 0; t * BLOCK < blocks; t++) this.#remakeTop(t);
  }

  /** Makes the boxes of the block of a slot and of its block of blocks again */
  #remakeAround(at: number): void {
    const block = at >> BLOCK_SHIFT;
    const top = block >> BLOCK_SHIFT;
    this.#blocks = grown(this.#blocks as Float64Array<ArrayBuffer>, (block + 1) * FLOATS);
    this.#tops = grown(this.#tops as Float64Array<ArrayBuffer>, (top + 1) * FLOATS);
    this.#remakeBlock(block);
    this.#remakeTop(top);
  }

  /** Makes the boxes of a block again from the boxes of its slots that did not leave */
  #remakeBlock(block: number): void {
    const out = this.#blocks as Float64Array;
    const at = block * FLOATS;
    clear(out, at);
    const end = Math.min((block + 1) * BLOCK, this.#count);
    const boxes = this.#boxes;
    for (let i = block * BLOCK; i < end; i++) {
      if (this.#left[i]) continue;
      const kind = this.#kinds[i];
      const from = kind & KEEPS ? at + 8 : at;
      widenAt(out, from, boxes, i * 4);
      if (kind & AREA) widenAt(out, from + 4, boxes, i * 4);
    }
  }

  /** Makes the boxes of a block of blocks again from the boxes of its blocks */
  #remakeTop(top: number): void {
    const out = this.#tops as Float64Array;
    const blocks = this.#blocks as Float64Array;
    const at = top * FLOATS;
    clear(out, at);
    const end = Math.min((top + 1) * BLOCK, Math.ceil(this.#count / BLOCK));
    for (let b = top * BLOCK; b < end; b++) {
      for (let k = 0; k < FLOATS; k += 4) widenAt(out, at + k, blocks, b * FLOATS + k);
    }
  }
}

/**
 * The class of a row read without a box (`ReadBoxes.classOf`): a row selected with a geometry
 * whose box is none (a box of zeros)
 *
 * @internal
 */
export const NO_BOX = -2;

/** The mark in the index of a row read without a box */
const NO_BOX_MARK = -1;

/** The classes of the rows: no set, then the sets of motion 1 to 7 */
const CLASSES = 8;
const CLASS_BITS = 3;

/**
 * The boxes of the rows a reading read, by class, and where the box of each row is, by the
 * reference of the row
 *
 * @internal
 */
export class ReadBoxes {
  readonly #classes: Array<RowBoxes | null> = new Array(CLASSES).fill(null);
  /**
   * The slot and the class of the box of each row, by its reference (0: none; -1: read without a
   * box; else 1 + both)
   */
  #index = new Int32Array(1024);

  /** The boxes of a class (null for no row ever put in it) */
  of(cls: number): RowBoxes | null {
    return this.#classes[cls];
  }

  /** The number of the rows whose boxes are kept */
  get size(): number {
    let rows = 0;
    for (const boxes of this.#classes) rows += boxes?.size ?? 0;
    return rows;
  }

  /** The number of the slots taken, in every class (those of the rows that left included) */
  get slots(): number {
    let slots = 0;
    for (const boxes of this.#classes) slots += boxes?.slots ?? 0;
    return slots;
  }

  /** Puts in the box of the row of a reference, in a class (`keeps`: whether it keeps its shape) */
  add(
    ref: number,
    cls: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    area: boolean,
    keeps = false,
  ): void {
    let boxes = this.#classes[cls];
    if (!boxes) {
      boxes = new RowBoxes();
      this.#classes[cls] = boxes;
    }
    const at = boxes.add(x0, y0, x1, y1, area, keeps);
    this.#indexOf(ref)[ref] = 1 + ((at << CLASS_BITS) | cls);
  }

  /** Marks the row of a reference as read without a box (its class is then {@link NO_BOX}) */
  addEmpty(ref: number): void {
    this.#indexOf(ref)[ref] = NO_BOX_MARK;
  }

  /** The index, long enough for a reference */
  #indexOf(ref: number): Int32Array {
    if (ref >= this.#index.length) {
      const index = new Int32Array(Math.max(ref + 1, this.#index.length * 2));
      index.set(this.#index);
      this.#index = index;
    }
    return this.#index;
  }

  /**
   * Takes the box of the row of a reference out
   *
   * @returns The class it was in (-1 for a row whose box is not kept, {@link NO_BOX} for a row read
   *   without a box)
   */
  remove(ref: number): number {
    const kept = ref < this.#index.length ? this.#index[ref] : 0;
    if (kept === 0) return -1;
    this.#index[ref] = 0;
    if (kept === NO_BOX_MARK) return NO_BOX;
    const cls = (kept - 1) & (CLASSES - 1);
    this.#classes[cls]?.remove((kept - 1) >>> CLASS_BITS);
    return cls;
  }

  /** Whether the box kept of the row of a reference has an area (false for none kept) */
  areaOf(ref: number): boolean {
    const kept = ref < this.#index.length ? this.#index[ref] : 0;
    if (kept <= 0) return false;
    return this.#classes[(kept - 1) & (CLASSES - 1)]?.areaAt((kept - 1) >>> CLASS_BITS) === true;
  }

  /** Whether the row of a reference whose box is kept keeps its shape (false for none kept) */
  keepsOf(ref: number): boolean {
    const kept = ref < this.#index.length ? this.#index[ref] : 0;
    if (kept <= 0) return false;
    return this.#classes[(kept - 1) & (CLASSES - 1)]?.keepsAt((kept - 1) >>> CLASS_BITS) === true;
  }

  /** Whether the box of the row of a reference is kept in a class as the box given */
  holds(ref: number, cls: number, x0: number, y0: number, x1: number, y1: number): boolean {
    const kept = ref < this.#index.length ? this.#index[ref] : 0;
    if (kept <= 0 || ((kept - 1) & (CLASSES - 1)) !== cls) return false;
    return this.#classes[cls]?.isAt((kept - 1) >>> CLASS_BITS, x0, y0, x1, y1) === true;
  }

  /**
   * The class of the row of a reference (-1 for a row whose box is not kept, {@link NO_BOX} for a
   * row read without a box)
   */
  classOf(ref: number): number {
    const kept = ref < this.#index.length ? this.#index[ref] : 0;
    if (kept === NO_BOX_MARK) return NO_BOX;
    return kept === 0 ? -1 : (kept - 1) & (CLASSES - 1);
  }
}
