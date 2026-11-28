// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The buffer of the places of many rows written together (a group deleted, features moved): the
 * places are taken while the write runs and written to the Store when it ends, one write of the
 * Store per layer, and what the writes of the layer told meanwhile waits with them
 */

import type { FeatureRowField, FeatureTables } from '../../../store/built-in/types.js';
import type { StoreChange } from '../../../store/types.js';
import { appendChange, type Folds, isEmptyChange, newFolds } from './change-parts.js';
import type { FeatureCache } from './feature-cache.js';
import type { MovesBefore } from './moves-before.js';
import { NOTES, type Notes, noteFeaturesWritten, noteMoved, notesFor, notesOf } from './notes.js';
import type { Notify } from './notify.js';
import type { PlaceReads } from './place-reads.js';
import { RefusedWrite, type StoreEntry } from './store-entry.js';

/** The buffer of the places of many rows written together (see the head of the file) */
export function createPlaceBuffer(
  tables: FeatureTables,
  storeEntry: StoreEntry,
  cache: FeatureCache,
  places: PlaceReads,
  movesBefore: MovesBefore,
  notify: Notify,
) {
  const { layerOfRow } = places;
  const { notePlacesWritten } = movesBefore;

  /**
   * The places of rows written while a write of many places runs (see `placesTogether`), not
   * written to the Store yet: by reference, the layer the row is in and the fields of its place.
   * The reads of the place of a row take them as written, and a read of the order or of the
   * values of rows writes them first
   */
  let pendingPlaces: Map<
    number,
    { layerId: string; fields: Map<FeatureRowField, unknown> }
  > | null = null;

  /** The groups the features taken out of them left, while a write of many places runs */
  let pendingLeftGroups: string[] | null = null;

  /**
   * Writes the places taken (see `pendingPlaces`): one write of the Store per layer, for the rows
   * whose places have the same fields, in the order they were taken
   */
  const writePendingPlaces = (): void => {
    const places = pendingPlaces;
    if (!places || places.size === 0) return;
    pendingPlaces = new Map();
    const writes = new Map<string, { refs: number[]; fields: Map<FeatureRowField, unknown[]> }>();
    for (const [ref, { layerId, fields }] of places) {
      const names = [...fields.keys()].sort();
      const at = `${layerId}\n${names.join('\n')}`;
      let write = writes.get(at);
      if (!write) {
        write = { refs: [], fields: new Map(names.map((name) => [name, []])) };
        writes.set(at, write);
      }
      write.refs.push(ref);
      for (const [name, value] of fields) write.fields.get(name)?.push(value);
    }
    const batches = [...writes.values()];
    for (let i = 0; i < batches.length; i++) {
      const rows = Int32Array.from(batches[i].refs);
      const before = placesBeforeWrite(rows);
      try {
        storeEntry.writeRows({ rows, fields: batches[i].fields });
      } catch (error) {
        // The rows of this write and of the writes after it are not written
        if (error instanceof RefusedWrite) {
          for (let k = i; k < batches.length; k++) {
            for (const ref of batches[k].refs) placeScope?.refused.add(ref);
          }
        }
        throw error;
      }
      notePlacesWritten(before);
      if (placeScope) {
        for (const ref of rows) placeScope.applied.add(ref);
      }
    }
  };

  /**
   * What the writes of the layer did while the places of many rows waited to be written (see
   * `placesTogether`): told with the writes when the places are written, and without what the
   * Store refused to write
   */
  interface PlaceScope {
    readonly change: StoreChange;
    readonly folds: Folds;
    /** The rows whose places the Store wrote */
    readonly applied: Set<number>;
    /** The rows whose places the Store refused, or that were not written after a refusal */
    readonly refused: Set<number>;
    /** How many writes of the Store had applied when it started (a write applied after it) */
    readonly writesBefore: number;
  }

  let placeScope: PlaceScope | null = null;

  /**
   * Ends what waited with the places of many rows: added to the change being built; after a
   * refusal, without the features whose places were not written (they are read again from their
   * rows), and nothing at all when no write applied
   */
  const endPlaceScope = (scope: PlaceScope, refused: boolean): void => {
    placeScope = null;
    const { change } = scope;
    if (refused) {
      const gone = new Set<string>();
      for (const ref of scope.refused) {
        if (scope.applied.has(ref)) continue;
        const id = tables.getRowId(ref);
        if (id !== undefined) gone.add(id);
      }
      for (const id of gone) cache.forget(id);
      if (storeEntry.applied === scope.writesBefore) return;
      const features = change.features;
      if (features && gone.size > 0) {
        if (features.created) features.created = features.created.filter((f) => !gone.has(f.id));
        if (features.updated) features.updated = features.updated.filter((u) => !gone.has(u.id));
        if (features.deleted) features.deleted = features.deleted.filter((f) => !gone.has(f.id));
        for (const key of ['created', 'updated', 'deleted'] as const) {
          if (features[key]?.length === 0) delete features[key];
        }
        if (Object.keys(features).length === 0) delete change.features;
      }
      const notes = (change as { [NOTES]?: Notes })[NOTES];
      if (notes) {
        for (const id of gone) {
          notes.created.delete(id);
          notes.updated.delete(id);
          notes.moved.delete(id);
          notes.deleted.delete(id);
        }
      }
    }
    if (!isEmptyChange(change)) notify.appendDocument(change);
  };

  /**
   * Runs a write of the places of many rows: the places are written when it ends, one write of
   * the Store per layer (a write of the Store that places one row puts the whole order of its
   * layer in place again)
   *
   * @returns The groups the features taken out of them left, which the caller deletes when they
   *   are empty (none for a write inside one already under way)
   */
  const together = (fn: () => void): string[] => {
    if (pendingPlaces) {
      fn();
      return [];
    }
    pendingPlaces = new Map();
    pendingLeftGroups = [];
    const scope: PlaceScope = {
      change: {},
      folds: newFolds(),
      applied: new Set(),
      refused: new Set(),
      writesBefore: storeEntry.applied,
    };
    placeScope = scope;
    let left: string[] = [];
    try {
      try {
        fn();
      } catch (error) {
        // A refusal stops the write: the places taken are not written
        if (error instanceof RefusedWrite) {
          for (const ref of pendingPlaces?.keys() ?? []) scope.refused.add(ref);
          pendingPlaces?.clear();
        }
        throw error;
      } finally {
        left = pendingLeftGroups;
        writePendingPlaces();
      }
    } catch (error) {
      pendingPlaces = null;
      pendingLeftGroups = null;
      endPlaceScope(scope, error instanceof RefusedWrite);
      throw error;
    }
    pendingPlaces = null;
    pendingLeftGroups = null;
    endPlaceScope(scope, false);
    return left;
  };

  /** Whether the change being built created a feature (as its notes say) */
  const createdNow = (id: string): boolean =>
    (placeScope !== null && notesOf(placeScope.change)?.created.has(id) === true) ||
    notify.createdNow(id);

  /** Whether the change being built deleted a feature (as its notes say) */
  const deletedNow = (id: string): boolean =>
    (placeScope !== null && notesOf(placeScope.change)?.deleted.has(id) === true) ||
    notify.deletedNow(id);

  /**
   * Where the rows a write is about to place are, while the changes are noted in the words of
   * the features: read before the write, noted once it applied (see `notePlacesWritten`)
   */
  function placesBeforeWrite(refs: ArrayLike<number>): ReturnType<MovesBefore['placesBefore']> {
    return movesBefore.placesBefore(refs, createdNow);
  }

  /** Adds what a write of the instance did to the change being built */
  const mergeDocument = (change: StoreChange): void => {
    // While the places of many rows wait to be written, what the writes did waits with them
    if (!placeScope) {
      notify.mergeDocument(change);
      return;
    }
    if (change.features && notify.wanted()) {
      noteFeaturesWritten(change, placeScope.change, (id) => tables.getRowRef(id));
    }
    appendChange(placeScope.change, change, placeScope.folds);
  };

  /** Notes a feature a write put in another place, in the change being built */
  const noteMovedNow = (id: string, ref: number): void => {
    if (placeScope) noteMoved(notesFor(placeScope.change), id, ref);
    else notify.noteMovedInDocument(id, ref);
  };

  /** Takes the place written to a row (its fields `parent` and `orderKey`), to write it at the end */
  const take = (ref: number, fields: ReadonlyMap<FeatureRowField, readonly unknown[]>): void => {
    if (!pendingPlaces) return;
    const known = pendingPlaces.get(ref);
    if (known) {
      for (const [name, values] of fields) known.fields.set(name, values[0]);
    } else {
      const values = new Map<FeatureRowField, unknown>();
      for (const [name, written] of fields) values.set(name, written[0]);
      pendingPlaces.set(ref, { layerId: layerOfRow(ref), fields: values });
    }
  };

  return {
    writePendingPlaces,
    together,
    take,
    mergeDocument,
    noteMoved: noteMovedNow,
    deletedNow,
    placesBeforeWrite,
    /** Whether a write of many places runs (the places written are taken) */
    isOpen: (): boolean => pendingPlaces !== null,
    /** Whether places are taken and not written yet */
    hasPlaces: (): boolean => pendingPlaces !== null && pendingPlaces.size > 0,
    /** A field of the place taken for a row, undefined when none is */
    fieldOf: (ref: number, field: FeatureRowField): unknown =>
      pendingPlaces?.get(ref)?.fields.get(field),
    /**
     * Notes a group a feature left while a write of many places runs (deleted once the places
     * are written, when it is empty): false when none runs
     */
    noteLeftGroup: (groupId: string): boolean => {
      if (!pendingLeftGroups) return false;
      pendingLeftGroups.push(groupId);
      return true;
    },
  };
}

/** The buffer of the places of many rows written together (see `createPlaceBuffer`) */
export type PlaceBuffer = ReturnType<typeof createPlaceBuffer>;
