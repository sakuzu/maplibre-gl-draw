// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The reads of the order of the items of the containers (layers and groups): the items and the
 * features of a group by position, the keys of the items, where an item is, the keys around a
 * place, and features and groups sorted in stacking order
 *
 * The items, the features of a group and where an item is are read as well as a viewer sees them
 * (`ItemFilter`): what is hidden for everyone left out, the positions counted among what is kept.
 * The tables of the built-in Store hold that order (`TableReads.listed`); those of another Store
 * do not, and it is read there from the whole order of the layer or the group each time.
 */

import { type ListedItems, tableReadsOf } from '../../../store/built-in/feature-tables.js';
import type {
  FeatureTables,
  ItemRefs,
  LayerTableView,
  Store as RowStore,
  StoreGroup,
} from '../../../store/built-in/types.js';
import type { ItemPosition } from '../../../store/document-access.js';
import type { ItemFilter } from '../../model.js';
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
  /** The reads of many rows at once of the tables of a built-in Store (none for another Store) */
  const reads = tableReadsOf(tables);
  /** Writes the places taken by a write of many places, before the order is read */
  const writePendingPlaces = (): void => pending.flush();

  /** Whether a group is visible, by its reference in the tables */
  const isGroupVisible = (groupRef: number): boolean => {
    const id = tables.getGroupId(groupRef);
    return id !== undefined && store.getGroup(id)?.visible !== false;
  };

  /** Of rows of one layer, those that are visible themselves */
  const visibleRowsOf = (refs: Int32Array): Int32Array => {
    if (refs.length === 0) return refs;
    const visible = tables.readValues(refs, ['visible']).fields.get('visible') ?? [];
    return refs.filter((_, i) => visible[i] !== false);
  };

  /**
   * The order of a layer as a viewer sees it, read from its whole order: for the tables of another
   * Store, which do not hold it. The object is made for one read, once the pending places are
   * written: it reads every item of the layer, and every row of a group, once at the most
   */
  const listedByReading = (view: LayerTableView): ListedItems => {
    let itemsRead: ItemRefs | undefined;
    const membersRead = new Map<number, Int32Array>();
    const readItems = (): ItemRefs => {
      const all = view.listItemRefs(0, view.itemCount);
      const rowsVisible = new Set(
        visibleRowsOf(all.refs.filter((_, i) => all.kinds[i] === ROW_ITEM)),
      );
      const kept = all.refs.map((ref, i) =>
        (all.kinds[i] === ROW_ITEM ? rowsVisible.has(ref) : isGroupVisible(ref)) ? 1 : 0,
      );
      return {
        kinds: all.kinds.filter((_, i) => kept[i] === 1),
        refs: all.refs.filter((_, i) => kept[i] === 1),
      };
    };
    const items = (): ItemRefs => {
      itemsRead ??= readItems();
      return itemsRead;
    };
    const members = (groupRef: number): Int32Array => {
      let out = membersRead.get(groupRef);
      if (!out) {
        out = isGroupVisible(groupRef)
          ? visibleRowsOf(view.listGroupMembers(groupRef, 0, view.countGroupMembers(groupRef)))
          : new Int32Array(0);
        membersRead.set(groupRef, out);
      }
      return out;
    };
    return {
      get itemCount() {
        return items().refs.length;
      },
      listItemRefs: (start, count) => {
        const { kinds, refs } = items();
        return {
          kinds: kinds.slice(start, start + count),
          refs: refs.slice(start, start + count),
        };
      },
      countGroupMembers: (groupRef) => members(groupRef).length,
      listGroupMembers: (groupRef, start, count) => members(groupRef).slice(start, start + count),
    };
  };

  /**
   * The order of the items of a layer and of the rows of its groups: as the tables hold it, or
   * with a filter as a viewer sees it (undefined for a layer that holds no rows)
   */
  const itemsOfLayer = (layerId: string, filter?: ItemFilter): ListedItems | undefined => {
    if (!filter) return tables.get(layerId);
    if (reads) return reads.listed(layerId);
    const view = tables.get(layerId);
    return view && listedByReading(view);
  };

  /** The IDs of the items of a layer at the positions `[start, end)` */
  const itemIdsOf = (
    layerId: string,
    start = 0,
    end = Number.POSITIVE_INFINITY,
    filter?: ItemFilter,
  ): string[] => {
    writePendingPlaces();
    const view = itemsOfLayer(layerId, filter);
    if (!view) return [];
    const total = view.itemCount;
    const from = Math.max(0, Math.min(start, total));
    const to = Math.max(from, Math.min(end, total));
    if (to === from) return [];
    const { kinds, refs } = view.listItemRefs(from, to - from);
    const out = new Array<string>(refs.length);
    for (let i = 0; i < refs.length; i++) {
      out[i] =
        (kinds[i] === ROW_ITEM ? tables.getRowId(refs[i]) : tables.getGroupId(refs[i])) ?? '';
    }
    return out;
  };

  /** The references of the rows of a group at the positions `[start, end)` */
  const memberRefsOf = (
    groupId: string,
    start = 0,
    end = Number.POSITIVE_INFINITY,
    filter?: ItemFilter,
  ): Int32Array => {
    writePendingPlaces();
    const group = store.getGroup(groupId);
    const groupRef = tables.findGroup(groupId);
    const view = group ? itemsOfLayer(group.layerId, filter) : undefined;
    if (!group || groupRef === undefined || !view) return new Int32Array(0);
    const count = view.countGroupMembers(groupRef);
    const from = Math.max(0, Math.min(start, count));
    const to = Math.max(from, Math.min(end, count));
    if (to === from) return new Int32Array(0);
    return view.listGroupMembers(groupRef, from, to - from);
  };

  const memberIdsOf = (
    groupId: string,
    start?: number,
    end?: number,
    filter?: ItemFilter,
  ): string[] =>
    Array.from(memberRefsOf(groupId, start, end, filter), (ref) => tables.getRowId(ref) ?? '');

  const countMembers = (groupId: string, filter?: ItemFilter): number => {
    writePendingPlaces();
    const group = store.getGroup(groupId);
    const groupRef = tables.findGroup(groupId);
    const view = group ? itemsOfLayer(group.layerId, filter) : undefined;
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
  const placedOf = (
    container: string,
    start: number,
    end: number,
    filter?: ItemFilter,
  ): Placed[] => {
    if (store.getGroup(container)) {
      const refs = memberRefsOf(container, start, end, filter);
      if (refs.length === 0) return [];
      const keys = tables.readValues(refs, ['orderKey']).fields.get('orderKey') ?? [];
      return Array.from(refs, (ref, i) => ({
        id: tables.getRowId(ref) ?? '',
        key: keys[i] as string,
      }));
    }
    const ids = itemIdsOf(container, start, end, filter);
    return ids.map((id) => ({ id, key: itemKeyOf(id) ?? '' }));
  };

  const countOf = (container: string, filter?: ItemFilter): number => {
    writePendingPlaces();
    return store.getGroup(container)
      ? countMembers(container, filter)
      : (itemsOfLayer(container, filter)?.itemCount ?? 0);
  };

  /**
   * The position of an item in its container, by its key (-1 when it is not there): the order
   * with a filter keeps the order of the keys, so it is searched alike
   */
  const positionOf = (container: string, item: Placed, filter?: ItemFilter): number => {
    let lo = 0;
    let hi = countOf(container, filter);
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const at = placedOf(container, mid, mid + 1, filter)[0];
      if (!at) return -1;
      const order = comparePlaced(at, item);
      if (order === 0) return mid;
      if (order < 0) lo = mid + 1;
      else hi = mid;
    }
    return -1;
  };

  /**
   * Where an item is now, by its key (see `DocumentPlaces.getItemPosition`). With a filter, an
   * item it leaves out is told by its own visibility and its group's, before its key is searched
   */
  const getItemPosition = (id: string, filter?: ItemFilter): ItemPosition | undefined => {
    if (typeof id !== 'string') return undefined;
    writePendingPlaces();
    const group = store.getGroup(id);
    if (group) {
      if (filter && group.visible === false) return undefined;
      const index = positionOf(group.layerId, { id, key: group.orderKey }, filter);
      return index < 0 ? undefined : { containerId: group.layerId, index };
    }
    const ref = tables.getRowRef(id);
    if (ref === undefined) return undefined;
    const fields = tables.readValues(
      Int32Array.of(ref),
      filter ? ['parent', 'orderKey', 'visible'] : ['parent', 'orderKey'],
    ).fields;
    const containerId = String(fields.get('parent')?.[0]);
    if (filter) {
      if (fields.get('visible')?.[0] === false) return undefined;
      if (store.getGroup(containerId)?.visible === false) return undefined;
    }
    const key = String(fields.get('orderKey')?.[0] ?? '');
    const index = positionOf(containerId, { id, key }, filter);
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
    countItems: (layerId: string, filter?: ItemFilter): number => {
      writePendingPlaces();
      return itemsOfLayer(layerId, filter)?.itemCount ?? 0;
    },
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
