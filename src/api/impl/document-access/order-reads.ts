// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The reads of the order of the items of the containers (layers and groups): the items and the
 * features of a group by position, the keys of the items, where an item is, the keys around a
 * place, and features and groups sorted in stacking order
 */

import type {
  FeatureTables,
  Store as RowStore,
  StoreGroup,
} from '../../../store/built-in/types.js';
import type { ItemPosition } from '../../../store/document-access.js';
import { comparePlaced, keysBetween, type Placed, ROW_ITEM } from './order.js';
import type { PendingWrites } from './pending.js';
import type { PlaceReads } from './place-reads.js';

/** The reads of the order of the items of the containers (see the head of the file) */
export function createOrderReads(
  store: RowStore,
  tables: FeatureTables,
  places: PlaceReads,
  pending: Pick<PendingWrites, 'flush' | 'fieldOf' | 'rowBeingCreated'>,
) {
  const { parentOfRow, layerIdsInOrder } = places;
  /** Writes the places taken by a write of many places, before the order is read */
  const writePendingPlaces = (): void => pending.flush();

  /** The IDs of the items of a layer at the positions `[start, end)` */
  const itemIdsOf = (layerId: string, start = 0, end = Number.POSITIVE_INFINITY): string[] => {
    writePendingPlaces();
    const view = tables.get(layerId);
    if (!view) return [];
    const from = Math.max(0, Math.min(start, view.itemCount));
    const to = Math.max(from, Math.min(end, view.itemCount));
    if (to === from) return [];
    const { kinds, refs } = view.listItemRefs(from, to - from);
    const out = new Array<string>(refs.length);
    for (let i = 0; i < refs.length; i++) {
      out[i] =
        (kinds[i] === ROW_ITEM ? tables.getRowId(refs[i]) : tables.getGroupId(refs[i])) ?? '';
    }
    return out;
  };

  /** The references of the rows of a group, and its layer's rows */
  const memberRefsOf = (groupId: string, start = 0, end = Number.POSITIVE_INFINITY) => {
    writePendingPlaces();
    const group = store.getGroup(groupId);
    const groupRef = tables.findGroup(groupId);
    const view = group ? tables.get(group.layerId) : undefined;
    if (!group || groupRef === undefined || !view) return new Int32Array(0);
    const count = view.countGroupMembers(groupRef);
    const from = Math.max(0, Math.min(start, count));
    const to = Math.max(from, Math.min(end, count));
    if (to === from) return new Int32Array(0);
    return view.listGroupMembers(groupRef, from, to - from);
  };

  const memberIdsOf = (groupId: string, start?: number, end?: number): string[] =>
    Array.from(memberRefsOf(groupId, start, end), (ref) => tables.getRowId(ref) ?? '');

  const countMembers = (groupId: string): number => {
    writePendingPlaces();
    const group = store.getGroup(groupId);
    const groupRef = tables.findGroup(groupId);
    const view = group ? tables.get(group.layerId) : undefined;
    if (!group || groupRef === undefined || !view) return 0;
    return view.countGroupMembers(groupRef);
  };

  const rowKeyOf = (ref: number): string =>
    (pending.fieldOf(ref, 'orderKey') as string | undefined) ??
    (tables.readValues(Int32Array.of(ref), ['orderKey']).fields.get('orderKey')?.[0] as string) ??
    '';

  /** The key of an item of a layer (a row outside a group, or a group), or undefined */
  const itemKeyOf = (id: string): string | undefined => {
    const pendingRow = pending.rowBeingCreated(id);
    if (pendingRow) return pendingRow.key;
    const group = store.getGroup(id);
    if (group) return group.orderKey;
    const ref = tables.getRowRef(id);
    return ref === undefined ? undefined : rowKeyOf(ref);
  };

  /** Whether an ID is an item of a container: a row or a group of a layer, a row of a group */
  const containerOfItem = (id: string): string | undefined => {
    const pendingRow = pending.rowBeingCreated(id);
    if (pendingRow) return pendingRow.container;
    const group = store.getGroup(id);
    if (group) return group.layerId;
    const ref = tables.getRowRef(id);
    if (ref === undefined) return undefined;
    return parentOfRow(ref);
  };

  /** The items of a container at positions, as placed items */
  const placedOf = (container: string, start: number, end: number): Placed[] => {
    if (store.getGroup(container)) {
      const refs = memberRefsOf(container, start, end);
      if (refs.length === 0) return [];
      const keys = tables.readValues(refs, ['orderKey']).fields.get('orderKey') ?? [];
      return Array.from(refs, (ref, i) => ({
        id: tables.getRowId(ref) ?? '',
        key: keys[i] as string,
      }));
    }
    const ids = itemIdsOf(container, start, end);
    return ids.map((id) => ({ id, key: itemKeyOf(id) ?? '' }));
  };

  const countOf = (container: string): number => {
    writePendingPlaces();
    return store.getGroup(container)
      ? countMembers(container)
      : (tables.get(container)?.itemCount ?? 0);
  };

  /** The position of an item in its container, by its key (-1 when it is not there) */
  const positionOf = (container: string, item: Placed): number => {
    let lo = 0;
    let hi = countOf(container);
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const at = placedOf(container, mid, mid + 1)[0];
      if (!at) return -1;
      const order = comparePlaced(at, item);
      if (order === 0) return mid;
      if (order < 0) lo = mid + 1;
      else hi = mid;
    }
    return -1;
  };

  /** Where an item is now, by its key (see `DocumentPlaces.getItemPosition`) */
  const getItemPosition = (id: string): ItemPosition | undefined => {
    if (typeof id !== 'string') return undefined;
    writePendingPlaces();
    const group = store.getGroup(id);
    if (group) {
      const index = positionOf(group.layerId, { id, key: group.orderKey });
      return index < 0 ? undefined : { containerId: group.layerId, index };
    }
    const ref = tables.getRowRef(id);
    if (ref === undefined) return undefined;
    const fields = tables.readValues(Int32Array.of(ref), ['parent', 'orderKey']).fields;
    const containerId = String(fields.get('parent')?.[0]);
    const index = positionOf(containerId, { id, key: String(fields.get('orderKey')?.[0] ?? '') });
    return index < 0 ? undefined : { containerId, index };
  };

  /**
   * The keys around a position of a container, once the items given have left it: the position
   * counts from the back, and is the front when it is undefined
   */
  const boundsAt = (
    container: string,
    ids: readonly string[],
    index: number | undefined,
  ): { below: string | undefined; above: string | undefined } => {
    const moving = new Set(ids);
    // The items given that stand in the container now, in order
    const inside: Placed[] = [];
    for (const id of ids) {
      if (containerOfItem(id) !== container) continue;
      const key = itemKeyOf(id);
      if (key !== undefined) inside.push({ id, key });
    }
    inside.sort(comparePlaced);
    const total = countOf(container);
    const remaining = total - inside.length;
    let below: string | undefined;
    let above: string | undefined;
    if (index === undefined || index >= remaining) {
      // At the front: behind it, the frontmost item that does not move
      let end = total;
      while (end > 0 && below === undefined) {
        const start = Math.max(0, end - inside.length - 1);
        const window = placedOf(container, start, end);
        for (let i = window.length - 1; i >= 0; i--) {
          if (!moving.has(window[i].id)) {
            below = window[i].key;
            break;
          }
        }
        end = start;
      }
      return { below, above };
    }
    // The items at the positions index - 1 and index once the items given have left
    const movedBefore = (item: Placed): number => {
      let lo = 0;
      let hi = inside.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (comparePlaced(inside[mid], item) < 0) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const start = Math.max(0, index - 1);
    const window = placedOf(container, start, Math.min(total, index + inside.length + 1));
    for (let i = 0; i < window.length; i++) {
      const item = window[i];
      if (moving.has(item.id)) continue;
      const at = start + i - movedBefore(item);
      if (at === index - 1) below = item.key;
      if (at === index) {
        above = item.key;
        break;
      }
    }
    return { below, above };
  };

  /** The keys of the items given at a position of a container, once they have left it */
  const keysAt = (
    container: string,
    ids: readonly string[],
    index: number | undefined,
  ): string[] => {
    const { below, above } = boundsAt(container, ids, index);
    return keysBetween(below, above, ids.length);
  };

  /** The key of the item just in front of a group in its layer (undefined at the front) */
  const keyInFrontOf = (group: StoreGroup): string | undefined => {
    const at = positionOf(group.layerId, { id: group.id, key: group.orderKey });
    if (at < 0) return undefined;
    return placedOf(group.layerId, at + 1, at + 2)[0]?.key;
  };

  /**
   * The features of the IDs given in stacking order, from the back: the layers in their order,
   * then the items of a layer by their keys (a group at its place), then the features of a group
   * by theirs, each read from its row alone
   */
  const sortInStackingOrder = (ids: readonly string[]): string[] => {
    writePendingPlaces();
    const layerAt = new Map<string, number>();
    for (const layerId of layerIdsInOrder(true)) layerAt.set(layerId, layerAt.size);
    const placed: Array<{ id: string; layer: number; item: Placed; member: Placed | null }> = [];
    for (const id of ids) {
      const ref = tables.getRowRef(id);
      if (ref === undefined) continue;
      const fields = tables.readValues(Int32Array.of(ref), ['parent', 'orderKey']).fields;
      const parent = String(fields.get('parent')?.[0]);
      const own: Placed = { id, key: String(fields.get('orderKey')?.[0] ?? '') };
      const group = store.getGroup(parent);
      const layerId = group ? group.layerId : parent;
      placed.push({
        id,
        layer: layerAt.get(layerId) ?? layerAt.size,
        item: group ? { id: group.id, key: group.orderKey } : own,
        member: group ? own : null,
      });
    }
    placed.sort(
      (a, b) =>
        a.layer - b.layer ||
        comparePlaced(a.item, b.item) ||
        (a.member && b.member ? comparePlaced(a.member, b.member) : 0),
    );
    return placed.map((entry) => entry.id);
  };

  /** The groups given in stacking order (see `DocumentPlaces.sortGroupsInStackingOrder`) */
  const sortGroupsInStackingOrder = (ids: readonly string[]): string[] => {
    writePendingPlaces();
    const layerAt = new Map<string, number>();
    for (const layerId of layerIdsInOrder(false)) layerAt.set(layerId, layerAt.size);
    const placed: Array<{ layer: number; item: Placed }> = [];
    const standingNowhere: string[] = [];
    for (const id of ids) {
      const group = typeof id === 'string' ? store.getGroup(id) : undefined;
      if (!group) continue;
      const layer = layerAt.get(group.layerId);
      // A group with no feature is no item of its layer
      if (layer === undefined || countMembers(id) === 0) standingNowhere.push(id);
      else placed.push({ layer, item: { id, key: group.orderKey } });
    }
    placed.sort((a, b) => a.layer - b.layer || comparePlaced(a.item, b.item));
    return [...placed.map((entry) => entry.item.id), ...standingNowhere];
  };

  return {
    /** The number of the items of a layer (its rows outside a group, and its groups that hold one) */
    countItems: (layerId: string): number => tables.get(layerId)?.itemCount ?? 0,
    itemIdsOf,
    memberRefsOf,
    memberIdsOf,
    countMembers,
    rowKeyOf,
    itemKeyOf,
    containerOfItem,
    placedOf,
    countOf,
    positionOf,
    getItemPosition,
    keysAt,
    keyInFrontOf,
    sortInStackingOrder,
    sortGroupsInStackingOrder,
  };
}

/** The reads of the order of the items of the containers (see `createOrderReads`) */
export type OrderReads = ReturnType<typeof createOrderReads>;
