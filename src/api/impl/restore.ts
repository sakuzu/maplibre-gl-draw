// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `features.restore`: the values of features before changes, written back as one bulk edit
 *
 * The target is the rows of the values, given to the bulk edits as references of rows (the
 * deleted rows the values keep among them): a row is in it while its reference still names the
 * ID the values hold, and a row that is not there any more is left out and counted nowhere. The
 * edit is written in parts as any other, with the rows of each batch written as columns through
 * the layer (`writeRowValues`), one write per layer and per kind of write.
 *
 * - A row that several values hold is written once, with all of them, from the last value to
 *   the first: the values of its fields key by key (the first value given wins for a key two of
 *   them wrote), its deletion, and its geometry, whole, or vertex by vertex on the geometry the
 *   later values left, the diff followed to it first.
 * - A row written back with its parent goes into the layer of that parent, whichever layer it is
 *   in now: the parent itself when it is a layer, the layer of the group when the group is there,
 *   and the layer the group was in when the change was told when the group is gone (at the front
 *   of that layer).
 * - A layer that is gone is made again by nobody here. A row deleted in it stays deleted, as does a
 *   group; a row in another layer now stays at its place there when the layer it would go back
 *   into is gone, and takes back its other values (a whole geometry when it has as many values per
 *   position as those of the layer it is in). A position in a group is written back while the
 *   row is in that group or goes back into it, wherever the group is now.
 * - The groups are written back the first time the edit writes (or at its end when it has no
 *   row), for every value from the last to the first: the groups deleted come back where they
 *   were, those moved go back, and those whose values changed take them back. The groups the
 *   changes created are deleted at the end, once every row is written.
 * - What is written of the values is marked per row, from the start of the first `restore` of
 *   them: one that stopped leaves the rest, which the next `restore` of the same values writes;
 *   one that wrote everything uses them up.
 * - The keys of `properties` the options name are not written on the rows that are there: their
 *   values before are used up with the rest, and a row the values hold nothing else of is not
 *   written. A row that comes back (deleted now) comes back with every key. The keys are those
 *   of one call, not kept with the values.
 * - The values are checked when `restore` is called and again when it is about to write (a
 *   `restore` queued before it may have used them up), and are held until it ends.
 */

import type { BulkRowWork } from '../../operations/bulk-work.js';
import { axesField } from '../../shared/utils/position-axes.js';
import { sameValue } from '../../shared/utils/same-value.js';
import {
  compareRings,
  followVertexDiff,
  revertVertexDiff,
  type VertexGeometry,
} from '../../shared/utils/vertex-changes.js';
import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import { NO_GEOMETRY_TYPE } from '../../store/built-in/geometry-column.js';
import type { RowGeometries } from '../../store/built-in/row-geometries.js';
import type {
  FeatureRowField,
  FeatureTables,
  GeometryColumn,
  RowValues,
} from '../../store/built-in/types.js';
import type { GroupPlace, InstanceDocument } from '../../store/document-access.js';
import { DrawError } from '../errors.js';
import type { EditCounts, RestoreOptions } from '../features.js';
import type { BulkEdits } from './bulk-edits.js';
import {
  GEOMETRY_VERTICES,
  GEOMETRY_WHOLE,
  type GroupChanges,
  geometryOfRow,
  type RestoreMarks,
  restoreMarksOf,
  type SharedValues,
  sharedValuesOf,
  type ValueRows,
} from './feature-values.js';
import {
  groupLocked,
  invalidInput,
  isRecord,
  layerLocked,
  onlyLockOrVisibility,
} from './shared.js';
import type { ValuesKeeper } from './values-keeper.js';

/**
 * What `features.restore` is written with
 *
 * @internal
 */
export interface RestoreDeps {
  /** The layer over the Store */
  readonly layer: InstanceDocument;
  /** The bulk edits of the instance */
  readonly edits: BulkEdits;
  /** What the values before the changes keep */
  readonly values: ValuesKeeper;
  /** The amounts of work of the Store of the instance */
  readonly counts: WorkCounts | undefined;
}

/** The values given, each with what is written of it */
interface Given {
  readonly value: object;
  readonly shared: SharedValues;
  readonly marks: RestoreMarks;
}

/** A field not written back for a row (not marked in the write: the row keeps its value) */
const NOT_GIVEN: unique symbol = Symbol('not given');

/** No key left as it is */
const NO_FIELDS: ReadonlySet<FeatureRowField> = new Set();

/** The index of the geometry of a row that is not one of the geometries before (`GeometryBuilder`) */
const NO_SOURCE = -1;

/** Geometries put together as one column */
class GeometryBuilder {
  types: Uint8Array;
  partStarts: Int32Array;
  ringStarts: Int32Array;
  positionStarts: Int32Array;
  coordinates: Float64Array;
  rows = 0;
  parts = 0;
  rings = 0;
  positions = 0;
  readonly valuesPerPosition: number;
  /** The axes of each row, made with the first row that has some */
  axes: (VertexGeometry['axes'] | undefined)[] | undefined;

