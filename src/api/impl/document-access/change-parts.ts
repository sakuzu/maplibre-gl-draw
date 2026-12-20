// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The parts of the changes told by the layer over the Store, gathered and folded */

import type { Feature, StoreChange } from '../../../store/types.js';
import { mergeNotes, NOTES, type Notes, notesFor } from './notes.js';

type LayerUpdate = NonNullable<NonNullable<StoreChange['layers']>['updated']>[number];
type GroupUpdate = NonNullable<NonNullable<StoreChange['groups']>['updated']>[number];

/** The entries of a change that fold into one per ID */
export interface Folds {
  readonly layers: Map<string, number>;
  readonly groups: Map<string, number>;
}

export function newFolds(): Folds {
  return { layers: new Map(), groups: new Map() };
}

/** Adds the items to a list, or makes one of them */
function appended<T>(existing: T[] | undefined, items: readonly T[]): T[] {
  if (existing) {
    existing.push(...items);
    return existing;
  }
  return [...items];
}

/** Adds updates, folding those of one ID into one entry that keeps the first `previous` */
function foldedUpdates<T extends LayerUpdate | GroupUpdate>(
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
 * Folds the features a change deleted and created again with their IDs (see `feature.updated`),
 * however many times: one there at the end is updated once, from what it was before the change to
 * what it is now, with the updates of it the change made; one that is not is deleted once, as it
 * was before its first deletion. Of a feature the change created first, the last creation is told,
 * with the updates after it, and its deletion when it is not there at the end
 */
export function foldMadeAgain(features: NonNullable<StoreChange['features']>): void {
  const { created, deleted } = features;
  if (!created?.length || !deleted?.length) return;
  /** What the change did to a feature it both deleted and created, in the order it did it */
  interface Remade {
    readonly created: Feature[];
    readonly updates: Update[];
    readonly deleted: Feature[];
  }
  type Update = NonNullable<typeof features.updated>[number];
  const remade = new Map<string, Remade>();
  const goneIds = new Set(deleted.map((feature) => feature.id));
  for (const feature of created) {
    if (!goneIds.has(feature.id)) continue;
    const of = remade.get(feature.id);
    if (of) of.created.push(feature);
    else remade.set(feature.id, { created: [feature], updates: [], deleted: [] });
  }
  if (remade.size === 0) return;
  for (const feature of deleted) remade.get(feature.id)?.deleted.push(feature);
  for (const update of features.updated ?? []) remade.get(update.id)?.updates.push(update);
  // Created and deleted once: told so as it is
  for (const [id, of] of remade) if (of.created.length === 1 && createdFirst(of)) remade.delete(id);
  if (remade.size === 0) return;
  const ids = new Set(remade.keys());
  const kept = (features.updated ?? []).filter((update) => !ids.has(update.id));
  const left: Feature[] = [];
  /** The last creation of each feature that was not there before the change */
  const last: Feature[] = [];
  for (const [id, of] of remade) {
    if (of.created.length > of.deleted.length || createdFirst(of)) {
      let value = of.created[of.created.length - 1];
      last.push(value);
      for (const update of of.updates) {
        if (update.previous !== value) continue;
        kept.push(update);
        value = update.feature;
      }
      if (of.created.length === of.deleted.length) left.push(value);
      continue;
    }
    const before = of.deleted[0];
    // The updates up to the first value deleted came before its deletion, those after the last
    // one after the last creation
    const first = of.updates.findIndex((update) => update.feature === before);
    const previous = first >= 0 ? of.updates[0].previous : before;
    if (of.deleted.length > of.created.length) {
      kept.push(...of.updates.slice(0, first + 1));
      left.push(before);
      continue;
    }
    const values = new Set(of.deleted);
    const made = of.created[of.created.length - 1];
    let now = made;
    for (const { feature } of of.updates) now = values.has(feature) ? made : feature;
    kept.push({ id, feature: now, previous });
  }
  features.created = [...created.filter((feature) => !ids.has(feature.id)), ...last];
  features.deleted = [...deleted.filter((feature) => !ids.has(feature.id)), ...left];
  features.updated = kept;
  if (features.updated.length === 0) delete features.updated;
  if (features.created.length === 0) delete features.created;
  if (features.deleted.length === 0) delete features.deleted;
}

/**
 * Whether the change created a feature before it deleted it, and it is not there at the end: it
 * created it as often as it deleted it, and the first value deleted is the one created, or one an
 * update made of it
 */
function createdFirst(of: {
  readonly created: readonly Feature[];
  readonly updates: readonly { readonly feature: Feature; readonly previous: Feature }[];
  readonly deleted: readonly Feature[];
}): boolean {
  if (of.created.length !== of.deleted.length) return false;
  let value = of.created[0];
  for (const { feature, previous } of of.updates) {
    if (value === of.deleted[0]) break;
    if (previous === value) value = feature;
  }
  return value === of.deleted[0];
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
