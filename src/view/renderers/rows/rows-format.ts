// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The layout of the rows drawn in one draw (`RowsRenderer`)
 *
 * Every point, segment of a line, edge of the outline of a polygon and pair of triangles of its
 * fill is one instance of 32 bytes, drawn as a strip of 4 vertices by one program. An instance
 * holds no style and no position: it holds its kind, the number of its row in its row group and
 * the turn its part of the row is packed on (one unsigned integer, its tag, read by the shader as
 * an integer attribute), the numbers of its coordinates and, for a point drawn with a picture, the
 * number of the picture (`rows-pictures.ts`), and the vertex shader reads the rest from textures:
 *
 * - the coordinates of the chunk (`RG32F`, offsets from the origin of the chunk), by number
 * - the style of each row of the chunk (`RGBA32F`, one texel per row): the number of its
 *   resolved style, its created zoom, whether it has one, and for a Circle the number of the
 *   coordinate of its center plus 1 (the program of the rows moves its ring about the center,
 *   `row-motion.ts`; one coordinate, 8 bytes, per Circle, in the chunks that hold one only)
 * - the values of the resolved styles of the layer (`RGBA32F`, four texels per style)
 * - the state of the rows of the group (`R16UI`, `row-state.ts`)
 *
 * The instances of a row are contiguous and in the order the rows are drawn in, so one draw
 * draws the rows in their order (the primitives of one draw are blended in the order they are
 * issued), and a range of rows is one range of instances.
 *
 * Every texture is a power of two wide, and a texel is found in it with a shift and a mask
 * (`rows-writes.ts`), never with a division.
 */

import type { PackedExtent } from '../../shaders/retained-origin.js';
import type { RowsChunkPictures } from './rows-pictures.js';
import { texelLine, widthShift } from './rows-writes.js';

/** The floats of an instance */
export const ROWS_INSTANCE_FLOATS = 8;
/** The bytes of an instance */
export const ROWS_INSTANCE_BYTES = ROWS_INSTANCE_FLOATS * 4;

/** The kinds of instances (what the shaders branch on) */
export const ROWS_KIND = {
  /** A point (one coordinate) */
  point: 0,
  /** A segment of a line (the coordinates before, at the start, at the end and after it) */
  segment: 1,
  /** An edge of the outline of a polygon (the same four coordinates) */
  outline: 2,
  /** One or two triangles of the fill of a polygon (four coordinates, the last two the same for one) */
  fill: 3,
  /** An edge of a dashed outline of a polygon, drawn as a segment of a line */
  dashedOutline: 5,
} as const;

/** The kind of an instance */
export type RowsKind = (typeof ROWS_KIND)[keyof typeof ROWS_KIND];

/**
 * The bits of the number of the row in the tag of an instance
 * (`(k & ROWS_TURN_MASK) << ROWS_TURN_SHIFT | kind << ROWS_KIND_SHIFT | row`): a row group of up
 * to 2^21 rows, whatever number of rows a host builds its groups with, the kind above them, and
 * the turn k above the kind
 *
 * The tag is the first word of an instance, an unsigned integer the shader reads as an integer
 * attribute and takes apart with a shift and a mask, which are exact on every GPU. A kind and a
 * row taken out of a float by a division move to the next integer on a GPU that uses the 2.5 ULP
 * GLSL ES 3.00 allows a division (the instance then reads the style and the state of the next
 * row).
 */
export const ROWS_KIND_SHIFT = 21;
/** The mask of the number of the row in the tag of an instance */
export const ROWS_ROW_MASK = (1 << ROWS_KIND_SHIFT) - 1;
/** The mask of the kind in the tag of an instance, once shifted down (3 bits) */
export const ROWS_KIND_MASK = 7;
/**
 * The bits below the turn in the tag of an instance: the number k of turns of 360 degrees its part
 * of the row is packed on, from -4 to 3, in 3 bits of two's complement
 */
export const ROWS_TURN_SHIFT = 24;
/** The mask of the turn in the tag of an instance, once shifted down (3 bits) */
export const ROWS_TURN_MASK = 7;

/** What `RowsChunkLayout.turns` holds for a row whose parts are not all packed on one turn */
export const ROWS_TURNS_MIXED = -128;

