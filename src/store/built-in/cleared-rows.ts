// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows the clears of an operation took out, as bits to find a row by its reference: so that
 * the rows of an operation that ended are looked up in those of the operations under way with
 * work that is that of the rows of each, not of the one times the other (see `forgetDeleted` of
 * `changes.ts`)
 *
 * @internal
 */

import { countWork, type WorkCounts } from '../../shared/work-counts.js';

/**
 * The rows of the lists of an operation, as bits from the least reference: `lists` is how many of
 * its lists they hold
 *
 * @internal
 */
export interface ClearedBits {
  readonly bits: Uint32Array;
  readonly least: number;
  readonly lists: number;
}

/** Whether the bits hold a row */
function hasBit({ bits, least }: ClearedBits, ref: number): boolean {
  const at = ref - least;
  return at >= 0 && at >>> 5 < bits.length && (bits[at >>> 5] & (1 << (at & 31))) !== 0;
}

/**
 * The bits of the rows of the lists of an operation: those made before (`held`) as they are while
 * no list was added, grown with the lists added since otherwise
 */
function clearedBitsOf(
  held: ClearedBits | undefined,
  lists: readonly Int32Array[],
  counts: WorkCounts,
): ClearedBits {
  if (held && held.lists === lists.length) return held;
  const start = held ? held.lists : 0;
  let least = held ? held.least : Number.POSITIVE_INFINITY;
  let most = held ? held.least + held.bits.length * 32 - 1 : Number.NEGATIVE_INFINITY;
  for (let k = start; k < lists.length; k++) {
    for (const ref of lists[k]) {
      if (ref < least) least = ref;
      if (ref > most) most = ref;
    }
  }
  if (least > most) return { bits: new Uint32Array(0), least: 0, lists: lists.length };
  const bits = new Uint32Array(((most - least) >>> 5) + 1);
  if (held && held.least === least) {
    bits.set(held.bits);
  } else if (held) {
    // The bits made before, moved to the least reference now
    for (let at = 0; at < held.bits.length * 32; at++) {
      if ((held.bits[at >>> 5] & (1 << (at & 31))) === 0) continue;
      const to = held.least + at - least;
      bits[to >>> 5] |= 1 << (to & 31);
    }
  }
  for (let k = start; k < lists.length; k++) {
    for (const ref of lists[k]) {
      const at = ref - least;
      bits[at >>> 5] |= 1 << (at & 31);
    }
    countWork(counts, 'rowsTouched', lists[k].length);
  }
  return { bits, least, lists: lists.length };
}

/** The rows of a list that none of the bits holds, in its order (the list itself for none) */
function rowsNotIn(held: readonly ClearedBits[], list: Int32Array, counts: WorkCounts): Int32Array {
  if (held.length === 0 || list.length === 0) return list;
  const out = new Int32Array(list.length);
  let count = 0;
  for (let i = 0; i < list.length; i++) {
    const ref = list[i];
    if (!held.some((bits) => hasBit(bits, ref))) out[count++] = ref;
  }
  countWork(counts, 'rowsTouched', list.length);
  return count === list.length ? list : out.slice(0, count);
}

/** What `rowsNotClearedOfOpen` reads of the transactions of a Store */
interface ClearedOperations {
  readonly cleared: ReadonlyMap<number, readonly Int32Array[]>;
  readonly clearedBits: Map<number, ClearedBits>;
  readonly openOperations: ReadonlySet<number>;
  readonly counts: WorkCounts;
}

/**
 * The rows of a list but those the clears of the operations under way took out: each operation
 * looked in through its bits, made once and grown with its lists added since
 *
 * @internal
 */
export function rowsNotClearedOfOpen(changes: ClearedOperations, list: Int32Array): Int32Array {
  const open: ClearedBits[] = [];
  for (const [operationId, lists] of changes.cleared) {
    if (!changes.openOperations.has(operationId)) continue;
    const bits = clearedBitsOf(changes.clearedBits.get(operationId), lists, changes.counts);
    changes.clearedBits.set(operationId, bits);
    open.push(bits);
  }
  return rowsNotIn(open, list, changes.counts);
}
