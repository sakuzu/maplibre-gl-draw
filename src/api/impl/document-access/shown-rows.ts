// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The reads of the rows that are shown and that can be selected, read as columns without the
 * features being made: the visible flags of the rows, their groups and their layers, and what
 * this client hides, itself or by the filters of the rows
 */

import { countWork, type WorkCounts } from '../../../shared/work-counts.js';
import { compareKeys } from '../../../store/built-in/order-keys.js';
import type {
  FeatureRowField,
  FeatureTables,
  GeometryColumn,
  Store as RowStore,
} from '../../../store/built-in/types.js';
import type { SelectableRows, ShownInOrder, ShownPoints } from '../../../store/document-access.js';
import { hasRowBit, type RowFilters } from '../../../store/memory/row-filters.js';
import type { ClientState } from '../../../store/memory/ui-state.js';
import type { BoundingBox } from '../../../store/types.js';
import type { IdSet } from '../../model.js';
import { RowIdSet } from '../row-id-set.js';
import type { PendingWrites } from './pending.js';
import type { PlaceReads } from './place-reads.js';
import type { RowSets } from './row-sets.js';

/** The types of the features whose marker is drawn at their positions (`listShownPoints`) */
export const SCREEN_POINT_TYPES: ReadonlySet<string> = new Set(['Point', 'MultiPoint']);

/** Whether a box `[west, south, east, north]` lies wholly inside one of the boxes */
function insideOne(
  box: readonly [number, number, number, number] | null,
  boxes: readonly BoundingBox[],
): boolean {
  if (!box) return false;
  for (const outer of boxes) {
    if (
      box[0] >= outer.minX &&
      box[1] >= outer.minY &&
      box[2] <= outer.maxX &&
      box[3] <= outer.maxY
    ) {
      return true;
    }
  }
  return false;
}