/**
 * The tag as the float whose bits it is, and back: the instances are written into float arrays,
 * and the tag is the bits of their first word, copied as they are through two views of one word. A
 * tag is below 2^27, so the exponent of its float is 15 at most: it is never a NaN nor an infinity,
 * and a copy through a number keeps it bit for bit
 */
const TAG_WORDS = new Uint32Array(1);
const TAG_FLOATS = new Float32Array(TAG_WORDS.buffer);

/** The float whose bits are the tag of a kind, a row and a turn */
function tagAsFloat(kind: RowsKind, row: number, k: number): number {
  TAG_WORDS[0] = ((k & ROWS_TURN_MASK) << ROWS_TURN_SHIFT) | (kind << ROWS_KIND_SHIFT) | row;
  return TAG_FLOATS[0] as number;
}

/** The tag whose bits a float is */
function tagOfFloat(value: number): number {
  TAG_FLOATS[0] = value;
  return TAG_WORDS[0] as number;
}

/**
 * The turn an instance is packed on (-4 to 3)
 *
 * @param word The first word of the instance, as the float the arrays of instances hold
 * @internal
 */
export function turnOfTag(word: number): number {
  const turn = (tagOfFloat(word) >>> ROWS_TURN_SHIFT) & ROWS_TURN_MASK;
  return turn > 3 ? turn - 8 : turn;
}

/** The texels of the values of one resolved style */
export const ROWS_STYLE_TEXELS = 4;
/** The floats of the values of one resolved style */
export const ROWS_STYLE_FLOATS = ROWS_STYLE_TEXELS * 4;

/** The floats of the style of a row (one texel) */
export const ROWS_ROW_STYLE_FLOATS = 4;

/** The code of the pattern of a line: solid, dashed, dotted */
export const ROWS_DASH = { solid: 0, dashed: 1, dotted: 2 } as const;

/**
 * The widest texture of the coordinates of a chunk (texels per line; a power of two, as every
 * width of the textures of the rows)
 */
export const ROWS_COORD_WIDTH = 2_048;
/** The widest texture of the styles of the rows of a chunk (texels per line; a power of two) */
export const ROWS_ROW_STYLE_WIDTH = 1_024;
/**
 * The width of the texture of the values of the styles of a layer (texels per line; a power of
 * two, read with a shift and a mask fixed in the shader)
 */
export const ROWS_STYLE_WIDTH = 1_024;

/**
 * Writes one instance
 *
 * @param target The instances
 * @param at The instance written
 * @param kind The kind ({@link ROWS_KIND})
 * @param row The number of the row in its row group
 * @param k The turn its part of the row is packed on (-4 to 3; `RowsDraft.part`)
 * @param i0 The first coordinate (-1 for none)
 * @param extra The length of the line before a dashed segment, in CSS px at zoom 0; for a point
 *   packed for the terrain, the elevation of the ground under it in meters (0 otherwise)
 * @param t0 For a segment of a line packed for the terrain or the globe, the longest segment of
 *   its line in meters; for a point, the number of its picture (from 1); 0 otherwise
 * @param t1 For such a segment, the longest segment of its line on the Mercator plane (1 otherwise)
 */
export function writeRowsInstance(
  target: Float32Array,
  at: number,
  kind: RowsKind,
  row: number,
  k: number,
  i0: number,
  i1: number,
  i2: number,
  i3: number,
  extra = 0,
  t0 = 0,
  t1 = 1,
): void {
  const base = at * ROWS_INSTANCE_FLOATS;
  target[base] = tagAsFloat(kind, row, k);
  target[base + 1] = i0;
  target[base + 2] = i1;
  target[base + 3] = i2;
  target[base + 4] = i3;
  // For a segment of a line packed for the surface, the longest segment of its line, which the
  // stations it is drawn in are decided from; for a point, the number of its picture
  target[base + 5] = t0;
  target[base + 6] = t1;
  target[base + 7] = extra;
}

/**
 * Writes an instance that draws nothing: a fill whose four corners are one coordinate. The
 * instances of a row its packing no longer fills (a row written in place with fewer) are these,
 * so the row keeps its place in the chunk and draws only what it has
 *
 * @param coord A coordinate of the row (any: the instance has no area)
 * @param k The turn written in its tag
 */
