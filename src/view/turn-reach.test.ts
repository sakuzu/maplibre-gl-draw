// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The turns a copy of the world may draw a chunk on (`turnReach`), and that nothing counts or
 * chooses past them, however wide the box of the chunk is
 */

import { describe, expect, it } from 'vitest';
import { runClock } from '../test-support/clock.js';
import {
  addBoxTurns,
  addRegionTurns,
  addUnboundedTurns,
  orderTurns,
} from './layer/table-view-turns.js';
import { rangeRebasedOrigin } from './shaders/retained-origin.js';
import type { InverseRegion } from './sketch/drawn-inverse.js';
import { copyShares, turnReach, type ViewRange } from './viewport.js';

// It takes the time of the machine
runClock();

/** A frame of the flat map with a view narrower than the world */
function viewOf(west: number, east: number): ViewRange {
  return {
    west,
    east,
    south: -1,
    north: 1,
    center: Math.fround((west + east) / 2),
    mode: 'copies',
    box: { minX: west, minY: -1, maxX: east, maxY: 1 },
  };
}

const WORLD: ViewRange = {
  west: -180,
  east: 180,
  south: -80,
  north: 80,
  center: 0,
  mode: 'once',
  box: { minX: -180, minY: -80, maxX: 180, maxY: 80 },
};

describe('the turns a chunk may be drawn on', () => {
  it('are 8 about the turn of the copy of the pass', () => {
    const alone = viewOf(10, 12);
    expect(copyShares(alone).map(({ shift }) => shift)).toEqual([0]);
    expect(turnReach(alone, 0)).toEqual([-3, 4]);
    expect(turnReach(viewOf(370, 372), 360)).toEqual([-2, 5]);
    expect(turnReach(viewOf(-372, -370), -360)).toEqual([-4, 3]);
    const across = viewOf(179, 181);
    expect(turnReach(across, 0)).toEqual([-3, 4]);
    expect(turnReach(across, 360)).toEqual([-2, 5]);
  });

  it('are those of every copy in view without a shift', () => {
    expect(turnReach(viewOf(10, 12))).toEqual([-3, 4]);
    expect(turnReach(viewOf(370, 372))).toEqual([-2, 5]);
    expect(turnReach(viewOf(179, 181))).toEqual([-3, 5]);
    expect(turnReach(viewOf(-181, -179))).toEqual([-4, 4]);
  });

  it('are those of the stored copy on a frame drawn once', () => {
    expect(turnReach(WORLD)).toEqual([-3, 4]);
    expect(turnReach(WORLD, 0)).toEqual([-3, 4]);
  });
});

describe('a box that is many turns wide', () => {
  const box = [-2e7, -1, 2e7, 1];
  const region = {
    margin: 0,
    box: { minX: -1, minY: -1, maxX: 1, maxY: 1 },
  } as unknown as InverseRegion;

  for (const [west, east] of [
    [10, 12],
    [370, 372],
    [179, 181],
    [-181, -179],
  ]) {
    it(`is counted within the reach of each copy alone: ${west} to ${east}`, () => {
      const range = viewOf(west, east);
      for (const { shift } of copyShares(range)) {
        const reach = turnReach(range, shift);
        const all = Array.from({ length: 8 }, (_, i) => shift / 360 - 3 + i);
        const counted: number[] = [];
        addBoxTurns(box, range, shift, reach, counted);
        expect(counted).toEqual(all);
        const moved: number[] = [];
        addRegionTurns(region, 0, 0, [west, -1, east, 1], box, shift, reach, moved);
        orderTurns(moved);
        expect(moved).toEqual(all);
        const anywhere: number[] = [];
        addUnboundedTurns(box, range, 0, reach, anywhere);
        expect(anywhere).toEqual(all);
      }
    });
  }

  it('has its origin chosen from the turns within the reach alone', () => {
    // The view parts the same way on every turn. Counted without the reach, the parts would be
    // those of millions of turns, and the one with the least error the one of the origin, 1e8
    // degrees off; within it the turn 4, the nearest to it, is taken
    const range = viewOf(10, 12);
    const packed = {
      packedBounds: Float64Array.of(-5e8, -1, 5e8, 1),
      partHalfWidth: 5e8,
    };
    const began = performance.now();
    const chosen = rangeRebasedOrigin([-1e8, 0], packed, [-5e8, -1, 5e8, 1], range, 18);
    expect(performance.now() - began).toBeLessThan(1_000);
    // (near the middle of the extent, on the place in view)
    expect(chosen?.[0]).toBeCloseTo(11, 6);
  });
});
