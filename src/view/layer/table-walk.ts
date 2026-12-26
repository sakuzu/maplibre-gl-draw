// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The order a row group of a layer is drawn in: its chunks, the rows of the parts of the delta at
 * their places among its rows, and the stops where the painting of the drape goes on
 *
 * The rows the drape paints are in no chunk, so a stop may come between two chunks, or in a group
 * without a chunk, and so may the rows of the delta:
 *
 * - the stops up to a row are made before the row is drawn
 * - before the rows of the delta that come before the row `at`, the stops before `at` are made. A
 *   stop at `at` itself comes after them
 * - the stops of a group left at its end are made there
 */

import type { DeltaInsert, DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { InsideStop } from './drape-sections.js';
import { drawThroughStops, passStops, type RowStop } from './row-stops.js';
import {
  type GroupCache,
  type LayerCache,
  newGroupCache,
  type TableChunk,
} from './table-group-cache.js';

/** What a layer is walked with */
export interface TableWalkHost {
  /** Draws rows of a chunk */
  readonly drawRange: (set: GroupCache, chunk: TableChunk, from: number, to: number) => void;
  /** Draws rows from their features, those the drape does not paint */
  readonly drawOnes: (set: GroupCache, from: number, to: number) => void;
  /** Records rows drawn from their features in the place of a chunk */
  readonly record: (set: GroupCache, from: number, to: number) => void;
  /** Goes on with the painting of the drape */
  readonly stop: (at: RowStop) => void;
}

/** The stops of a layer, by the row group (or the part of the delta) their rows are in now */
export type TableStops = ReadonlyMap<RowGroup, readonly RowStop[]>;

const NO_STOPS: readonly RowStop[] = Object.freeze([]);

/**
 * Finds the rows of the stops of a layer
 *
 * They are found each time the layer is drawn: a row written goes into the delta, and the next
 * version of its group is swapped in between two frames. A stop whose row is gone is left out.
 */
export function tableStopsOf(
  stops: readonly InsideStop[],
  reader: Pick<DrawnRows, 'refOfId' | 'placeOf'>,
  layerId: string,
): TableStops {
  const byGroup = new Map<RowGroup, RowStop[]>();
  for (const { index, before } of stops) {
    const ref = reader.refOfId(String(before));
    const place = ref === undefined ? undefined : reader.placeOf(ref);
    if (place?.layerId !== layerId) continue;
    const held = byGroup.get(place.group);
    if (held) held.push({ index, row: place.row });
    else byGroup.set(place.group, [{ index, row: place.row }]);
  }
  for (const held of byGroup.values()) held.sort((a, b) => a.row - b.row);
  return byGroup;
}

/**
 * Draws a row group
 *
 * @param set What is kept for the group (undefined: nothing of it is drawn yet)
 * @param chunks Its chunks, in their order
 * @param inserts The rows of the delta among its rows, in their order
 */
export function walkGroup(
  cache: LayerCache,
  group: RowGroup,
  set: GroupCache | undefined,
  chunks: readonly TableChunk[],
  inserts: readonly DeltaInsert[],
  stops: TableStops,
  host: TableWalkHost,
): void {
  const own = stops.get(group) ?? NO_STOPS;
  let next = 0;
  const insertNext = (): void => {
    const insert = inserts[next++];
    passStops(own, insert.at, host.stop);
    walkInsert(cache, insert, stops, host);
  };
  for (const chunk of set ? chunks : []) {
    const { from, to } = chunk.range;
    const draw = (a: number, b: number): void => host.drawRange(set as GroupCache, chunk, a, b);
    while (next < inserts.length && inserts[next].at <= from) insertNext();
    let at = from;
    while (next < inserts.length && inserts[next].at < to) {
      const { at: until } = inserts[next];
      drawThroughStops(own, at, until, draw, host.stop);
      at = until;
      insertNext();
    }
    drawThroughStops(own, at, to, draw, host.stop);
  }
  while (next < inserts.length) insertNext();
  passStops(own, Number.POSITIVE_INFINITY, host.stop);
}

/** Draws rows read outside the row groups at their place */
export function walkInsert(
  cache: LayerCache,
  insert: DeltaInsert,
  stops: TableStops,
  host: TableWalkHost,
): void {
  const { from, to } = insert;
  // The other rows of the part are drawn at other places
  const own = (stops.get(insert.rows) ?? NO_STOPS).filter(({ row }) => from <= row && row < to);
  const set = cache.extras.get(insert.rows);
  if (!set) {
    // Not packed yet (it is before the next frame)
    const part = newGroupCache(insert.rows, cache);
    drawThroughStops(own, from, to, (a, b) => host.drawOnes(part, a, b), host.stop);
    return;
  }
  for (const chunk of set.chunks ?? []) {
    const start = Math.max(from, chunk.range.from);
    const end = Math.min(to, chunk.range.to);
    if (end <= start) continue;
    const built = chunk.type === 'immediate' || chunk.batches !== null;
    const draw = (a: number, b: number): void => {
      if (built) {
        host.drawRange(set, chunk, a, b);
        return;
      }
      host.drawOnes(set, a, b);
      host.record(set, a, b);
    };
    drawThroughStops(own, start, end, draw, host.stop);
  }
  passStops(own, to, host.stop);
}
