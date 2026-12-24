// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The writes of the document, as rows of the Store */

import { axesField } from '../../../shared/utils/position-axes.js';
import type { RowGeometries } from '../../../store/built-in/row-geometries.js';
import type {
  FeatureRowField,
  GeometryColumn,
  Store as RowStore,
  RowValues,
  StoreGroup,
} from '../../../store/built-in/types.js';
import type { Group, Layer } from '../../../store/types.js';
import { frozenValue } from '../feature-rows.js';

/** A layer of the Store as the instance reads it: the layer with the order of its items */
export type PublicLayer = Parameters<RowStore['createLayer']>[0];

/** The fields of a layer the Store holds, in the order of a layer of the library */
export function storedLayerOf(layer: Partial<Layer> & { id: string }): PublicLayer {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(layer)) {
    out[key] = frozenValue((layer as Record<string, unknown>)[key]);
  }
  return out as unknown as PublicLayer;
}

/** The fields of a group the Store holds, with the key of its place */
export function storedGroupOf(group: Group, orderKey: string): StoreGroup {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(group)) {
    out[key] = frozenValue((group as unknown as Record<string, unknown>)[key]);
  }
  out.orderKey = orderKey;
  return out as unknown as StoreGroup;
}

/** The values of some of the rows of values (by their positions, in order) */
export function selectRows(values: RowValues, at: readonly number[]): RowValues {
  const rows = Int32Array.from(at, (i) => values.rows[i]);
  const fields = new Map<FeatureRowField, unknown[]>();
  for (const [field, column] of values.fields)
    fields.set(
      field,
      at.map((i) => column[i]),
    );
  const out: {
    rows: Int32Array;
    fields: typeof fields;
    geometry?: GeometryColumn;
    deleted?: Uint8Array;
    written?: Map<FeatureRowField | 'deleted', Uint8Array>;
  } = { rows, fields };
  if (values.deleted) out.deleted = Uint8Array.from(at, (i) => values.deleted?.[i] ?? 0);
  if (values.written) {
    out.written = new Map();
    for (const [field, marks] of values.written) {
      out.written.set(
        field,
        Uint8Array.from(at, (i) => marks[i]),
      );
    }
  }
  const g = values.geometry;
  if (g) {
    const types = new Uint8Array(at.length);
    const partStarts = new Int32Array(at.length + 1);
    const ringStarts: number[] = [0];
    const positionStarts: number[] = [0];
    const coordinates: number[] = [];
    const n = g.valuesPerPosition;
    at.forEach((row, k) => {
      types[k] = g.types[row];
      for (let p = g.partStarts[row]; p < g.partStarts[row + 1]; p++) {
        for (let r = g.ringStarts[p]; r < g.ringStarts[p + 1]; r++) {
          for (let v = g.positionStarts[r]; v < g.positionStarts[r + 1]; v++) {
            for (let c = 0; c < n; c++) coordinates.push(g.coordinates[v * n + c]);
          }
          positionStarts.push(coordinates.length / n);
        }
        ringStarts.push(positionStarts.length - 1);
      }
      partStarts[k + 1] = ringStarts.length - 1;
    });
    const axes = g.axes && at.map((row) => g.axes?.[row]);
    const part: RowGeometries = {
      types,
      ...axesField(axes),
      coordinates: Float64Array.from(coordinates),
      valuesPerPosition: n,
      partStarts,
      ringStarts: Int32Array.from(ringStarts),
      positionStarts: Int32Array.from(positionStarts),
    };
    out.geometry = part as GeometryColumn;
  }
  return out;
}

/** Whether the fields of a write of a row are those of its place alone */
export function isPlace(fields: ReadonlyMap<FeatureRowField, unknown>): boolean {
  for (const name of fields.keys()) {
    if (name !== 'parent' && name !== 'orderKey') return false;
  }
  return true;
}