export function writeCollapsedInstance(
  target: Float32Array,
  at: number,
  row: number,
  coord: number,
  k: number,
): void {
  writeRowsInstance(target, at, ROWS_KIND.fill, row, k, coord, coord, coord, coord);
}

/**
 * One instance read back
 *
 * @internal
 */
export interface RowsInstance {
  readonly kind: RowsKind;
  readonly row: number;
  /** The turn its part of the row is packed on */
  readonly k: number;
  readonly indices: readonly [number, number, number, number];
  readonly t0: number;
  readonly t1: number;
  readonly extra: number;
}

/**
 * Reads one instance back (for tests and diagnostics)
 *
 * @internal
 */
export function readRowsInstance(source: Float32Array, at: number): RowsInstance {
  const base = at * ROWS_INSTANCE_FLOATS;
  const word = source[base] as number;
  const tag = tagOfFloat(word);
  return {
    kind: ((tag >>> ROWS_KIND_SHIFT) & ROWS_KIND_MASK) as RowsKind,
    row: tag & ROWS_ROW_MASK,
    k: turnOfTag(word),
    indices: [source[base + 1], source[base + 2], source[base + 3], source[base + 4]],
    t0: source[base + 5],
    t1: source[base + 6],
    extra: source[base + 7],
  };
}

/**
 * The values of the resolved styles of a layer, as the texture of the values holds them
 *
 * Each resolved style takes {@link ROWS_STYLE_FLOATS} floats under its number. The rows that use
 * each number are counted (`retain`, `release`): every row of every chunk built or being built
 * with the palette, so a number is never given to another style while a chunk drawn (an old one
 * kept drawing until its new one is built included) names it. A number no row uses any more is
 * taken back and given to the next style added (`onFree` tells the side that numbered it).
 *
 * The contract of the values: the values of a number a row uses are written again only with the
 * values of the same resolved style (the pixel ratio changed); a number no row uses is written
 * with the values of a new style. The texture is written from `values` by the renderer
 * (`RowsRenderer`), the lines of the texture written since the last upload (`dirty`) only. A
 * palette belongs to the chunks built with it, and is released when it is retired and the last
 * of them is.
 *
 * @internal
 */
export class RowsPalette {
  /** The values, {@link ROWS_STYLE_FLOATS} per style */
  values = new Float32Array(ROWS_STYLE_FLOATS * 16);
  /** The numbers given so far (held or taken back) */
  count = 0;
  /** The lines of the texture written since the last upload (by the renderer) */
  readonly dirty = new Set<number>();
  /** The chunks built with it that are not released */
  refs = 0;
  /** Whether no chunk is built with it any more (it goes once its chunks are released) */
  retired = false;
  /** The texture of the renderer (null before the first upload) */
  gpu: { texture: WebGLTexture; width: number; height: number } | null = null;
  /** Called with a number no row uses any more, once it is taken back */
  onFree: ((style: number) => void) | null = null;
  /** The rows that use each number */
  private uses = new Int32Array(16);
  /** The numbers taken back, to be given again */
  private readonly free: number[] = [];

  /** The number of styles held (the numbers given and not taken back) */
  get size(): number {
    return this.count - this.free.length;
  }

  /**
   * Adds the values of a style: under a number taken back when there is one, a new one otherwise
   *
   * @returns Its number
   */
  add(values: ArrayLike<number>): number {
    const reused = this.free.pop();
    const index = reused ?? this.count;
    if (reused === undefined) {
      const end = (index + 1) * ROWS_STYLE_FLOATS;
      if (end > this.values.length) {
        let size = this.values.length * 2;
        while (size < end) size *= 2;
        const grown = new Float32Array(size);
        grown.set(this.values);
        this.values = grown;
      }
      if (index >= this.uses.length) {
        const uses = new Int32Array(this.uses.length * 2);
        uses.set(this.uses);
        this.uses = uses;
      }
      this.count++;
    }
    this.uses[index] = 0;
    this.write(index, values);
    return index;
  }

