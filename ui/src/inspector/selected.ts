// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// What is selected at the moment a button is pressed.
//
// While a bulk edit is written in parts, the inspector shows what was there before it, and the
// selection of core holds the features the edit deleted until it ends. So a button asks here
// first: it never writes to what is no longer selected, and leaves out what is gone.

import type { IdSet } from '@sakuzu/maplibre-gl-draw';
import type { InspectorDraw } from './types.js';

/** The features selected now, or null when what is selected is not features */
export function selectedFeatureIds(draw: Pick<InspectorDraw, 'selection'>): IdSet | null {
  const { type, ids } = draw.selection.get();
  return type === 'feature' ? ids : null;
}

/** The IDs that name a feature, in their order, without those of features deleted since */
export function existingIds(draw: Pick<InspectorDraw, 'features'>, ids: IdSet): string[] {
  return draw.features.getMany([...ids.iterate()]).flatMap((f) => (f ? [f.id] : []));
}

/** Whether an item the inspector shows is still selected, and still there */
export function isStillSelected(
  draw: Pick<InspectorDraw, 'selection' | 'features' | 'layers' | 'groups'>,
  type: 'feature' | 'layer' | 'group',
  id: string,
): boolean {
  const now = draw.selection.get();
  if (now.type !== type || !now.ids.has(id)) return false;
  const items = { feature: draw.features, layer: draw.layers, group: draw.groups }[type];
  return items.get(id) !== undefined;
}
