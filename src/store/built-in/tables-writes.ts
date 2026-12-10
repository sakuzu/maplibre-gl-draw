// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The writes of the tables one write of rows of the built-in Store makes (`tablesWritesOf`): its
 * fields, under the names of the columns of the tables (`writes.ts`), and its geometries as the
 * columns of their shapes, made in the dimensions of the table each row goes to. Nothing is made
 * per row. A geometry of type 255 is none: the row is written without a shape, which takes its
 * shape off.
 *
 * The rows are split into parts, and each part is one write of the tables of every field and the
 * deletion of its rows, so that every row is written once:
 *
 * - First the rows the geometry is not written to (a write that marks the rows its geometry is
 *   written to, `RowValues.written`, leaves them unmarked), without the column of the shapes: a
 *   row keeps its own shape, whatever the values give it. The part is left out when the write
 *   gives no field and no deletion
 * - Then the rows given a geometry, one part per dimensions of the tables they go to (one in all
 *   but a write that moves rows to tables of other dimensions), with their shapes made in those
 *   dimensions
 *
 * A write of one part is one write of the tables, of the values as they were given.
 *
 * The parts are written all or none: the tables check each write before they change anything, and
 * no part after the first is refused once the first is written. The tables check a row against its
 * own place and deletion, the group or table of its parent and the dimensions of that table, and
 * its values. The parts hold other rows, and a write of rows changes no group and no table. The
 * Store checked the values and the parents of every row before the first part, as strictly as the
 * tables do (`validate.ts`, `checkParents`), and refused a deleted row written other than to be
 * brought back (so no row is made again as a new one, which would need its fields; new rows, of
 * one layer, are one part). A row moved without a shape to a table of other dimensions, which the
 * tables refuse, is in the first part; the shapes of a part are made in the dimensions of the
 * tables of its rows, so the tables find no value of a dimension a table has not.
 *
 * @internal
 */

import type { RowValues as TablesRowValues } from '@sakuzu/kasane';
import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import { shapeValuesOf } from './shape-values.js';
import type { GeometryColumn } from './types.js';

/** The dimensions of the table of a layer */
type Dimensions = 'xy' | 'xyz' | 'xym' | 'xyzm';

/**
 * The values of the rows `picked` of a write, as one write of the tables: every field and the
 * deletion, and the shapes when the part is given its geometries
 */
function partOf(
  rows: Int32Array,
  fields: ReadonlyMap<string, readonly unknown[]>,
  deleted: Uint8Array | undefined,
  picked: Int32Array,
  shapes: TablesRowValues['shapes'],
  counts: WorkCounts,
): TablesRowValues {
  const n = picked.length;
  const partRows = new Int32Array(n);
  for (let k = 0; k < n; k++) partRows[k] = rows[picked[k]];
  const partFields = new Map<string, readonly unknown[]>();
  for (const [field, column] of fields) {
    const values = new Array<unknown>(n);
    for (let k = 0; k < n; k++) values[k] = column[picked[k]];
    partFields.set(field, values);
  }
  let partDeleted: Uint8Array | undefined;
  if (deleted) {
    partDeleted = new Uint8Array(n);
    for (let k = 0; k < n; k++) partDeleted[k] = deleted[picked[k]];
  }
  // The rows, the map of the fields and its values, the deletion and the values of the part
  countWork(counts, 'objectsCreated', 3 + fields.size + (partDeleted ? 1 : 0));
  return {
    rows: partRows,
    fields: partFields,
    ...(shapes && { shapes }),
    ...(partDeleted && { deleted: partDeleted }),
  };
}

/**
 * The writes of the tables of one write of rows, in their order (see the module)
 *
 * @param fields - The fields of the write under the names of the columns of the tables
 * @param geometryMarks - The rows the geometry is written to (`RowValues.written`), when not all
 * @param dimensionsOf - The dimensions of the table a row of a parent goes to (of no parent: the
 *   table the row is in)
 * @param deleted - The deletion of the rows, when the write writes it
 * @param counts - Where the objects made are counted
 * @internal
 */
export function tablesWritesOf(
  rows: Int32Array,
  fields: ReadonlyMap<string, readonly unknown[]>,
  geometry: GeometryColumn | undefined,
  geometryMarks: Uint8Array | undefined,
  dimensionsOf: (parent: unknown) => Dimensions,
  deleted: Uint8Array | undefined,
  counts: WorkCounts,
): readonly TablesRowValues[] {
  const parents = fields.get('parent');
  /** The part of a row: the dimensions of its table when it is given a geometry, null when not */
  const keyOf = (place: number): Dimensions | null =>
    geometry === undefined || geometryMarks?.[place] === 0 ? null : dimensionsOf(parents?.[place]);
  const first = rows.length > 0 ? keyOf(0) : null;
  let one = true;
  for (let i = 1; one && i < rows.length; i++) one = keyOf(i) === first;
  if (one) {
    // The rows not given a geometry write nothing when the write gives no field and no deletion
    if (first === null && fields.size === 0 && !deleted) return [];
    return [
      {
        rows,
        fields,
        ...(geometry &&
          first !== null && {
            shapes: new Map([['geometry', shapeValuesOf(geometry, first, counts)]]),
          }),
        ...(deleted && { deleted }),
      },
    ];
  }
  // The parts, the rows not given a geometry first; the part of each row, and the rows of each
  const keys: Array<Dimensions | null> = [null];
  const sizes = [0];
  const parts = new Uint8Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const key = keyOf(i);
    let at = keys.indexOf(key);
    if (at < 0) {
      at = keys.length;
      keys.push(key);
      sizes.push(0);
    }
    parts[i] = at;
    sizes[at]++;
  }
  const picks = sizes.map((size) => new Int32Array(size));
  const filled = new Int32Array(keys.length);
  for (let i = 0; i < rows.length; i++) picks[parts[i]][filled[parts[i]]++] = i;
  // The keys, the sizes, the parts, the picks and each, what is filled, and the writes
  countWork(counts, 'objectsCreated', 6 + picks.length);
  const out: TablesRowValues[] = [];
  for (let at = 0; at < keys.length; at++) {
    const picked = picks[at];
    const key = keys[at];
    if (picked.length === 0 || (key === null && fields.size === 0 && !deleted)) continue;
    const shapes =
      geometry && key !== null
        ? new Map([['geometry', shapeValuesOf(geometry, key, counts, picked)]])
        : undefined;
    out.push(partOf(rows, fields, deleted, picked, shapes, counts));
  }
  return out;
}
