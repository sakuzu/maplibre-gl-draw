// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * One write of rows of the built-in Store as one write of the tables (`tablesValuesOf`): its
 * fields under the names of the columns of the tables (`COLUMN_NAMES`, `writes.ts`), its geometries
 * as the columns of their shapes (`shape-values.ts`), and its marks (`RowValues.written`) as the
 * rows the tables write each field to (their `selected`). The tables check the whole write before
 * they write anything, so it is written all or none; the Store does not check again what the
 * tables check.
 *
 * The marks of a field are those of its column, and the keys of the style mark the whole style, of
 * each row the style of a key of which is written (its other keys keep their values: `writes.ts`).
 * The tables select no deletion: a row the deletion is not written to is given the deletion 0,
 * which leaves it as it is, as the Store writes a deleted row only to bring it back, its deletion
 * marked (`writes.ts`).
 *
 * A row the marks write nothing to (every field the write gives is marked, the deletion among
 * them, and none for the row) is left out of the write, and so out of its values before and its
 * change (`writtenRowsOf`): the rows are walked once over the marks, and the values of the rows
 * written are made only when such a row is there. A write that names a row twice is refused,
 * whatever its marks: the tables refuse it when every row goes to them, and `writtenRowsOf`
 * before it leaves rows out, in one walk over the rows stamped in an array kept for it
 * (`RowStamps`).
 *
 * @internal
 */

import type { RowValues as TablesRowValues } from '@sakuzu/kasane';
import { DrawError } from '../../shared/errors.js';
import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import { shapeValuesOf } from './shape-values.js';
import type { FeatureRowField, GeometryColumn } from './types.js';

/** The start of the fields of the keys of the style */
const STYLE_KEY_FIELD = 'style:';

/** The type of a row without a geometry, in `GeometryColumn.types` */
const NO_TYPE = 255;

/** The dimensions of the table of a layer */
type Dimensions = 'xy' | 'xyz' | 'xym' | 'xyzm';

/**
 * The fields of a row whose columns of the tables have other names: `visible` is the flag
 * `hidden` (raised for a row that is not visible), and `orderKey` the fixed field `key`
 *
 * @internal
 */
export const COLUMN_NAMES: ReadonlyMap<string, string> = new Map([
  ['visible', 'hidden'],
  ['orderKey', 'key'],
]);

/** A parent no row has (the parent of the row before the first) */
const NO_PARENT = Symbol('no parent');

/**
 * What a write of rows writes, its rows and their values, one entry per row in each
 *
 * @internal
 */
export interface RowsWrite {
  readonly rows: Int32Array;
  readonly fields: ReadonlyMap<FeatureRowField, readonly unknown[]>;
  readonly geometry?: GeometryColumn | undefined;
  readonly deleted?: Uint8Array | undefined;
  /** The rows each field is written to (`RowValues.written`), when not all */
  readonly marks?: ReadonlyMap<string, Uint8Array> | undefined;
}

/**
 * The stamps of the rows of the writes of a document, to tell a row a write names twice: the
 * number of the last write that named each reference, kept between the writes so that a check
 * makes nothing per write but the array grown
 *
 * @internal
 */
export interface RowStamps {
  /** The number of the last write that named each reference, by the reference */
  seen: Uint32Array;
  /** The number of the last write checked */
  write: number;
}

/**
 * New stamps of rows, before any write
 *
 * @internal
 */
export function createRowStamps(): RowStamps {
  return { seen: new Uint32Array(0), write: 0 };
}

/**
 * Throws when a write names a row twice, in one walk over its rows
 *
 * @throws `DrawError` with the code `invalidInput` for the first row named a second time
 */
function checkNoRowTwice(rows: Int32Array, stamps: RowStamps, counts: WorkCounts): void {
  if (stamps.write === 0xffffffff) {
    stamps.seen.fill(0);
    stamps.write = 0;
  }
  const write = ++stamps.write;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row >= stamps.seen.length) {
      const grown = new Uint32Array(Math.max(row + 1, stamps.seen.length * 2));
      grown.set(stamps.seen);
      stamps.seen = grown;
      countWork(counts, 'objectsCreated');
    }
    if (stamps.seen[row] === write) {
      throw new DrawError('invalidInput', `writeRows: the row ${row} is given twice`);
    }
    stamps.seen[row] = write;
  }
}

