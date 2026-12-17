// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The convex hull of the positions of a feature and its frames under moves that do not turn: the
 * hull keeps the positions along its edges and leaves the positions inside out, counterclockwise,
 * its longitudes continuous within a feature; a hull of a few vertices moves them all, and one of
 * many moves three positions for the lean and at most sixteen candidates a side, its frame never
 * outside the box of all of its positions moved
 */

import { describe, expect, it, vi } from 'vitest';
import type { TransformOperation } from '../../store/types.js';
import { hullFrames, hullOfCoordinates, hullOfPoints, MOST_A_SIDE } from './convex-hull.js';
import { movedFeatures } from './drawn-inverse.js';

/** The positions the built-in computation has moved */
const positionsMoved = vi.hoisted(() => ({ count: 0 }));

vi.mock('../../shared/math/enu-transform.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../shared/math/enu-transform.js')>();
  return {
    ...original,
    applyBuiltInTransform: (
      ...args: Parameters<typeof original.applyBuiltInTransform>
    ): ReturnType<typeof original.applyBuiltInTransform> => {
      const [, input] = args;
      positionsMoved.count += input.coordinates.length / input.valuesPerPosition;
      return original.applyBuiltInTransform(...args);
    },
  };
});

/** The pairs of a hull's vertices */
function pairs(points: Float64Array): number[][] {
  return Array.from({ length: points.length / 2 }, (_, i) => [points[2 * i], points[2 * i + 1]]);
}

/** Twice the signed area of a ring of pairs */
function areaOf(ring: number[][]): number {
  let area = 0;
  ring.forEach(([x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length];
    area += x * ny - nx * y;
  });
  return area;
}

describe('the hull of positions', () => {
  it('keeps the positions along its edges, counterclockwise, and leaves out those inside and those twice', () => {
    // A square with a position in the middle of each side, one inside, and a corner twice
    const xy = [0, 0, 1, 0, 2, 0, 2, 1, 2, 2, 1, 2, 0, 2, 0, 1, 1, 1, 0, 0];
    const from: number[] = [];
    const hull = hullOfPoints(xy, xy.length / 2, false, from);
    if (!hull) throw new Error('no hull');
    expect(hull.count).toBe(8);
    const ring = pairs(hull.points);
    expect(ring).not.toContainEqual([1, 1]);
    expect(areaOf(ring)).toBeGreaterThan(0);
    // The index of the position of each vertex
    from.forEach((index, i) => {
      expect([xy[2 * index], xy[2 * index + 1]]).toEqual(ring[i]);
    });
  });

  it('is the position of one position, and the two ends of positions in a line or twice', () => {
    expect(hullOfPoints([3, 4], 1)?.count).toBe(1);
    expect(hullOfPoints([3, 4, 3, 4], 2)?.count).toBe(1);
    expect(hullOfPoints([], 0)).toBeNull();
    const two = hullOfPoints([0, 0, 1, 1], 2);
    expect(two?.count).toBe(2);
  });

  it('keeps the longitudes of a feature continuous across the ±180 degree meridian', () => {
    const hull = hullOfCoordinates([
      [
        [179.5, 10],
        [-179.5, 10],
        [-179.5, 11],
        [179.5, 11],
        [179.5, 10],
      ],
    ]);
    if (!hull) throw new Error('no hull');
    const xs = pairs(hull.points).map(([x]) => x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(1, 9);
    expect(Math.max(...xs)).toBeCloseTo(180.5, 9);
  });
});

/** The box of positions moved, `[minX, minY, maxX, maxY]` */
function writtenBox(operation: TransformOperation, xy: readonly number[]): number[] {
  const at = movedFeatures(operation, Float64Array.from(xy), Int32Array.of(0, xy.length / 2), null);
  const xs = at.filter((_, i) => i % 2 === 0);
  const ys = at.filter((_, i) => i % 2 === 1);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const SCALING: TransformOperation = {
  kind: 'scale',
  center: [0, 35],
  eastFactor: 1.5,
  northFactor: 1.5,
  sizeFactor: 1.5,
};

describe('the frames of hulls under a move that does not turn', () => {
  it('move every vertex of a hull of a few, and are the box of them moved', () => {
    const xy = [12, 42, 14, 42, 14.5, 43, 13, 44, 11.5, 43];
    const hull = hullOfPoints(xy, 5);
    if (!hull) throw new Error('no hull');
    positionsMoved.count = 0;
    const frame = hullFrames([SCALING], [hull], null);
    expect(positionsMoved.count).toBe(5);
    expect([...frame]).toEqual(writtenBox(SCALING, xy));
  });

  it('move three positions and at most sixteen a side for a hull of many, never outside the box of all moved', () => {
    const xy = Array.from({ length: 4_096 }, (_, k) => {
      const angle = (k / 4_096) * 2 * Math.PI;
      return [13 + 1.5 * Math.cos(angle), 43 + 1.5 * Math.sin(angle)];
    }).flat();
    const hull = hullOfPoints(xy, xy.length / 2);
    if (!hull) throw new Error('no hull');
    positionsMoved.count = 0;
    const frame = hullFrames([SCALING], [hull], null);
    expect(positionsMoved.count).toBeLessThanOrEqual(3 + 4 * MOST_A_SIDE);
    const all = writtenBox(SCALING, xy);
    expect(frame[0]).toBeGreaterThanOrEqual(all[0]);
    expect(frame[1]).toBeGreaterThanOrEqual(all[1]);
    expect(frame[2]).toBeLessThanOrEqual(all[2]);
    expect(frame[3]).toBeLessThanOrEqual(all[3]);
    // Within 1e-4 degree: the height of the arc between two candidates thinned
    frame.forEach((edge, k) => {
      expect(Math.abs(edge - all[k]), `edge ${k}`).toBeLessThan(1e-4);
    });
  });

  it('move the hulls of several features apart, those that keep their shape by `sizeFactor`', () => {
    const scaling: TransformOperation = { ...SCALING, eastFactor: 2, northFactor: 1 };
    const xy = [12, 42, 14, 42, 13, 44];
    const hull = hullOfPoints(xy, 3);
    if (!hull) throw new Error('no hull');
    const frames = hullFrames([scaling], [hull, hull], Uint8Array.of(0, 1));
    expect([...frames.subarray(0, 4)]).toEqual(writtenBox(scaling, xy));
    const kept = movedFeatures(
      scaling,
      Float64Array.from(xy),
      Int32Array.of(0, 3),
      Uint8Array.of(1),
    );
    const xs = kept.filter((_, i) => i % 2 === 0);
    expect(frames[6]).toBe(Math.max(...xs));
  });
});
