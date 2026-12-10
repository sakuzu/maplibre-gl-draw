// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The writes of the values of rows of a layer as columns (see `DocumentMoves.writeRowValues`) */

import type { FeatureTables, Store as RowStore, RowValues } from '../../../store/built-in/types.js';
import type { DocumentWrites } from './document-writes.js';
import type { EndKeys } from './end-keys.js';
import type { Notify } from './notify.js';
import { keysBetween } from './order.js';
import type { PlaceReads } from './place-reads.js';
import type { StoreEntry } from './store-entry.js';
import { selectRows } from './writes.js';

/** The writes of the values of rows as columns (see the head of the file) */
export function createColumnWrites(
  store: RowStore,
  tables: FeatureTables,
  storeEntry: StoreEntry,
  places: PlaceReads,
  endKeys: EndKeys,
  notify: Notify,
  writes: DocumentWrites,
) {
  const { layerOfGroup, isRowLocked, readPlaces } = places;
  const { frontKeyOf, keyTaken } = endKeys;
  const { beforeWrite } = writes;

  /** Writes values of rows of a layer as columns (see `DocumentMoves.writeRowValues`) */
  const writeRowValuesNow = (
    layerId: string,
    values: RowValues,
    ignoreLocks: boolean,
  ): Int32Array => {
    const { rows } = values;
    if (rows.length === 0) return new Int32Array(0);
    storeEntry.refuseInDeletion(layerId);
    // The edit being written in parts is applied first to the rows written
    for (let i = 0; i < rows.length; i++) {
      const id = tables.getRowId(rows[i]);
      if (id !== undefined) beforeWrite(id);
    }
    // The rows there, and those a deleted row kept: the locked ones are left out. A deleted row
    // whose group is gone is read alone (its parent names no layer the others are in)
    const now = readPlaces(rows);
    // A row a new parent takes out of another layer is written to that layer as well
    const parentsNow = now.get('parent') ?? [];
    let lastParent: unknown;
    for (let i = 0; i < parentsNow.length; i++) {
      const parent = parentsNow[i];
      if (i > 0 && parent === lastParent) continue;
      lastParent = parent;
      if (typeof parent !== 'string' || parent === layerId) continue;
      storeEntry.refuseInDeletion(store.getLayer(parent) ? parent : layerOfGroup(parent));
    }
    const keep: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      if (tables.getRowId(rows[i]) === undefined) continue;
      if (!ignoreLocks && isRowLocked(rows[i], layerId)) continue;
      keep.push(i);
    }
    if (keep.length === 0) return new Int32Array(0);
    let write = keep.length === rows.length ? values : selectRows(values, keep);
    // A row whose group is not there goes into the layer, at its front. A place the write does
    // not write to a row (not marked, `RowValues.written`) is the place the row has now
    const parents = write.fields.get('parent');
    const parentMarks = write.written?.get('parent');
    const keyMarks = write.written?.get('orderKey');
    const parentOf = (k: number): string =>
      String(parents && parentMarks?.[k] !== 0 ? parents[k] : now.get('parent')?.[keep[k]]);
    const homeless: number[] = [];
    for (let k = 0; k < write.rows.length; k++) {
      const parent = parentOf(k);
      if (parent !== layerId && !store.getGroup(parent)) homeless.push(k);
    }
    if (homeless.length > 0) {
      const keys = keysBetween(frontKeyOf(layerId), undefined, homeless.length);
      const parentColumn = Array.from(write.rows, (_, k) => parentOf(k) as unknown);
      const keyColumn = Array.from(
        write.rows,
        (_, k) =>
          (keyMarks?.[k] !== 0 ? write.fields.get('orderKey')?.[k] : undefined) ??
          now.get('orderKey')?.[keep[k]],
      );
      homeless.forEach((k, j) => {
        parentColumn[k] = layerId;
        keyColumn[k] = keys[j];
      });
      const fields = new Map(write.fields);
      fields.set('parent', parentColumn);
      fields.set('orderKey', keyColumn);
      // The place given to those rows is written to them
      let written = write.written;
      if (written && (written.has('parent') || written.has('orderKey'))) {
        const marks = new Map(written);
        for (const field of ['parent', 'orderKey'] as const) {
          const mark = marks.get(field);
          if (!mark) continue;
          const copy = mark.slice();
          for (const k of homeless) copy[k] = 1;
          marks.set(field, copy);
        }
        written = marks;
      }
      write = { ...write, fields, ...(written && { written }) };
      for (const key of keys) keyTaken(layerId, key);
    }
    // Read from the change of the Store, as a change written to it directly
    storeEntry.writeRows(write);
    storeEntry.markColumnRows(write.rows);
    if (write.fields.has('parent') || write.fields.has('orderKey')) {
      const keysNow = now.get('orderKey') ?? [];
      for (let k = 0; k < write.rows.length; k++) {
        const ref = write.rows[k];
        const parent = String(parentsNow[keep[k]]);
        const key = String(keysNow[keep[k]] ?? '');
        storeEntry.markColumnPlace(ref, tables.getRowId(ref) ?? '', parent, key);
      }
    }
    const deleted = write.deleted;
    if (deleted) {
      const marks = write.written?.get('deleted');
      for (let k = 0; k < write.rows.length; k++) {
        if (deleted[k] === 0 && marks?.[k] !== 0) storeEntry.markBroughtBack(write.rows[k]);
      }
    }
    return write.rows;
  };

  /** Writes values of rows of a layer as columns: the rows written (none when the Store refused) */
  const writeRowValues = (
    layerId: string,
    values: RowValues,
    options?: { ignoreLocks?: boolean },
  ): Int32Array => {
    let written: Int32Array = new Int32Array(0);
    notify.attempt(() => {
      written = writeRowValuesNow(layerId, values, options?.ignoreLocks === true);
    }, notify.writeSource());
    return written;
  };

  return { writeRowValues };
}
