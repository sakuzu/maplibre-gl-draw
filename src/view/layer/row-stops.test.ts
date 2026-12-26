// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the drawing of a run of rows that stops before some of them
 */

import { describe, expect, it } from 'vitest';
import { drawThroughStops, passStops } from './row-stops.js';

const at = (...rows: number[]) => rows.map((row, i) => ({ index: i + 1, row }));

function drawn(rows: number[], from: number, to: number): string[] {
  const log: string[] = [];
  drawThroughStops(
    at(...rows),
    from,
    to,
    (a, b) => log.push(`${a}-${b}`),
    ({ row }) => log.push(`stop ${row}`),
  );
  return log;
}

describe('drawThroughStops', () => {
  it('draws a run without a stop in one go', () => {
    expect(drawn([], 2, 8)).toEqual(['2-8']);
    expect(drawn([], 2, 2)).toEqual([]);
  });

  it('stops before the rows inside the run', () => {
    expect(drawn([4, 6], 2, 8)).toEqual(['2-4', 'stop 4', '4-6', 'stop 6', '6-8']);
  });

  it('makes the stops before the run, and that of its first row, before it draws', () => {
    expect(drawn([0, 2], 2, 8)).toEqual(['stop 0', 'stop 2', '2-8']);
  });

  it('leaves the stops from its end on', () => {
    expect(drawn([8, 9], 2, 8)).toEqual(['2-8']);
  });

  it('draws nothing between two stops at one row', () => {
    expect(drawn([4, 4], 2, 8)).toEqual(['2-4', 'stop 4', 'stop 4', '4-8']);
  });
});

describe('passStops', () => {
  it('makes the stops before a row', () => {
    const made: number[] = [];
    passStops(at(1, 3, 5), 5, ({ row }) => made.push(row));
    expect(made).toEqual([1, 3]);
  });
});