  constructor(rows: number, valuesPerPosition: number) {
    this.valuesPerPosition = valuesPerPosition;
    this.types = new Uint8Array(rows);
    this.partStarts = new Int32Array(rows + 1);
    this.ringStarts = new Int32Array(rows + 1);
    this.positionStarts = new Int32Array(rows + 1);
    this.coordinates = new Float64Array(rows * valuesPerPosition * 4);
  }

  /** Room for `count` more entries in an array of starts */
  static #grown(array: Int32Array, needed: number): Int32Array {
    if (needed <= array.length) return array;
    const out = new Int32Array(Math.max(needed, array.length * 2));
    out.set(array);
    return out;
  }

  /**
   * Adds a geometry: the rows of a column read in place, or one of its own, with its axes. A
   * value its column does not hold is not there (NaN)
   */
  add(g: VertexGeometry, type: number): void {
    const n = this.valuesPerPosition;
    const stride = g.valuesPerPosition;
    const width = Math.min(stride, n);
    const parts = g.ringStarts.length - 1;
    const firstRing = parts >= 0 ? g.ringStarts[0] : 0;
    const ringCount = parts >= 0 ? g.ringStarts[parts] - firstRing : 0;
    const firstPosition = g.positionStarts[firstRing] ?? 0;
    const positionCount =
      (g.positionStarts[firstRing + ringCount] ?? firstPosition) - firstPosition;
    this.types[this.rows] = type;
    if (g.axes !== undefined) {
      this.axes ??= new Array<VertexGeometry['axes'] | undefined>(this.types.length).fill(
        undefined,
      );
      this.axes[this.rows] = g.axes;
    }
    this.ringStarts = GeometryBuilder.#grown(this.ringStarts, this.parts + parts + 1);
    for (let p = 1; p <= parts; p++) {
      this.ringStarts[this.parts + p] = this.rings + (g.ringStarts[p] - firstRing);
    }
    this.positionStarts = GeometryBuilder.#grown(this.positionStarts, this.rings + ringCount + 1);
    for (let r = 1; r <= ringCount; r++) {
      this.positionStarts[this.rings + r] =
        this.positions + (g.positionStarts[firstRing + r] - firstPosition);
    }
    const needed = (this.positions + positionCount) * n;
    if (needed > this.coordinates.length) {
      const out = new Float64Array(Math.max(needed, this.coordinates.length * 2));
      out.set(this.coordinates);
      this.coordinates = out;
    }
    for (let q = 0; q < positionCount; q++) {
      const from = (firstPosition + q) * stride;
      const to = (this.positions + q) * n;
      for (let v = 0; v < n; v++) {
        this.coordinates[to + v] = v < width ? g.coordinates[from + v] : Number.NaN;
      }
    }
    this.parts += Math.max(parts, 0);
    this.rings += ringCount;
    this.positions += positionCount;
    this.rows += 1;
    this.partStarts[this.rows] = this.parts;
  }

  /** The column */
  build(): GeometryColumn {
    const column: RowGeometries = {
      types: this.types.subarray(0, this.rows),
      ...axesField(this.axes?.slice(0, this.rows)),
      coordinates: this.coordinates.subarray(0, this.positions * this.valuesPerPosition),
      valuesPerPosition: this.valuesPerPosition,
      partStarts: this.partStarts.subarray(0, this.rows + 1),
      ringStarts: this.ringStarts.subarray(0, this.parts + 1),
      positionStarts: this.positionStarts.subarray(0, this.rings + 1),
    };
    return column as GeometryColumn;
  }
}

/**
 * The fields of the keys of `properties` a `restore` leaves as they are on the rows that are
 * there (`exceptProperties`); throws `invalidInput` unless they are an array of strings
 */
function exceptedFields(options: unknown): ReadonlySet<FeatureRowField> {
  if (!isRecord(options) || options.exceptProperties === undefined) return NO_FIELDS;
  const keys: unknown = options.exceptProperties;
  if (!Array.isArray(keys) || keys.some((key) => typeof key !== 'string')) {
    throw invalidInput('restore: exceptProperties must be an array of strings');
  }
  if (keys.length === 0) return NO_FIELDS;
  return new Set(keys.map((key) => `properties:${key as string}` as const));
}

/** Throws unless the values can be written back */
function checkValues(
  { values }: RestoreDeps,
  given: readonly Given[],
  options: { readonly released: boolean },
): void {
  for (const { value, marks } of given) {
    if (options.released && values.isReleased(value)) {
      throw invalidInput('restore: values that were let go of cannot be written back');
    }
    if (marks.usedUp) {
      throw invalidInput(
        'restore: values that were written back whole cannot be written back again',
      );
    }
  }
}