/**
 * The write of the rows a write writes something to (see the module): the write itself when it
 * writes something to every row. A row is written a field the write gives without its marks, and
 * a field (the geometry and the deletion included) marked for it
 *
 * @param stamps - The stamps of the rows of the document, to refuse a row named twice before rows
 *   are left out (the tables refuse it in a write of every row)
 * @throws `DrawError` with the code `invalidInput` when the write leaves rows out and names a row
 *   twice
 * @internal
 */
export function writtenRowsOf(write: RowsWrite, counts: WorkCounts, stamps: RowStamps): RowsWrite {
  const { rows, fields, geometry, deleted, marks } = write;
  if (!marks) return write;
  for (const field of fields.keys()) if (!marks.has(field)) return write;
  if ((geometry && !marks.has('geometry')) || (deleted && !marks.has('deleted'))) return write;
  // The marks of the fields given, the geometry and the deletion among them
  const given = [
    ...fields.keys(),
    ...(geometry ? ['geometry'] : []),
    ...(deleted ? ['deleted'] : []),
  ];
  const fieldMarks = given.map((field) => marks.get(field) as Uint8Array);
  countWork(counts, 'objectsCreated', 2);
  const isWritten = (i: number) => fieldMarks.some((mark) => mark[i] !== 0);
  let count = 0;
  for (let i = 0; i < rows.length; i++) if (isWritten(i)) count++;
  if (count === rows.length) return write;
  // Rows are left out: the tables do not see them to refuse one named twice
  checkNoRowTwice(rows, stamps, counts);
  // The rows written, in their order
  const picked: number[] = [];
  for (let i = 0; i < rows.length; i++) if (isWritten(i)) picked.push(i);
  const pick = <T>(list: ArrayLike<T>): T[] => picked.map((i) => list[i]);
  const pickedFields = new Map<FeatureRowField, readonly unknown[]>();
  for (const [field, column] of fields) pickedFields.set(field, pick(column));
  const pickedMarks = new Map<string, Uint8Array>();
  given.forEach((field, f) => {
    pickedMarks.set(field, Uint8Array.from(pick(fieldMarks[f])));
  });
  // The rows picked, the rows, the fields and the marks, each with their lists, and the deletion
  countWork(counts, 'objectsCreated', 5 + 2 * given.length);
  return {
    rows: Int32Array.from(pick(rows)),
    fields: pickedFields,
    geometry: geometry && geometryOfRows(geometry, picked, pickedMarks.get('geometry'), counts),
    deleted: deleted && Uint8Array.from(pick(deleted)),
    marks: pickedMarks,
  };
}

/**
 * The geometries of some rows of a geometry column, those of the rows they are written to alone
 * (a row they are not written to is given none, 255, as its entry is not read)
 *
 * @param picked - The rows, by their indexes in the column
 * @param written - The rows of `picked` the geometries are written to, non-zero each (every row
 *   when omitted)
 */
function geometryOfRows(
  geometry: GeometryColumn,
  picked: readonly number[],
  written: Uint8Array | undefined,
  counts: WorkCounts,
): GeometryColumn {
  const {
    types,
    coordinates,
    valuesPerPosition: n,
    partStarts,
    ringStarts,
    positionStarts,
  } = geometry;
  const copied = (i: number) => written?.[i] !== 0 && types[picked[i]] !== NO_TYPE;
  // The first walk counts the parts, the rings and the positions of the rows copied
  let parts = 0;
  let rings = 0;
  let positions = 0;
  for (let i = 0; i < picked.length; i++) {
    if (!copied(i)) continue;
    const first = partStarts[picked[i]];
    const last = partStarts[picked[i] + 1];
    parts += last - first;
    rings += ringStarts[last] - ringStarts[first];
    positions += positionStarts[ringStarts[last]] - positionStarts[ringStarts[first]];
  }
  const out = {
    types: new Uint8Array(picked.length).fill(NO_TYPE),
    coordinates: new Float64Array(positions * n),
    valuesPerPosition: n,
    partStarts: new Int32Array(picked.length + 1),
    ringStarts: new Int32Array(parts + 1),
    positionStarts: new Int32Array(rings + 1),
  };
  // The second walk copies them, each part, ring and position after the ones before
  let part = 0;
  let ring = 0;
  let position = 0;
  for (let i = 0; i < picked.length; i++) {
    out.partStarts[i] = part;
    if (!copied(i)) continue;
    const row = picked[i];
    out.types[i] = types[row];
    for (let p = partStarts[row]; p < partStarts[row + 1]; p++) {
      out.ringStarts[part++] = ring;
      for (let r = ringStarts[p]; r < ringStarts[p + 1]; r++) {
        out.positionStarts[ring++] = position;
        const from = positionStarts[r];
        const to = positionStarts[r + 1];
        out.coordinates.set(coordinates.subarray(from * n, to * n), position * n);
        position += to - from;
      }
    }
  }
  out.partStarts[picked.length] = part;
  out.ringStarts[part] = ring;
  out.positionStarts[ring] = position;
  // The column and its arrays
  countWork(counts, 'objectsCreated', 7);
  return out;
}

