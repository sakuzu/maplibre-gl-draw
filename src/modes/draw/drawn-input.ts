// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import type { FeatureInput, FeatureStyle } from '../../api/model.js';

/**
 * What a built-in drawing mode commits: a feature, with the style it is given of its own where the
 * layer it goes into has no base style for the key
 *
 * A mode does not know the layer when it commits, so `commitFeature` puts the default style in once
 * it has decided the layer. It is not of the public contract.
 *
 * @internal
 */
export interface DrawnInput extends FeatureInput {
  readonly defaultStyle?: FeatureStyle;
}
