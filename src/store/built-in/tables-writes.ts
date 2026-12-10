// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * One write of rows of the built-in Store as one write of the tables (`tablesValuesOf`): its
 * fields under the names of the columns of the tables (`writes.ts`), its geometries as the columns
 * of their shapes (`shape-values.ts`), and its marks (`RowValues.written`) as the rows the tables
 * write each field to (their `selected`). The tables check the whole write before they write
 * anything, so it is written all or none; the Store does not check again what the tables check.
 *
 * The marks of a field are those of its column: `visible` marks `hidden`, `orderKey` marks `key`,
 * and the keys of the style mark the whole style, of each row the style of a key of which is
 * written (its other keys keep their values: `writes.ts`). The tables select no deletion: a row the
 * deletion is not written to is given the deletion 0, which leaves it as it is, as the Store writes
 * a deleted row only to bring it back, its deletion marked (`writes.ts`).
 *
 * @internal
 */

import type { RowValues as TablesRowValues } from '@sakuzu/kasane';
import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import { shapeValuesOf } from './shape-values.js';
import type { GeometryColumn } from './types.js';

/** The start of the fields of the keys of the style */
const STYLE_KEY_FIELD = 'style:';

/** The fields of a row whose columns of the tables have other names */
const COLUMN_NAMES: ReadonlyMap<string, string> = new Map([
  ['visible', 'hidden'],
  ['orderKey', 'key'],
]);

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
 * @param dimensionsOf - The dimensions of the table row `i` is written to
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
  dimensionsOf: (row: number) => 'xy' | 'xyz' | 'xym' | 'xyzm',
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
  const shapes = geometry && shapeValuesOf(geometry, dimensionsOf, counts, marks?.get('geometry'));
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