  /**
   * Writes the values of a number again (the same resolved style with other values: a new pixel
   * ratio)
   */
  write(index: number, values: ArrayLike<number>): void {
    const at = index * ROWS_STYLE_FLOATS;
    for (let i = 0; i < ROWS_STYLE_FLOATS; i++) this.values[at + i] = values[i] ?? 0;
    this.dirty.add(texelLine(index * ROWS_STYLE_TEXELS, widthShift(ROWS_STYLE_WIDTH)));
  }

  /** The rows that use a number */
  usesOf(index: number): number {
    return this.uses[index] ?? 0;
  }

  /** Counts one more row that uses a number */
  retain(index: number): void {
    this.uses[index]++;
  }

  /** Counts one row less that uses a number, and takes it back when no row uses it any more */
  release(index: number): void {
    if (index < 0 || index >= this.count || this.uses[index] <= 0) return;
    this.uses[index]--;
    if (this.uses[index] > 0) return;
    this.free.push(index);
    this.onFree?.(index);
  }

  /**
   * Counts the rows of a list of numbers less (`-1` names no style), as `release` one by one
   *
   * @internal
   */
  releaseAll(numbers: Int32Array): void {
    for (const index of numbers) if (index >= 0) this.release(index);
  }
}

/**
 * What the stations of the segments of a chunk are decided from, on the terrain and on the globe
 * (`resolveLineStations`): whether its rows were packed for the surface, and its longest segment
 *
 * @internal
 */
export interface RowsLineMetrics {
  /**
   * Whether the rows were packed for the terrain or the globe: their segments are cut into
   * stations, and their points carry the elevation of the ground under them
   */
  surface: boolean;
  /** The longest segment of its lines, in meters (planar) */
  maxSegmentMeters: number;
  /** The longest segment of its lines on the Mercator plane (the world is 1 wide) */
  maxSegmentMercator: number;
  /**
   * What its dashed and dotted rows (lines, and outlines but those of the Circles) are cut with:
   * what bounds how far their patterns slide while a set of motion moves them (absent while it
   * holds none)
   */
  dashes?: RowsDashes;
}

/**
 * What the dashed and dotted rows of a chunk are cut with: the longest of them, and the narrowest
 * width each pattern is cut with (the pattern of a row grows with its width, `dash.ts`)
 *
 * @internal
 */
export interface RowsDashes {
  /** The length of the longest, in CSS px at zoom 0 (the length its pattern is cut along) */
  length: number;
  /**
   * The narrowest width of the rows of each pattern, dashed then dotted: of those whose width is
   * fixed (CSS px), then of those whose width follows the zoom from their created zoom (CSS px at
   * zoom 0); Infinity for none
   */
  readonly widths: Float64Array;
}

/** What the dashed rows of a chunk are cut with, made empty when it holds none yet */
function dashesOf(lines: RowsLineMetrics): RowsDashes {
  lines.dashes ??= { length: 0, widths: new Float64Array(4).fill(Number.POSITIVE_INFINITY) };
  return lines.dashes;
}

/**
 * Notes a dashed or dotted row packed in a chunk (`RowsLineMetrics.dashes`)
 *
 * @param length The length its pattern is cut along (CSS px at zoom 0)
 * @param width Its width (CSS px; at its created zoom when it has one)
 * @param createdZoom The zoom its width follows from (undefined for a width fixed)
 * @internal
 */
export function noteDashedRow(
  lines: RowsLineMetrics,
  length: number,
  width: number,
  createdZoom: number | undefined,
  lineStyle: 'solid' | 'dashed' | 'dotted',
): void {
  if (lineStyle === 'solid') return;
  const dashes = dashesOf(lines);
  dashes.length = Math.max(dashes.length, length);
  const at = (lineStyle === 'dashed' ? 0 : 2) + (createdZoom === undefined ? 0 : 1);
  const w = createdZoom === undefined ? width : width * 2 ** -createdZoom;
  dashes.widths[at] = Math.min(dashes.widths[at] as number, w);
}

/**
 * Widens what the lines of a chunk hold by those of rows written into it in place
 *
 * @internal
 */
