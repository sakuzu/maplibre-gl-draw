// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The changes of the Store read in the words of the features: what the instance did not write,
 * or wrote as columns (the rows created, updated and deleted, the layers, the groups, the order,
 * the metadata and the files), and the keys of the ends of the containers such a change may
 * have moved. It reads; it tells nothing.
 */

import { axesField } from '../../../shared/utils/position-axes.js';
import { countWork, type WorkCounts } from '../../../shared/work-counts.js';
import type { RowGeometries } from '../../../store/built-in/row-geometries.js';
import type {
  FeatureTables,
  GeometryColumn,
  StoreChange as RowChange,
  Store as RowStore,
  RowValues,
  StoreGroup,
} from '../../../store/built-in/types.js';
import type { Feature, Group, Layer, StoreChange } from '../../../store/types.js';
import {
  FEATURE_FIELDS,
  featuresOfValues,
  frozenFeature,
  PROPERTY_FIELD,
  STYLE_FIELD,
} from '../feature-rows.js';
import type { EndKeys } from './end-keys.js';
import type { FeatureCache } from './feature-cache.js';
import type { HandedObjects } from './handed-objects.js';
import {
  type Notes,
  noteCreated,
  noteDeleted,
  noteMoved,
  notesFor,
  noteTakenOut,
  noteUpdated,
} from './notes.js';
import { newRowPlaces, notePlaceBefore, type RowPlaces } from './row-places.js';
import type { StoreEntry } from './store-entry.js';

// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The changes written to the Store directly, read in the words of the features */

/** The fields features are made of besides their attributes and keys of style, and their places */
const SHOWN_FIELDS: ReadonlySet<string> = new Set<string>([...FEATURE_FIELDS, 'orderKey']);

/**
 * Whether features show a field of rows: the fields they are made of (`FEATURE_FIELDS`, the
 * attributes and the keys of the style) and the place (`orderKey`). Any other field (`sourceKey`)
 * is shown by none: a write of such fields alone to a layer changes no feature, and a write of
 * them and the places alone changes no more than the places do. The fields are those of a layer
 * in a change (`LayerRowsChange.fields`), so a row written such fields alone is still told when
 * the change writes another field to another row of its layer
 */
function isShown(field: string): boolean {
  return (
    SHOWN_FIELDS.has(field) || field.startsWith(PROPERTY_FIELD) || field.startsWith(STYLE_FIELD)
  );
}

/**
 * The reads of the changes of the Store in the words of the features (see the head of the file)
 *
 * @param wanted - Whether the features the changes write are noted
 * @param deletedFeatures - Whether the features a replacement of the whole document takes out are
 *   made (only while they are told one by one)
 */