/** The reads of the rows that are shown and that can be selected (see the head of the file) */
export function createShownRows(
  store: RowStore,
  tables: FeatureTables,
  counts: WorkCounts | undefined,
  client: ClientState,
  sets: RowSets,
  places: PlaceReads,
  pending: Pick<PendingWrites, 'flush'>,
  filters: Pick<RowFilters, 'hidden'>,
) {
  const { rowIds, featureSetOfRows, featureRowsOf, rowsOfFeatureSet, ownSetKept } = sets;
  const { layerIdsInOrder, rowsOfLayer } = places;
  /** Writes the places taken by a write of many places, before the rows are read */
  const writePendingPlaces = (): void => pending.flush();

  /** What this client hides, as IDs and as the rows of the features it hides */
  const hiddenNow = (): { ids: ReadonlySet<string>; rows: ReadonlySet<number> | null } => {
    const ids = client.listHidden();
    let rows: Set<number> | null = null;
    for (const id of ids) {
      const ref = tables.getRowRef(id);
      if (ref === undefined) continue;
      rows ??= new Set();
      rows.add(ref);
    }
    return { ids, rows };
  };

  /**
   * Marks the rows of one layer that can be seen, and that can be selected when `selectable`:
   * the visible flag of the row and that of its group, and what this client hides, read from the
   * columns of the rows without the features being made (the layer itself is not looked at)
   *
   * @param also - The fields read besides those the marks need, given back with them
   * @returns One entry per row: 1 for a row seen, 0 for one that is not
   */
  const markShownRows = (
    layerId: string,
    refs: Int32Array,
    hidden: { ids: ReadonlySet<string>; rows: ReadonlySet<number> | null },
    selectable: boolean,
    also: readonly FeatureRowField[] = [],
  ): { marks: Uint8Array; fields: ReadonlyMap<FeatureRowField, readonly unknown[]> } => {
    const fields = tables.readValues(refs, [
      ...(selectable
        ? (['visible', 'locked', 'parent'] as const)
        : (['visible', 'parent'] as const)),
      ...also,
    ]).fields;
    countWork(counts, 'objectsCreated');
    const visible = fields.get('visible') ?? [];
    const locked = fields.get('locked') ?? [];
    const parents = fields.get('parent') ?? [];
    const groups = new Map<string, boolean>();
    /** Whether the members of a group can be seen (and selected) as far as the group says */
    const groupLets = (groupId: string): boolean => {
      let lets = groups.get(groupId);
      if (lets === undefined) {
        const group = store.getGroup(groupId);
        lets =
          group === undefined ||
          (group.visible !== false &&
            !hidden.ids.has(groupId) &&
            (!selectable || group.locked !== true));
        groups.set(groupId, lets);
      }
      return lets;
    };
    const filtered = filters.hidden.get(layerId);
    const marks = new Uint8Array(refs.length);
    for (let i = 0; i < refs.length; i++) {
      if (visible[i] === false || hidden.rows?.has(refs[i])) continue;
      if (hasRowBit(filtered, refs[i])) continue;
      if (selectable && locked[i] === true) continue;
      const parent = parents[i] as string;
      if (parent !== layerId && !groupLets(parent)) continue;
      marks[i] = 1;
    }
    return { marks, fields };
  };

  /**
   * The rows of the features given, by the layers they are in, in the order of the layers: the
   * positions of each in the references given, and their references
   */
  const rowsByLayer = (
    refs: Int32Array,
  ): Array<{ layerId: string; at: Int32Array; refs: Int32Array }> => {
    const out: Array<{ layerId: string; at: Int32Array; refs: Int32Array }> = [];
    if (refs.length === 0) return out;
    const placed = new Uint8Array(refs.length);
    let left = refs.length;
    for (const layerId of layerIdsInOrder(true)) {
      if (left === 0) break;
      const view = tables.get(layerId);
      if (!view || view.rowCount === 0) continue;
      const at = new Int32Array(left);
      let count = 0;
      for (let i = 0; i < refs.length; i++) {
        if (placed[i] === 1 || view.getRowType(refs[i]) === null) continue;
        placed[i] = 1;
        at[count++] = i;
      }
      if (count === 0) continue;
      left -= count;
      const own = new Int32Array(count);
      for (let k = 0; k < count; k++) own[k] = refs[at[k]];
      out.push({ layerId, at: at.subarray(0, count), refs: own });
    }
    countWork(counts, 'objectsCreated', out.length);
    return out;
  };

  /** Whether the features of a layer can be seen, and selected when `selectable`, as far as it says */
  const layerLets = (layerId: string, hiddenIds: ReadonlySet<string>, selectable: boolean) => {
    const base = store.getLayer(layerId);
    return (
      base !== undefined &&
      base.visible !== false &&
      !hiddenIds.has(layerId) &&
      (!selectable || base.locked !== true)
    );
  };

  /**
   * The set of features without those that cannot be seen (their own visible flag, that of their
   * group or their layer, or this client hiding one of them), read from the rows without the
   * features being made: the set itself when every one is seen. A set of rows this layer made keeps
   * its rows deleted since it was given, which are not there to be seen or not (see
   * `RowSets.ownSetKept`)
   */
  const shownFeatureSetOf = (ids: IdSet): IdSet => {
    if (ids.count() === 0) return ids;
    writePendingPlaces();
    const refs = rowsOfFeatureSet(ids);
    const hidden = hiddenNow();
    const keep = new Uint8Array(refs.length);
    let kept = 0;
    for (const part of rowsByLayer(refs)) {
      if (!layerLets(part.layerId, hidden.ids, false)) continue;
      const { marks } = markShownRows(part.layerId, part.refs, hidden, false);
      for (let k = 0; k < marks.length; k++) {
        if (marks[k] === 0) continue;
        keep[part.at[k]] = 1;
        kept += 1;
      }
    }
    const ours = ids instanceof RowIdSet && ids.readsFrom(rowIds);
    if (ours && kept === refs.length && refs.length === ids.count()) return ids;
    if (ours && ids.holdsCopies) {
      // Its rows there by their places among the rows read (`rowRefs`); an ID whose row is not
      // there is not looked at, and stays
      return ownSetKept(ids, (_ref, there, _id, at) => !there || keep[at] === 1);
    }
    const out = new Int32Array(kept);
    let at = 0;
    for (let i = 0; i < refs.length; i++) if (keep[i] === 1) out[at++] = refs[i];
    return featureSetOfRows(out);
  };

  /**
   * The features of layers that can be seen, as a set of their rows: in the order of the layers
   * given, each layer in its order (the features of its groups at their place). The set is a copy
   * of the rows the layers hold now, which later changes of the layers do not change
   */
  const shownFeatureSetOfLayers = (layerIds: readonly string[]): IdSet => {
    writePendingPlaces();
    const hidden = hiddenNow();
    const parts: Int32Array[] = [];
    let total = 0;
    for (const layerId of new Set(layerIds)) {
      if (!layerLets(layerId, hidden.ids, false)) continue;
      const rows = rowsOfLayer(layerId);
      if (rows.length === 0) continue;
      const { marks } = markShownRows(layerId, rows, hidden, false);
      let count = 0;
      for (let i = 0; i < marks.length; i++) count += marks[i];
      const own = new Int32Array(count);
      let at = 0;
      for (let i = 0; i < rows.length; i++) if (marks[i] === 1) own[at++] = rows[i];
      parts.push(own);
      total += count;
    }
    const out = parts.length === 1 ? parts[0] : new Int32Array(total);
    if (parts.length > 1) {
      let at = 0;
      for (const part of parts) {
        out.set(part, at);
        at += part.length;
      }
    }
    countWork(counts, 'objectsCreated', parts.length);
    return featureSetOfRows(out);
  };

  /**
   * The rows of one layer marked, in stacking order from the back, as the positions of each among
   * the rows given: the items by their keys (a group at its place), then the features of a group
   * by theirs, the IDs read only for keys that are equal (the order the layer holds its rows in)
   *
   * @param fields - The fields `parent` and `orderKey` of the rows given, as `markShownRows` read
   *   them
   */
  const orderMarkedRows = (
    layerId: string,
    own: Int32Array,
    marks: Uint8Array,
    fields: ReadonlyMap<FeatureRowField, readonly unknown[]>,
  ): Int32Array => {
    const parents = fields.get('parent') ?? [];
    const keys = fields.get('orderKey') ?? [];
    let count = 0;
    for (let k = 0; k < marks.length; k++) count += marks[k];
    const order = new Int32Array(count);
    let at = 0;
    for (let k = 0; k < marks.length; k++) if (marks[k] === 1) order[at++] = k;
    const groupKeys = new Map<string, string>();
    const itemKeyOf = (k: number): string => {
      const parent = parents[k] as string;
      if (parent === layerId) return String(keys[k] ?? '');
      let key = groupKeys.get(parent);
      if (key === undefined) {
        key = store.getGroup(parent)?.orderKey ?? '';
        groupKeys.set(parent, key);
      }
      return key;
    };
    const itemIdOf = (k: number): string => {
      const parent = parents[k] as string;
      return parent === layerId ? (tables.getRowId(own[k]) ?? '') : parent;
    };
    order.sort((a, b) => {
      const keyA = itemKeyOf(a);
      const keyB = itemKeyOf(b);
      if (keyA !== keyB) return compareKeys(keyA, keyB);
      const byItem = compareKeys(itemIdOf(a), itemIdOf(b));
      if (byItem !== 0 || parents[a] === layerId) return byItem;
      const memberA = String(keys[a] ?? '');
      const memberB = String(keys[b] ?? '');
      if (memberA !== memberB) return compareKeys(memberA, memberB);
      return compareKeys(tables.getRowId(own[a]) ?? '', tables.getRowId(own[b]) ?? '');
    });
    return order;
  };

  /**
   * The features of the IDs given that are shown, in stacking order from the back, read from
   * their rows without the features being made: those `listFeaturesInOrder` lists without the
   * ones the visible flags or this client hide (the features of a layer off the stacking order
   * are left out, locked ones are not)
   */
  const listShownInOrder = (ids: Iterable<string>): ShownInOrder => {
    writePendingPlaces();
    const refs = featureRowsOf(ids);
    const hidden = hiddenNow();
    const ordered = new Set(layerIdsInOrder(false));
    const outIds: string[] = [];
    const outLayers: string[] = [];
    for (const part of rowsByLayer(refs)) {
      if (!ordered.has(part.layerId) || !layerLets(part.layerId, hidden.ids, false)) continue;
      const { marks, fields } = markShownRows(part.layerId, part.refs, hidden, false, ['orderKey']);
      const order = orderMarkedRows(part.layerId, part.refs, marks, fields);
      for (let i = 0; i < order.length; i++) {
        const id = tables.getRowId(part.refs[order[i]]);
        if (id === undefined) continue;
        outIds.push(id);
        outLayers.push(part.layerId);
      }
    }
    countWork(counts, 'objectsCreated', 3);
    return { ids: outIds, layerIds: outLayers };
  };

  /**
   * Every point shown (a feature of the type `Point` or `MultiPoint`), in stacking order from the
   * back, with its positions read as columns, without the features being made: the shown
   * features as `listShownInOrder` reads them
   */
  const listShownPoints = (): ShownPoints => {
    writePendingPlaces();
    const hidden = hiddenNow();
    const parts: Array<{ refs: Int32Array; types: string[]; geometry: GeometryColumn }> = [];
    let rowCount = 0;
    let positionCount = 0;
    for (const layerId of layerIdsInOrder(false)) {
      if (!layerLets(layerId, hidden.ids, false)) continue;
      const rows = rowsOfLayer(layerId);
      if (rows.length === 0) continue;
      const { marks, fields } = markShownRows(layerId, rows, hidden, false, ['type']);
      const types = fields.get('type') ?? [];
      const kept: number[] = [];
      for (let i = 0; i < rows.length; i++) {
        if (marks[i] === 1 && SCREEN_POINT_TYPES.has(types[i] as string)) kept.push(i);
      }
      if (kept.length === 0) continue;
      const refs = Int32Array.from(kept, (i) => rows[i]);
      const geometry = tables.readValues(refs, ['geometry']).geometry;
      if (!geometry) continue;
      parts.push({ refs, types: kept.map((i) => types[i] as string), geometry });
      rowCount += refs.length;
      positionCount += geometry.coordinates.length / geometry.valuesPerPosition;
    }
    const refs = new Int32Array(rowCount);
    const types = new Array<string>(rowCount);
    const starts = new Int32Array(rowCount + 1);
    const coordinates = new Float64Array(positionCount * 2);
    let row = 0;
    let position = 0;
    for (const part of parts) {
      const { geometry } = part;
      const stride = geometry.valuesPerPosition;
      for (let k = 0; k < part.refs.length; k++) {
        refs[row] = part.refs[k];
        types[row] = part.types[k];
        starts[row] = position;
        const first = geometry.positionStarts[geometry.ringStarts[geometry.partStarts[k]]];
        const end = geometry.positionStarts[geometry.ringStarts[geometry.partStarts[k + 1]]];
        for (let p = first; p < end; p++) {
          coordinates[position * 2] = geometry.coordinates[p * stride];
          coordinates[position * 2 + 1] = geometry.coordinates[p * stride + 1];
          position += 1;
        }
        row += 1;
      }
    }
    starts[row] = position;
    countWork(counts, 'objectsCreated', 4 + parts.length);
    return {
      types,
      starts,
      coordinates,
      idOf: (k: number) => tables.getRowId(refs[k]) ?? '',
      refOf: (k: number) => refs[k],
    };
  };

  /**
   * The rows of the candidates of a box that can be selected, in stacking order from the back:
   * shown (as `shownFeatureSetOf` reads it) and not locked (the row, its group and its layer),
   * read from the rows without the features being made. Each is marked with whether the box of
   * its positions lies wholly inside one of the boxes
   */
  const listSelectableRows = (
    candidateIds: Iterable<string>,
    boxes: readonly BoundingBox[],
    decided: (type: string) => boolean,
  ): SelectableRows => {
    writePendingPlaces();
    const refs = featureRowsOf(candidateIds);
    const hidden = hiddenNow();
    const outRefs = new Int32Array(refs.length);
    const outInside = new Uint8Array(refs.length);
    let taken = 0;
    for (const part of rowsByLayer(refs)) {
      if (!layerLets(part.layerId, hidden.ids, true)) continue;
      const view = tables.get(part.layerId);
      if (!view) continue;
      const { marks, fields } = markShownRows(part.layerId, part.refs, hidden, true, [
        'orderKey',
        'type',
      ]);
      const types = fields.get('type') ?? [];
      const decidedTypes = new Map<string, boolean>();
      const decides = (type: string): boolean => {
        let answer = decidedTypes.get(type);
        if (answer === undefined) {
          answer = decided(type);
          decidedTypes.set(type, answer);
        }
        return answer;
      };
      const own = part.refs;
      const order = orderMarkedRows(part.layerId, own, marks, fields);
      for (let i = 0; i < order.length; i++) {
        const ref = own[order[i]];
        const wholly = decides(String(types[order[i]])) && insideOne(view.getRowBBox(ref), boxes);
        outRefs[taken] = ref;
        outInside[taken] = wholly ? 1 : 0;
        taken += 1;
      }
    }
    countWork(counts, 'objectsCreated', 2);
    return { refs: outRefs.subarray(0, taken), inside: outInside.subarray(0, taken) };
  };

  return {
    shownFeatureSetOf,
    shownFeatureSetOfLayers,
    listShownInOrder,
    listShownPoints,
    listSelectableRows,
  };
}
