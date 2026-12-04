// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The target of a bulk edit, read once when the edit starts (see `bulk-edits.ts`): the
 * references of its rows in typed arrays, with no array of IDs and no feature per row, an ID that
 * names nothing counted as missing; and the same references each once in rising order, in which a
 * row is looked up
 */

import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { Selection } from '../../store/types.js';
import type { FeatureTarget } from '../features.js';
import type { IdSet } from '../model.js';
import { invalidInput, isRecord } from './shared.js';

/**
 * Whether a value is a set of IDs read through its methods
 *
 * @internal
 */
export function isIdSet(value: unknown): value is IdSet {
  if (typeof value !== 'object' || value === null) return false;
  const set = value as Record<string, unknown>;
  return (
    typeof set.count === 'function' &&
    typeof set.has === 'function' &&
    typeof set.iterate === 'function'
  );
}

/** Throws unless the value is an array of strings */
function requireStrings(value: unknown, what: string): readonly string[] {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) {
    throw invalidInput(`${what} must be an array of strings`);
  }
  return value as readonly string[];
}

/**
 * The position of a reference in references in rising order, or -1
 *
 * @internal
 */
export function findSorted(sorted: Int32Array, ref: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < ref) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length && sorted[lo] === ref ? lo : -1;
}

/**
 * What reads the targets of the bulk edits of an instance
 *
 * @internal
 */
export interface BulkTargetReader {
  /**
   * Reads a target once (throws `invalidInput` for one of the wrong shape)
   *
   * @param selection - The selection `{ selection: true }` names (that of this client now when
   *   left out)
   */
  readTarget(
    target: FeatureTarget,
    selection: Selection | undefined,
  ): { refs: Int32Array; missing: number };
  /**
   * The order of the references, with the ones given again marked -1, the references each once
   * in rising order, and the position in the order of each of them
   */
  indexTarget(refs: Int32Array): { order: Int32Array; sorted: Int32Array; places: Int32Array };
  /** The types of the rows of references and their layers, read from the tables of their layers */
  kindsOf(refs: Int32Array): { types: Set<string>; layerIds: Set<string> };
}

/**
 * Makes what reads the targets of the bulk edits of an instance
 *
 * @param layer - The layer over the Store of the instance, through which the targets are read:
 *   the tables of the Store, the layers and the groups, the selection of this client and the rows
 *   of a set of features
 * @param counts - What the tests count, when they count
 * @internal
 */