/**
 * The layer a row goes back into when it is written back with a parent: the parent when it is a
 * layer, the layer of the group when the group is there, and the layer the group was in when the
 * change was told when it is gone (undefined when that is not known)
 */
function layerOfParent(
  layer: InstanceDocument,
  parent: string,
  rows: ValueRows,
): string | undefined {
  if (layer.getLayer(parent)) return parent;
  const group = layer.getGroup(parent);
  if (group) return group.layerId;
  return rows.placesBefore?.get(parent);
}

/**
 * Starts `features.restore`: checks the values, holds them until it ends, and writes them back
 * as one bulk edit
 *
 * @internal
 */
export function startRestore(
  deps: RestoreDeps,
  values: unknown,
  options: RestoreOptions | undefined,
): Promise<EditCounts | null> {
  const { layer, edits, keeper } = { ...deps, keeper: deps.values };
  if (!Array.isArray(values)) throw invalidInput('restore: the values must be an array');
  // Read once: the keys of this call, whatever the caller does with its array meanwhile
  const except = exceptedFields(options);
  // Each value once, in the order given
  const given: Given[] = [];
  const seen = new Set<object>();
  for (const value of values as unknown[]) {
    const shared = sharedValuesOf(value);
    const marks = restoreMarksOf(value);
    if (!shared || !marks || !keeper.owns(shared)) {
      throw invalidInput('restore: a value is not one this instance gave to a subscriber');
    }
    if (seen.has(value as object)) continue;
    seen.add(value as object);
    given.push({ value: value as object, shared, marks });
  }
  checkValues(deps, given, { released: true });
  const tables = layer.getTables();
  // The rows of the values from the last to the first, while their references name them
  let total = 0;
  for (const { shared, marks } of given) {
    marks.written ??= new Uint8Array(shared.slotCount);
    total += shared.slotCount;
  }
  const target = new Int32Array(total);
  let count = 0;
  for (let v = given.length - 1; v >= 0; v--) {
    const { shared, marks } = given[v];
    const written = marks.written as Uint8Array;
    for (const rows of shared.rows) {
      for (let i = 0; i < rows.rows.length; i++) {
        const slot = rows.start + i;
        if (written[slot] === 1) continue;
        const ref = rows.rows[i];
        if (tables.getRowId(ref) !== shared.ids[slot]) continue;
        target[count++] = ref;
      }
    }
  }
  countWork(deps.counts, 'objectsCreated', 2);
  const list = given.map(({ value }) => value);
  keeper.hold(list);
  const emptied = emptiedGroupsOf(given);
  const unwatch = layer.watchGroupsDeleted((id, place) => {
    if (place) emptied.set(id, place);
    else emptied.delete(id);
  });
  const ended = (): void => {
    unwatch();
    keeper.unhold(list);
  };
  let started: Promise<EditCounts | null>;
  try {
    started = edits.start(
      [],
      options,
      (_start, read) => restoreWork(deps, given, read.ignoreLocks, except, emptied),
      {
        targetRows: target.subarray(0, count),
      },
    );
  } catch (error) {
    ended();
    throw error;
  }
  return started.finally(ended);
}

/**
 * The groups a `restore` puts back with the rows left to go into them, by their IDs: those a write
 * of this client takes the last feature out of until it ends, and, for one that goes on with the
 * rest of the values after another stopped, those the values put back already
 */
function emptiedGroupsOf(given: readonly Given[]): Map<string, GroupPlace> {
  const out = new Map<string, GroupPlace>();
  // From the last value to the first, as `writeGroups` wrote them
  for (let v = given.length - 1; v >= 0; v--) {
    const { shared, marks } = given[v];
    if (!marks.groupsWritten) continue;
    for (const place of shared.groups.deleted) {
      // One whose layer was gone stays deleted, also when its layer is there again
      if (marks.groupsPassedOver.has(place.group.id)) continue;
      if (!out.has(place.group.id)) out.set(place.group.id, place);
    }
    for (const { id, layerId, key } of shared.groups.moved) moveEmptied(out, id, layerId, key);
    for (const { id, patch } of shared.groups.updated) updateEmptied(out, id, patch);
  }
  return out;
}

/** Writes back the place of a group to be put back later: it goes back there */
function moveEmptied(
  emptied: Map<string, GroupPlace>,
  id: string,
  layerId: string,
  key: string,
): void {
  const gone = emptied.get(id);
  if (gone) emptied.set(id, { group: { ...gone.group, layerId }, layerId, key });
}

/** Writes back values of a group to be put back later: it goes back with them */
function updateEmptied(
  emptied: Map<string, GroupPlace>,
  id: string,
  patch: GroupChanges['updated'][number]['patch'],
): void {
  const gone = emptied.get(id);
  if (gone) emptied.set(id, { ...gone, group: { ...gone.group, ...patch } });
}

/**
 * The work of a `restore`: writes the rows of its batches, with the groups first and last, and
 * leaves the fields `except` names as they are on the rows that are there
 */
