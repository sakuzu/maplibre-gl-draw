// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Cache for terrain tessellation
 *
 * Polygon fills are subdivided on a grid after earcut (terrain/tessellation.ts).
 * Immediate mode redoes the same subdivision every frame, so the results are kept.
 *
 * Invalidation rides on the same subscription as the earcut cache (the store.subscribe in
 * custom-layer). In addition, when the subdivision step changes (crossing a zoom level)
 * the generation changes, and records from a different generation do not match.
 */

import type { IdSet } from '../../api/model.js';
import { KeysByRow } from './keys-by-row.js';

/** Contents of a cache entry */
interface TerrainFillEntry {
  flatCoords: number[];
  indices: number[];
  /**
   * Fingerprint of the subdivision (the configuration of steps that produced this result)
   *
   * Back when it was held as a sequential generation number, everything went stale as soon
   * as the subdivision range moved, and even features that stayed entirely inside the range
   * were subdivided again (several hundred milliseconds on every pan). With a fingerprint
   * the result can be reused as long as "the tile configuration and coarsening covering
   * that feature" is the same.
   */
  signature: string;
  /** The original triangulation index array (only the reference is kept, to check identity) */
  source: readonly number[];
  /**
   * The grid spacing actually used for the subdivision (in Mercator units)
   *
   * The outline drifts apart unless it is subdivided on the same grid as the fill. The step
   * of the fill becomes coarser depending on the budget, so unless it is remembered along
   * with the result, the outline would sit on a different grid only when the cache is hit.
   */
  grid: number;
}

/**
 * Result cache for terrain tessellation
 */
export class TerrainFillCache {
  private cache: Map<string, Map<number, TerrainFillEntry>> = new Map();
  /** The features kept, by the references of their rows */
  private readonly rows = new KeysByRow();

  /**
   * Gets a subdivision result (null when the fingerprint or the source data differs)
   */
  get(
    featureId: string,
    partIndex: number,
    signature: string,
    source: readonly number[],
  ): { flatCoords: number[]; indices: number[]; grid: number } | null {
    const entry = this.cache.get(featureId)?.get(partIndex);
    if (!entry || entry.signature !== signature || entry.source !== source) return null;
    return { flatCoords: entry.flatCoords, indices: entry.indices, grid: entry.grid };
  }

  /**
   * Stores a subdivision result
   */
  set(
    featureId: string,
    partIndex: number,
    signature: string,
    source: readonly number[],
    flatCoords: number[],
    indices: number[],
    grid: number,
  ): void {
    let parts = this.cache.get(featureId);
    if (!parts) {
      parts = new Map();
      this.cache.set(featureId, parts);
      this.rows.made(featureId, this.cache);
    }
    parts.set(partIndex, { flatCoords, indices, signature, source, grid });
  }

  /**
   * Deletes the records of a specific feature (all parts)
   */
  delete(featureId: string): void {
    this.cache.delete(featureId);
  }

  /**
   * Gives what reads the reference of the row of a feature of the document, so that the entries of
   * a set of rows are dropped by the references of its rows (`deleteIn`): the entries kept before,
   * whose rows were not noted, are dropped
   */
  readRowsWith(refOf: (id: string) => number | undefined): void {
    this.cache.clear();
    this.rows.clear();
    this.rows.readRowsWith(refOf);
  }

  /**
   * Deletes the cache entries of the features of a set, walking the smaller of the set and the
   * entries kept, without listing a set of rows by its IDs (a set of rows reads the ID of each of
   * its rows to list them): a set of rows given with the references of its rows is walked by them
   *
   * @param refs - The references of the rows of a set of rows (null for another set)
   */
  deleteIn(ids: Pick<IdSet, 'count' | 'has' | 'iterate'>, refs: Int32Array | null = null): void {
    this.rows.deleteIn(this.cache, ids, refs);
  }

  /**
   * Discards everything
   */
  clear(): void {
    this.cache.clear();
    this.rows.clear();
  }

  /**
   * The number of parts held
   */
  size(): number {
    let size = 0;
    for (const parts of this.cache.values()) size += parts.size;
    return size;
  }
}

// No global instance is placed here. A subdivision result depends on "the generation and
// step of that instance", so its owner is the TerrainContext of each draw instance
// (`view/terrain/context.ts`). Back when it was shared by feature id, there was a defect
// where triangles subdivided with the step of another instance could be picked up.
