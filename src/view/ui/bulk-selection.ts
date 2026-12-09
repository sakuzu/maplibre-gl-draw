// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The reading of a selection of many features from the rows of the Store
 *
 * When more features are selected than the layer keeps features of (`FEATURES_KEPT`), the
 * selection UI is drawn from the rows: the frames of the rows on the GPU (`bulk-frames.ts`), and
 * the frame of all of them with its handles as for several features. This reads what that frame
 * needs from the rows selected, without making a feature of a row drawn by the drawing of the
 * rows: the box of all of them and that of the ones that have an area (the boxes of the rows as
 * they are drawn, and the boxes of the features of the rows whose box is that of their features),
 * whether one of them has an area (the handles are drawn only then), whether every one of them is
 * locked (no handle is drawn then, and nothing is moved) and whether one of them is, the number of
 * them, and the row groups that hold them.
 *
 * The select mode answers the pointer from the same reading, so that what can be grabbed is what is
 * drawn. It is read again only when the selection changes, when the rows of the Store change, when the
 * rows are classified again, when a layer or a group of the rows selected changes (its lock), and
 * when a style or an attribute is written in place and a box read was made from one (that of a
 * Circle from its radius, that of a feature from both); a frame that changes nothing reads nothing.
 * The features made are those of the rows whose box is that of their features (the images, the
 * custom types), once a reading.
 *
 * @internal
 */

