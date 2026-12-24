// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the chunks of a dataset given as features are cut from: the bbox and the number of vertices
 * of each row, and the intersection of two boxes
 *
 * The cutting itself is in `table/partition.ts`, a pure module that also runs in a Worker. A chunk
 * is a run of rows in their order, built once on the GPU; a frame tests the box of each chunk
 * against the view, not each row.
 */

import type { BoundingBox, Feature } from '../shared/types/model.js';
import { coordinatesOf } from '../shared/utils/coordinates.js';
import { getBoundingBox } from '../shared/utils/feature-bbox.js';

export {
  CHUNK_TARGET_SIZE,
  CHUNK_TARGET_VERTICES,
  chunkTargetSizeFor,
  LARGE_CHUNK_TARGET_SIZE,
  LARGE_DATASET_THRESHOLD,
} from '../table/partition.js';

/**
 * Whether two bboxes intersect
 *
 * @internal
 */
export function boundsIntersect(a: BoundingBox, b: BoundingBox): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/**
 * Number of vertices of a feature (an estimate of the amount of work)
 *
 * @internal
 */
export function countVertices(feature: Feature): number {
  const geometry = { type: feature.type, coordinates: coordinatesOf(feature) };
  const walk = (value: unknown, depth: number): number => {
    if (!Array.isArray(value)) return 0;
    if (depth === 0) return 1;
    let total = 0;
    for (const item of value) total += walk(item, depth - 1);
    return total;
  };
  switch (geometry.type) {
    case 'Point':
      return 1;
    case 'LineString':
    case 'MultiPoint':
      return walk(geometry.coordinates, 1);
    case 'Polygon':
    case 'MultiLineString':
      return walk(geometry.coordinates, 2);
    case 'MultiPolygon':
      return walk(geometry.coordinates, 3);
    default:
      return 1;
  }
}

/** The box of a row without a geometry */
const NO_BOX: readonly number[] = [Number.NaN, Number.NaN, Number.NaN, Number.NaN];

/**
 * Computes the bboxes of the features all at once, `[minX, minY, maxX, maxY]` per feature
 *
 * The spatial index and the splitting both read this one array (it is not computed twice).
 *
 * @internal
 */
export function computeFeatureBounds(features: readonly Feature[]): Float64Array {
  const bounds = new Float64Array(features.length * 4);
  for (let i = 0; i < features.length; i++) {
    const { minX, minY, maxX, maxY } = getBoundingBox(features[i]);
    // A box with a value that is no number is that of no geometry: the box of the chunk of the row
    // must not take it over
    const whole = !Number.isNaN(minX + minY + maxX + maxY);
    bounds.set(whole ? [minX, minY, maxX, maxY] : NO_BOX, i * 4);
  }
  return bounds;
}
