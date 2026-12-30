// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The turns a box brings into a view (`table-view-turns.ts`): those of its place, those of its rows
 * moved by a set, those of rows without a region, and their order; and those of the whole view
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import { describe, expect, it } from 'vitest';
import type { TransformOperation } from '../../shared/types/model.js';
import { lngShiftOf } from '../renderers/row-motion.js';
import { inverseRegion, movedFeatures } from '../sketch/drawn-inverse.js';
import { copyShares, turnReach, type ViewRange } from '../viewport.js';
import {
  addBoxTurns,
  addRegionTurns,
  addUnboundedTurns,
  listTurns,
  orderTurns,
} from './table-view-turns.js';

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

function boxTurns(box: BBox, range: ViewRange, shift: number): number[] {
  const out: number[] = [];
  addBoxTurns(box, range, shift, turnReach(range, shift), out);
  return out;
}

/** The turns of a chunk of rows packed where a box is (before the passes without a shift) */
function chunkTurns(box: BBox, range: ViewRange, shift?: number): number[] {
  const chunk = {
    type: 'rows' as const,
    bounds: box,
    batches: { data: { packedBounds: box }, refused: 0 },
    stale: false,
    written: null,
  };
  const out: number[] = [];
  listTurns(chunk, { bounds: [-180, -90, 180, 90], range, shift }, null, out);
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
    expect(chunkTurns([179.5, 0, 179.6, 0], ACROSS)).toEqual([0]);
    expect(chunkTurns([-179.6, 0, -179.5, 0], ACROSS)).toEqual([1]);
    expect(chunkTurns([178, 0, 178.5, 0], ACROSS)).toEqual([]);
  });

  it('are, without a shift, those of the copies together, for rows many turns away too', () => {
    const range = viewOf(170, 190);
    // A turn only the other copy may draw on is none: no pass would build the chunk
    for (const lng of [-1625, 1265]) {
      const box: BBox = [lng, 0, lng, 0];
      expect(chunkTurns(box, range, 0)).toEqual([]);
      expect(chunkTurns(box, range, 360)).toEqual([]);
      expect(chunkTurns(box, range)).toEqual([]);
    }
    for (const view of [range, ACROSS, viewOf(-190, -170), viewOf(10, 12), viewOf(370, 372)]) {
      for (let west = -3_000; west <= 3_000; west += 5) {
        for (const width of [0, 7, 200, 900]) {
          const box: BBox = [west, 0, west + width, 0];
          const passes = copyShares(view).flatMap(({ shift }) => chunkTurns(box, view, shift));
          orderTurns(passes);
          expect(chunkTurns(box, view), `${box} in ${view.west}`).toEqual(passes);
        }
      }
    }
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
    expect(chunkTurns([179.5, 2, 179.6, 3], ACROSS)).toEqual([]);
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
    addRegionTurns(region, width, lngShiftOf(operation), view, box, copy, turnReach(range), out);
    return out;
  }

  it('are those of the queries of every copy, whichever the pass draws', () => {
    // A motion that brings the rows into the view on the copy west of the antimeridian alone
    const chunk = {
      type: 'rows' as const,
      bounds: [100, 0, 101, 0] as BBox,
      batches: { data: { packedBounds: [100, 0, 101, 0] }, refused: 0 },
      stale: false,
      written: null,
    };
    const region = { margin: 0, box: { minX: 99, minY: -1, maxX: 102, maxY: 1 } } as never;
    const views: number[] = [];
    for (const shift of [0, 360, undefined]) {
      const out: number[] = [];
      const frame = { bounds: [-180, -90, 180, 90] as BBox, range: ACROSS, shift };
      listTurns(
        chunk,
        frame,
        (_box, view, visit) => {
          views.push(view[0]);
          return view[0] > 0 && visit(region, 0, 0);
        },
        out,
      );
      expect(out, `the copy ${shift}`).toEqual([0]);
      expect(views.splice(0)).toEqual([179, -181]);
    }
  });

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
      addRegionTurns(region, width, 0, [10, -1, 12, 1], box, 0, turnReach(range, 0), out);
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

describe('the turns of a region on another turn than its rows', () => {
  const range = viewOf(10, 12);
  const turnsOf = (box: BBox, west: number, east: number, moved = 0): number[] => {
    const region = { margin: 0, box: { minX: west, minY: 0, maxX: east, maxY: 1 } } as never;
    const out: number[] = [];
    addRegionTurns(region, 0, moved, [10, -1, 12, 1], box, 0, turnReach(range, 0), out);
    orderTurns(out);
    return out;
  };

  it('are those of the region taken a turn, two turns or more back', () => {
    for (const turns of [-3, -2, -1, 0, 1, 2, 3]) {
      const west = 5 + 360 * turns;
      expect(turnsOf([5.5, 0, 6, 0], west, west + 2), `${turns} turns`).toEqual([0]);
      expect(turnsOf([8, 0, 9, 0], west, west + 2), `${turns} turns`).toEqual([]);
    }
  });

  it('are cut to half a turn about the view moved back by the shift of the operation', () => {
    // Moved by 200 degrees into 10 to 12, the rows were within -370 to -8
    expect(turnsOf([-190, 0, -189, 0], -191, -188, 200)).toEqual([0]);
    expect(turnsOf([170, 0, 171, 0], -191, -188, 200)).toEqual([-1]);
    // The region is around the world here, the longitudes the rows come from are not
    expect(turnsOf([0, 0, 0, 0], -400, 400, 200)).toEqual([-1]);
    expect(turnsOf([0, 0, 0, 0], -400, 400)).toEqual([0]);
  });
});

describe('the turns of a box whose rows have no region', () => {
  const range = viewOf(10, 12);
  const turnsOf = (box: BBox, moved: number): number[] => {
    const out: number[] = [];
    addUnboundedTurns(box, range, moved, turnReach(range, 0), out);
    return out;
  };

  it('are those of the view widened by half a turn each way, whatever its latitudes', () => {
    // The view widened is -170 to 192
    expect(turnsOf([11, 50, 11, 50], 0)).toEqual([0]);
    expect(turnsOf([-167, 0, 189, 0], 0)).toEqual([0]);
    expect(turnsOf([-168, 0, 11, 0], 0)).toEqual([0, 1]);
    expect(turnsOf([-100, 0, -99, 0], 0)).toEqual([0]);
  });

  it('are those of the view moved back by the shift of the operation first', () => {
    // Moved back by 200 degrees and widened, it is -370 to -8
    expect(turnsOf([-189, 0, -188, 0], 200)).toEqual([0]);
    expect(turnsOf([11, 0, 11, 0], 200)).toEqual([-1]);
    // By 200 degrees to the west, 30 to 392
    expect(turnsOf([211, 0, 212, 0], -200)).toEqual([0]);
    expect(turnsOf([11, 0, 11, 0], -200)).toEqual([1]);
  });

  it('are those of the view moved back by the sum of the shifts of moves stacked', () => {
    const eastBy = (degrees: number): TransformOperation => ({
      kind: 'translate',
      from: [20, 0],
      to: [20 + degrees, 0],
    });
    const turned: TransformOperation = {
      kind: 'rotate',
      center: [100, 0],
      counterclockwiseDegrees: 90,
    };
    expect(lngShiftOf(eastBy(185), [eastBy(185), turned])).toBe(370);
    expect(lngShiftOf(turned, [eastBy(185), eastBy(-5)])).toBe(180);
    // Moved back by 370 degrees and widened, the view is -540 to -178
    expect(turnsOf([-359, 0, -359, 0], 370)).toEqual([0]);
    expect(turnsOf([1, 0, 1, 0], 370)).toEqual([-1]);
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
