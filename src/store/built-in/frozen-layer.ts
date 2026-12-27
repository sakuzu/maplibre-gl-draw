// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import type { Layer } from '../types.js';

/**
 * A copy of a layer, frozen, as the built-in Store holds it: `null` of its optional fields is read
 * as `undefined`, and a layer without a base style has no key for it
 *
 * @internal
 */
export function frozenLayer(layer: Layer): Layer {
  const copy: Layer = { ...layer };
  if ((copy.metadata as unknown) === null) copy.metadata = undefined;
  if ((copy.styleRule as unknown) === null) copy.styleRule = undefined;
  if (!copy.baseStyle) delete copy.baseStyle;
  return Object.freeze(copy);
}
