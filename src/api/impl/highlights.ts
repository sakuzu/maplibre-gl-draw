// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.highlights`: sets of features, each feature in a frame of the color of its set
 *
 * The target of a set is read once, when it is set, into a set of IDs the drawing reads: an array
 * of IDs is copied, a set of IDs is kept as it is (it does not change), and the features of layers
 * are the rows the layers hold then. An ID that names nothing is kept: its feature is framed once
 * it is drawn. The shape of a target is checked as the target of a bulk edit is
 * (`bulk-target.ts`). Nothing of the document nor of the selection changes, no event is sent, and
 * nothing is saved.
 */

import type { BBox } from '../../geometry/types.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { HighlightSets } from '../../view/highlight-sets.js';
import { DrawError } from '../errors.js';
import type { FeatureTarget } from '../features.js';
import type { Highlight, HighlightsCollection } from '../highlights.js';
import type { IdSet } from '../model.js';
import { createTargetReader } from './bulk-target.js';
import { makeIdSet } from './id-set.js';
import type { ResourceDeps } from './shared.js';
import { invalidInput, isRecord, requireIds, requireRecord } from './shared.js';

/** A color `#rrggbb` */
const COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * Creates `draw.highlights` over the sets of the instance
 *
 * @internal
 */
export function createHighlights(
  sets: HighlightSets,
  deps: Pick<ResourceDeps, 'store'>,
  boxOf: (id: string) => BBox | null = () => null,
): HighlightsCollection {
  const { store } = deps;
  const targets = createTargetReader(store, undefined);

  /** Whether a target is a set of IDs read through its methods */
  const isIdSet = (target: unknown): target is IdSet =>
    isRecord(target) &&
    typeof target.count === 'function' &&
    typeof target.has === 'function' &&
    typeof target.iterate === 'function';

  /** Reads a target once into a set of IDs (throws `invalidInput` for a wrong one) */
  const idsOf = (target: unknown): IdSet => {
    if (isRecord(target) && Object.keys(target).length === 1 && 'selection' in target) {
      throw invalidInput('The target of a set cannot be { selection: true }');
    }
    if (Array.isArray(target)) return makeIdSet(requireIds(target, 'The target'));
    // A set of IDs is kept as it is: its rows are looked up when the set is read
    if (isIdSet(target)) return target;
    // Throws for a target of a wrong shape; the selection is never read (refused above)
    const { refs } = targets.readTarget(target as FeatureTarget, undefined);
    if (isRecord(target) && 'layerIds' in target) return store.featureSetOfRows(refs);
    return target as IdSet;
  };

  /** A set as it is given back: `frames` only when it was given */
  const frozen = (set: {
    id: string;
    target: unknown;
    color: string;
    framesGiven?: boolean;
  }): Highlight =>
    Object.freeze({
      id: set.id,
      target: set.target as FeatureTarget,
      color: set.color,
      ...(set.framesGiven === undefined ? {} : { frames: set.framesGiven }),
    });

  return {
    // A value, not a getter: the instance's methods are what throw once it is destroyed
    capacity: sets.capacity,
    list: () => sets.list().map(frozen),
    set(input) {
      requireRecord(input, 'The set');
      const { id, target, color, frames } = input as unknown as Record<string, unknown>;
      if (typeof id !== 'string' || id === '') {
        throw invalidInput('The ID of a set must be a string that is not empty');
      }
      if (id.startsWith(DRAW_PROPERTY_PREFIX)) {
        throw invalidInput(`The ID of a set cannot start with ${DRAW_PROPERTY_PREFIX}`);
      }
      if (typeof color !== 'string' || !COLOR.test(color)) {
        throw invalidInput('The color of a set must be a hex color #rrggbb');
      }
      if (frames !== undefined && typeof frames !== 'boolean') {
        throw invalidInput('frames of a set must be true or false');
      }
      const ids = idsOf(target);
      const given = frames as boolean | undefined;
      const set = sets.set({ id, target, color, ids, frames: given, framesGiven: given });
      if (!set) {
        throw new DrawError(
          'tooManyItems',
          `${sets.capacity} sets are drawn and none of them has the ID ${JSON.stringify(id)}`,
        );
      }
      return frozen(set);
    },
    remove(id) {
      if (typeof id !== 'string') return false;
      return sets.remove(id);
    },
    getBox(id) {
      if (typeof id !== 'string' || !sets.has(id)) return null;
      return boxOf(id);
    },
  };
}
