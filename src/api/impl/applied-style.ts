// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** How the look a feature is drawn with is put together (`getAppliedStyle`, `summarize`) */

import type { FeatureStyle, FeatureStyleResolved } from '../model.js';

/**
 * The defaults of a type with the style of a feature on top, the color of the layer rule already
 * in that style; a key whose value is undefined takes the default, and is left out when it has none
 *
 * @internal
 */
export function mergeAppliedStyle(
  defaults: FeatureStyleResolved,
  own: FeatureStyle | undefined,
): FeatureStyleResolved {
  if (own === undefined) return { ...defaults };
  const look = { ...defaults, ...own } as Record<string, unknown>;
  for (const key of Object.keys(own)) {
    if (look[key] !== undefined) continue;
    if (key in defaults) look[key] = defaults[key as keyof FeatureStyleResolved];
    else delete look[key];
  }
  return look as unknown as FeatureStyleResolved;
}