/**
 * The rows each column of the tables a write gives is written to, from the marks of the fields it
 * gives (undefined when they mark none): the marks of a field it does not give are not read
 *
 * @param given - The fields of the write, under their own names
 */
function selectionOf(
  marks: ReadonlyMap<string, Uint8Array>,
  given: ReadonlyMap<string, readonly unknown[]>,
  geometry: boolean,
  rows: number,
  counts: WorkCounts,
): Map<string, Uint8Array> | undefined {
  const out = new Map<string, Uint8Array>();
  for (const [field, mark] of marks) {
    const written =
      field === 'geometry' ? geometry : given.has(field) && !field.startsWith(STYLE_KEY_FIELD);
    if (written) out.set(COLUMN_NAMES.get(field) ?? field, mark);
  }
  // The whole style of each row a key of the style given is written to: of every row when a key
  // is written to every row
  const keys = [...given.keys()].filter((field) => field.startsWith(STYLE_KEY_FIELD));
  if (keys.length > 0 && keys.every((key) => marks.has(key))) {
    const style = new Uint8Array(rows);
    for (const key of keys) {
      const mark = marks.get(key) as Uint8Array;
      for (let i = 0; i < rows; i++) style[i] |= mark[i];
    }
    out.set('style', style);
  }
  // The selection, the keys of the style and their marks
  countWork(counts, 'objectsCreated', 3);
  return out.size > 0 ? out : undefined;
}

/**
 * One write of rows as one write of the tables (see the module)
 *
 * @param given - The fields of the write, under their own names
 * @param fields - The fields of the write under the names of the columns of the tables
 * @param marks - The rows each field of the write is written to (`RowValues.written`), when it
 *   marks some
 * @param dimensionsOfParent - The dimensions of the table a row written a parent goes to
 *   (undefined: a row not written one stays in its layer). Looked up again only when the parent
 *   differs from the one of the row before, so the rows of one table cost one look-up
 * @param deleted - The deletion of the rows, when the write writes it
 * @param counts - Where the objects made are counted
 * @internal
 */
export function tablesValuesOf(
  rows: Int32Array,
  given: ReadonlyMap<string, readonly unknown[]>,
  fields: ReadonlyMap<string, readonly unknown[]>,
  geometry: GeometryColumn | undefined,
  marks: ReadonlyMap<string, Uint8Array> | undefined,
  dimensionsOfParent: (parent: unknown) => Dimensions,
  deleted: Uint8Array | undefined,
  counts: WorkCounts,
): TablesRowValues {
  const selected = marks && selectionOf(marks, given, geometry !== undefined, rows.length, counts);
  const deletedMarks = marks?.get('deleted');
  let deletion = deleted;
  if (deleted && deletedMarks) {
    deletion = new Uint8Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      if (deletedMarks[i] !== 0) deletion[i] = deleted[i];
    }
    countWork(counts, 'objectsCreated');
  }
  let shapes: ReturnType<typeof shapeValuesOf> | undefined;
  if (geometry) {
    // The parent each row is written (undefined for a row not written one), and the dimensions
    // of the table of the parent of the row before
    const parents = given.get('parent');
    const parentMarks = marks?.get('parent');
    let lastParent: unknown = NO_PARENT;
    let lastDimensions: Dimensions = 'xy';
    const dimensionsOf = (row: number): Dimensions => {
      const parent = parentMarks?.[row] === 0 ? undefined : parents?.[row];
      if (parent !== lastParent) {
        lastParent = parent;
        lastDimensions = dimensionsOfParent(parent);
      }
      return lastDimensions;
    };
    shapes = shapeValuesOf(geometry, dimensionsOf, counts, marks?.get('geometry'));
  }
  // The values and, with the shapes, their map
  countWork(counts, 'objectsCreated', shapes ? 2 : 1);
  return {
    rows,
    fields,
    ...(shapes && { shapes: new Map([['geometry', shapes]]) }),
    ...(deletion && { deleted: deletion }),
    ...(selected && { selected }),
  };
}