export function createTargetReader(
  layer: InstanceDocument,
  counts: WorkCounts | undefined,
): BulkTargetReader {
  const tables = layer.getTables();

  /** The references of the rows of IDs, and how many IDs named nothing (each once) */
  const refsOfIds = (
    ids: Iterable<string>,
    size: number,
  ): { refs: Int32Array; missing: number } => {
    const refs = new Int32Array(size);
    let count = 0;
    // The IDs that name nothing, each once: as many as they are, not as the target
    let missing: Set<string> | null = null;
    for (const id of ids) {
      const ref = typeof id === 'string' ? tables.getRowRef(id) : undefined;
      if (ref === undefined) {
        missing ??= new Set();
        missing.add(id);
      } else if (count < size) {
        refs[count++] = ref;
      }
    }
    countWork(counts, 'objectsCreated');
    return { refs: refs.subarray(0, count), missing: missing?.size ?? 0 };
  };

  /** The references of the rows of layers, and how many layer IDs named nothing */
  const refsOfLayers = (layerIds: readonly string[]): { refs: Int32Array; missing: number } => {
    const lists: Int32Array[] = [];
    let total = 0;
    let missing = 0;
    for (const layerId of new Set(layerIds)) {
      if (!layer.getLayer(layerId)) {
        missing += 1;
        continue;
      }
      const table = tables.get(layerId);
      if (!table || table.rowCount === 0) continue;
      const refs = table.listRowRefs(0, table.rowCount);
      lists.push(refs);
      total += refs.length;
    }
    return { refs: joined(lists, total), missing };
  };

  /** The references of the rows of groups (each once) */
  const refsOfGroups = (groupIds: readonly string[]): { refs: Int32Array; missing: number } => {
    const lists: Int32Array[] = [];
    let total = 0;
    let missing = 0;
    for (const groupId of new Set(groupIds)) {
      const group = layer.getGroup(groupId);
      const groupRef = tables.findGroup(groupId);
      const table = group ? tables.get(group.layerId) : undefined;
      if (!group || groupRef === undefined) {
        missing += 1;
        continue;
      }
      if (!table) continue;
      const refs = table.listGroupMembers(groupRef, 0, table.countGroupMembers(groupRef));
      lists.push(refs);
      total += refs.length;
    }
    return { refs: joined(lists, total), missing };
  };

  /** Lists of references one after another, in one array */
  const joined = (lists: readonly Int32Array[], total: number): Int32Array => {
    if (lists.length === 1) return lists[0];
    const out = new Int32Array(total);
    let at = 0;
    for (const list of lists) {
      out.set(list, at);
      at += list.length;
    }
    countWork(counts, 'objectsCreated', lists.length + 1);
    return out;
  };

  /** The types of the rows of references and their layers, read from the tables of their layers */
  const kindsOf = (refs: Int32Array) => {
    const types = new Set<string>();
    const layerIds = new Set<string>();
    const views = layer.listLayers().flatMap((base) => tables.get(base.id) ?? []);
    for (let i = 0; i < refs.length; i++) {
      for (const view of views) {
        const type = view.getRowType(refs[i]);
        if (type !== null) {
          types.add(type);
          layerIds.add(view.layerId);
          break;
        }
      }
    }
    return { types, layerIds };
  };

  /**
   * The references of the rows of the features of a selection of this client: those of its
   * features, of the members of its groups or of the rows of its layers, as they are now
   */
  const refsOfSelection = (selection: Selection): { refs: Int32Array; missing: number } => {
    if (selection.type === 'layer') return refsOfLayers([...selection.ids.iterate()]);
    if (selection.type === 'group') return refsOfGroups([...selection.ids.iterate()]);
    // The rows of the features selected, read from the set without their IDs
    return { refs: layer.rowsOfFeatureSet(selection.ids).slice(), missing: 0 };
  };

  /**
   * Reads a target once (throws `invalidInput` for one of the wrong shape)
   *
   * @param selection - The selection `{ selection: true }` names (that of this client now when
   *   left out)
   */
  const readTarget = (
    target: FeatureTarget,
    selection: Selection | undefined,
  ): { refs: Int32Array; missing: number } => {
    if (Array.isArray(target)) {
      const ids = requireStrings(target, 'The target');
      return refsOfIds(ids, ids.length);
    }
    if (isIdSet(target)) {
      // The rows of a set this layer made are read without their IDs, the IDs of another one at a
      // time: when each of its IDs names a row, those are the rows of its IDs. A set some of whose
      // IDs name no row is read by its IDs
      const refs = layer.rowsOfFeatureSet(target);
      if (refs.length !== target.count()) return refsOfIds(target.iterate(), target.count());
      countWork(counts, 'objectsCreated');
      return { refs: refs.slice(), missing: 0 };
    }
    if (isRecord(target)) {
      const record: Record<string, unknown> = target;
      const keys = Object.keys(record);
      if (keys.length === 1 && keys[0] === 'selection' && record.selection === true) {
        return refsOfSelection(selection ?? layer.getSelection());
      }
      if (keys.length === 1 && keys[0] === 'layerIds') {
        return refsOfLayers(requireStrings(record.layerIds, 'layerIds'));
      }
    }
    throw invalidInput(
      'The target must be an array of IDs, an IdSet, { selection: true } or { layerIds }',
    );
  };

  /**
   * The order of the references, with the ones given again marked -1, the references each once
   * in rising order, and the position in the order of each of them
   */
  const indexTarget = (
    refs: Int32Array,
  ): { order: Int32Array; sorted: Int32Array; places: Int32Array } => {
    const order = Int32Array.from(refs);
    const byRef = new Int32Array(order.length);
    for (let i = 0; i < byRef.length; i++) byRef[i] = i;
    byRef.sort((a, b) => order[a] - order[b] || a - b);
    const sorted = new Int32Array(order.length);
    const places = new Int32Array(order.length);
    let count = 0;
    for (let k = 0; k < byRef.length; k++) {
      const i = byRef[k];
      const ref = order[i];
      if (count > 0 && sorted[count - 1] === ref) {
        order[i] = -1;
        continue;
      }
      sorted[count] = ref;
      places[count] = i;
      count += 1;
    }
    countWork(counts, 'objectsCreated', 4);
    return { order, sorted: sorted.subarray(0, count), places: places.subarray(0, count) };
  };

  return { readTarget, indexTarget, kindsOf };
}
