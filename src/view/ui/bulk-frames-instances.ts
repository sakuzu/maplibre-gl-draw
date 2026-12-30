// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The instances of the frames of the rows of a selection of many features (`bulk-frames.ts`): made
 * for every row of a group with a frame, and written again in place for the rows told written
 * since they were made (a write of the document in place, a sketch without a set that moves them),
 * so that the frames after such a write make the instances of the rows it wrote and not those of
 * their whole groups: their floats are written again where they are, in the buffer the group has
 * (a range of it), and the instances are made again whole only when a row comes into the frames or
 * leaves them, or takes an origin the group has not
 *
 * @internal
 */

import { type DrawnRows, type RowGroup, rowValue } from '../../store/built-in/drawn-rows.js';
import type { Feature } from '../../store/types.js';
import type { DrawnRowPictures } from '../layer/table-group-cache.js';
import { drawnRowBox } from '../layer/table-partition.js';
import { movedFrameBoxes, type WaitedRows } from './bulk-frames-motion.js';
import type { SelectionExtensionRegistry } from './selection-ui/extension-registry.js';

/**
 * The floats of the instance of a row: its box from the origin of its group, its row, its marker,
 * and its kind (bit 0: a row of one position; bit 1: its box is taken from the second origin; bit
 * 2: the byte of its state waits for its chunk built again, `table-written-rows.ts`: its box is
 * the box it was written with, and the set its byte still names is not read; a crossed row waiting
 * keeps the box it had before the write, its set read, without the bit: `waitedRows`)
 *
 * @internal
 */
export const FLOATS_PER_ROW = 8;

/** The types whose rows the drawing of the rows draws (an image is drawn from its feature) */
const ROW_DRAWN_TYPES: ReadonlySet<string> = new Set([
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
  'Circle',
  'Freehand',
]);

/** The types whose box is that of one position, whatever their positions are (no empty box) */
const POSITION_TYPES: ReadonlySet<string> = new Set(['Point', 'Circle']);

/**
 * How the frames of the rows of a frame are read: which rows are framed from their features, and
 * the extent of the marker of a row of one position
 *
 * @internal
 */
export interface BulkFrameRows {
  readonly reader: DrawnRows;
  /** Changes whenever the instances are to be made again (the rows, their classification) */
  readonly revision: string;
  /**
   * The classification of the rows alone: given, the instances of a group read as placed are made
   * again only when that group changed (`FrameKeys`)
   */
  readonly classification?: string;
  /**
   * Whether the rows of a type are framed from their features: a definition takes the type whole,
   * and its features are drawn one at a time (but those the analytic drape paints, and the points
   * with a picture, which are framed from their rows)
   */
  framedByFeature(type: string): boolean;
  /**
   * The half width and the half height, in CSS px, of the marker the built-in types draw for a row
   * of one position of a type, a style and a position in a layer, whose base style it takes (the
   * extent the frame of a point spans before the margin). For a row drawn with a picture, the
   * extent the definition that takes its type gives, which knows the picture
   *
   * @param picturedBy The attribute the picture of the row is picked from (undefined for a row
   *   without a picture)
   */
  pointExtent(
    type: string,
    style: Feature['style'] | undefined,
    at: [number, number],
    layerId: string,
    picturedBy?: Readonly<Record<string, unknown>>,
  ): PointHalf;
}

/**
 * A row group as its frames read it (`DrawnRowGroup`): the layer it is drawn in, and its rows drawn
 * one at a time
 *
 * @internal
 */
export interface FramedGroup {
  readonly group: RowGroup;
  readonly layerId: string;
  drawnAtOnce(row: number): boolean;
  readonly pictures?: DrawnRowPictures;
}

/** The half width and the half height of the marker of a point, in CSS px */
export type PointHalf = readonly [number, number];

/**
 * Whether the box of a row is that of its feature and not of its row: the types that are not
 * built-in points, lines and areas, and the types whose box a calculator works out. A definition
 * that overrides a built-in type without a box of its own leaves the box as it is
 *
 * @internal
 */
