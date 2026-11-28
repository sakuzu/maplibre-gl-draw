// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** Where the rows a change placed or deleted were before it, and what it moved, as columns */

import { compareKeys } from '../../../store/built-in/order-keys.js';
import type { ItemPosition } from '../../../store/document-access.js';
import type { Placed } from './order.js';

/**
 * Where the rows a change placed or deleted were before it, as columns (no object per row): each
 * row once, with the container and the key it had before the first write of the change that
 * placed it, and whether the change deleted it
 */
export interface RowPlaces {
  /** By the reference of a row, its position in the columns */
  readonly at: Map<number, number>;
  readonly refs: number[];
  /** The IDs of the rows, read while they are there */
  readonly ids: string[];
  readonly containers: string[];
  readonly keys: string[];
  /** 1 for a row the change deleted */
  readonly gone: number[];
}

export function newRowPlaces(): RowPlaces {
  return { at: new Map(), refs: [], ids: [], containers: [], keys: [], gone: [] };
}

/** Notes where a row was before a change, unless an earlier write of the change noted it */
export function notePlaceBefore(
  places: RowPlaces,
  ref: number,
  id: string,
  container: string,
  key: string,
  gone = false,
): void {
  const known = places.at.get(ref);
  if (known !== undefined) {
    if (gone) places.gone[known] = 1;
    return;
  }
  places.at.set(ref, places.refs.length);
  places.refs.push(ref);
  places.ids.push(id);
  places.containers.push(container);
  places.keys.push(key);
  places.gone.push(gone ? 1 : 0);
}

/** Adds the places of a later part of a change to those of the earlier parts */
export function mergeRowPlaces(target: RowPlaces, from: RowPlaces): void {
  for (let i = 0; i < from.refs.length; i++) {
    const gone = from.gone[i] === 1;
    notePlaceBefore(target, from.refs[i], from.ids[i], from.containers[i], from.keys[i], gone);
  }
}

/**
 * The items a change put in each container and took out of it, by container: those that came in
 * with their keys now, those that went out with their keys before (an item that took another key
 * in its container is in both). Each list is a pair of columns, sorted when it is first read
 */
export interface MoveIndex {
  readonly entered: Map<string, PlacedColumns>;
  readonly left: Map<string, PlacedColumns>;
}

/** Placed items as two columns, sorted by `comparePlaced` once `sorted` is true */
export interface PlacedColumns {
  ids: string[];
  keys: string[];
  sorted: boolean;
}

/** Adds an item to the columns of a container */
export function addPlaced(
  lists: Map<string, PlacedColumns>,
  container: string,
  id: string,
  key: string,
) {
  const list = lists.get(container);
  if (list) {
    list.ids.push(id);
    list.keys.push(key);
  } else {
    lists.set(container, { ids: [id], keys: [key], sorted: false });
  }
}

/** The number of the items of the columns behind an item (sorting the columns first) */
export function countBehind(list: PlacedColumns | undefined, item: Placed): number {
  if (!list) return 0;
  if (!list.sorted) {
    const order = Array.from(list.ids, (_, i) => i);
    order.sort(
      (a, b) => compareKeys(list.keys[a], list.keys[b]) || compareKeys(list.ids[a], list.ids[b]),
    );
    list.ids = order.map((i) => list.ids[i]);
    list.keys = order.map((i) => list.keys[i]);
    list.sorted = true;
  }
  let lo = 0;
  let hi = list.ids.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const order = compareKeys(list.keys[mid], item.key) || compareKeys(list.ids[mid], item.id);
    if (order < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The positions before and after of the items a change moved, by ID */
export interface FixedMoves {
  readonly before: Map<string, ItemPosition | undefined>;
  readonly after: Map<string, ItemPosition | undefined>;
}