function restoreWork(
  deps: RestoreDeps,
  given: readonly Given[],
  ignoreLocks: boolean,
  except: ReadonlySet<FeatureRowField>,
  emptied: Map<string, GroupPlace>,
): BulkRowWork {
  const { layer } = deps;
  const tables = layer.getTables();
  let groupsWritten = false;
  let skipped = 0;

  /**
   * Puts the group of a row to be written back when it is gone as a write of this client took its
   * last feature out of it meanwhile. One deleted itself stays so: its row goes into the layer
   */
  const bringGroupBack = (id: string, broughtBack: Set<string>): void => {
    const gone = emptied.get(id);
    if (!gone || layer.getGroup(id)) return;
    const target = layer.getLayer(gone.layerId);
    if (!target || layerLocked(layer, target)) return;
    if (layer.placeGroup(gone.group, gone.layerId, gone.key)) broughtBack.add(id);
  };

  /** Writes back the groups deleted, moved and changed, from the last value to the first */
  const writeGroups = (): void => {
    if (groupsWritten) return;
    groupsWritten = true;
    for (let v = given.length - 1; v >= 0; v--) {
      const { shared, marks } = given[v];
      if (marks.groupsWritten) continue;
      marks.groupsWritten = true;
      const { groups } = shared;
      for (const { group, layerId, key } of groups.deleted) {
        if (layer.getGroup(group.id)) continue;
        const target = layer.getLayer(layerId);
        if (!target) marks.groupsPassedOver.add(group.id);
        if (!target || layerLocked(layer, target)) continue;
        layer.placeGroup(group, layerId, key);
      }
      for (const { id, layerId, key } of groups.moved) {
        const group = layer.getGroup(id);
        const target = layer.getLayer(layerId);
        const there = group ?? emptied.get(id)?.group;
        if (!there || !target || groupLocked(layer, there) || layerLocked(layer, target)) continue;
        if (group) layer.placeGroup(group, layerId, key);
        else moveEmptied(emptied, id, layerId, key);
      }
      for (const { id, patch } of groups.updated) {
        const group = layer.getGroup(id);
        const there = group ?? emptied.get(id)?.group;
        if (!there) continue;
        if (groupLocked(layer, there) && !onlyLockOrVisibility(patch)) continue;
        if (group) layer.updateGroup(id, patch);
        else updateEmptied(emptied, id, patch);
      }
    }
  };

  /** Deletes the groups the changes created, from the last value to the first */
  const deleteCreatedGroups = (): void => {
    for (let v = given.length - 1; v >= 0; v--) {
      for (const id of given[v].shared.groups.created) {
        const group = layer.getGroup(id);
        if (!group || groupLocked(layer, group)) continue;
        layer.deleteGroup(id);
      }
    }
  };

  /** Whether a row is in a group once written back: the parent it goes back into, or its own now */
  const isInGroup = (ref: number, group: string | undefined, back: string | undefined): boolean => {
    if (group === undefined || !layer.getGroup(group)) return false;
    if (back !== undefined) return back === group;
    return tables.readValues(Int32Array.of(ref), ['parent']).fields.get('parent')?.[0] === group;
  };

  /** The layer of rows there, found from the layer of the values first */
  let lastLayer: string | undefined;
  const layerOfRowThere = (ref: number, hint: string): string | undefined => {
    for (const layerId of [lastLayer, hint]) {
      if (layerId !== undefined && tables.get(layerId)?.getRowType(ref) != null) {
        lastLayer = layerId;
        return layerId;
      }
    }
    for (const layerId of layer.getLayerOrder()) {
      if (tables.get(layerId)?.getRowType(ref) != null) {
        lastLayer = layerId;
        return layerId;
      }
    }
    return undefined;
  };

  return {
    // The check of the values, and the groups, depend on what the edits before it leave
    onlyInTurn: true,
    prepare() {
      // A `restore` queued before may have used the values up
      checkValues(deps, given, { released: false });
    },
    writeRows(rows, changed) {
      writeGroups();
      const broughtBack = new Set<string>();
      writeBatch(rows, changed, broughtBack);
      for (const id of broughtBack) {
        emptied.delete(id);
        // When no row of the batch went into it after all (deleted in it, but back in another
        // place), it goes again as emptied: a later row, or another `restore`, may put it back
        layer.deleteGroupWhenEmpty(id);
      }
    },
    end(stopped) {
      // A `restore` that stops leaves the rest, the groups included, to the next one
      if (stopped) return undefined;
      writeGroups();
      deleteCreatedGroups();
      for (const { marks } of given) marks.usedUp = true;
      return undefined;
    },
    skippedVertexCount: () => skipped,
  };

  /** Writes the rows of a batch */
  function writeBatch(rows: Int32Array, changed: Uint8Array, broughtBack: Set<string>): void {
    const valueCount = given.length;
    // The values that hold each row, from the last to the first: entries `k * valueCount` on
    const holders = new Int32Array(rows.length * valueCount);
    const slots = new Int32Array(rows.length * valueCount);
    const holderCount = new Int32Array(rows.length);
    /**
     * The layers the rows are in and go into, by their index in `layers`: a write of the Store
     * takes the rows of one layer, which a new parent may put in another
     */
    const layers: string[] = [];
    const layerOf = new Int32Array(rows.length).fill(-1);
    const targetOf = new Int32Array(rows.length).fill(-1);
    const deletedNow = new Uint8Array(rows.length);
    /** The rows deleted now, by the layer of the values, whose parents are read at once */
    const deletedRows = new Map<string, number[]>();
    for (let k = 0; k < rows.length; k++) {
      const ref = rows[k];
      const id = tables.getRowId(ref);
      if (id === undefined) continue;
      for (let v = valueCount - 1; v >= 0; v--) {
        const { shared, marks } = given[v];
        const slot = shared.slotOf(ref);
        if (slot < 0 || marks.written?.[slot] === 1 || shared.ids[slot] !== id) continue;
        holders[k * valueCount + holderCount[k]] = v;
        slots[k * valueCount + holderCount[k]] = slot;
        holderCount[k] += 1;
      }
      if (holderCount[k] === 0) continue;
      const first = given[holders[k * valueCount]].shared.rowsOf(slots[k * valueCount]);
      if (tables.getRowRef(id) === ref) {
        const layerId = layerOfRowThere(ref, first.layerId);
        if (layerId !== undefined) layerOf[k] = indexOf(layers, layerId);
      } else {
        deletedNow[k] = 1;
        let list = deletedRows.get(first.layerId);
        if (!list) {
          list = [];
          deletedRows.set(first.layerId, list);
        }
        list.push(k);
      }
    }
    // A deleted row is in the layer of its parent: a layer, or the layer of its group; a row whose
    // group is gone goes back into the layer it was in (the layer gives it a place there)
    for (const [layerId, list] of deletedRows) {
      const parents = parentsOf(
        tables,
        Int32Array.from(list, (k) => rows[k]),
      );
      list.forEach((k, j) => {
        const parent = parents[j];
        bringGroupBack(parent, broughtBack);
        const there = layer.getLayer(parent)
          ? parent
          : layer.getGroup(parent)
            ? layer.getGroup(parent)?.layerId
            : undefined;
        if (there !== undefined) {
          layerOf[k] = indexOf(layers, there);
        } else if (layer.getLayer(layerId)) {
          layerOf[k] = indexOf(layers, layerId);
        } else {
          // Its layer is gone since the edit started: the row is passed over, as written
          markWritten(k);
        }
      });
    }
    /** The rows whose layer before is gone: their place is not written, and they stay in theirs */
    const staysInPlace = new Uint8Array(rows.length);
    /** The parent each row that goes back to a place it had before goes back into */
    const parentBack: Array<string | undefined> = new Array(rows.length);
    // A row written back with a parent goes into the layer of that parent, whichever layer it is
    // in now; the others stay in theirs
    for (let k = 0; k < rows.length; k++) {
      if (layerOf[k] < 0) continue;
      const h = parentHolderOf(k);
      if (h < 0) {
        targetOf[k] = layerOf[k];
        continue;
      }
      const slot = slots[k * valueCount + h];
      const part = given[holders[k * valueCount + h]].shared.rowsOf(slot);
      const parent = part.before?.fields.get('parent')?.[slot - part.start] as string;
      bringGroupBack(parent, broughtBack);
      const target = layerOfParent(layer, parent, part);
      if (target !== undefined && !layer.getLayer(target)) staysInPlace[k] = 1;
      else parentBack[k] = parent;
      targetOf[k] =
        target === undefined || staysInPlace[k] === 1 ? layerOf[k] : indexOf(layers, target);
    }
    // The rows by the layer they are in and the one they go into, one write for each
    const writes = new Map<number, number[]>();
    for (let k = 0; k < rows.length; k++) {
      if (targetOf[k] < 0) continue;
      const key = layerOf[k] * layers.length + targetOf[k];
      let list = writes.get(key);
      if (!list) {
        list = [];
        writes.set(key, list);
      }
      list.push(k);
    }
    countWork(deps.counts, 'objectsCreated', 8);

    for (const [key, inLayer] of writes) {
      const target = layers[key % layers.length];
      if (layer.getLayer(target)) writeLayer(target, inLayer);
      else for (const k of inLayer) markWritten(k);
    }

    /**
     * The holder of a row whose value gives the parent it is written back with (the first value
     * given wins, as for any key): -1 when no value writes its parent
     */
    function parentHolderOf(k: number): number {
      let out = -1;
      for (let h = 0; h < holderCount[k]; h++) {
        const slot = slots[k * valueCount + h];
        const part = given[holders[k * valueCount + h]].shared.rowsOf(slot);
        const at = slot - part.start;
        if (givesParent(part, at)) out = h;
      }
      return out;
    }

    /** Marks the slots of a row written in every value that holds it */
    function markWritten(k: number): void {
      for (let h = 0; h < holderCount[k]; h++) {
        const written = given[holders[k * valueCount + h]].marks.written;
        if (written) written[slots[k * valueCount + h]] = 1;
      }
    }

    /** Writes the rows of a batch that are in one layer */
    function writeLayer(layerId: string, inLayer: readonly number[]): void {
      const deleteRows: number[] = [];
      const withGeometry: number[] = [];
      const others: number[] = [];
      /** The values of the fields of each row, `NOT_GIVEN` for a key no value wrote */
      const fieldValues = new Map<FeatureRowField, unknown[]>();
      /** Whether each row is deleted once written back */
      const deletedAfter = new Uint8Array(rows.length);
      /** The geometry before each row takes whole: the value and its position, or `NO_SOURCE` */
      const wholeFrom = new Int32Array(rows.length).fill(NO_SOURCE);
      const wholeAt = new Int32Array(rows.length);
      /** Whether each row is written back vertex by vertex (its geometry is read first) */
      const byVertices = new Uint8Array(rows.length);
      /** The style now of the rows a value holds the whole style of (written back key by key) */
      const stylesNow = wholeStylesNow(inLayer);
      /** Gives the value of a field of a row, over what a later value gave */
      const give = (field: FeatureRowField, k: number, value: unknown): void => {
        let list = fieldValues.get(field);
        if (!list) {
          list = new Array<unknown>(rows.length).fill(NOT_GIVEN);
          fieldValues.set(field, list);
        }
        list[k] = value;
      };
      for (const k of inLayer) {
        deletedAfter[k] = deletedNow[k];
        let geometryWritten = false;
        // The keys left as they are, on a row that is there (one that comes back has every key)
        const leaves = except.size > 0 && deletedNow[k] === 0;
        let fieldGiven = false;
        for (let h = 0; h < holderCount[k]; h++) {
          const v = holders[k * valueCount + h];
          const slot = slots[k * valueCount + h];
          const part = given[v].shared.rowsOf(slot);
          const at = slot - part.start;
          const before = part.before;
          if (!before) {
            // A row the change created is deleted
            deletedAfter[k] = 1;
            continue;
          }
          // Only what the change wrote of this row: a field it wrote of other rows only is not
          // written back here
          const written = before.written;
          if (before.deleted && written?.get('deleted')?.[at] !== 0) {
            deletedAfter[k] = before.deleted[at] === 0 ? 0 : 1;
          }
          for (const [field, column] of before.fields) {
            if (written?.get(field)?.[at] === 0) continue;
            if (field === 'style') {
              // The whole style written at once: every key of it, and of the style now, takes
              // the value it had (a key it did not have is taken off)
              const style = (column[at] ?? {}) as Record<string, unknown>;
              const now = (stylesNow.get(k) ?? {}) as Record<string, unknown>;
              for (const key of new Set([...Object.keys(style), ...Object.keys(now)])) {
                give(`style:${key}` as FeatureRowField, k, style[key]);
              }
              fieldGiven = true;
              continue;
            }
            if (leaves && except.has(field)) continue;
            if ((field === 'parent' || field === 'orderKey') && staysInPlace[k] === 1) continue;
            // A position among the items of a layer that is gone says nothing in another one
            if (
              field === 'orderKey' &&
              !givesParent(part, at) &&
              !layer.getLayer(part.layerId) &&
              !isInGroup(rows[k], part.groupsOf?.[at], parentBack[k])
            ) {
              continue;
            }
            fieldGiven = true;
            give(field, k, column[at]);
          }
          const kind = part.geometryKinds?.[at];
          if (kind === GEOMETRY_WHOLE || kind === GEOMETRY_VERTICES) geometryWritten = true;
          if (kind === GEOMETRY_VERTICES) byVertices[k] = 1;
        }
        if (deletedAfter[k] === 1) {
          if (deletedNow[k] === 0) deleteRows.push(k);
          else markWritten(k);
        } else if (geometryWritten) {
          withGeometry.push(k);
        } else if (!fieldGiven && deletedNow[k] === 0) {
          // The values hold nothing of the row to write: it is not written, and they are used up
          markWritten(k);
        } else {
          others.push(k);
        }
      }

      if (deleteRows.length > 0) {
        const values: RowValues = {
          rows: Int32Array.from(deleteRows, (k) => rows[k]),
          fields: new Map(),
          deleted: new Uint8Array(deleteRows.length).fill(1),
        };
        takeWritten(deleteRows, layer.writeRowValues(layerId, values, { ignoreLocks }));
      }
      if (withGeometry.length > 0) writeGeometries(withGeometry);
      if (others.length > 0) writeRows(layerId, others, fieldValues, deletedAfter, undefined);

      /** The style now of the rows some value holds the whole style of, read at once */
      function wholeStylesNow(list: readonly number[]): Map<number, unknown> {
        const out = new Map<number, unknown>();
        const wanted: number[] = [];
        for (const k of list) {
          for (let h = 0; h < holderCount[k]; h++) {
            const slot = slots[k * valueCount + h];
            const part = given[holders[k * valueCount + h]].shared.rowsOf(slot);
            const before = part.before;
            if (!before?.fields.has('style')) continue;
            if (before.written?.get('style')?.[slot - part.start] === 0) continue;
            wanted.push(k);
            break;
          }
        }
        if (wanted.length === 0) return out;
        const styles =
          readFields(
            tables,
            Int32Array.from(wanted, (k) => rows[k]),
            ['style'],
          ).get('style') ?? [];
        wanted.forEach((k, j) => {
          out.set(k, styles[j]);
        });
        return out;
      }

      /** Writes rows with their geometries */
      function writeGeometries(list: readonly number[]): void {
        // The geometries now of the rows written back vertex by vertex
        const vertexRows = list.filter((k) => byVertices[k] === 1);
        const now =
          vertexRows.length > 0
            ? tables.readValues(
                Int32Array.from(vertexRows, (k) => rows[k]),
                ['geometry'],
              ).geometry
            : undefined;
        const nowAt = new Map<number, number>();
        vertexRows.forEach((k, j) => {
          nowAt.set(k, j);
        });
        // As many values as the column of any geometry taken
        let values = now?.valuesPerPosition ?? 2;
        for (const k of list) {
          for (let h = 0; h < holderCount[k]; h++) {
            const { shared } = given[holders[k * valueCount + h]];
            const before = shared.rowsOf(slots[k * valueCount + h]).before?.geometry;
            values = Math.max(values, before?.valuesPerPosition ?? 2);
          }
        }
        const geometry = new GeometryBuilder(list.length, values);
        /** The rows given a geometry before whole, which their change takes back whole too */
        const whole: number[] = [];
        for (const k of list) {
          wholeFrom[k] = NO_SOURCE;
          // The geometry as the later values leave it: the one now, or a geometry before taken whole
          let current: VertexGeometry | null = null;
          const nowIndex = nowAt.get(k);
          if (now && nowIndex !== undefined) current = geometryOfRow(now, nowIndex);
          for (let h = 0; h < holderCount[k]; h++) {
            const v = holders[k * valueCount + h];
            const slot = slots[k * valueCount + h];
            const shared = given[v].shared;
            const part = shared.rowsOf(slot);
            const at = slot - part.start;
            const kind = part.geometryKinds?.[at];
            const column = part.before?.geometry;
            if (!column) continue;
            if (kind === GEOMETRY_WHOLE) {
              wholeFrom[k] = v;
              wholeAt[k] = slot;
              current = null;
            } else if (kind === GEOMETRY_VERTICES) {
              const tracked = shared.tracked.get(slot);
              if (!tracked) continue;
              if (current === null && wholeFrom[k] !== NO_SOURCE) {
                const from = given[wholeFrom[k]].shared.rowsOf(wholeAt[k]);
                const fromColumn = from.before?.geometry as GeometryColumn;
                current = geometryOfRow(fromColumn, wholeAt[k] - from.start);
              }
              if (current === null) continue;
              // The diff, followed to the geometry the later values left
              const diff = followVertexDiff(tracked.diff, compareRings(tracked.last, current));
              const reverted = revertVertexDiff(current, diff);
              skipped += reverted.skippedVertexCount;
              current = { ...reverted.geometry, type: current.type };
              wholeFrom[k] = NO_SOURCE;
            }
          }
          if (current !== null) {
            geometry.add(current, Number(current.type ?? NO_GEOMETRY_TYPE));
          } else if (wholeFrom[k] !== NO_SOURCE) {
            const from = given[wholeFrom[k]].shared.rowsOf(wholeAt[k]);
            const fromColumn = from.before?.geometry as GeometryColumn;
            const at = wholeAt[k] - from.start;
            geometry.add(geometryOfRow(fromColumn, at), fromColumn.types[at]);
            whole.push(k);
          }
        }
        // The geometries written back whole are taken back whole the other way too; the others
        // vertex by vertex
        if (whole.length > 0) layer.markWholeGeometry(Int32Array.from(whole, (k) => rows[k]));
        writeRows(layerId, list, fieldValues, deletedAfter, geometry.build());
      }
    }

    /**
     * Writes rows of one layer at once. A row is written the fields its values give, and the
     * marks of the write (`RowValues.written`) leave out the others, whose entries are not read
     * (nor a value equal to the one the row has, as an edit writes none: the values now are read
     * for that). The deletion is written to the rows that come back only. A row with nothing to
     * write is not written (with no geometry given)
     */
    function writeRows(
      layerId: string,
      list: readonly number[],
      fieldValues: ReadonlyMap<FeatureRowField, unknown[]>,
      deletedAfter: Uint8Array,
      geometry: GeometryColumn | undefined,
    ): void {
      const all = Int32Array.from(list, (k) => rows[k]);
      const names = [...fieldValues.keys()].filter((field) =>
        list.some((k) => fieldValues.get(field)?.[k] !== NOT_GIVEN),
      );
      const now = names.length > 0 ? readFields(tables, all, names) : undefined;
      /** Whether the values write a field of the row at `j`: given, and not the value it has */
      const writes = (field: FeatureRowField, k: number, j: number): boolean => {
        const value = (fieldValues.get(field) as unknown[])[k];
        if (value === NOT_GIVEN) return false;
        return deletedNow[k] === 1 || !sameValue(value, now?.get(field)?.[j]);
      };
      // The rows to write: every row given a geometry, a row that comes back, and a row with a
      // field to write
      const keep: number[] = [];
      for (let j = 0; j < list.length; j++) {
        const k = list[j];
        if (geometry || deletedNow[k] === 1 || names.some((field) => writes(field, k, j))) {
          keep.push(j);
        } else {
          markWritten(k);
        }
      }
      if (keep.length === 0) return;
      const fields = new Map<FeatureRowField, unknown[]>();
      const written = new Map<FeatureRowField | 'deleted', Uint8Array>();
      for (const field of names) {
        const given = fieldValues.get(field) as unknown[];
        const marks = new Uint8Array(keep.length);
        let count = 0;
        const column = keep.map((j, i) => {
          const k = list[j];
          if (writes(field, k, j)) {
            marks[i] = 1;
            count += 1;
            return given[k];
          }
          return undefined;
        });
        if (count === 0) continue;
        fields.set(field, column);
        if (count < keep.length) written.set(field, marks);
      }
      const back = keep.some((j) => deletedNow[list[j]] === 1);
      if (back) {
        const marks = Uint8Array.from(keep, (j) => deletedNow[list[j]]);
        if (marks.some((mark) => mark === 0)) written.set('deleted', marks);
      }
      const values: RowValues = {
        rows: keep.length === list.length ? all : Int32Array.from(keep, (j) => all[j]),
        fields,
        ...(geometry && { geometry }),
        ...(back && { deleted: Uint8Array.from(keep, (j) => deletedAfter[list[j]]) }),
        ...(written.size > 0 && { written }),
      };
      const kept = keep.map((j) => list[j]);
      takeWritten(kept, layer.writeRowValues(layerId, values, { ignoreLocks }));
    }

    /**
     * Marks the rows written, as the layer gave them back: it left the others for a lock (that of
     * a group put back with the batch among them)
     */
    function takeWritten(list: readonly number[], written: Int32Array): void {
      const done = new Set(written);
      for (const k of list) {
        if (!done.has(rows[k])) {
          changed[k] = 2;
          continue;
        }
        changed[k] = 1;
        markWritten(k);
      }
    }
  }
}