export function createChangeReading(
  store: RowStore,
  tables: FeatureTables,
  counts: WorkCounts | undefined,
  features: FeatureCache,
  handed: HandedObjects,
  endKeys: EndKeys,
  storeEntry: StoreEntry,
  wanted: () => boolean,
  deletedFeatures: () => boolean,
) {
  const { remember, placeOf, makeFeatures } = features;
  const { bumpLayer, bumpGroup, layerOf, groupOf, getLayer, getGroup } = handed;
  const { placesWritten, deletedAwayFromEnds, forgetLayer } = endKeys;
  /** Whether a row of a change is read from it: not told by the layer as it wrote it */
  const readFromChange = (ref: number): boolean => storeEntry.readFromChange(ref);

  /** Whether an update of a group wrote its key of the order alone */
  const onlyKeyOfGroup = (group: StoreGroup, previous: StoreGroup): boolean => {
    if (group.orderKey === previous.orderKey) return false;
    const keys = new Set([...Object.keys(group), ...Object.keys(previous)]);
    for (const key of keys) {
      if (key === 'orderKey') continue;
      const a = (group as unknown as Record<string, unknown>)[key];
      const b = (previous as unknown as Record<string, unknown>)[key];
      if (a !== b && JSON.stringify(a) !== JSON.stringify(b)) return false;
    }
    return true;
  };

  /** Whether a row is there (not deleted) */
  const isRowThere = (ref: number): boolean => {
    const id = tables.getRowId(ref);
    return id !== undefined && tables.getRowRef(id) === ref;
  };

  /**
   * The change of the Store in the words of the features, for what the instance did not write, or
   * wrote as columns, and where the rows it put in another place were before it (while the changes
   * are noted in the words of the features; null for none)
   */
  const readChange = (change: RowChange): { change: StoreChange; places: RowPlaces | null } => {
    const out: StoreChange = {};
    const created: Feature[] = [];
    const updated: NonNullable<NonNullable<StoreChange['features']>['updated']> = [];
    const deleted: Feature[] = [];
    const touchedLayers = new Set<string>();
    const touchedGroups = new Set<string>();
    /** Where the rows the change placed were before it */
    let placedBefore: RowPlaces | null = null;
    /** The containers whose items only took other keys: their order changed, nothing else */
    const reordered = new Set<string>();
    /** The groups whose features the change deleted */
    const emptiedGroups = new Set<string>();
    // The features of the change in their own words, while they are read so
    const notes = wanted() ? notesFor(out) : undefined;
    let noted: RowPlaces | null = null;
    if (notes) {
      notes.features = true;
      // What a replacement of the whole document takes out and what it writes are noted apart
      if (change.reset) notes.reset = true;
    }
    // The layers the groups the change deleted or updated were in before it
    const groupLayersBefore = new Map<string, string>();
    for (const group of change.groups?.deleted ?? []) {
      groupLayersBefore.set(group.id, group.layerId);
    }
    for (const { id, previous } of change.groups?.updated ?? []) {
      groupLayersBefore.set(id, previous.layerId);
    }
    /** The layer and the group of a container a row was in before the change */
    const placeOfBefore = (
      container: unknown,
    ): { layerId: string; groupId: string | undefined } => {
      const groupId = String(container);
      const groupLayer = groupLayersBefore.get(groupId);
      return groupLayer === undefined ? placeOf(container) : { layerId: groupLayer, groupId };
    };
    for (const [layerId, rows] of change.rows?.layers ?? []) {
      let createdRefs = rows.created.filter(readFromChange);
      // A row that was deleted before the change and still is (one of a group the change moved)
      // is no feature
      let updatedRefs = rows.updated.filter((ref) => readFromChange(ref) && isRowThere(ref));
      // What a replacement took out was there before the transaction, whoever wrote it again
      const deletedRefs = change.reset ? rows.deleted : rows.deleted.filter(readFromChange);
      // A row brought back (its deletion written 0) is told as created, whoever wrote it
      const backFrom = change.previousValues?.get(layerId);
      const wasDeleted = new Set<number>();
      if (backFrom?.deleted) {
        for (let i = 0; i < backFrom.rows.length; i++) {
          if (backFrom.deleted[i] !== 0) wasDeleted.add(backFrom.rows[i]);
        }
      }
      if (storeEntry.anyBroughtBack || wasDeleted.size > 0) {
        const back = updatedRefs.filter(
          (ref) => storeEntry.isBroughtBack(ref) || wasDeleted.has(ref),
        );
        if (back.length > 0) {
          const backSet = new Set(back);
          updatedRefs = updatedRefs.filter((ref) => !backSet.has(ref));
          const joined = new Int32Array(createdRefs.length + back.length);
          joined.set(createdRefs);
          joined.set(back, createdRefs.length);
          createdRefs = joined;
        }
      }
      // Only fields no feature shows written to the rows that stay: no feature changed
      if (rows.fields.size > 0 && ![...rows.fields].some(isShown)) {
        updatedRefs = updatedRefs.subarray(0, 0);
      }
      if (createdRefs.length + updatedRefs.length + deletedRefs.length === 0) continue;
      // The order of a layer changes with the rows it gains or loses, and with the places written
      const placed = rows.fields.has('parent') || rows.fields.has('orderKey');
      // Only the places written (and fields no feature shows): a row that stays in its container
      // took another place among the same items
      const onlyPlaces =
        placed &&
        [...rows.fields].every(
          (field) => field === 'parent' || field === 'orderKey' || !isShown(field),
        );
      if (createdRefs.length + deletedRefs.length > 0) touchedLayers.add(layerId);
      // The features made from the rows as they were: those kept made, or their values before
      const before = change.previousValues?.get(layerId);
      const beforeIndex = new Map<number, number>();
      if (before) for (let i = 0; i < before.rows.length; i++) beforeIndex.set(before.rows[i], i);
      const previousOf = (
        ref: number,
        id: string,
        now: Feature | undefined,
      ): Feature | undefined => {
        const known = features.known(id);
        if (known) return known;
        if (!before || !now) return now;
        const at = beforeIndex.get(ref);
        if (at === undefined) return now;
        const patch: Record<string, unknown> = {};
        const properties: Record<string, unknown> = { ...now.properties };
        let propertiesChanged = false;
        let style: Record<string, unknown> | undefined;
        for (const [field, column] of before.fields) {
          const value = column[at];
          if (field.startsWith(PROPERTY_FIELD)) {
            const key = field.slice(PROPERTY_FIELD.length);
            propertiesChanged = true;
            if (value === undefined) delete properties[key];
            else properties[key] = value;
          } else if (field === 'parent') {
            Object.assign(patch, placeOfBefore(value));
          } else if (field.startsWith(STYLE_FIELD)) {
            // A key of the style written alone: the style before is the one now with that key
            const key = field.slice(STYLE_FIELD.length);
            style ??= { ...now.style };
            if (value === undefined) delete style[key];
            else style[key] = value;
          } else if (
            field === 'visible' ||
            field === 'locked' ||
            field === 'type' ||
            field === 'style'
          ) {
            patch[field] = value;
          }
        }
        if (propertiesChanged) patch.properties = properties;
        if (style && !('style' in patch)) patch.style = style;
        if (before.geometry) {
          const was = geometryOfBefore(before, at);
          if (was) {
            patch.geometry = was.geometry;
            patch.axes = was.axes;
          }
        }
        return frozenFeature(now, patch as Partial<Feature>);
      };
      if (change.reset) takenOut(layerId, deletedRefs, before, change, notes, deleted);
      for (const ref of change.reset ? [] : deletedRefs) {
        const id = tables.getRowId(ref);
        if (id === undefined) continue;
        if (notes) noteDeleted(notes, id);
        let feature = features.known(id);
        features.forget(id);
        if (!feature && change.deletedRowsToken !== undefined) {
          [feature] = makeFeatures(Int32Array.of(ref), [id]);
          // Its parent names a group that is gone as well: its layer is the one of its row
          if (feature.layerId !== layerId && !store.getLayer(feature.layerId)) {
            feature = frozenFeature(feature, { layerId, groupId: feature.layerId });
          }
          // As it was before the change, which may have written it before it deleted it
          feature = previousOf(ref, id, feature);
        }
        if (feature) deleted.push(feature);
        if (feature?.groupId) {
          touchedGroups.add(feature.groupId);
          emptiedGroups.add(feature.groupId);
        }
      }
      // The places of the rows before the change: from their values before it (a field those do
      // not hold was not written), or else as the layer read them before it wrote them
      if (placed && updatedRefs.length > 0) {
        const nowValues = tables.readValues(updatedRefs, ['parent', 'orderKey']).fields;
        placedBefore ??= newRowPlaces();
        for (let i = 0; i < updatedRefs.length; i++) {
          const id = tables.getRowId(updatedRefs[i]);
          if (id === undefined) continue;
          const at = beforeIndex.get(updatedRefs[i]);
          if (before && at !== undefined) {
            const parents = before.fields.get('parent');
            const keys = before.fields.get('orderKey');
            const parent = parents ? parents[at] : nowValues.get('parent')?.[i];
            const key = keys ? keys[at] : nowValues.get('orderKey')?.[i];
            notePlaceBefore(placedBefore, updatedRefs[i], id, String(parent), String(key ?? ''));
            continue;
          }
          const written = storeEntry.columnPlaceOf(updatedRefs[i]);
          if (!written) continue;
          notePlaceBefore(placedBefore, updatedRefs[i], id, written.container, written.key);
        }
      }
      for (const ref of updatedRefs) {
        const id = tables.getRowId(ref);
        if (id === undefined) continue;
        /** The container the row was in before the change, when it is known */
        let containerBefore: string | undefined;
        if (placed) {
          const now = tables.readValues(Int32Array.of(ref), ['parent', 'orderKey']).fields;
          const parent = String(now.get('parent')?.[0]);
          const at = placedBefore?.at.get(ref);
          const container = at === undefined ? undefined : placedBefore?.containers[at];
          const key = at === undefined ? undefined : placedBefore?.keys[at];
          containerBefore = container;
          // Put in another place: in another container, or under another key in its own
          if (
            notes &&
            container !== undefined &&
            key !== undefined &&
            (container !== parent || key !== now.get('orderKey')?.[0])
          ) {
            noteMoved(notes, id, ref);
            noted ??= newRowPlaces();
            notePlaceBefore(noted, ref, id, container, key);
          }
          // A row whose group the change put in another layer went with it: a moved feature
          const groupLayer = container === undefined ? undefined : groupLayersBefore.get(container);
          const wentWithGroup = groupLayer !== undefined && groupLayer !== layerId;
          if (onlyPlaces && container === parent && !wentWithGroup) {
            // Not a change of the feature: a change of the order of its container
            reordered.add(parent);
            continue;
          }
        }
        const cached = features.known(id);
        features.forget(id);
        const [now] = makeFeatures(Int32Array.of(ref), [id]);
        let previous = cached ?? previousOf(ref, id, now) ?? now;
        if (!cached && containerBefore !== undefined) {
          const place = placeOfBefore(containerBefore);
          if (previous.layerId !== place.layerId || previous.groupId !== place.groupId) {
            previous = frozenFeature(previous, place);
          }
        }
        remember(now);
        updated.push({ id, feature: now, previous });
        if (notes) {
          // A row moved to another layer with its group keeps its parent
          if (previous.layerId !== now.layerId || previous.groupId !== now.groupId) {
            noteMoved(notes, id, ref);
          }
          if (!onlyPlaces) noteUpdated(notes, id, ref);
        }
        if (!placed) continue;
        if (previous.groupId) touchedGroups.add(previous.groupId);
        if (now.groupId) touchedGroups.add(now.groupId);
        // An item of the layer, before or after, changes the order of its items
        if (previous.groupId === undefined || now.groupId === undefined) touchedLayers.add(layerId);
        if (previous.layerId !== layerId) touchedLayers.add(previous.layerId);
      }
      if (createdRefs.length > 0) {
        const ids = Array.from(createdRefs, (ref) => tables.getRowId(ref) ?? '');
        for (const id of ids) features.forget(id);
        if (notes) for (let i = 0; i < ids.length; i++) noteCreated(notes, ids[i], createdRefs[i]);
        const made = makeFeatures(createdRefs, ids);
        for (const feature of made) {
          created.push(feature);
          if (feature.groupId) touchedGroups.add(feature.groupId);
        }
      }
    }
    if (created.length + updated.length + deleted.length > 0) {
      out.features = {
        ...(created.length > 0 && { created }),
        ...(updated.length > 0 && { updated }),
        ...(deleted.length > 0 && { deleted }),
      };
    }
    // The layers and the groups
    const layers: NonNullable<StoreChange['layers']> = {};
    const groups: NonNullable<StoreChange['groups']> = {};
    for (const layer of change.layers?.created ?? []) {
      if (storeEntry.ownsLayer(layer.id)) continue;
      bumpLayer(layer.id);
      if (!layers.created) layers.created = [];
      layers.created.push(layerOf(layer) as Layer);
    }
    for (const entry of change.layers?.updated ?? []) {
      if (storeEntry.ownsLayer(entry.id)) continue;
      touchedLayers.delete(entry.id);
      const previous = handed.knownLayer(entry.id) ?? (layerOf(entry.previous) as Layer);
      bumpLayer(entry.id);
      if (!layers.updated) layers.updated = [];
      layers.updated.push({
        id: entry.id,
        layer: layerOf(entry.layer) as Layer,
        previous,
      });
    }
    for (const layer of change.layers?.deleted ?? []) {
      // A replacement took out what was there before the transaction, as it was then: a layer
      // written again by the instance afterwards is told as deleted and created
      if (!change.reset && storeEntry.ownsLayer(layer.id)) continue;
      const gone = change.reset
        ? (layerOf(layer) as Layer)
        : (handed.knownLayer(layer.id) ?? (layerOf(layer) as Layer));
      // A layer deleted with its items loses them first, as the instance tells its own deletion
      if (touchedLayers.delete(layer.id)) {
        if (!layers.updated) layers.updated = [];
        layers.updated.push({ id: layer.id, layer: gone, previous: gone });
      }
      handed.forgetLayer(layer.id);
      bumpLayer(layer.id);
      if (!layers.deleted) layers.deleted = [];
      layers.deleted.push(gone);
    }
    if (
      change.layers?.orderChanged &&
      !storeEntry.ownsOrder &&
      !(change.layers.created?.length || change.layers.deleted?.length)
    ) {
      layers.orderChanged = {
        order: [...change.layers.orderChanged.order],
        previous: [...change.layers.orderChanged.previous],
      };
    }
    for (const layerId of touchedLayers) {
      if (storeEntry.ownsLayer(layerId)) continue;
      const previous = handed.knownLayer(layerId);
      bumpLayer(layerId);
      const layer = getLayer(layerId);
      if (layer) {
        if (!layers.updated) layers.updated = [];
        layers.updated.push({ id: layerId, layer, previous: previous ?? layer });
      }
    }
    for (const group of change.groups?.created ?? []) {
      if (storeEntry.ownsGroup(group.id)) continue;
      // The features it was created with are told with its creation
      touchedGroups.delete(group.id);
      bumpGroup(group.id);
      bumpLayer(group.layerId);
      if (!groups.created) groups.created = [];
      groups.created.push(groupOf(group) as Group);
    }
    for (const entry of change.groups?.updated ?? []) {
      if (storeEntry.ownsGroup(entry.id)) continue;
      if (onlyKeyOfGroup(entry.group, entry.previous)) {
        // A group that took another place among the items of its layer
        reordered.add(entry.group.layerId);
        continue;
      }
      touchedGroups.delete(entry.id);
      const previous = handed.knownGroup(entry.id) ?? (groupOf(entry.previous) as Group);
      bumpGroup(entry.id);
      bumpLayer(entry.group.layerId);
      bumpLayer(entry.previous.layerId);
      if (!groups.updated) groups.updated = [];
      groups.updated.push({
        id: entry.id,
        group: groupOf(entry.group) as Group,
        previous,
      });
    }
    for (const group of change.groups?.deleted ?? []) {
      if (!change.reset && storeEntry.ownsGroup(group.id)) continue;
      const gone = change.reset
        ? (groupOf(group) as Group)
        : (handed.knownGroup(group.id) ?? (groupOf(group) as Group));
      // A group deleted with its features loses them first
      if (touchedGroups.delete(group.id) && emptiedGroups.has(group.id)) {
        if (!groups.updated) groups.updated = [];
        groups.updated.push({ id: group.id, group: gone, previous: gone });
      }
      handed.forgetGroup(group.id);
      bumpLayer(group.layerId);
      if (!groups.deleted) groups.deleted = [];
      groups.deleted.push(gone);
    }
    for (const groupId of touchedGroups) {
      if (storeEntry.ownsGroup(groupId)) continue;
      const previous = handed.knownGroup(groupId);
      bumpGroup(groupId);
      const group = getGroup(groupId);
      if (group) {
        if (!groups.updated) groups.updated = [];
        groups.updated.push({ id: groupId, group, previous: previous ?? group });
      }
    }
    if (Object.keys(layers).length > 0) out.layers = layers;
    if (Object.keys(groups).length > 0) out.groups = groups;
    // The containers whose items only took other places among them: a mark, the order is read
    // from the container
    for (const container of reordered) {
      if (store.getGroup(container)) {
        bumpGroup(container);
        out.groupReorder = true;
      } else if (store.getLayer(container)) {
        bumpLayer(container);
        out.layerReorder = true;
      }
    }
    // A replacement tells the metadata from before the transaction, whoever wrote it again
    if (change.metadata && (change.reset || !storeEntry.ownsMetadata)) {
      out.metadata = {
        metadata: { ...change.metadata.metadata },
        previous: { ...change.metadata.previous },
      };
    }
    if (change.files) {
      const files: NonNullable<StoreChange['files']> = {};
      for (const file of change.files.created ?? []) {
        if (!storeEntry.ownsFile(file.id)) {
          if (!files.created) files.created = [];
          files.created.push(file);
        }
      }
      for (const file of change.files.deleted ?? []) {
        if (change.reset || !storeEntry.ownsFile(file.id)) {
          if (!files.deleted) files.deleted = [];
          files.deleted.push(file);
        }
      }
      if (Object.keys(files).length > 0) out.files = files;
    }
    if (change.reset) {
      out.reset = true;
      features.forgetTakenOut();
      features.forgetAll();
      handed.forgetAll();
    }
    return { change: out, places: noted };
  };

  /**
   * The features of a layer a change that replaces the whole document took out: their IDs are
   * read only for the notes or for the features made, and the features are made, from the values
   * the rows had before the change, only while they are told one by one (`deletedFeatures`)
   */
  const takenOut = (
    layerId: string,
    refs: Int32Array,
    before: RowValues | undefined,
    change: RowChange,
    notes: Notes | undefined,
    out: Feature[],
  ): void => {
    const make = deletedFeatures();
    if (refs.length === 0 || (!notes && !make)) return;
    const ids = Array.from(refs, (ref) => tables.getRowId(ref));
    if (notes) for (const id of ids) if (id !== undefined) noteTakenOut(notes, id);
    if (!make) return;
    const made = before ? featuresBefore(layerId, before, change) : new Map<number, Feature>();
    for (let i = 0; i < refs.length; i++) {
      const id = ids[i];
      if (id === undefined) continue;
      const feature = made.get(refs[i]) ?? features.takenOutBefore(id) ?? features.known(id);
      if (feature) out.push(feature);
    }
  };

  /**
   * The features of the rows of a layer as they were before a change, made from their values
   * before (every field, as a change that replaces the whole document carries them), by row
   */
  const featuresBefore = (
    layerId: string,
    before: RowValues,
    change: RowChange,
  ): Map<number, Feature> => {
    let values = before;
    // The style of each row, from the keys of its style
    if (!values.fields.has('style')) {
      const keys = [...values.fields.keys()].filter((field) => field.startsWith(STYLE_FIELD));
      const styles = Array.from(values.rows, (_, i) => {
        const style: Record<string, unknown> = {};
        for (const field of keys) {
          const value = values.fields.get(field)?.[i];
          if (value !== undefined) style[field.slice(STYLE_FIELD.length)] = value;
        }
        return style;
      });
      values = { ...values, fields: new Map(values.fields).set('style', styles) };
    }
    const ids = Array.from(values.rows, (ref) => tables.getRowId(ref) ?? '');
    // The groups taken out with them, or written again by the change
    const groups = new Map((change.groups?.deleted ?? []).map((group) => [group.id, group]));
    const features = featuresOfValues(values, ids, (parent) => {
      const id = String(parent);
      if (id === layerId) return { layerId, groupId: undefined };
      const group = groups.get(id) ?? store.getGroup(id);
      return group ? { layerId: group.layerId, groupId: id } : { layerId, groupId: undefined };
    });
    countWork(counts, 'objectsCreated', features.length);
    const out = new Map<number, Feature>();
    for (let i = 0; i < features.length; i++) out.set(values.rows[i], features[i]);
    return out;
  };

  /** The geometry a row had before a change, with its axes, from its values before */
  const geometryOfBefore = (values: RowValues, at: number): Feature | null => {
    const column = values.geometry;
    if (!column) return null;
    return featuresOfValues(
      { rows: Int32Array.of(0), fields: new Map(), geometry: sliceColumn(column, at) },
      [''],
      () => ({ layerId: '', groupId: undefined }),
    )[0];
  };

  /** One row of a column of geometries, as a column of one row */
  const sliceColumn = (column: GeometryColumn, at: number): GeometryColumn => {
    const { types, coordinates, valuesPerPosition, partStarts, ringStarts, positionStarts } =
      column;
    const p0 = partStarts[at];
    const p1 = partStarts[at + 1];
    const r0 = ringStarts[p0];
    const r1 = ringStarts[p1];
    const s0 = positionStarts[r0];
    const s1 = positionStarts[r1];
    const axes = column.axes?.[at];
    const one: RowGeometries = {
      types: Uint8Array.of(types[at]),
      ...axesField(axes && [axes]),
      coordinates: coordinates.slice(s0 * valuesPerPosition, s1 * valuesPerPosition),
      valuesPerPosition,
      partStarts: Int32Array.of(0, p1 - p0),
      ringStarts: Int32Array.from(ringStarts.subarray(p0, p1 + 1), (r) => r - r0),
      positionStarts: Int32Array.from(positionStarts.subarray(r0, r1 + 1), (s) => s - s0),
    };
    return one as GeometryColumn;
  };

  /** Forgets the keys of the ends that a change written to the Store directly may have moved */
  const forgetEndKeys = (change: RowChange, foreign: StoreChange): void => {
    if (change.reset || foreign.groups || foreign.layers?.deleted || foreign.layers?.created) {
      placesWritten();
      return;
    }
    for (const [layerId, rows] of change.rows?.layers ?? []) {
      const deleted = rows.deleted.filter(readFromChange);
      const moved =
        rows.created.some(readFromChange) ||
        ((rows.fields.has('parent') || rows.fields.has('orderKey')) &&
          rows.updated.some(readFromChange));
      if (!moved && deleted.length > 0) {
        // The ends only when one went
        if (deletedAwayFromEnds(deleted, change.previousValues?.get(layerId))) continue;
      } else if (!moved) {
        continue;
      }
      forgetLayer(layerId);
    }
  };

  return { readChange, forgetEndKeys };
}

/** The reads of the changes of the Store (see `createChangeReading`) */
export type ChangeReading = ReturnType<typeof createChangeReading>;
