// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the target number of rows of a chunk and the intersection of the bboxes (the cutting is
 * tested in `table/partition.test.ts`)
 */

import { describe, expect, it } from 'vitest';
import {
  boundsIntersect,
  CHUNK_TARGET_SIZE,
  chunkTargetSizeFor,
  LARGE_CHUNK_TARGET_SIZE,
  LARGE_DATASET_THRESHOLD,
} from './chunk.js';

describe('the target count for the total number of features', () => {
  it('the default target count is used up to the threshold', () => {
    expect(chunkTargetSizeFor(0)).toBe(CHUNK_TARGET_SIZE);
    expect(chunkTargetSizeFor(LARGE_DATASET_THRESHOLD)).toBe(CHUNK_TARGET_SIZE);
  });

  it('the target count is raised beyond the threshold', () => {
    expect(chunkTargetSizeFor(LARGE_DATASET_THRESHOLD + 1)).toBe(LARGE_CHUNK_TARGET_SIZE);
    expect(chunkTargetSizeFor(260_000)).toBe(LARGE_CHUNK_TARGET_SIZE);
  });

  it('260,000 features keep the chunk count in two digits thanks to the raise', () => {
    // With the default target it would be 260,000 / 192 = 1,354 chunks
    expect(Math.ceil(260_000 / CHUNK_TARGET_SIZE)).toBeGreaterThan(1_000);
    expect(Math.ceil(260_000 / chunkTargetSizeFor(260_000))).toBe(64);
  });
});

describe('the bbox intersection test', () => {
  const base = { minX: 0, minY: 0, maxX: 10, maxY: 10 };

  it('true when they overlap', () => {
    expect(boundsIntersect(base, { minX: 5, minY: 5, maxX: 20, maxY: 20 })).toBe(true);
  });

  it('true when they touch at an edge', () => {
    expect(boundsIntersect(base, { minX: 10, minY: 10, maxX: 20, maxY: 20 })).toBe(true);
  });

  it('false when they are apart', () => {
    expect(boundsIntersect(base, { minX: 10.1, minY: 0, maxX: 20, maxY: 10 })).toBe(false);
    expect(boundsIntersect(base, { minX: 0, minY: -20, maxX: 10, maxY: -0.1 })).toBe(false);
  });
});
