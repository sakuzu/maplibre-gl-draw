// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// What is selected at the moment a button is pressed, and the edits of it.
//
// While a bulk edit is written in parts, the inspector shows what was there before it, and the
// selection of core holds the features the edit deleted until it ends. So an edit asks here what is
// still selected and still there. That is not enough when the bulk edit has yet to delete a feature:
// core writes what waits for the features it is given before it edits them, and then refuses them
// all because one is gone. The edit is then run again without it.
//
// The edits are not wrapped in draw.transact: core would write what waits into that transaction, as
// an operation of its own, and not as a part of the bulk edit it belongs to.

import type { IdSet } from '@sakuzu/maplibre-gl-draw';
import type { InspectorDraw } from './types.js';

/** The features selected now, or null when what is selected is not features */
export function selectedFeatureIds(draw: Pick<InspectorDraw, 'selection'>): IdSet | null {
  const { type, ids } = draw.selection.get();
  return type === 'feature' ? ids : null;
}

/** The IDs that name a feature, in their order, without those of features deleted since */
function existingIds(draw: Pick<InspectorDraw, 'features'>, ids: IdSet): string[] {
  return draw.features.getMany([...ids.iterate()]).flatMap((f) => (f ? [f.id] : []));
}

/** Whether core threw because an item is not in the document */
function isNotFound(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'notFound';
}

/**
 * Runs an edit on those of the features that are in the document, again without the ones core
 * finds deleted
 *
 * @param edit - The edit, one call of core outside of a transaction, given the IDs left in their
 *   order; none when all of them are deleted
 */
export function editExisting<T>(
  draw: Pick<InspectorDraw, 'features'>,
  ids: IdSet,
  edit: (ids: string[]) => T,
): T {
  let left = existingIds(draw, ids);
  for (;;) {
    try {
      return edit(left);
    } catch (error) {
      if (!isNotFound(error)) throw error;
      const now = existingIds(draw, ids);
      if (now.length >= left.length) throw error;
      left = now;
    }
  }
}

/** Runs an edit of the item the inspector shows, when it is still selected and still there */
export function editSelected(
  draw: Pick<InspectorDraw, 'selection' | 'features' | 'layers' | 'groups'>,
  type: 'feature' | 'layer' | 'group',
  id: string,
  edit: () => void,
): void {
  const items = { feature: draw.features, layer: draw.layers, group: draw.groups }[type];
  const now = draw.selection.get();
  if (now.type !== type || !now.ids.has(id) || items.get(id) === undefined) return;
  try {
    edit();
  } catch (error) {
    if (!isNotFound(error) || items.get(id) !== undefined) throw error;
  }
}
