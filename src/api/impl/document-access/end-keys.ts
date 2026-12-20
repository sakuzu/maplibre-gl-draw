// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The keys of the back and the front of the containers (layers and groups), kept so that a
 * feature created at the front does not read the order, and the keys new items take at a place
 */

import { compareKeys } from '../../../store/built-in/order-keys.js';
import type { Store as RowStore, RowValues } from '../../../store/built-in/types.js';
import type { CreatedPlace } from '../../../store/document-access.js';
import { keysBetween } from './order.js';
import type { OrderReads } from './order-reads.js';

/** The keys of the ends of the containers (see the head of the file) */
export function createEndKeys(store: RowStore, order: OrderReads) {
  const { countOf, placedOf, itemKeyOf, containerOfItem, positionOf } = order;

  /**
   * The keys of the back and the front of the containers (layers and groups), as the layer last
   * read or wrote them, so that a feature created at the front does not read the order: updated
   * by the writes of the layer, and forgotten when a change written to the Store directly
   * creates, deletes or moves rows of the container, or writes their keys
   */
  const endKeys = new Map<string, { back: string | undefined; front: string | undefined }>();

  /** The keys of the ends of a container, read once until they are forgotten */
  const endKeysOf = (
    container: string,
  ): { back: string | undefined; front: string | undefined } => {
    let known = endKeys.get(container);
    if (!known) {
      const count = countOf(container);
      known =
        count === 0
          ? { back: undefined, front: undefined }
          : {
              back: placedOf(container, 0, 1)[0]?.key,
              front: placedOf(container, count - 1, count)[0]?.key,
            };
      endKeys.set(container, known);
    }
    return known;
  };

  /** A new item takes this key at the front of a container */
  const frontTaken = (container: string, key: string): void => {
    const known = endKeys.get(container);
    if (!known) return;
    known.front = key;
    if (known.back === undefined) known.back = key;
  };

  /** A new item takes this key somewhere in a container: the ends move when it is beyond them */
  const keyTaken = (container: string, key: string): void => {
    const known = endKeys.get(container);
    if (!known) return;
    if (known.front === undefined || compareKeys(key, known.front) > 0) known.front = key;
    if (known.back === undefined || compareKeys(key, known.back) < 0) known.back = key;
  };

  /** Forgets the keys of the ends of the containers, after a write of the places of items */
  const placesWritten = (): void => {
    endKeys.clear();
  };

  /**
   * Whether a key is that of an end of a container, as the keys of its ends are kept: true for a
   * key that is not known (undefined), false for a container whose ends are not kept
   */
  const isEndKey = (container: string, key: string | undefined): boolean => {
    const known = endKeys.get(container);
    if (!known) return false;
    return key === undefined || key === known.front || key === known.back;
  };

  /**
   * Whether the rows of a layer a change written to the Store directly deleted leave the ends
   * kept where they are: each is read from its values before the change (its container and its
   * key), and none is an end of its container
   */
  const deletedAwayFromEnds = (rows: Int32Array, before: RowValues | undefined): boolean => {
    const parents = before?.fields.get('parent');
    const keys = before?.fields.get('orderKey');
    if (!before || !parents || !keys) return false;
    const at = new Map<number, number>();
    for (let i = 0; i < before.rows.length; i++) at.set(before.rows[i], i);
    for (const ref of rows) {
      const i = at.get(ref);
      const key = i === undefined ? undefined : keys[i];
      if (i === undefined || typeof key !== 'string') return false;
      if (isEndKey(String(parents[i]), key)) return false;
    }
    return true;
  };

  /** The key of the front of a container */
  const tailKeyOf = (container: string): string =>
    keysBetween(endKeysOf(container).front, undefined, 1)[0];

  /**
   * The key a new item takes at a place of a container: just in front of an item of the container
   * (between it and the item in front of it), the key of the order an item has in its own
   * container (at the front when the item is not in the container), or the key given
   */
  const keyOfPlace = (container: string, place: CreatedPlace): string => {
    if ('key' in place) return place.key;
    if ('keyOf' in place) return itemKeyOf(place.keyOf) ?? tailKeyOf(container);
    return keysInFrontOf(container, place.inFrontOf, 1)[0];
  };

  /** The keys of new items just in front of an item of a container, from the back to the front */
  const keysInFrontOf = (container: string, itemId: string, count: number): string[] => {
    const key = containerOfItem(itemId) === container ? itemKeyOf(itemId) : undefined;
    if (key === undefined) return keysBetween(endKeysOf(container).front, undefined, count);
    const at = positionOf(container, { id: itemId, key });
    const above = at < 0 ? undefined : placedOf(container, at + 1, at + 2)[0]?.key;
    return keysBetween(key, above, count);
  };

  /** Forgets the keys of the ends of a layer and of its groups (and of the groups gone) */
  const forgetLayer = (layerId: string): void => {
    for (const container of [...endKeys.keys()]) {
      if (container === layerId) endKeys.delete(container);
      else {
        const group = store.getGroup(container);
        if (!group || group.layerId === layerId) endKeys.delete(container);
      }
    }
  };

  return {
    /** The key of the front of a container, as the keys of its ends are kept (see `endKeysOf`) */
    frontKeyOf: (container: string): string | undefined => endKeysOf(container).front,
    frontTaken,
    keyTaken,
    placesWritten,
    isEndKey,
    deletedAwayFromEnds,
    tailKeyOf,
    keyOfPlace,
    keysInFrontOf,
    forgetLayer,
    /** Whether the keys of the ends of a container are kept */
    has: (container: string): boolean => endKeys.has(container),
    /** Forgets the keys of the ends of a container */
    forget: (container: string): void => {
      endKeys.delete(container);
    },
  };
}

/** The keys of the ends of the containers (see `createEndKeys`) */
export type EndKeys = ReturnType<typeof createEndKeys>;
