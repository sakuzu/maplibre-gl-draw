// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The writes of the tables one write of rows of the built-in Store makes (`tablesWritesOf`): its
 * fields, under the names of the columns of the tables (`writes.ts`), and its geometries as the
 * columns of their shapes. Nothing is made per row. A geometry of type 255 is none: the row is
 * written without a shape, which takes its shape off.
 *
 * A write that marks the rows its geometry is written to (`RowValues.written`, `'geometry'`) is
 * two writes of the tables in one transaction: the fields and the deletion of every row first,
 * then the shapes of the rows marked alone, with their deletion as the first wrote it (a deleted
 * row written without its deletion would be made again as a new row). A row not marked has
 * neither its geometry read from the values nor its shape written, so it keeps its own, whatever
 * the values give it. Both writes are made before the first is written, of the values the Store
 * checked: the second writes only rows the first wrote, as the first left them, to the tables of
 * the dimensions checked, so nothing in it is refused once the first is written. A write that
 * marks every row, or none, is one write of the tables.
 *
 * @internal
 */

import type { RowValues as TablesRowValues } from '@sakuzu/kasane';
import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import { shapeValuesOf } from './shape-values.js';
import type { GeometryColumn } from './types.js';

/** No field, for a write of the tables of the shapes alone */
const NO_FIELDS: ReadonlyMap<string, readonly unknown[]> = new Map();

/** The places of the rows marked, in their order (null when every row is marked) */
function markedPlaces(marks: Uint8Array, counts: WorkCounts): Int32Array | null {
  let count = 0;
  for (let i = 0; i < marks.length; i++) if (marks[i] !== 0) count++;
  if (count === marks.length) return null;
  const out = new Int32Array(count);
  countWork(counts, 'objectsCreated');
  let at = 0;
  for (let i = 0; i < marks.length; i++) if (marks[i] !== 0) out[at++] = i;
  return out;
}

/**
 * The writes of the tables of one write of rows, in their order: one, or two when the write
 * marks the rows its geometry is written to (see the module)
 *
 * @param fields - The fields of the write under the names of the columns of the tables
 * @param geometryMarks - The rows the geometry is written to (`RowValues.written`), when not all
 * @param dimensions - The dimensions of the table the rows are written to
 * @param deleted - The deletion of the rows, when the write writes it
 * @param counts - Where the objects made are counted
 * @internal
 */
export function tablesWritesOf(
  rows: Int32Array,
  fields: ReadonlyMap<string, readonly unknown[]>,
  geometry: GeometryColumn | undefined,
  geometryMarks: Uint8Array | undefined,
  dimensions: 'xy' | 'xyz' | 'xym' | 'xyzm',
  deleted: Uint8Array | undefined,
  counts: WorkCounts,
): readonly TablesRowValues[] {
  const picked = geometry && geometryMarks ? markedPlaces(geometryMarks, counts) : null;
  if (geometry === undefined || picked === null) {
    return [
      {
        rows,
        fields,
        ...(geometry && {
          shapes: new Map([['geometry', shapeValuesOf(geometry, dimensions, counts)]]),
        }),
        ...(deleted && { deleted }),
      },
    ];
  }
  const out: TablesRowValues[] = [];
  // The first writes nothing when the write gives no field and no deletion: it is left out, so
  // that the rows not marked are not written
  if (fields.size > 0 || deleted) {
    out.push({ rows, fields, ...(deleted && { deleted }) });
  }
  if (picked.length > 0) {
    const markedRows = new Int32Array(picked.length);
    const markedDeleted = deleted && new Uint8Array(picked.length);
    for (let i = 0; i < picked.length; i++) {
      markedRows[i] = rows[picked[i]];
      if (markedDeleted) markedDeleted[i] = (deleted as Uint8Array)[picked[i]];
    }
    countWork(counts, 'objectsCreated', markedDeleted ? 4 : 3);
    out.push({
      rows: markedRows,
      fields: NO_FIELDS,
      shapes: new Map([['geometry', shapeValuesOf(geometry, dimensions, counts, picked)]]),
      ...(markedDeleted && { deleted: markedDeleted }),
    });
  }
  countWork(counts, 'objectsCreated');
  return out;
}
