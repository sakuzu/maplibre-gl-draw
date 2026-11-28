// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The features of the rows the drawing of the layers from their rows draws at once
 * (`table-retained.ts`), kept by their IDs with the frame each was drawn in last, so that a row
 * drawn at once in every frame does not make its feature again in every frame. They are the
 * features as the document holds them: the drawing puts the sketches over them where it draws
 * them, once
 *
 * A feature goes when a change of the document creates, updates or deletes it, and every feature
 * goes when the document is replaced. Up to {@link IMMEDIATE_CACHE_LIMIT} are kept: once the
 * number is reached, the ones not drawn in the frame go, once a frame.
 */

import type { Feature, StoreChange } from '../../store/types.js';

/**
 * The number of features made from rows that are kept for the rows drawn at once
 *
 * A feature is kept while its row does not change; above this number, the features of the rows
 * not drawn in the frame are let go. A first estimate, to be set from measured data.
 */
export const IMMEDIATE_CACHE_LIMIT = 50_000;

/**
 * The features kept of the rows drawn at once
 *
 * @internal
 */
export class AtOnceFeatures {
  /** The features, by their IDs, with the frame each was drawn in last */
  readonly #kept = new Map<string, { feature: Feature; frame: number }>();
  /** The frame the features not drawn in it were let go in last */
  #trimmed = -1;

  /** @param read Reads the feature of an ID from the document (undefined for none) */
  constructor(private readonly read: (id: string) => Feature | undefined) {}

  /** The number of features kept */
  get size(): number {
    return this.#kept.size;
  }

  /**
   * The feature of a row drawn at once in a frame: the one kept while its row has not changed,
   * else read (and kept while there is room)
   */
  featureOf(id: string, frame: number): Feature | undefined {
    const kept = this.#kept.get(id);
    if (kept) {
      kept.frame = frame;
      return kept.feature;
    }
    const feature = this.read(id);
    if (!feature) return undefined;
    if (this.#kept.size >= IMMEDIATE_CACHE_LIMIT && this.#trimmed !== frame) {
      // Full: the features not drawn in this frame go, once a frame
      this.#trimmed = frame;
      for (const [keptId, entry] of this.#kept) {
        if (entry.frame !== frame) this.#kept.delete(keptId);
      }
    }
    if (this.#kept.size < IMMEDIATE_CACHE_LIMIT) this.#kept.set(id, { feature, frame });
    return feature;
  }

  /** Calls `fn` with every feature kept that was drawn in a frame, and its ID */
  forEachDrawnIn(frame: number, fn: (id: string, feature: Feature) => void): void {
    for (const [id, kept] of this.#kept) {
      if (kept.frame === frame) fn(id, kept.feature);
    }
  }

  /** Lets go of the features kept of the rows a change of the document changed */
  forget(change: StoreChange): void {
    if (this.#kept.size === 0) return;
    if (change.reset) {
      this.#kept.clear();
      return;
    }
    const features = change.features;
    if (!features) return;
    for (const feature of features.created ?? []) this.#kept.delete(feature.id);
    for (const { id } of features.updated ?? []) this.#kept.delete(id);
    for (const feature of features.deleted ?? []) this.#kept.delete(feature.id);
  }

  /** Lets go of every feature kept */
  clear(): void {
    this.#kept.clear();
  }
}
