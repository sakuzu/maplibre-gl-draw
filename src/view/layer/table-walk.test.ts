// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the order a row group is drawn in: its chunks, the rows of the delta and the stops
 * where the painting of the drape goes on
 */

import { describe, expect, it } from 'vitest';
import type { DeltaInsert, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { RowStop } from './row-stops.js';
import type { GroupCache, LayerCache, TableChunk } from './table-group-cache.js';
import { tableStopsOf, walkGroup, walkInsert } from './table-walk.js';

const groupOf = (name: string, length = 10) => ({ name, data: { length } }) as unknown as RowGroup;
const nameOf = (group: RowGroup) => (group as unknown as { name: string }).name;
const chunk = (from: number, to: number, built = true) =>
  ({ type: 'rows', range: { from, to }, batches: built ? {} : null }) as unknown as TableChunk;
const cached = (group: RowGroup, ...chunks: TableChunk[]) =>
  ({ group, chunks }) as unknown as GroupCache;

const MAIN = groupOf('main');
const PART = groupOf('part');

const insertAt = (at: number, from: number, to: number): DeltaInsert => ({
  group: 0,
  at,
  rows: PART,
  from,
  to,
});

/** A layer whose main group and part of the delta have chunks, and what a walk of it does */
function walked({
  chunks = [] as TableChunk[],
  part = [chunk(0, 10)] as TableChunk[] | null,
  inserts = [] as DeltaInsert[],
  stops = {} as { main?: number[]; part?: number[] },
  kept = true,
}): string[] {
  const log: string[] = [];
  // A stop made again does nothing
  const made = new Set<RowStop>();
  const cache = {
    extras: new Map(part ? [[PART, cached(PART, ...part)]] : []),
  } as unknown as LayerCache;
  const rowStops = (rows: number[] = []): RowStop[] => rows.map((row, i) => ({ index: i, row }));
  const say = (what: string) => (set: GroupCache, a: number, b: number) =>
    log.push(`${what} ${nameOf(set.group)} ${a}-${b}`);
  walkGroup(
    cache,
    MAIN,
    kept ? cached(MAIN, ...chunks) : undefined,
    chunks,
    inserts,
    new Map([
      [MAIN, rowStops(stops.main)],
      [PART, rowStops(stops.part)],
    ]),
    {
      drawRange: (set, _chunk, a, b) => say('draw')(set, a, b),
      drawOnes: say('ones'),
      record: say('record'),
      stop: (at) => {
        if (!made.has(at)) log.push(`stop ${at.row}`);
        made.add(at);
      },
    },
  );
  return log;
}

describe('the walk of a row group', () => {
  it('draws its chunks with the rows of the delta at their places', () => {
    const inserts = [insertAt(0, 0, 1), insertAt(3, 1, 2), insertAt(6, 2, 3), insertAt(10, 3, 4)];
    expect(walked({ chunks: [chunk(0, 5), chunk(6, 8)], inserts })).toEqual([
      'draw part 0-1',
      'draw main 0-3',
      'draw part 1-2',
      'draw main 3-5',
      'draw part 2-3',
      'draw main 6-8',
      'draw part 3-4',
    ]);
  });

  it('stops inside a chunk, between two and after the last', () => {
    expect(walked({ chunks: [chunk(0, 4), chunk(6, 8)], stops: { main: [2, 5, 9] } })).toEqual([
      'draw main 0-2',
      'stop 2',
      'draw main 2-4',
      'stop 5',
      'draw main 6-8',
      'stop 9',
    ]);
  });

  it('stops in a group without a chunk, and in one nothing is kept of', () => {
    expect(walked({ stops: { main: [3] } })).toEqual(['stop 3']);
    expect(walked({ stops: { main: [3] }, kept: false })).toEqual(['stop 3']);
  });

  it('makes the stops before the place of the rows of the delta before them', () => {
    // A point added after the last area of a group of areas, and after an area over a circle
    const inserts = [insertAt(10, 0, 1)];
    expect(walked({ inserts, stops: { main: [4] } })).toEqual(['stop 4', 'draw part 0-1']);
    const chunks = [chunk(0, 1)];
    expect(walked({ chunks, inserts, stops: { main: [1] } })).toEqual([
      'draw main 0-1',
      'stop 1',
      'draw part 0-1',
    ]);
  });

  it('makes a stop at the place itself after the rows of the delta', () => {
    const inserts = [insertAt(5, 0, 1)];
    expect(walked({ chunks: [chunk(0, 8)], inserts, stops: { main: [5] } })).toEqual([
      'draw main 0-5',
      'draw part 0-1',
      'stop 5',
      'draw main 5-8',
    ]);
  });

  it('makes only the stops of the rows drawn there of a part of the delta', () => {
    const inserts = [insertAt(2, 0, 3), insertAt(5, 3, 6)];
    expect(walked({ inserts, stops: { part: [1, 4] } })).toEqual([
      'draw part 0-1',
      'stop 1',
      'draw part 1-3',
      'draw part 3-4',
      'stop 4',
      'draw part 4-6',
    ]);
    // Areas alone: the part has no chunk
    expect(walked({ part: [], inserts, stops: { part: [1, 4] } })).toEqual(['stop 1', 'stop 4']);
  });

  it('draws rows of the delta not packed, or not built, from their features', () => {
    const inserts = [insertAt(0, 0, 4)];
    expect(walked({ part: null, inserts, stops: { part: [2] } })).toEqual([
      'ones part 0-2',
      'stop 2',
      'ones part 2-4',
    ]);
    expect(walked({ part: [chunk(0, 3, false)], inserts })).toEqual([
      'ones part 0-3',
      'record part 0-3',
    ]);
  });
});

it('the rows of a layer without groups are drawn as those of the delta', () => {
  const log: string[] = [];
  const cache = { extras: new Map([[PART, cached(PART, chunk(0, 4))]]) } as unknown as LayerCache;
  walkInsert(
    cache,
    { ...insertAt(0, 0, 4), group: -1 },
    new Map([[PART, [{ index: 1, row: 2 }]]]),
    {
      drawRange: (_set, _chunk, a, b) => log.push(`${a}-${b}`),
      drawOnes: () => {},
      record: () => {},
      stop: ({ row }) => log.push(`stop ${row}`),
    },
  );
  expect(log).toEqual(['0-2', 'stop 2', '2-4', 'stop 2']);
});

describe('the stops of a layer', () => {
  it('are at the rows of their features now, those of rows gone or elsewhere left out', () => {
    const places = [
      { group: MAIN, row: 7, layerId: 'a' },
      { group: PART, row: 2, layerId: 'a' },
      { group: MAIN, row: 3, layerId: 'a' },
      { group: MAIN, row: 1, layerId: 'b' },
    ];
    const reader = {
      refOfId: (id: string) => (id === 'gone' ? undefined : Number(id)),
      placeOf: (ref: number) => places[ref],
    };
    const inside = ['0', '1', '2', '3', 'gone', '9'].map((before, index) => ({ index, before }));
    expect([...tableStopsOf(inside, reader, 'a')]).toEqual([
      [
        MAIN,
        [
          { index: 2, row: 3 },
          { index: 0, row: 7 },
        ],
      ],
      [PART, [{ index: 1, row: 2 }]],
    ]);
  });
});
