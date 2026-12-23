// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The turns a box brings into a view (`table-view-turns.ts`): those of its place, those of its rows
 * moved by a set, those of rows that may be moved anywhere, and their order
 */

import { describe, expect, it } from 'vitest';
import type { BBox } from '../../geometry/types.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { inverseRegion, movedFeatures } from '../sketch/drawn-inverse.js';
import { turnReach, type ViewRange } from '../viewport.js';
import { addBoxTurns, addRegionTurns, addUnboundedTurns, orderTurns } from './table-view-turns.js';

/** A frame of the flat map with a view narrower than the world */
function viewOf(west: number, east: number, south = -1, north = 1): ViewRange {
  return {
    west,
    east,
    south,
    north,
    center: Math.fround((west + east) / 2),
    mode: 'copies',
    box: { minX: west, minY: south, maxX: east, maxY: north },
  };
}

/** The view across the antimeridian */
const ACROSS = viewOf(179, 181);

function boxTurns(box: BBox, range: ViewRange, shift?: number): number[] {
  const out: number[] = [];
  addBoxTurns(box, range, shift, turnReach(range, shift), out);
  return out;
}

describe('the turns of the place of a box', () => {
  it('are those of the part of the view the copy draws', () => {
    // Stored just west of the line, and just east of it
    expect(boxTurns([179.5, 0, 179.6, 0], ACROSS, 0)).toEqual([0]);
    expect(boxTurns([179.5, 0, 179.6, 0], ACROSS, 360)).toEqual([]);
    expect(boxTurns([-179.6, 0, -179.5, 0], ACROSS, 0)).toEqual([]);
    expect(boxTurns([-179.6, 0, -179.5, 0], ACROSS, 360)).toEqual([1]);
    // Packed over the line: each draws its part
    expect(boxTurns([179.5, 0, 180.5, 0], ACROSS, 0)).toEqual([0]);
    expect(boxTurns([179.5, 0, 180.5, 0], ACROSS, 360)).toEqual([0]);
    // As wide as the world and more: on the two turns of one part
    expect(boxTurns([-180.5, 0, 180.5, 0], ACROSS, 360)).toEqual([0, 1]);
    // Without a shift, those of the whole view
    expect(boxTurns([179.5, 0, 179.6, 0], ACROSS)).toEqual([0]);
    expect(boxTurns([-179.6, 0, -179.5, 0], ACROSS)).toEqual([1]);
    expect(boxTurns([178, 0, 178.5, 0], ACROSS)).toEqual([]);
  });

  it('are counted by the copy east of the line for a box that ends on it, or just west of it', () => {
    for (const east of [180, 180 - 1e-7]) {
      expect(boxTurns([179.5, 0, east, 0], ACROSS, 0)).toEqual([0]);
      expect(boxTurns([179.5, 0, east, 0], ACROSS, 360)).toEqual([0]);
    }
    expect(boxTurns([179.5, 0, 180 - 1e-4, 0], ACROSS, 360)).toEqual([]);
    // A box that begins on the line is of the copy east of it alone
    expect(boxTurns([180, 0, 180.5, 0], ACROSS, 0)).toEqual([]);
    expect(boxTurns([180, 0, 180.5, 0], ACROSS, 360)).toEqual([0]);
  });

  it('are none out of the latitudes of the view', () => {
    expect(boxTurns([179.5, 2, 179.6, 3], ACROSS, 0)).toEqual([]);
    expect(boxTurns([179.5, 2, 179.6, 3], ACROSS)).toEqual([]);
  });

  it('are none for a copy not in view', () => {
    expect(boxTurns([-180, 0, 180, 0], viewOf(10, 12), 360)).toEqual([]);
  });
});

