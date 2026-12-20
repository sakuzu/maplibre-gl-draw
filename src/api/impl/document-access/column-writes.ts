// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The writes of the values of rows of a layer as columns (see `DocumentMoves.writeRowValues`)
 *
 * In a transaction that is a part of their edit, what they did is read from the change of the
 * Store, as a change written to it directly. In another one (a `draw.transact` a write of which has
 * the edit applied first), it is told as it is written, as the other writes of the layer in the
 * same transaction are: those that follow read the features as written.
 */

import type { FeatureTables, Store as RowStore, RowValues } from '../../../store/built-in/types.js';
import type { Feature, Group, Layer, StoreChange } from '../../../store/types.js';
import type { DocumentWrites } from './document-writes.js';
import type { EndKeys } from './end-keys.js';
import type { FeatureCache } from './feature-cache.js';
import type { HandedObjects } from './handed-objects.js';
import type { MovesBefore } from './moves-before.js';
import type { Notify } from './notify.js';
import { keysBetween } from './order.js';
import type { PlaceBuffer } from './place-buffer.js';
import type { PlaceReads } from './place-reads.js';
import type { StoreEntry } from './store-entry.js';
import { selectRows } from './writes.js';

/** The writes of the values of rows as columns (see the head of the file) */
export function createColumnWrites(
  store: RowStore,
  tables: FeatureTables,
  storeEntry: StoreEntry,
  cache: FeatureCache,
  handed: HandedObjects,
  places: PlaceReads,
  endKeys: EndKeys,
  movesBefore: MovesBefore,
  notify: Notify,
  buffer: PlaceBuffer,
  writes: DocumentWrites,
) {
  const { layerOfGroup, isRowLocked, readPlaces } = places;
  const { frontKeyOf, keyTaken } = endKeys;
  const { beforeWrite, mergeDocument, layerOrderChanged, groupOrderChanged } = writes;

  /** Writes columns, and tells what that did to the features as the other writes of the layer do */
  const writeAndTell = (write: RowValues): void => {
    const { rows } = write;
    const ids = Array.from(rows, (ref) => tables.getRowId(ref) as string);
    const before = ids.map(cache.getFeature);
    const placesNow = readPlaces(rows);
    /** The layers and the groups the rows are in, and go into, as they are before */
    const containers = new Map<string, Layer | Group | undefined>();
    for (const id of [
      ...(placesNow.get('parent') ?? []),
      ...(write.fields.get('parent') ?? []),
    ] as string[]) {
      if (!containers.has(id)) containers.set(id, handed.getGroup(id) ?? handed.getLayer(id));
    }
    const placed = write.fields.has('parent') || write.fields.has('orderKey');
    const toNote = placed
      ? rows.filter((_, i) => before[i] !== undefined || buffer.deletedNow(ids[i]))
      : null;
    const noted = toNote ? buffer.placesBeforeWrite(toNote) : null;
    storeEntry.writeRows(write);
    storeEntry.markWrote();
    movesBefore.notePlacesWritten(noted);
    endKeys.placesWritten();
    const placesAfter = readPlaces(rows);
    const created: Feature[] = [];
    const updated: NonNullable<NonNullable<StoreChange['features']>['updated']> = [];
    const deleted: Feature[] = [];
    const reordered = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
      storeEntry.markRow(rows[i]);
      const previous = before[i];
      if (previous) cache.forget(ids[i]);
      const feature = cache.getFeature(ids[i]);
      if (previous && feature) updated.push({ id: ids[i], feature, previous });
      else if (feature) created.push(feature);
      else if (previous) deleted.push(previous);
      const from = placesNow.get('parent')?.[i] as string;
      const to = placesAfter.get('parent')?.[i] as string;
      const moved =
        from !== to || placesNow.get('orderKey')?.[i] !== placesAfter.get('orderKey')?.[i];
      if (previous && feature) {
        if (!moved) continue;
        if (notify.wanted()) buffer.noteMoved(ids[i], rows[i]);
      }
      if (previous) reordered.add(from);
      if (feature) reordered.add(to);
    }
    mergeDocument({
      features: {
        ...(created.length > 0 && { created }),
        ...(updated.length > 0 && { updated }),
        ...(deleted.length > 0 && { deleted }),
      },
    });
    for (const id of reordered) {
      const group = store.getGroup(id);
      if (group) {
        // The group is an item of its layer while it holds a feature
        handed.bumpLayer(group.layerId);
        groupOrderChanged(id, containers.get(id) as Group | undefined);
      } else if (store.getLayer(id)) {
        layerOrderChanged(id, containers.get(id) as Layer | undefined);
      }
    }
  };

  /** Writes values of rows of a layer as columns (see `DocumentMoves.writeRowValues`) */
  const writeRowValuesNow = (
    layerId: string,
    values: RowValues,
    ignoreLocks: boolean,
  ): Int32Array => {
    const { rows } = values;
    if (rows.length === 0) return new Int32Array(0);
    storeEntry.refuseInDeletion(layerId);
    // The edits under way are applied first to the rows written
    for (let i = 0; i < rows.length; i++) {
      const id = tables.getRowId(rows[i]);
      if (id !== undefined) beforeWrite([id]);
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
    if (!notify.inPart()) {
      writeAndTell(write);
      return write.rows;
    }
    const placesAlone =
      !write.geometry &&
      !write.deleted &&
      [...write.fields.keys()].every((field) => field === 'parent' || field === 'orderKey');
    // Where the rows were is kept apart (see `markColumnPlace`)
    if (!placesAlone && notify.readsFeaturesBefore(write.deleted !== undefined)) {
      const unread = write.rows.filter((ref) => {
        const id = tables.getRowId(ref) as string;
        return tables.getRowRef(id) === ref && !cache.known(id) && !storeEntry.isColumnRow(ref);
      });
      for (const feature of cache.featuresOfRows(unread)) cache.remember(feature);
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
