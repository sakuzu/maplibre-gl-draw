// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The reads of where the rows are: the parent and the layer of a row, the rows of a layer in its
 * order, the layers in stacking order, and the places and the flags of rows read as columns. The
 * places of rows taken by a write of many places are read as written.
 */

import { DrawError } from '../../../shared/errors.js';
import { countWork, type WorkCounts } from '../../../shared/work-counts.js';
import { tableReadsOf } from '../../../store/built-in/feature-tables.js';
import type {
  FeatureRowField,
  FeatureTables,
  LayerTableView,
  Store as RowStore,
  RowValues,
} from '../../../store/built-in/types.js';
import {
  type FeaturePlace,
  type FeatureValuesRead,
  type LayerRun,
  ROW_GONE,
  ROW_LOCKED,
} from '../../../store/document-access.js';
import type { FeatureCache } from './feature-cache.js';
import type { PendingWrites } from './pending.js';

/** The reads of where the rows are (see the head of the file) */
export function createPlaceReads(
  store: RowStore,
  tables: FeatureTables,
  counts: WorkCounts | undefined,
  features: FeatureCache,
  pending: Pick<PendingWrites, 'flush' | 'fieldOf'>,
) {
  const { placeOf } = features;
  /** Writes the places taken by a write of many places, before the order is read */
  const writePendingPlaces = (): void => pending.flush();

  /** The layer of a group, or undefined for no group */
  const layerOfGroup = (groupId: string | undefined): string | undefined =>
    groupId === undefined ? undefined : store.getGroup(groupId)?.layerId;

  /** The references of the rows of a layer, in its order (the rows of its groups at their place) */
  const rowsOfLayer = (layerId: string): Int32Array => {
    writePendingPlaces();
    const view = tables.get(layerId);
    if (!view || view.rowCount === 0) return new Int32Array(0);
    return view.listRowRefs(0, view.rowCount);
  };

  /** The IDs of the layers in stacking order, then the layers the order does not hold */
  const layerIdsInOrder = (withOffOrder: boolean): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of store.getLayerOrder()) {
      if (store.getLayer(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    if (withOffOrder) {
      for (const layer of store.listLayers()) {
        if (!seen.has(layer.id)) out.push(layer.id);
      }
    }
    return out;
  };

  /** The parent of a row, as written */
  const parentOfRow = (ref: number): string =>
    (pending.fieldOf(ref, 'parent') as string | undefined) ??
    (tables.readValues(Int32Array.of(ref), ['parent']).fields.get('parent')?.[0] as string);

  /** The layer of a row */
  const layerOfRow = (ref: number): string => placeOf(parentOfRow(ref)).layerId;

  /** Where a feature is and its flags, read from its row (see `DocumentPlaces`) */
  const getFeaturePlace = (id: string): FeaturePlace | undefined => {
    if (typeof id !== 'string') return undefined;
    const ref = tables.getRowRef(id);
    if (ref === undefined) return undefined;
    writePendingPlaces();
    const fields = tables.readValues(Int32Array.of(ref), ['visible', 'locked', 'parent']).fields;
    return {
      id,
      ...placeOf(fields.get('parent')?.[0]),
      visible: fields.get('visible')?.[0] !== false,
      locked: fields.get('locked')?.[0] === true,
    };
  };

  /** Whether the row of a reference is locked, a deleted row kept included (see `DocumentPlaces`) */
  const isRowLocked = (ref: number, layerId?: string): boolean => {
    if (typeof ref !== 'number' || tables.getRowId(ref) === undefined) return false;
    writePendingPlaces();
    const fields = tables.readValues(Int32Array.of(ref), ['locked', 'parent']).fields;
    if (fields.get('locked')?.[0] === true) return true;
    const parent = String(fields.get('parent')?.[0]);
    const group = store.getLayer(parent) ? undefined : store.getGroup(parent);
    if (group?.locked === true) return true;
    const layerOfRow = group ? group.layerId : store.getLayer(parent) ? parent : layerId;
    return layerOfRow !== undefined && store.getLayer(layerOfRow)?.locked === true;
  };

  /**
   * Whether the rows of references are rows there of one layer, read at once: the read of the
   * values of the rows refuses rows of more than one layer (a deleted row is read alone, as
   * before)
   */
  const ofOneLayer = (refs: Int32Array): boolean => {
    try {
      const { deleted } = tables.readValues(refs, ['parent'], { deleted: true });
      return deleted === undefined || deleted.indexOf(1) < 0;
    } catch (error) {
      if (!(error instanceof DrawError)) throw error;
      return false;
    }
  };

  /**
   * The rows of references cut into runs of rows of one layer (see `DocumentPlaces`): the rows of
   * one layer (a selection of features of one layer) are read at once, those of several layers
   * one at a time
   */
  const layerRunsOf = (refs: Int32Array): LayerRun[] => {
    const runs: LayerRun[] = [];
    if (refs.length === 0) return runs;
    writePendingPlaces();
    if (refs.length > 1 && ofOneLayer(refs)) {
      return [{ layerId: layerOfRow(refs[0]), rows: refs }];
    }
    let from = 0;
    while (from < refs.length) {
      const layerId = layerOfRow(refs[from]);
      const view = tables.get(layerId);
      let to = from + 1;
      while (to < refs.length && view?.getRowType(refs[to]) != null) to += 1;
      runs.push({ layerId, rows: refs.subarray(from, to) });
      from = to;
    }
    return runs;
  };

  /**
   * Whether the rows of runs of one layer are there and locked, one read of the values of each run
   * (see `DocumentPlaces`)
   */
  const lockedRowsOf = (runs: readonly LayerRun[]): Uint8Array[] => {
    writePendingPlaces();
    // The lock of each parent read once: that of the group with the lock of its layer, or that of
    // the layer
    const parentLocks = new Map<string, boolean>();
    const parentLocked = (parent: string): boolean => {
      let lock = parentLocks.get(parent);
      if (lock === undefined) {
        const group = store.getLayer(parent) ? undefined : store.getGroup(parent);
        lock =
          group?.locked === true || store.getLayer(group ? group.layerId : parent)?.locked === true;
        parentLocks.set(parent, lock);
      }
      return lock;
    };
    return runs.map(({ rows }) => {
      const out = new Uint8Array(rows.length);
      if (rows.length === 0) return out;
      const values = tables.readValues(rows, ['locked', 'parent'], { deleted: true });
      const { fields } = values;
      const deleted = values.deleted ?? new Uint8Array(rows.length);
      const locked = fields.get('locked') ?? [];
      const parents = fields.get('parent') ?? [];
      for (let i = 0; i < rows.length; i++) {
        if (deleted[i]) out[i] = ROW_GONE;
        else if (locked[i] === true || parentLocked(String(parents[i]))) out[i] = ROW_LOCKED;
      }
      countWork(counts, 'objectsCreated', 3);
      return out;
    });
  };

  /** The values of fields of the rows of features, a run of the rows of one layer (see `DocumentPlaces`) */
  const readFeatureValues = (
    ids: readonly string[],
    fields: readonly FeatureRowField[],
    start = 0,
  ): FeatureValuesRead => {
    writePendingPlaces();
    const from = Math.max(0, Math.min(start, ids.length));
    const refs = new Int32Array(ids.length - from);
    const indices = new Int32Array(ids.length - from);
    let count = 0;
    let at = from;
    // The rows of the layer of the first row read; a row of another layer ends the run
    let view: LayerTableView | undefined;
    for (; at < ids.length; at++) {
      const id = ids[at];
      const ref = typeof id === 'string' ? tables.getRowRef(id) : undefined;
      if (ref === undefined) continue;
      if (view === undefined) {
        view = tables.get(layerOfRow(ref));
        if (view === undefined) continue;
      } else if (view.getRowType(ref) === null) {
        break;
      }
      refs[count] = ref;
      indices[count] = at;
      count += 1;
    }
    const values = tables.readValues(refs.subarray(0, count), fields);
    countWork(counts, 'objectsCreated', 3);
    return { values, layerId: view?.layerId, indices: indices.subarray(0, count), end: at };
  };

  /**
   * The positions of rows among those given, by the layer they are in; a row in no layer (a deleted
   * one that is kept) is alone
   */
  const runsByLayer = (rows: Int32Array): number[][] => {
    const runs: number[][] = [];
    const inLayers = layerIdsInOrder(true).flatMap((layerId) => {
      const view = tables.get(layerId);
      return view ? [{ view, indices: [] as number[] }] : [];
    });
    for (let i = 0; i < rows.length; i++) {
      const layer = inLayers.find(({ view }) => view.getRowType(rows[i]) !== null);
      if (layer) layer.indices.push(i);
      else runs.push([i]);
    }
    for (const { indices } of inLayers) if (indices.length > 0) runs.push(indices);
    return runs;
  };

  /**
   * The values of fields of rows that may be in several layers, read at once, or once per layer in
   * the tables of another Store (see `DocumentPlaces`)
   */
  const readRowFields = (
    rows: Int32Array,
    fields: readonly FeatureRowField[],
  ): Pick<RowValues, 'fields' | 'deleted'> => {
    // The tables of a built-in Store read the rows of several layers at once
    const reads = tableReadsOf(tables);
    if (reads) return reads.readAnyLayer(rows, fields);
    try {
      return tables.readValues(rows, fields, { deleted: true });
    } catch (error) {
      if (!(error instanceof DrawError)) throw error;
      const deleted = new Uint8Array(rows.length);
      const columns = new Map<FeatureRowField, unknown[]>(
        fields.map((field) => [field, new Array(rows.length)]),
      );
      const runs = runsByLayer(rows);
      for (const indices of runs) {
        const refs = Int32Array.from(indices, (index) => rows[index]);
        const read = tables.readValues(refs, fields, { deleted: true });
        for (const [field, column] of columns) {
          const values = read.fields.get(field);
          for (let k = 0; k < indices.length; k++) column[indices[k]] = values?.[k];
        }
        for (let k = 0; k < indices.length; k++) deleted[indices[k]] = read.deleted?.[k] ?? 0;
      }
      countWork(counts, 'objectsCreated', fields.length + 1 + runs.length * 2);
      return { fields: columns, deleted };
    }
  };

  /** The parents and the keys of rows that may be in several layers */
  const readPlaces = (rows: Int32Array): ReadonlyMap<FeatureRowField, readonly unknown[]> =>
    readRowFields(rows, ['parent', 'orderKey']).fields;

  /** A property of a feature, read from its row unless it is kept made */
  const getFeatureProperty = (id: string, key: string): unknown => {
    const known = features.known(id);
    if (known) return known.properties[key];
    const ref = tables.getRowRef(id);
    if (ref === undefined) return undefined;
    return tables.get(layerOfRow(ref))?.getRowProperty(ref, key);
  };

  return {
    writePendingPlaces,
    layerOfGroup,
    rowsOfLayer,
    layerIdsInOrder,
    parentOfRow,
    layerOfRow,
    getFeaturePlace,
    isRowLocked,
    layerRunsOf,
    lockedRowsOf,
    readFeatureValues,
    readRowFields,
    readPlaces,
    getFeatureProperty,
  };
}

/** The reads of where the rows are (see `createPlaceReads`) */
export type PlaceReads = ReturnType<typeof createPlaceReads>;