describe('the turns of a box whose rows are moved by a set', () => {
  /** The turns of a box for a view on a copy and an operation */
  function movedTurns(
    box: BBox,
    range: ViewRange,
    copy: number,
    operation: TransformOperation,
    width = 0,
  ): number[] {
    const { west, south, east, north } = range;
    const view: BBox = [west - copy, south, east - copy, north];
    const query = { minX: view[0], minY: south, maxX: view[2], maxY: north };
    const region = inverseRegion(operation, query, false);
    if (!region) throw new Error('the view has no region');
    const out: number[] = [];
    addRegionTurns(region, width, view, box, copy, turnReach(range), out);
    return out;
  }

  /** A move to the east along the equator, by some degrees */
  const eastBy = (degrees: number): TransformOperation => ({
    kind: 'translate',
    from: [0, 0],
    to: [degrees, 0],
  });

  it('are those the region meets, moved by the turn of the copy', () => {
    const range = viewOf(10, 12);
    expect(movedTurns([1, 0, 1.5, 0], range, 0, eastBy(10))).toEqual([0]);
    expect(movedTurns([5, 0, 5.5, 0], range, 0, eastBy(10))).toEqual([]);
    // The rows stored near 1 degree, seen on the copy a turn east
    const next = viewOf(370, 372);
    expect(movedTurns([1, 0, 1.5, 0], next, 360, eastBy(10))).toEqual([1]);
    // Packed a turn on, on the copy the rows are stored on
    expect(movedTurns([361, 0, 361.5, 0], next, 360, eastBy(10))).toEqual([0]);
    // Moved over the line: seen on the copy a turn east, from where they are stored west of it
    expect(movedTurns([179.5, 0, 179.6, 0], ACROSS, 0, eastBy(1))).toEqual([0]);
  });

  it('are no more than one for a common operation', () => {
    const operations: TransformOperation[] = [
      eastBy(0.5),
      { kind: 'rotate', center: [180, 0], counterclockwiseDegrees: 90 },
      { kind: 'scale', center: [180, 0], eastFactor: 2, northFactor: 2, sizeFactor: 2 },
    ];
    for (const operation of operations) {
      for (const copy of [0, 360]) {
        const turns = movedTurns([179.8, -0.1, 179.9, 0.1], ACROSS, copy, operation);
        expect(new Set(turns), operation.kind).toEqual(new Set([0]));
      }
    }
  });

  it('are widened by the margin of the region and twice the width asked for', () => {
    const range = viewOf(10, 12);
    const region = { margin: 0.1, box: { minX: 0, minY: 0, maxX: 2, maxY: 1 } } as never;
    const turnsOf = (box: BBox, width: number): number[] => {
      const out: number[] = [];
      addRegionTurns(region, width, [10, -1, 12, 1], box, 0, turnReach(range, 0), out);
      return out;
    };
    // The region ends at 2, widened by 0.1 + 2 × 0.2
    expect(turnsOf([2.05, 0, 3, 0], 0)).toEqual([0]);
    expect(turnsOf([2.4, 0, 3, 0], 0)).toEqual([]);
    expect(turnsOf([2.4, 0, 3, 0], 0.2)).toEqual([0]);
    expect(turnsOf([2.6, 0, 3, 0], 0.2)).toEqual([]);
    expect(turnsOf([0, 1.4, 1, 2], 0)).toEqual([]);
    expect(turnsOf([0, 1.4, 1, 2], 0.2)).toEqual([0]);
  });

  it('hold the one a row moved over a pole is drawn on', () => {
    // Turned about (0, 70) by 180 degrees, a row beyond the pole comes near (2.2, 40): the drawing
    // takes it on the turn nearest to where it was packed
    const operation: TransformOperation = {
      kind: 'rotate',
      center: [0, 70],
      counterclockwiseDegrees: 180,
    };
    const place = Float64Array.of(-170, 80);
    const [lng, lat] = movedFeatures(operation, place, Int32Array.of(0, 1), null);
    expect(lat).toBeCloseTo(40, 0);
    expect(Math.abs(lng)).toBeCloseTo(2.2, 0);
    for (const k of [-1, 0, 1]) {
      const at = -170 + 360 * k;
      const landed = lng + 360 * Math.round((at - lng) / 360);
      for (const copy of [0, 360, -360]) {
        const seen = lng + copy;
        const range = viewOf(seen - 0.5, seen + 0.5, lat - 0.5, lat + 0.5);
        const turns = movedTurns([at, 80, at, 80], range, copy, operation);
        expect(turns, `packed at ${at}, the copy ${copy}`).toContain((seen - landed) / 360);
      }
    }
  });
});

describe('the turns of a box whose rows may be moved anywhere', () => {
  it('are those of the view widened by a turn each way, whatever its latitudes', () => {
    const range = viewOf(10, 12);
    const turnsOf = (box: BBox): number[] => {
      const out: number[] = [];
      addUnboundedTurns(box, range, turnReach(range, 0), out);
      return out;
    };
    // The view widened is -350 to 372
    expect(turnsOf([11, 50, 11, 50])).toEqual([-1, 0, 1]);
    expect(turnsOf([100, 0, 101, 0])).toEqual([-1, 0]);
    expect(turnsOf([-100, 0, -99, 0])).toEqual([0, 1]);
  });
});

describe('the order of the turns', () => {
  it('is ascending, each once', () => {
    const turns = [2, -1, 0, 2, 0, 10, -1];
    orderTurns(turns);
    expect(turns).toEqual([-1, 0, 2, 10]);
    const none: number[] = [];
    orderTurns(none);
    expect(none).toEqual([]);
  });
});