export function boxedByFeature(
  extensions: Pick<SelectionExtensionRegistry, 'getBoundingBoxCalculator'>,
  type: string,
): boolean {
  return !ROW_DRAWN_TYPES.has(type) || extensions.getBoundingBoxCalculator(type) !== undefined;
}

/**
 * Whether the frame of a row is drawn from its feature (and not by the frames of the rows): it is
 * drawn one at a time in the frame, as every row a definition takes is but a point with a picture.
 * Another row of an overridden type drawn in a chunk is one the definition left to the built-in
 * type (`appliesTo`), and is framed as one
 *
 * @param hasPicture Whether the row has a picture, which is asked for a type taken whole alone
 * @internal
 */
export function framedByFeature(
  rows: Pick<BulkFrameRows, 'framedByFeature'>,
  type: string,
  drawnAtOnce: () => boolean,
  hasPicture: () => boolean = () => false,
): boolean {
  if (!ROW_DRAWN_TYPES.has(type) || drawnAtOnce()) return true;
  return rows.framedByFeature(type) && !hasPicture();
}

/** What the instances of a group read of its rows while they are made */
interface Framing {
  /** The extents of the markers by type, style and picture, made once per group (drawn in one layer) */
  readonly extents: Map<string, PointHalf>;
  longest: number;
  readsStyles: boolean;
  readsValues: boolean;
  /** The rows framed from their features (`BuiltInstances.without`) */
  readonly without: number[];
}

function newFraming(): Framing {
  return { extents: new Map(), longest: 0, readsStyles: false, readsValues: false, without: [] };
}

/**
 * The box the frame of a row is made from, written to `box`
 *
 * @returns The type of the row (null for a row with no instance)
 */
function frameBoxOf(
  rows: BulkFrameRows,
  entry: FramedGroup,
  row: number,
  moved: ((row: number, out: Float64Array) => boolean) | null,
  box: Float64Array,
  framing: Framing,
): string | null {
  const reader = rows.reader;
  const { group } = entry;
  if (!reader.hasGeometry(group, row)) return null;
  const type = reader.typeOf(group, row);
  const isInFeatures = framedByFeature(
    rows,
    type,
    () => entry.drawnAtOnce(row),
    () => (entry.pictures?.numberOf(row) ?? 0) > 0,
  );
  if (isInFeatures) {
    framing.without.push(row);
    return null;
  }
  if (type === 'Circle') framing.readsValues = true;
  if (!moved?.(row, box) && !drawnRowBox(reader, group, row, box)) return null;
  // The selection UI gives a feature of no position with a box of nothing no frame
  if (!POSITION_TYPES.has(type) && box[0] === 0 && box[1] === 0 && box[2] === 0 && box[3] === 0) {
    return null;
  }
  return type;
}

/** The attribute the picture of a row is picked from, as the document holds it */
function picturedByOf(
  group: RowGroup,
  row: number,
  pictures: DrawnRowPictures | undefined,
): Readonly<Record<string, unknown>> {
  const property = pictures?.property;
  if (property === undefined) return {};
  const value = rowValue(group, row, property);
  return value === undefined ? {} : { [property]: value };
}

