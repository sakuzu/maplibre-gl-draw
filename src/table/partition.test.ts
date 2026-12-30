// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the cutting of the rows into chunks: runs of rows in their order, no larger than the
 * limits, that hold every row once
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import { describe, expect, it } from 'vitest';
import {
  CHUNK_TARGET_SIZE,
  CHUNK_TARGET_VERTICES,
  DATASET_SEGMENT_ROWS,
  LARGE_CHUNK_TARGET_SIZE,
  LARGE_DATASET_THRESHOLD,
  partitionRows,
} from './partition.js';

const point = (lng: number, lat = 0): BBox => [lng, lat, lng, lat];
const NONE: BBox = [Number.NaN, Number.NaN, Number.NaN, Number.NaN];

function cut(boxes: readonly BBox[], target?: number, vertices?: readonly number[]) {
  const counts = vertices ?? boxes.map(() => 1);
  const { offsets, bounds } = partitionRows(Float64Array.from(boxes.flat()), counts, target);
  return { offsets: Array.from(offsets), bounds: Array.from(bounds) };
}

/** The offsets of `count` rows of one vertex at one place */
function offsetsOf(count: number, target?: number): number[] {
  const { offsets } = partitionRows(
    new Float64Array(count * 4),
    new Uint8Array(count).fill(1),
    target,
  );
  return Array.from(offsets);
}

describe('the rows of a chunk', () => {
  it('follow one another, up to the largest number of rows, wherever they are', () => {
    const rows = [point(170), point(-170), point(0), point(1), point(-1)];
    expect(cut(rows, 2)).toEqual({
      offsets: [0, 2, 4, 5],
      bounds: [-170, 0, 170, 0, 0, 0, 1, 0, -1, 0, -1, 0],
    });
  });

  it('count those without a geometry, which have no box', () => {
    expect(cut([point(1, 2), NONE, point(3), point(4), NONE], 2)).toEqual({
      offsets: [0, 2, 4, 5],
      bounds: [1, 2, 1, 2, 3, 0, 4, 0, ...NONE],
    });
  });

  it('are no more than the largest number for the rows with a geometry', () => {
    expect(offsetsOf(CHUNK_TARGET_SIZE)).toEqual([0, CHUNK_TARGET_SIZE]);
    expect(offsetsOf(CHUNK_TARGET_SIZE + 1)).toEqual([0, CHUNK_TARGET_SIZE, CHUNK_TARGET_SIZE + 1]);
    expect(offsetsOf(LARGE_DATASET_THRESHOLD)[1]).toBe(CHUNK_TARGET_SIZE);
    expect(offsetsOf(LARGE_DATASET_THRESHOLD + 1)[1]).toBe(LARGE_CHUNK_TARGET_SIZE);
    // The rows without a geometry do not make a dataset large
    const sparse = new Float64Array((LARGE_DATASET_THRESHOLD + 1) * 4).fill(Number.NaN, 0, 4);
    expect(partitionRows(sparse, new Uint8Array(sparse.length / 4)).offsets[1]).toBe(
      CHUNK_TARGET_SIZE,
    );
  });

  it('are no more than the largest number of vertices, a row of more alone in its chunk', () => {
    const half = CHUNK_TARGET_VERTICES / 2;
    const rows = Array.from({ length: 6 }, (_, i) => point(i));
    const vertices = [half, half, 1, CHUNK_TARGET_VERTICES + 1, 1, 1];
    expect(cut(rows, undefined, vertices).offsets).toEqual([0, 2, 3, 4, 6]);
  });

  it('are of one segment', () => {
    const { offsets } = partitionRows(
      new Float64Array((DATASET_SEGMENT_ROWS + 5) * 4),
      new Uint8Array(DATASET_SEGMENT_ROWS + 5),
      1000,
    );
    expect(Array.from(offsets.slice(-3))).toEqual([
      Math.floor(DATASET_SEGMENT_ROWS / 1000) * 1000,
      DATASET_SEGMENT_ROWS,
      DATASET_SEGMENT_ROWS + 5,
    ]);
  });

  it('are none when there is no row', () => {
    expect(cut([])).toEqual({ offsets: [0], bounds: [] });
  });
});
