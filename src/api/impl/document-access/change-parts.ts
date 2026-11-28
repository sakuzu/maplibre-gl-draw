// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The parts of the changes told by the layer over the Store, gathered and folded */

import type { Feature, StoreChange } from '../../../store/types.js';
import { mergeNotes, NOTES, type Notes, notesFor } from './notes.js';

export type LayerUpdate = NonNullable<NonNullable<StoreChange['layers']>['updated']>[number];
export type GroupUpdate = NonNullable<NonNullable<StoreChange['groups']>['updated']>[number];

/** The entries of a change that fold into one per ID */
export interface Folds {
  readonly layers: Map<string, number>;
  readonly groups: Map<string, number>;
}

export function newFolds(): Folds {
  return { layers: new Map(), groups: new Map() };
}

/** Adds the items to a list, or makes one of them */
export function appended<T>(existing: T[] | undefined, items: readonly T[]): T[] {
  if (existing) {
    existing.push(...items);
    return existing;
  }
  return [...items];
}

/** Adds updates, folding those of one ID into one entry that keeps the first `previous` */
export function foldedUpdates<T extends LayerUpdate | GroupUpdate>(
  existing: T[] | undefined,
  items: readonly T[],
  index: Map<string, number>,
  make: (item: T, previous: T) => T,
): T[] {
  const list = existing ?? [];
  for (const item of items) {
    const at = index.get(item.id);
    if (at === undefined) {
      index.set(item.id, list.length);
      list.push(item);
    } else {
      list[at] = make(item, list[at]);
    }
  }
  return list;
}

/** Adds a change to the change being built, as one notification of the Store gathers them */
export function appendChange(target: StoreChange, change: StoreChange, folds: Folds): void {
  if (change.features) {
    if (!target.features) target.features = {};
    const t = target.features;
    if (change.features.created) t.created = appended(t.created, change.features.created);
    if (change.features.updated) t.updated = appended(t.updated, change.features.updated);
    if (change.features.deleted) t.deleted = appended(t.deleted, change.features.deleted);
  }
  if (change.layers) {
    if (!target.layers) target.layers = {};
    const t = target.layers;
    if (change.layers.created) t.created = appended(t.created, change.layers.created);
    if (change.layers.updated) {
      t.updated = foldedUpdates(t.updated, change.layers.updated, folds.layers, (item, at) => ({
        id: item.id,
        layer: item.layer,
        previous: at.previous,
      }));
    }
    if (change.layers.deleted) t.deleted = appended(t.deleted, change.layers.deleted);
    if (change.layers.orderChanged) t.orderChanged = change.layers.orderChanged;
  }
  if (change.groups) {
    if (!target.groups) target.groups = {};
    const t = target.groups;
    if (change.groups.created) t.created = appended(t.created, change.groups.created);
    if (change.groups.updated) {
      t.updated = foldedUpdates(t.updated, change.groups.updated, folds.groups, (item, at) => ({
        id: item.id,
        group: item.group,
        previous: at.previous,
      }));
    }
    if (change.groups.deleted) t.deleted = appended(t.deleted, change.groups.deleted);
  }
  if (change.layerReorder) target.layerReorder = change.layerReorder;
  if (change.groupReorder) target.groupReorder = change.groupReorder;
  if (change.selection) target.selection = change.selection;
  if (change.editing) {
    if (!target.editing) target.editing = {};
    const t = target.editing;
    if (change.editing.started) t.started = appended(t.started, change.editing.started);
    if (change.editing.ended) t.ended = appended(t.ended, change.editing.ended);
  }
  if (change.tentative) target.tentative = change.tentative;
  if (change.mode) target.mode = change.mode;
  if (change.uiStateChanged) target.uiStateChanged = true;
  if (change.reset === true) target.reset = true;
  if (change.metadata) target.metadata = change.metadata;
  if (change.files) {
    if (!target.files) target.files = {};
    const t = target.files;
    if (change.files.created) t.created = appended(t.created, change.files.created);
    if (change.files.deleted) t.deleted = appended(t.deleted, change.files.deleted);
  }
  const notes = (change as { [NOTES]?: Notes })[NOTES];
  if (notes) mergeNotes(notesFor(target), notes);
}

/**
 * Folds the features a change deleted and created again with their IDs into updates (see
 * `feature.updated`): one each, from what it was before the change to what it is now. The
 * updates of such a feature before its deletion and after its creation fold into it. A feature
 * created by the change before it was deleted is left as it is
 */
export function foldMadeAgain(features: NonNullable<StoreChange['features']>): void {
  const { created, deleted } = features;
  if (!created?.length || !deleted?.length) return;
  const gone = new Map<string, Feature>();
  for (const feature of deleted) if (!gone.has(feature.id)) gone.set(feature.id, feature);
  const madeBefore = new Set(created);
  const again = created.filter((feature) => {
    const before = gone.get(feature.id);
    return before !== undefined && !madeBefore.has(before);
  });
  if (again.length === 0) return;
  const ids = new Set(again.map((feature) => feature.id));
  type Update = NonNullable<typeof features.updated>[number];
  const updates = new Map<string, Update[]>();
  const kept: Update[] = [];
  for (const update of features.updated ?? []) {
    if (!ids.has(update.id)) {
      kept.push(update);
      continue;
    }
    const list = updates.get(update.id) ?? [];
    list.push(update);
    updates.set(update.id, list);
  }
  for (const feature of again) {
    const before = gone.get(feature.id) as Feature;
    const list = updates.get(feature.id) ?? [];
    // The updates up to the value deleted came before the deletion, the others after the creation
    const last = list.findIndex((update) => update.feature === before);
    const after = list.slice(last + 1);
    kept.push({
      id: feature.id,
      feature: after.length > 0 ? after[after.length - 1].feature : feature,
      previous: last >= 0 ? list[0].previous : before,
    });
  }
  features.created = created.filter((feature) => !ids.has(feature.id));
  features.deleted = deleted.filter((feature) => !ids.has(feature.id));
  features.updated = kept;
  if (features.created.length === 0) delete features.created;
  if (features.deleted.length === 0) delete features.deleted;
}

/** Whether a change tells a change of the document (not of the state of this client alone) */
export function changesDocument(change: StoreChange): boolean {
  return (
    change.features !== undefined ||
    change.layers !== undefined ||
    change.groups !== undefined ||
    change.layerReorder !== undefined ||
    change.groupReorder !== undefined ||
    change.metadata !== undefined ||
    change.files !== undefined ||
    change.reset === true
  );
}

/** Whether a change holds nothing */
export function isEmptyChange(change: StoreChange): boolean {
  return Object.keys(change).length === 0;
}