/** Writes the instance of a row at `at` of `values`, its box taken from an origin with a kind */
function writeInstance(
  rows: BulkFrameRows,
  { group, layerId, pictures }: FramedGroup,
  row: number,
  type: string,
  box: Float64Array,
  from: readonly [number, number],
  kind: number,
  values: Float32Array,
  at: number,
  framing: Framing,
): void {
  const reader = rows.reader;
  values[at] = box[0] - from[0];
  values[at + 1] = box[1] - from[1];
  values[at + 2] = box[2] - from[0];
  values[at + 3] = box[3] - from[1];
  values[at + 4] = row;
  values[at + 5] = 0;
  values[at + 6] = 0;
  values[at + 7] = kind;
  if (box[0] === box[2] && box[1] === box[3]) {
    framing.readsStyles = true;
    const style = reader.styleNumberOf(group, row);
    const picture = pictures?.numberOf(row) ?? 0;
    const key = `${type}\u0000${style}\u0000${picture}`;
    if (pictures?.property !== undefined) framing.readsValues = true;
    let extent = framing.extents.get(key);
    if (!extent) {
      // The layer of the group, and not the one the row is in now: a row moved to another layer
      // stays in its group until that is built again
      const at: [number, number] = [box[0], box[1]];
      const picturedBy = picture > 0 ? picturedByOf(group, row, pictures) : undefined;
      extent = rows.pointExtent(type, reader.styleOf(style), at, layerId, picturedBy);
      framing.extents.set(key, extent);
    }
    values[at + 5] = extent[0];
    values[at + 6] = extent[1];
    values[at + 7] = kind + 1;
  } else {
    const width = (box[2] - box[0]) / 360;
    const height = Math.abs(mercatorY(box[3]) - mercatorY(box[1]));
    framing.longest = Math.max(framing.longest, width, height);
  }
}

/**
 * The instances of rows of a group: the data, the two origins and the number of rows framed, and
 * whether a style (the extent of a marker) and an attribute (the radius of a Circle) were read
 *
 * @internal
 */
export interface BuiltInstances {
  readonly data: Float32Array;
  readonly origin: [number, number];
  readonly second: [number, number];
  readonly count: number;
  readonly longest: number;
  readonly readsStyles: boolean;
  readonly readsValues: boolean;
  /** The rows with a geometry that have no instance: those framed from their features */
  readonly without: readonly number[];
}

/**
 * The instance data of the rows of a group: the box of each framed row from the origin of the
 * group, its row, and the half extent of the marker of a row of one position (none for a box)
 *
 * The box of a row more than 180 degrees of longitude away from the first origin (a group on both
 * sides of the antimeridian) is taken from a second origin, its own box, so that no offset of a
 * row holds the whole turn of the world, which Float32 holds to about a pixel only
 *
 * @param waiting - How its rows whose bytes wait are framed (`waitedRows`)
 * @internal
 */
export function buildFrameInstances(
  entry: FramedGroup,
  rows: BulkFrameRows,
  waiting?: WaitedRows,
): BuiltInstances {
  return buildInstances(entry, rows, null, waiting);
}

/**
 * The instance data of rows of a group listed, in the order of the list (as `buildFrameInstances`
 * makes those of every row). The work is that of the rows listed, whatever the rows of the group
 *
 * @param list - The rows, by their numbers in the group
 * @internal
 */
export function buildFrameInstancesOf(
  entry: FramedGroup,
  rows: BulkFrameRows,
  list: readonly number[],
  waiting?: WaitedRows,
): BuiltInstances {
  return buildInstances(entry, rows, list, waiting);
}

/** The instance data of the rows of a group (null), or of those listed */
function buildInstances(
  entry: FramedGroup,
  rows: BulkFrameRows,
  list: readonly number[] | null,
  waiting: WaitedRows | undefined,
): BuiltInstances {
  const { group } = entry;
  const n = list ? list.length : group.data.length;
  const box = new Float64Array(4);
  const values = new Float32Array(n * FLOATS_PER_ROW);
  let origin: [number, number] | null = null;
  let second: [number, number] | null = null;
  let count = 0;
  const framing = newFraming();
  const moved = movedFrameBoxes(rows.reader, group, waiting, list ?? undefined);
  for (let i = 0; i < n; i++) {
    const row = list ? list[i] : i;
    const type = frameBoxOf(rows, entry, row, moved, box, framing);
    if (type === null) continue;
    if (!origin) origin = [Math.fround(box[0]), Math.fround(box[1])];
    let from = origin;
    let kind = waiting?.has(row) ? 4 : 0;
    if (Math.abs(box[0] - origin[0]) > 180) {
      second ??= [Math.fround(box[0]), Math.fround(box[1])];
      from = second;
      kind += 2;
    }
    writeInstance(rows, entry, row, type, box, from, kind, values, count * FLOATS_PER_ROW, framing);
    count++;
  }
  const { longest, readsStyles, readsValues, without } = framing;
  return {
    data: count === n ? values : values.slice(0, count * FLOATS_PER_ROW),
    origin: origin ?? [0, 0],
    second: second ?? origin ?? [0, 0],
    count,
    longest,
    readsStyles,
    readsValues,
    without,
  };
}