import type { DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { DocumentAccess, InstanceDocument } from '../../store/document-access.js';
import type { Feature, Group, Layer, Selection } from '../../store/types.js';
import { drawnRowBox } from '../layer/table-partition.js';
import { getSelectedFeatureIdSet, type SelectionDocument } from './helper.js';
import type { BoundingBoxCoords, SelectionExtensionRegistry } from './selection-ui/index.js';
import { computeBoundingBox, hasZeroArea } from './selection-ui/index.js';

/**
 * What the frame of a selection of many features is drawn with
 *
 * @internal
 */
export interface ManySelection {
  /** The box of every feature selected (as `computeCombinedBoundingBox`), null for none */
  readonly bbox: BoundingBoxCoords | null;
  /**
   * The box of the features selected that have an area, null when none has one: with `bbox` in its
   * place then, what `computeSelectionBoundingBox` gives for the features selected
   */
  readonly areaBbox: BoundingBoxCoords | null;
  /** Whether a feature selected has a box with an area (the handles are drawn only then) */
  readonly hasArea: boolean;
  /**
   * Whether every feature selected is locked, by itself, by its group or by its layer (a
   * selection with a feature that is not locked moves that one)
   */
  readonly allLocked: boolean;
  /**
   * Whether a feature selected is locked (a drag pressed on it moves nothing, which is asked of
   * the feature under the pointer only then)
   */
  readonly anyLocked: boolean;
  /** The number of features selected */
  readonly count: number;
  /** The row groups (and the parts of the deltas) that hold a row selected */
  readonly groups: ReadonlySet<RowGroup>;
}

/**
 * What the reading asks of the drawing: which rows are framed from their features
 *
 * @internal
 */
export interface ManySelectionRows {
  /** The rows as they are drawn (with the sketches) */
  readonly reader: DrawnRows;
  /** A feature as it is drawn (for a row whose box is that of its feature) */
  featureOf(id: string): Feature | undefined;
  /** Whether the box of a row of a type is that of its feature (not that of its row) */
  boxedByFeature(type: string): boolean;
  /** Changes whenever the rows are classified again (which rows are framed from their features) */
  readonly classification: string;
  /** The registrations of the selection UI (the boxes of the custom types) */
  readonly extensions: SelectionExtensionRegistry;
}

/** What a reading was made from, to tell whether it is still the reading of the frame */
interface ReadKey {
  readonly type: Selection['type'];
  readonly ids: unknown;
  readonly revision: number;
  /** The writes of styles it was read after (null: no box was made from a style) */
  readonly styleWrites: number | null;
  /** The writes of attributes it was read after (null: no box was made from an attribute) */
  readonly valueWrites: number | null;
  readonly classification: string;
  /** The layers and the groups of the rows selected, as they were read */
  readonly layers: ReadonlyMap<string, Layer | undefined>;
  readonly groups: ReadonlyMap<string, Group | undefined>;
}

/**
 * The reading of the selection of an instance: the number of features selected, and what the
 * frame of a selection of many features is drawn with, kept while nothing they come from changes
 *
 * @internal
 */
export class SelectedRows {
  #count: { type: Selection['type']; ids: unknown; revision: number; count: number } | null = null;
  #read: { key: ReadKey; value: ManySelection } | null = null;
  /** The readings made, counted for the tests */
  readings = 0;

  /**
   * The number of features selected: the IDs of a selection of features, the members of the
   * groups or the rows of the layers selected (read once per selection and change of the rows)
   */
  countOf(
    store: DocumentAccess & Pick<InstanceDocument, 'countGroupFeatures'>,
    reader: DrawnRows,
  ): number {
    const selection = store.getSelection();
    const known = this.#count;
    if (
      known &&
      known.type === selection.type &&
      known.ids === selection.ids &&
      known.revision === reader.revision
    ) {
      return known.count;
    }
    let count = 0;
    switch (selection.type) {
      case 'feature':
        count = selection.ids.count();
        break;
      case 'group':
        for (const id of selection.ids.iterate()) count += store.countGroupFeatures(id);
        break;
      case 'layer':
        for (const id of selection.ids.iterate()) count += reader.table(id)?.rowCount ?? 0;
        break;
      default:
        break;
    }
    this.#count = { type: selection.type, ids: selection.ids, revision: reader.revision, count };
    return count;
  }

  /** What the frame of the selection of many features is drawn with (read again on a change) */
  read(store: SelectionDocument, rows: ManySelectionRows): ManySelection {
    const selection = store.getSelection();
    const kept = this.#read;
    if (kept && this.#same(kept.key, store, selection, rows)) return kept.value;
    const read = readSelectedRows(store, selection, rows);
    this.readings++;
    this.#read = read;
    return read.value;
  }

  /** Forgets what was read */
  clear(): void {
    this.#count = null;
    this.#read = null;
  }

  #same(key: ReadKey, store: DocumentAccess, selection: Selection, rows: ManySelectionRows) {
    if (key.type !== selection.type || key.ids !== selection.ids) return false;
    if (key.revision !== rows.reader.revision || key.classification !== rows.classification) {
      return false;
    }
    const { styleWrites, valueWrites } = rows.reader;
    if (key.styleWrites !== null && key.styleWrites !== styleWrites) return false;
    if (key.valueWrites !== null && key.valueWrites !== valueWrites) return false;
    for (const [id, layer] of key.layers) if (store.getLayer(id) !== layer) return false;
    for (const [id, group] of key.groups) if (store.getGroup(id) !== group) return false;
    return true;
  }
}

/** Reads the rows selected */
function readSelectedRows(
  store: SelectionDocument,
  selection: Selection,
  rows: ManySelectionRows,
): { key: ReadKey; value: ManySelection } {
  const reader = rows.reader;
  const layers = new Map<string, Layer | undefined>();
  const groupsRead = new Map<string, Group | undefined>();
  const groups = new Set<RowGroup>();
  const box = new Float64Array(4);
  const read = newRowBoxRead();
  const all = newExtent();
  const areas = newExtent();
  /** The number of features that have an area, and the box of the first of them */
  let areaCount = 0;
  let firstArea: BoundingBoxCoords | null = null;
  /** Whether a feature read is not locked, and whether one is */
  let unlocked = false;
  let locked = false;
  /** Whether a box was made from a style, and from an attribute, of its row */
  let readsStyles = false;
  let readsValues = false;
  /** The layers of the row groups, made when a row is read without its layer */
  let layerOfGroup: Map<RowGroup, string> | null = null;
  const layerOf = (group: RowGroup): string | undefined => {
    layerOfGroup ??= layersOfGroups(store, reader);
    return layerOfGroup.get(group);
  };
  const layerLocked = (layerId: string | undefined): boolean => {
    if (layerId === undefined) return false;
    if (!layers.has(layerId)) layers.set(layerId, store.getLayer(layerId));
    return layers.get(layerId)?.locked === true;
  };
  const groupLocked = (groupId: string | undefined): boolean => {
    if (groupId === undefined) return false;
    if (!groupsRead.has(groupId)) groupsRead.set(groupId, store.getGroup(groupId));
    return groupsRead.get(groupId)?.locked === true;
  };
  const visit = (group: RowGroup, row: number, layerId: string | undefined): void => {
    if (reader.notDrawn(group, row) || !reader.hasGeometry(group, row)) return;
    groups.add(group);
    if (!unlocked || !locked) {
      const lockedRow =
        reader.lockedOf(group, row) ||
        groupLocked(reader.groupIdOf(group, row)) ||
        layerLocked(layerId ?? layerOf(group));
      if (lockedRow) locked = true;
      else unlocked = true;
    }
    readRowBox(reader, group, row, rows, box, read);
    if (read.styles) readsStyles = true;
    if (read.values) readsValues = true;
    const { type, feature: bbox } = read;
    if (bbox) {
      const area = !hasZeroArea(bbox);
      for (const [x, y] of [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft]) {
        widen(all, x, y, x, y);
        if (area) widen(areas, x, y, x, y);
      }
      if (area && areaCount++ === 0) firstArea = bbox;
      return;
    }
    if (!read.row) return;
    widen(all, box[0], box[1], box[2], box[3]);
    if (box[0] === box[2] && box[1] === box[3]) return;
    widen(areas, box[0], box[1], box[2], box[3]);
    if (areaCount++ > 0) return;
    firstArea = boxOfExtent({ minX: box[0], minY: box[1], maxX: box[2], maxY: box[3] });
    // The box of a Circle is around its position
    if (type === 'Circle' && reader.boxOf(group, row, box)) {
      firstArea = { ...firstArea, center: [box[0], box[1]] };
    }
  };
  const visitRef = (ref: number, layerId?: string): void => {
    const place = reader.placeOf(ref);
    if (place) visit(place.group, place.row, layerId);
  };

  switch (selection.type) {
    case 'feature': {
      const refs = store.rowsOfFeatureSet(selection.ids);
      for (let i = 0; i < refs.length; i++) visitRef(refs[i]);
      break;
    }
    case 'group':
      for (const id of selection.ids.iterate()) {
        const group = store.getGroup(id);
        if (!group) continue;
        groupsRead.set(id, group);
        layerLocked(group.layerId);
        for (const ref of reader.membersOf(group.layerId, id)) visitRef(ref, group.layerId);
      }
      break;
    case 'layer':
      for (const layerId of selection.ids.iterate()) {
        const table = reader.table(layerId);
        if (!table) continue;
        for (let g = 0; g < table.groupCount; g++) {
          const group = table.groupAt(g);
          for (let row = 0; row < group.data.length; row++) visit(group, row, layerId);
        }
        for (const part of reader.deltaParts(table)) {
          const gone = part.gone;
          for (let row = 0; row < part.group.data.length; row++) {
            if (gone?.[row] === 1) continue;
            visit(part.group, row, layerId);
          }
        }
      }
      break;
    default:
      break;
  }

  return {
    key: {
      type: selection.type,
      ids: selection.ids,
      revision: reader.revision,
      styleWrites: readsStyles ? reader.styleWrites : null,
      valueWrites: readsValues ? reader.valueWrites : null,
      classification: rows.classification,
      layers,
      groups: groupsRead,
    },
    value: {
      bbox: Number.isFinite(all.minX) ? boxOfExtent(all) : null,
      // The box of one feature is that of the feature itself (that of a turned image is turned)
      areaBbox: areaCount > 1 ? boxOfExtent(areas) : firstArea,
      hasArea: areaCount > 0,
      allLocked: locked && !unlocked,
      anyLocked: locked,
      count: getSelectedFeatureIdSet(store).count(),
      groups,
    },
  };
}

/**
 * What is read of the box of a row drawn, framed as a selection of many features frames it
 *
 * @internal
 */
export interface RowBoxRead {
  /** The type of the row */
  type: string;
  /** Whether the box was made from the style of the row, and from its attributes */
  styles: boolean;
  values: boolean;
  /** The box of its feature, for a type whose box is that of its feature (null for none) */
  feature: BoundingBoxCoords | null;
  /** Whether the box of the row was written, for a type whose box is that of its row */
  row: boolean;
}

/**
 * A reading of the box of a row, to be given to {@link readRowBox} again and again
 *
 * @internal
 */
export function newRowBoxRead(): RowBoxRead {
  return { type: '', styles: false, values: false, feature: null, row: false };
}

/**
 * Reads the box of a row drawn (with a geometry), as a selection of many features frames it: the
 * box of its feature for a type whose box is that of its feature (an image, a custom type), else
 * the box of the row as it is drawn, written to `out` as `[minX, minY, maxX, maxY]` (none for a
 * row whose box is all 0 but a point or a circle, which the selection UI frames not)
 *
 * @returns `read`, written
 * @internal
 */
export function readRowBox(
  reader: DrawnRows,
  group: RowGroup,
  row: number,
  rows: Pick<ManySelectionRows, 'boxedByFeature' | 'featureOf' | 'extensions'>,
  out: Float64Array,
  read: RowBoxRead,
): RowBoxRead {
  const type = reader.typeOf(group, row);
  read.type = type;
  read.feature = null;
  read.row = false;
  if (rows.boxedByFeature(type)) {
    read.styles = true;
    read.values = true;
    const id = reader.idOf(reader.refOf(group, row));
    const feature = id === undefined ? undefined : rows.featureOf(id);
    read.feature = feature ? computeBoundingBox(feature, rows.extensions) : null;
    return read;
  }
  read.styles = false;
  read.values = type === 'Circle';
  if (!drawnRowBox(reader, group, row, out)) return read;
  if (type !== 'Point' && type !== 'Circle' && out.every((value) => value === 0)) return read;
  read.row = true;
  return read;
}

/** An extent being widened, in degrees */
interface Extent {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** An extent of nothing */
function newExtent(): Extent {
  return {
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  };
}

/** Widens an extent by a box */
function widen(extent: Extent, x0: number, y0: number, x1: number, y1: number): void {
  if (x0 < extent.minX) extent.minX = x0;
  if (y0 < extent.minY) extent.minY = y0;
  if (x1 > extent.maxX) extent.maxX = x1;
  if (y1 > extent.maxY) extent.maxY = y1;
}

/** The box of an extent */
function boxOfExtent({ minX, minY, maxX, maxY }: Extent): BoundingBoxCoords {
  return {
    topLeft: [minX, maxY],
    topRight: [maxX, maxY],
    bottomRight: [maxX, minY],
    bottomLeft: [minX, minY],
    center: [(minX + maxX) / 2, (minY + maxY) / 2],
  };
}

/** The layer of every row group and of every part of the deltas the rows are read from */
function layersOfGroups(store: DocumentAccess, reader: DrawnRows): Map<RowGroup, string> {
  const layers = new Map<RowGroup, string>();
  for (const { id } of store.listLayers()) {
    const table = reader.table(id);
    if (!table) continue;
    for (let g = 0; g < table.groupCount; g++) layers.set(table.groupAt(g), id);
    for (const part of reader.deltaParts(table)) layers.set(part.group, id);
  }
  return layers;
}
