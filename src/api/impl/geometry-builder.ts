// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The geometries of several features put together as one column of the Store, for a write of rows
 * (`features.restore`)
 */

import { axesField } from '../../shared/utils/position-axes.js';
import type { VertexGeometry } from '../../shared/utils/vertex-changes.js';
import type { RowGeometries } from '../../store/built-in/row-geometries.js';
import type { GeometryColumn } from '../../store/built-in/types.js';

/**
 * Geometries put together as one column
 *
 * @internal
 */
export class GeometryBuilder {
  types: Uint8Array;
  partStarts: Int32Array;
  ringStarts: Int32Array;
  positionStarts: Int32Array;
  coordinates: Float64Array;
  rows = 0;
  parts = 0;
  rings = 0;
  positions = 0;
  readonly valuesPerPosition: number;
  /** The axes of each row, made with the first row that has some */
  axes: (VertexGeometry['axes'] | undefined)[] | undefined;

  constructor(rows: number, valuesPerPosition: number) {
    this.valuesPerPosition = valuesPerPosition;
    this.types = new Uint8Array(rows);
    this.partStarts = new Int32Array(rows + 1);
    this.ringStarts = new Int32Array(rows + 1);
    this.positionStarts = new Int32Array(rows + 1);
    this.coordinates = new Float64Array(rows * valuesPerPosition * 4);
  }

  /** Room for `count` more entries in an array of starts */
  static #grown(array: Int32Array, needed: number): Int32Array {
    if (needed <= array.length) return array;
    const out = new Int32Array(Math.max(needed, array.length * 2));
    out.set(array);
    return out;
  }

  /**
   * Adds a geometry: the rows of a column read in place, or one of its own, with its axes. A
   * value its column does not hold is not there (NaN)
   */
  add(g: VertexGeometry, type: number): void {
    const n = this.valuesPerPosition;
    const stride = g.valuesPerPosition;
    const width = Math.min(stride, n);
    const parts = g.ringStarts.length - 1;
    const firstRing = parts >= 0 ? g.ringStarts[0] : 0;
    const ringCount = parts >= 0 ? g.ringStarts[parts] - firstRing : 0;
    const firstPosition = g.positionStarts[firstRing] ?? 0;
    const positionCount =
      (g.positionStarts[firstRing + ringCount] ?? firstPosition) - firstPosition;
    this.types[this.rows] = type;
    if (g.axes !== undefined) {
      this.axes ??= new Array<VertexGeometry['axes'] | undefined>(this.types.length).fill(
        undefined,
      );
      this.axes[this.rows] = g.axes;
    }
    this.ringStarts = GeometryBuilder.#grown(this.ringStarts, this.parts + parts + 1);
    for (let p = 1; p <= parts; p++) {
      this.ringStarts[this.parts + p] = this.rings + (g.ringStarts[p] - firstRing);
    }
    this.positionStarts = GeometryBuilder.#grown(this.positionStarts, this.rings + ringCount + 1);
    for (let r = 1; r <= ringCount; r++) {
      this.positionStarts[this.rings + r] =
        this.positions + (g.positionStarts[firstRing + r] - firstPosition);
    }
    const needed = (this.positions + positionCount) * n;
    if (needed > this.coordinates.length) {
      const out = new Float64Array(Math.max(needed, this.coordinates.length * 2));
      out.set(this.coordinates);
      this.coordinates = out;
    }
    for (let q = 0; q < positionCount; q++) {
      const from = (firstPosition + q) * stride;
      const to = (this.positions + q) * n;
      for (let v = 0; v < n; v++) {
        this.coordinates[to + v] = v < width ? g.coordinates[from + v] : Number.NaN;
      }
    }
    this.parts += Math.max(parts, 0);
    this.rings += ringCount;
    this.positions += positionCount;
    this.rows += 1;
    this.partStarts[this.rows] = this.parts;
  }

  /** The column */
  build(): GeometryColumn {
    const column: RowGeometries = {
      types: this.types.subarray(0, this.rows),
      ...axesField(this.axes?.slice(0, this.rows)),
      coordinates: this.coordinates.subarray(0, this.positions * this.valuesPerPosition),
      valuesPerPosition: this.valuesPerPosition,
      partStarts: this.partStarts.subarray(0, this.rows + 1),
      ringStarts: this.ringStarts.subarray(0, this.parts + 1),
      positionStarts: this.positionStarts.subarray(0, this.rings + 1),
    };
    return column as GeometryColumn;
  }
}
