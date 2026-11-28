// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The keys of the order of the items of the containers (layers and groups) */

import { compareKeys, createOrderKeyBetween } from '../../../store/built-in/order-keys.js';

/** The kind of an item of a layer: a row, or a group */
export const ROW_ITEM = 0;

/**
 * The keys of `count` items between two keys (undefined for no bound), in order: halved from
 * the middle, so that many keys between two stay short
 */
export function keysBetween(
  below: string | undefined,
  above: string | undefined,
  count: number,
): string[] {
  const out = new Array<string>(count);
  const between = (lo: string | undefined, hi: string | undefined): string => {
    try {
      return createOrderKeyBetween(lo, hi);
    } catch {
      // Two items with the same key around the place (written so from elsewhere): after the one
      // behind
      return createOrderKeyBetween(lo, undefined);
    }
  };
  if (above === undefined) {
    let last = below;
    for (let i = 0; i < count; i++) {
      last = between(last, undefined);
      out[i] = last;
    }
    return out;
  }
  const fill = (from: number, to: number, lo: string | undefined, hi: string | undefined): void => {
    if (from >= to) return;
    const middle = (from + to) >> 1;
    const key = between(lo, hi);
    out[middle] = key;
    fill(from, middle, lo, key);
    fill(middle + 1, to, key, hi);
  };
  fill(0, count, below, above);
  return out;
}

/** An item of an order: its key, and its ID, which orders the items of the same key */
export interface Placed {
  readonly id: string;
  readonly key: string;
}

/** The order of two placed items */
export function comparePlaced(a: Placed, b: Placed): number {
  return compareKeys(a.key, b.key) || compareKeys(a.id, b.id);
}