/** Whether values give the parent of a row: not when their change did not write it */
function givesParent({ before }: ValueRows, at: number): boolean {
  if (before?.written?.get('parent')?.[at] === 0) return false;
  return typeof before?.fields.get('parent')?.[at] === 'string';
}

/** The index of a layer in a list, added when it is not there */
function indexOf(list: string[], layerId: string): number {
  const at = list.indexOf(layerId);
  if (at >= 0) return at;
  list.push(layerId);
  return list.length - 1;
}

/**
 * Values of fields of rows, read at once, or one row at a time when the rows are not read as those
 * of one layer (a deleted row whose group is gone among them)
 */
function readFields(
  tables: FeatureTables,
  refs: Int32Array,
  fields: readonly FeatureRowField[],
): ReadonlyMap<FeatureRowField, readonly unknown[]> {
  try {
    return tables.readValues(refs, fields).fields;
  } catch (error) {
    if (!(error instanceof DrawError)) throw error;
    const out = new Map<FeatureRowField, unknown[]>(fields.map((field) => [field, []]));
    for (const ref of refs) {
      const one = tables.readValues(Int32Array.of(ref), fields).fields;
      for (const field of fields) out.get(field)?.push(one.get(field)?.[0]);
    }
    return out;
  }
}

/** The parents of deleted rows that are kept, read at once when they are in one layer */
function parentsOf(tables: FeatureTables, refs: Int32Array): string[] {
  try {
    const parents = tables.readValues(refs, ['parent']).fields.get('parent') ?? [];
    return Array.from(refs, (_, i) => String(parents[i]));
  } catch (error) {
    if (!(error instanceof DrawError)) throw error;
    // Rows of several layers: read one at a time
    return Array.from(refs, (ref) =>
      String(tables.readValues(Int32Array.of(ref), ['parent']).fields.get('parent')?.[0]),
    );
  }
}
