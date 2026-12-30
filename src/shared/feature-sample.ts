// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a definition that overrides a built-in type is given of a feature to say whether it takes
 * it (`appliesTo`)
 *
 * The public name is `FeatureCandidate`. It holds nothing else at run time either, so that an
 * answer cannot come to depend on the geometry or the ID of the feature, which a row is asked for without.
 */

import type { Feature, FeatureStyle, FeatureType } from './types/model.js';

/**
 * The type and the style of a feature, its layer, and its attributes read one at a time
 *
 * @internal
 */
export interface FeatureSample {
  readonly type: FeatureType;
  readonly style: Readonly<FeatureStyle>;
  getProperty(key: string): unknown;
  /** The ID of the layer the feature is in (an extension may read the look of the layer) */
  readonly layerId?: string;
}

/** What the sample of a feature is read from */
type Sampled = Pick<Feature, 'type' | 'style' | 'properties' | 'layerId'>;

/**
 * The sample of a feature that is already made (undefined for none): the attributes it holds only,
 * as they are read of a row (nothing a key such as `constructor` finds on every object)
 *
 * @internal
 */
export function sampleOf(feature: Sampled): FeatureSample;
export function sampleOf(feature: Sampled | undefined): FeatureSample | undefined;
export function sampleOf(feature: Sampled | undefined): FeatureSample | undefined {
  if (!feature) return undefined;
  const { type, style, properties, layerId } = feature;
  return {
    type,
    style,
    getProperty: (key) => (Object.hasOwn(properties, key) ? properties[key] : undefined),
    layerId,
  };
}