export function widenLineMetrics(lines: RowsLineMetrics, by: RowsLineMetrics): void {
  lines.maxSegmentMeters = Math.max(lines.maxSegmentMeters, by.maxSegmentMeters);
  lines.maxSegmentMercator = Math.max(lines.maxSegmentMercator, by.maxSegmentMercator);
  const from = by.dashes;
  if (!from) return;
  const into = dashesOf(lines);
  into.length = Math.max(into.length, from.length);
  for (let at = 0; at < 4; at++) {
    into.widths[at] = Math.min(into.widths[at] as number, from.widths[at] as number);
  }
}

/**
 * Widens where the rows of a chunk lie as they are packed by the box of parts written into it
 *
 * @param box The box of the parts on the turns they are packed on (west, south, east, north; an
 *   empty one, Infinity to -Infinity, widens nothing)
 * @param halfWidth Half of the width of the widest of the parts, in degrees of longitude
 * @internal
 */
export function widenPacked(target: PackedExtent, box: ArrayLike<number>, halfWidth: number): void {
  const bounds = target.packedBounds;
  bounds[0] = Math.min(bounds[0] as number, box[0] as number);
  bounds[1] = Math.min(bounds[1] as number, box[1] as number);
  bounds[2] = Math.max(bounds[2] as number, box[2] as number);
  bounds[3] = Math.max(bounds[3] as number, box[3] as number);
  target.partHalfWidth = Math.max(target.partHalfWidth, halfWidth);
}

/**
 * What a chunk of rows keeps once it is on the GPU: where each row is in it (its place: its
 * instances and its coordinates), the style of each row and the turn it is packed on, the box of
 * its parts as they are packed, the counts and what it is drawn with. A place is as large as what
 * its row was packed with, and a row written in place fills it or less (`RowsRenderer.patchRows`)
 *
 * @internal
 */
export interface RowsChunkLayout extends PackedExtent {
  /** The origin the coordinates are offsets from (rounded to Float32) */
  readonly origin: [number, number];
  /** The first row of the chunk in its row group */
  readonly rowBase: number;
  /** The number of rows of the chunk */
  readonly rows: number;
  readonly instanceCount: number;
  readonly coordCount: number;
  /** Where the instances of each row start (rows + 1 entries) */
  readonly rowFirst: Int32Array;
  /** Where the coordinates of each row start (rows + 1 entries) */
  readonly coordFirst: Int32Array;
  /**
   * The number of the resolved style of each row (-1 for a row without one): the rows the chunk
   * counts in its palette
   */
  readonly rowStyle: Int32Array;
  /**
   * The turn the parts of each row are packed on (0 for a row without instances), or
   * {@link ROWS_TURNS_MIXED} for a row whose parts are on more than one
   */
  readonly turns: Int8Array;
  /** The values of the styles the rows name */
  readonly palette: RowsPalette;
  /** What the stations of its segments are decided from (a row written in place widens it) */
  readonly lines: RowsLineMetrics;
  /**
   * The center of the Circle of each row, as the fourth number of the style of the row holds it:
   * the number of its coordinate plus 1 (0 for a row without one); null while no row of the chunk
   * has one (undefined in the arrays packed: their styles hold them). Kept so that a write of the
   * style of a row alone keeps it
   */
  centers?: Float32Array | null;
  /**
   * The pictures its points are drawn with (null, or left out, for a chunk without any); a row
   * written in place adds its own
   */
  pictures?: RowsChunkPictures | null;
}

/**
 * The packed arrays of a chunk of rows, as it is made: what it keeps, and the arrays written to
 * the GPU (dropped once they are written)
 *
 * @internal
 */
export interface RowsChunkData extends RowsChunkLayout {
  /** The instances, {@link ROWS_INSTANCE_FLOATS} floats each */
  readonly instances: Float32Array;
  /** The coordinates, 2 floats each */
  readonly coords: Float32Array;
  /** The style of each row, {@link ROWS_ROW_STYLE_FLOATS} floats per row */
  readonly rowStyles: Float32Array;
  /** Whether a row of it is dashed or dotted (it is drawn with the dashes of the shader) */
  readonly dashed: boolean;
  /**
   * Whether a row of it has instances of a fill and none of an outline (the edge pass of the
   * extents takes the positions of its fills then); none when left out
   */
  readonly fillsWithoutOutline?: boolean;
}
