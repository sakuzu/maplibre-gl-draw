// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The convex hull of the positions of a feature and its frames under moves that do not turn: the
 * hull keeps the positions along its edges and leaves the positions inside out, counterclockwise,
 * its longitudes as the document holds them (as the box written takes them); its directions turn
 * once round, also past 89 degrees of latitude; a hull of a few vertices moves them all, and one of
 * many moves the positions of the lean and at most sixteen candidates a side, its frame never
 * outside the box of all of its positions moved. A short drag of a selection spread over the world
 * keeps its frame on the box written.
 */

import { describe, expect, it, vi } from 'vitest';
import type { TransformOperation } from '../../store/types.js';
import { hullFrames, hullOfPoints, LEAN_POSITIONS, MOST_A_SIDE } from './convex-hull.js';
import { movedFeatures } from './drawn-inverse.js';
import { shapeOfCoordinates } from './simplified-outline.js';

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
    const hull = hullOfPoints(xy, xy.length / 2, from);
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

  it('takes the longitudes of a feature as the document holds them, as its box written does', () => {
    // Split at the ±180 degree meridian: from -180 to 180, as its box
    const split = shapeOfCoordinates([
      [
        [
          [172, 51],
          [180, 51],
          [180, 53],
          [172, 53],
          [172, 51],
        ],
      ],
      [
        [
          [-180, 51],
          [-170, 51],
          [-170, 53],
          [-180, 53],
          [-180, 51],
        ],
      ],
    ]);
    expect(split?.box).toEqual([-180, 51, 180, 53]);
    // Held past 180 degrees: kept so
    const past = shapeOfCoordinates([
      [
        [179.5, 10],
        [180.5, 10],
        [180.5, 11],
        [179.5, 11],
        [179.5, 10],
      ],
    ]);
    expect(past?.box).toEqual([179.5, 10, 180.5, 11]);
  });

  it('turns its directions once round, also for positions past 89 degrees of latitude', () => {
    // A band from 86 to 89.8 degrees: the positions of one longitude past 89 degrees apart
    const band = polarBand();
    const hull = hullOfPoints(band.flat(), band.length);
    if (!hull) throw new Error('no hull');
    const { normals, count } = hull;
    for (let i = 1; i < count; i++) expect(normals[i]).toBeGreaterThanOrEqual(normals[i - 1]);
    expect(normals[count - 1] - normals[0]).toBeLessThan(2 * Math.PI);
  });
});

/**
 * A band from 86 to 89.8 degrees of latitude and from -60 to 60 of longitude, of 120 positions:
 * those of one longitude past 89 degrees would share a height of the Web Mercator plane if it were
 * clamped there
 */
function polarBand(): number[][] {
  const band: number[][] = [];
  for (let k = 0; k < 40; k++) band.push([-60 + k * 3, 86]);
  for (let k = 0; k < 20; k++) band.push([60, 86 + k * 0.19]);
  for (let k = 0; k < 40; k++) band.push([60 - k * 3, 89.8]);
  for (let k = 0; k < 20; k++) band.push([-60, 89.8 - k * 0.19]);
  return band;
}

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

  it('move the positions of the lean and at most sixteen a side for a hull of many, never outside the box of all moved', () => {
    const xy = Array.from({ length: 4_096 }, (_, k) => {
      const angle = (k / 4_096) * 2 * Math.PI;
      return [13 + 1.5 * Math.cos(angle), 43 + 1.5 * Math.sin(angle)];
    }).flat();
    const hull = hullOfPoints(xy, xy.length / 2);
    if (!hull) throw new Error('no hull');
    positionsMoved.count = 0;
    const frame = hullFrames([SCALING], [hull], null);
    expect(positionsMoved.count).toBeLessThanOrEqual(LEAN_POSITIONS + 4 * MOST_A_SIDE);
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

/** A height in the Web Mercator plane, in worlds */
function worldHeightOf(lat: number): number {
  return Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
}

/**
 * How far the frame of the hull of positions moved is outside the box written, by edge (west,
 * south, east, north; below 0 inside), in pixels of the map plane at the zoom where that box fills
 * 1,000 pixels
 */
function outwardOf(operation: TransformOperation, xy: readonly number[]): number[] {
  const hull = hullOfPoints(xy, xy.length / 2);
  if (!hull) throw new Error('no hull');
  const frame = hullFrames([operation], [hull], null);
  const all = writtenBox(operation, xy);
  const width = (all[2] - all[0]) / 360;
  const height = worldHeightOf(all[3]) - worldHeightOf(all[1]);
  const pixels = 1_000 / Math.max(width, height);
  return [
    ((all[0] - frame[0]) / 360) * pixels,
    (worldHeightOf(all[1]) - worldHeightOf(frame[1])) * pixels,
    ((frame[2] - all[2]) / 360) * pixels,
    (worldHeightOf(frame[3]) - worldHeightOf(all[3])) * pixels,
  ];
}

/** A random number from 0 to 1, the same for a seed */
function randomOf(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

describe('the frames of hulls of a large extent', () => {
  it('are the box written for a band past 89 degrees of latitude dragged a little and 3 degrees south', () => {
    const band = polarBand().flat();
    for (const to of [
      [0.001, 86],
      [0, 83],
    ]) {
      const operation: TransformOperation = {
        kind: 'translate',
        from: [0, 86],
        to: [to[0], to[1]],
      };
      outwardOf(operation, band).forEach((gap, k) => {
        expect(Math.abs(gap), `to ${to}, edge ${k}`).toBeLessThan(1);
      });
    }
  });

  for (const seed of [2, 4]) {
    it(`are the box written for 20,000 positions over the world in 400 clusters dragged by 0.01 degree, seed ${seed}`, () => {
      const random = randomOf(seed);
      const clusters = Array.from({ length: 400 }, () => [
        -170 + random() * 340,
        -55 + random() * 130,
      ]);
      const xy = Array.from({ length: 20_000 }, () => {
        const [x, y] = clusters[Math.floor(random() * clusters.length)];
        return [x + (random() - 0.5) * 2, Math.max(-84, Math.min(84, y + (random() - 0.5) * 2))];
      }).flat();
      const drag: TransformOperation = { kind: 'translate', from: [0, 0], to: [0.01, 0] };
      outwardOf(drag, xy).forEach((gap, k) => {
        expect(Math.abs(gap), `edge ${k}`).toBeLessThan(1);
      });
    });
  }
});
