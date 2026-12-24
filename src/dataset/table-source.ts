// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The contents given as a table (`TableSource`)
 *
 * It implements the contract of `source.ts` over the typed arrays of the table. What a draw and a
 * hit test need is read from the arrays as they are: the chunks and the spatial index come from
 * `prepareTable` (computed in a Worker, or here when it was not given), and the drawing packs the
 * rows of a chunk from the table (`rows.ts`). A feature is built only for a row that is asked for
 * (a hit, the selection, `getFeatures`, the analytic drape, a row drawn in immediate mode).
 *
 * A row is read from the geometry column that holds it: the one column of a table of one type, or
 * the child of a mixed geometry column that the row names, at the row within that child.
 */

import type { Feature } from '../shared/types/model.js';
import type { PartitionedRows } from '../table/partition.js';
import { isPreparedTable, prepareTable } from '../table/prepare.js';
import { type GeometryColumnReader, TableReader } from '../table/table.js';
import type { PreparedTable, Table } from '../table/types.js';
import type { DisplaySource } from './source.js';
import { DisplaySpatialIndex } from './spatial.js';
import type { ThinningRole } from './thinning.js';

/**
 * The contents of a dataset given as a table
 *
 * @internal
 */
export class TableSource implements DisplaySource {
  readonly table: TableReader;
  readonly length: number;
  readonly bounds: Float64Array;
  readonly ranges: PartitionedRows;
  readonly index = new DisplaySpatialIndex();
  /** The rows have no individual style */
  readonly maxStylePointRadius = 0;

  /** The features of every row with a geometry, built on the first request */
  private allFeatures: Feature[] | null = null;
  /** The row of each id, built on the first request (only with an ids column) */
  private rowById: Map<string, number> | null = null;

  /**
   * @param given The table, or the result of `prepareTable` (the preparation is computed here
   *   for a bare table)
   * @throws when the table does not add up, or when a prepared table does not match its table
   */
  constructor(given: Table | PreparedTable) {
    const prepared = isPreparedTable(given) ? given : null;
    const input = prepared ? prepared.table : (given as Table);
    this.table = new TableReader(input);
    this.length = this.table.length;
    const ready = prepared ?? prepareTable(input);
    if (!(ready.rowBounds instanceof Float64Array) || !(ready.indexBoxes instanceof Float64Array)) {
      throw new Error('Table: a prepared table must be made by prepareTable');
    }
    if (ready.length !== this.length || ready.rowBounds.length !== this.length * 4) {
      throw new Error(
        `Table: the prepared table was made for ${ready.length} rows, the table has ${this.length}`,
      );
    }
    this.bounds = ready.rowBounds;
    this.ranges = { offsets: ready.chunkOffsets, bounds: ready.chunkBounds };
    this.index.adopt({
      nodeSize: ready.indexNodeSize,
      numItems: ready.indexItemCount,
      boxes: ready.indexBoxes,
      indices: ready.indexEntries,
      levelBounds: ready.indexLevels,
    });
  }

  hasGeometry(row: number): boolean {
    return !Number.isNaN(this.bounds[row * 4]);
  }

  featureAt(row: number): Feature {
    return this.table.featureAt(row, this.hasGeometry(row));
  }

  idOf(row: number): string {
    return this.table.idOf(row);
  }

  typeOf(row: number): Feature['type'] | null {
    return this.hasGeometry(row) ? (this.table.columnOf(row)?.type ?? null) : null;
  }

  rowsOfIds(ids: ReadonlySet<string>): number[] {
    const rows = new Set<number>();
    for (const id of ids) {
      const row = this.rowOfId(id);
      if (row >= 0 && this.hasGeometry(row)) rows.add(row);
    }
    return [...rows].sort((a, b) => a - b);
  }

  features(): Feature[] {
    if (!this.allFeatures) {
      const features: Feature[] = [];
      for (let row = 0; row < this.length; row++) {
        if (this.hasGeometry(row)) features.push(this.featureAt(row));
      }
      this.allFeatures = features;
    }
    return this.allFeatures;
  }

  thinningRole(row: number): ThinningRole {
    if (!this.hasGeometry(row)) return 'skip';
    return this.table.columnOf(row)?.type === 'Point' ? 'point' : 'winner';
  }

  pointOf(row: number): readonly [number, number] {
    const column = this.table.columnOf(row) as GeometryColumnReader;
    return column.position(this.table.childRowOf(row));
  }

  styleRadiusOf(): number | undefined {
    return undefined;
  }

  rowOfId(id: string): number {
    const table = this.table;
    if (!table.ids) {
      const row = Number(id);
      return Number.isInteger(row) && row >= 0 && row < this.length && String(row) === id
        ? row
        : -1;
    }
    if (!this.rowById) {
      const map = new Map<string, number>();
      for (let row = 0; row < this.length; row++) map.set(table.idOf(row), row);
      this.rowById = map;
    }
    return this.rowById.get(id) ?? -1;
  }
}
