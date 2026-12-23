// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the splitting of rows into spatial chunks about the antimeridian: the rows wider than
 * half the world are parted from the others, and the others by the side they are on
 */

import { describe, expect, it } from 'vitest';
import type { BBox } from '../geometry/types.js';
import { type PartitionedRows, partitionRows } from './partition.js';

const point = (lng: number, lat = 0): BBox => [lng, lat, lng, lat];

function split(boxes: readonly BBox[], target?: number): PartitionedRows {
  return partitionRows(
    Float64Array.from(boxes.flat()),
    boxes.map(() => 1),
    target,
  );
}

/** The rows of each chunk */
function chunksOf({ rows, offsets }: PartitionedRows): number[][] {
  return Array.from({ length: offsets.length - 1 }, (_, c) => [
    ...rows.subarray(offsets[c], offsets[c + 1]),
  ]);
}

/** A number that tells one list from another */
function digest(values: Int32Array): number {
  return values.reduce((sum, value) => (sum * 31 + value + 1) % 1_000_000_007, 0);
}

/** `count` boxes at most 1 degree wide, scattered between two longitudes, and their vertices */
function scattered(count: number, west: number, east: number): [Float64Array, Int32Array] {
  let seed = 7;
  const random = (): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  const bounds = new Float64Array(count * 4);
  const vertices = new Int32Array(count);
  for (let row = 0; row < count; row++) {
    const x = west + random() * (east - west);
    const y = -60 + random() * 120;
    const width = random();
    bounds.set([x, y, Math.min(east, x + width), y + width], row * 4);
    vertices[row] = 1 + Math.floor(random() * 50);
  }
  return [bounds, vertices];
}

describe('the rows on both sides of the antimeridian', () => {
  it('are in different chunks, however few they are', () => {
    const parted = split([point(179.9), point(-179.9), point(179.8), point(-179.8)]);
    expect(chunksOf(parted)).toEqual([
      [0, 2],
      [1, 3],
    ]);
    expect([...parted.bounds]).toEqual([179.8, 0, 179.9, 0, -179.9, 0, -179.8, 0]);
  });

  it('are parted by the width of their boxes, not by how far apart their centers are', () => {
    // The centers are 179.5 degrees apart, and the boxes span from -179.5 to 179
    const rows: BBox[] = [
      [-179.5, 0, -0.5, 1],
      [0, 0, 179, 1],
    ];
    expect(chunksOf(split(rows))).toEqual([[0], [1]]);
  });

  it('put a row about the meridian 0 on the side of its center, the meridian itself to the east', () => {
    const rows = [point(-170), point(-1), point(0), point(1), point(170)];
    expect(chunksOf(split(rows))).toEqual([
      [0, 1],
      [2, 3, 4],
    ]);
  });

  it('are cut further at the median on each side', () => {
    const rows = [175, -175, 176, -176, 177, -177, 178, -178].map((lng) => point(lng));
    expect(chunksOf(split(rows, 2))).toEqual([
      [0, 2],
      [1, 3],
      [4, 6],
      [5, 7],
    ]);
  });
});

describe('the rows wider than half the world', () => {
  it('are in chunks without the others, however few they are', () => {
    const wide: BBox = [-180, 41, 180, 81];
    const rows: BBox[] = [point(10, 50), wide, point(11, 51), [-179, -20, 178, -15], point(12, 50)];
    const parted = split(rows);
    expect(chunksOf(parted)).toEqual([
      [0, 2, 4],
      [1, 3],
    ]);
    expect([...parted.bounds.subarray(0, 4)]).toEqual([10, 50, 12, 51]);
  });

  it('do not part the others by their side, and are cut at the median among themselves', () => {
    const wide = (lat: number): BBox => [-180, lat, 180, lat];
    const rows = [wide(0), point(-20), wide(50), point(20), wide(1), wide(51)];
    expect(chunksOf(split(rows, 2))).toEqual([
      [0, 4],
      [1, 3],
      [2, 5],
    ]);
  });

  it('leave out a row of exactly half the world', () => {
    const rows: BBox[] = [[-90, 0, 90, 1], point(0), point(-20)];
    expect(chunksOf(split(rows))).toEqual([[0, 1, 2]]);
  });

  it('come alone, or with rows without a geometry only', () => {
    const none: BBox = [Number.NaN, Number.NaN, Number.NaN, Number.NaN];
    expect(chunksOf(split([none, [-180, 0, 180, 1], none]))).toEqual([[1]]);
    expect(chunksOf(split([none]))).toEqual([]);
  });
});

describe('the rows away from the antimeridian', () => {
  it('stay in one chunk on both sides of the meridian 0', () => {
    expect(chunksOf(split([point(-90), point(90), point(0)]))).toEqual([[0, 1, 2]]);
  });

  it.each([
    [-80, 80],
    [10, 170],
    [-175, -5],
  ])('are split at the medians alone from %i to %i', (west, east) => {
    // The numbers are those of the splitting at the medians alone
    const { rows, offsets } = partitionRows(...scattered(3_000, west, east));
    expect(offsets.length - 1).toBe(32);
    expect(digest(rows)).toBe(303_480_154);
    expect(digest(offsets)).toBe(740_849_346);
  });
});