/** The instances of a group as they were made, to be written again in place */
export interface MadeInstances {
  readonly data: Float32Array;
  readonly origin: readonly [number, number];
  readonly second: readonly [number, number];
  readonly count: number;
  readonly longest: number;
  readonly without?: readonly number[];
}

/** What writing the instances of rows again in place wrote */
export interface PatchedInstances {
  /** The instances written again, by their places in the data (in order, each once) */
  readonly at: readonly number[];
  readonly longest: number;
  readonly readsStyles: boolean;
  readonly readsValues: boolean;
}

/**
 * Writes again, in place in the data of the instances of a group, the instances of rows written
 * since they were made (their places found by the row each holds, in the order of the rows). The
 * work is that of the rows given, whatever the rows of the group: the boxes of the rows a sketch
 * without a set moves are made for those rows alone (`movedFrameBoxes`)
 *
 * @returns What was written (null when the instances are to be made again whole: a row given comes
 *   into the frames or leaves them, takes the second origin the group has not, or more rows are
 *   given than half of the instances)
 * @internal
 */
export function patchFrameInstances(
  made: MadeInstances,
  entry: FramedGroup,
  rows: BulkFrameRows,
  written: readonly number[],
): PatchedInstances | null {
  if (written.length * 2 > made.count) return null;
  const { data, origin, second } = made;
  const twoOrigins = second[0] !== origin[0] || second[1] !== origin[1];
  const box = new Float64Array(4);
  const framing = newFraming();
  framing.longest = made.longest;
  const moved = movedFrameBoxes(rows.reader, entry.group, undefined, written);
  const at = new Set<number>();
  for (const row of written) {
    const place = instanceOf(data, made.count, row);
    const type = frameBoxOf(rows, entry, row, moved, box, framing);
    if (type === null && place < 0) {
      if (framing.without.at(-1) === row && made.without?.includes(row) === false) return null;
      continue;
    }
    if (type === null || place < 0) return null;
    let from = origin;
    let kind = 0;
    if (Math.abs(box[0] - origin[0]) > 180) {
      if (!twoOrigins) return null;
      from = second;
      kind = 2;
    }
    writeInstance(rows, entry, row, type, box, from, kind, data, place * FLOATS_PER_ROW, framing);
    at.add(place);
  }
  const { longest, readsStyles, readsValues } = framing;
  return { at: [...at].sort((a, b) => a - b), longest, readsStyles, readsValues };
}

/** The place of the instance of a row in the data of a group (-1 for none): rows are in order */
function instanceOf(data: Float32Array, count: number, row: number): number {
  let lo = 0;
  let hi = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const at = data[mid * FLOATS_PER_ROW + 4];
    if (at === row) return mid;
    if (at < row) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** The Web Mercator y of a latitude (the world is 1 high) */
function mercatorY(lat: number): number {
  const latRad = (lat * Math.PI) / 180;
  return (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2;
}

/**
 * Instances of rows of some groups, in one buffer (`MadeInstances` of the gathering pass)
 *
 * @internal
 */
export interface ListedInstances {
  readonly buffer: WebGLBuffer | null;
  /** The instances of each group, and where they start in the buffer (bytes) */
  readonly parts: ReadonlyMap<RowGroup, { readonly built: BuiltInstances; readonly at: number }>;
}

/**
 * Points the attributes of the vertex array bound at instances of the buffer bound, from `at` (bytes)
 *
 * @internal
 */
export function setInstancePointers(gl: WebGL2RenderingContext, at: number): void {
  for (const location of [0, 1]) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 4, gl.FLOAT, false, FLOATS_PER_ROW * 4, at + location * 16);
    gl.vertexAttribDivisor(location, 1);
  }
}
