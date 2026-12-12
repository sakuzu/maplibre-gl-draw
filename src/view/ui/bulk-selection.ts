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
 * Read from the rows as placed (`PlacedRows`), the rows of a set of motion are read with the boxes
 * the document holds, apart from the other rows: the boxes are those of the other rows widened by
 * the corners of the box of the rows of each set moved by the operation of the set
 * (`movedCorners`), moved again whenever an operation changes, without the rows read again. The
 * rows of a locked feature take no set, so the box of a selection with locked features is the box
 * of the rows moved and that of the rows that stay.
 *
 * The select mode answers the pointer from the same reading, so that what can be grabbed is what is
 * drawn. It is read again only when the selection changes, when the rows of the Store change, when the
 * rows are classified again, when a layer or a group of the rows selected changes (its lock), and
 * when a style or an attribute is written in place and a box read was made from one (that of a
 * Circle from its radius, that of a feature from both); a frame that changes nothing reads nothing.
 * The features made are those of the rows whose box is that of their features (the images, the
 * custom types), once a reading.
 *
 * A reading with rows of sets is kept while the same sketches hold those sets for the same targets
 * (`PlacedRows.setKeyOf`), whatever the shapes of the rows written and the groups cut again: the
 * write after a release, in parts, reads no row again, and the box and the handles stay where the
 * sets move them, the rows written included (they are written where the sets drew them). Only a
 * change of the document that creates or deletes rows or writes their locks, their visibility,
 * their types or their parents (`PlacedRows.documentChanges`), a lock of a layer or of a group, the
 * selection, or which types are boxed by their features reads it again, as does a change of which
 * sketch of a set moves the rows (`SketchShifts.arrangement`: a sketch with a set added, as a drag
 * started again while the write arrives, or removed, its set given back; a sketch put again over
 * other rows): once, from the document. Meanwhile, what the sketches change otherwise is followed
 * (`SketchShifts`):
 *
 * - A sketch without a set added, put again or removed reads it again only when its target holds a
 *   row selected, so that the small drag of another person elsewhere reads nothing
 * - A row written by the write of one sketch and moved by the set of another from its place
 *   written (a drag started again while the write of the one before arrives) leaves the box of its
 *   set as read and joins it as written (`SetRowBoxes`, kept for a reading made while a write is
 *   being written): each part of that write is followed with the work of the rows it wrote, and
 *   the box is that of the rows as they are, not left wider where rows left
 * - The row groups that left (those a next version replaced, the parts of the deltas that left)
 *   leave its groups, and those that came take places in them when they hold a row selected (read
 *   from the rows of the groups that came, not from the rows selected)
 *
 * @internal
 */

import type { DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { DocumentAccess, InstanceDocument } from '../../store/document-access.js';
import type { Feature, Group, Layer, Selection, TransformOperation } from '../../store/types.js';
import { drawnRowBox } from '../layer/table-partition.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import type { PlacedRows } from '../sketch/drawn-shapes.js';
import { movedCorners, movedFive, placedOf } from './bulk-frames-motion.js';
import {
  type Extent,
  newExtent,
  type SetExtents,
  SetRowBoxes,
  widen,
} from './bulk-selection-held.js';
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
  /**
   * A feature as the document holds it, for a row of a set of motion whose box is that of its
   * feature (as it is drawn when omitted)
   */
  documentFeatureOf?(id: string): Feature | undefined;
  /** Whether the box of a row of a type is that of its feature (not that of its row) */
  boxedByFeature(type: string): boolean;
  /** Changes whenever the rows are classified again (which rows are framed from their features) */
  readonly classification: string;
  /**
   * Changes whenever which types are boxed by their features may change (a renderer of a custom
   * type or a provider of companions came or went), and not when the rows are cut again (the
   * classification when omitted)
   */
  readonly framing?: string;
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
  readonly framing: string;
  /** The layers and the groups of the rows selected, as they were read */
  readonly layers: ReadonlyMap<string, Layer | undefined>;
  readonly groups: ReadonlyMap<string, Group | undefined>;
  /**
   * What each set of motion the rows of which were read was held for (`PlacedRows.setKeyOf`, by
   * the number of the set; null for a set none of them was in), the changes of the document it
   * was read after (`PlacedRows.documentChanges`) and the arrangement of the sketches it was read
   * in (`SketchShifts.arrangement`): while the same sketches hold those sets and no sketch of a set
   * came or went, the reading is kept whatever the shapes of the rows written (null without a row
   * of a set)
   */
  readonly held: {
    readonly sets: ReadonlyArray<object | null>;
    readonly changes: number;
    readonly arrangement: number;
  } | null;
}

/**
 * The reading of the selection of an instance: the number of features selected, and what the
 * frame of a selection of many features is drawn with, kept while nothing they come from changes
 *
 * @internal
 */
export class SelectedRows {
  #count: { type: Selection['type']; ids: unknown; revision: number; count: number } | null = null;
  #read: SelectionRead | null = null;
  /** Whether a row is selected, for the selection of features or groups of its IDs */
  #member: { ids: unknown; reader: DrawnRows; has: RowMember } | null = null;
  /** The reading moved by the operations of the sets it was moved for last */
  #moved: {
    operations: Array<TransformOperation | null>;
    unders: Array<readonly TransformOperation[] | undefined>;
    value: ManySelection;
  } | null = null;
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
    let kept = this.#read;
    if (kept && !this.#same(kept.key, store, selection, rows)) kept = null;
    if (kept?.key.held && !sameGroups(kept.tables, rows.reader)) {
      // Kept while the sketches hold the sets: the row groups written again and the parts of the
      // deltas come in its groups in place of those they replace
      kept = withGroupsNow(kept, this.#memberOf(store, selection, rows.reader), rows.reader);
      this.#read = kept;
      this.#moved = null;
    }
    if (kept?.key.held && !this.#follow(kept, store, selection, rows)) kept = null;
    if (!kept) {
      kept = readSelectedRows(store, selection, rows);
      this.readings++;
      this.#read = kept;
      this.#moved = null;
    }
    const moving = kept.moving;
    const placed = placedOf(rows.reader);
    if (!moving || !placed) return kept.value;
    const operations: Array<TransformOperation | null> = [];
    const unders: Array<readonly TransformOperation[] | undefined> = [];
    for (let set = 0; set <= MOTION_SETS; set++) {
      const motion = moving.sets[set] ? placed.setMotionOf(set) : null;
      operations.push(motion?.operation ?? null);
      unders.push(motion?.under);
    }
    const moved = this.#moved;
    if (
      moved?.operations.every((operation, set) => operation === operations[set]) &&
      moved.unders.every((under, set) => under === unders[set])
    ) {
      return moved.value;
    }
    const value = movedSelection(kept.value, moving, operations, unders);
    this.#moved = { operations, unders, value };
    return value;
  }

  /**
   * Follows what the sketches changed since a reading held was read or last followed
   * (`SketchShifts`): a target of a sketch without a set touched that holds a row selected reads
   * it again; a row crossed (written by one sketch, moved by the set of another from its place
   * written) leaves the box of its set as read and joins it as written, its work that of the
   * row. A row crossed whose box was not kept reads it again when it is selected
   *
   * @returns False when it is to be read again
   */
  #follow(
    kept: SelectionRead,
    store: SelectionDocument,
    selection: Selection,
    rows: ManySelectionRows,
  ): boolean {
    const { follows, moving } = kept;
    const placed = placedOf(rows.reader);
    if (!follows || !moving || !placed) return true;
    const reader = rows.reader;
    let layerGroups: Set<RowGroup> | null = null;
    const selected = (ref: number): boolean => {
      const place = reader.placeOf(ref);
      if (!place) return false;
      if (selection.type !== 'layer') {
        return this.#memberOf(store, selection, reader)(ref, place.group, place.row);
      }
      layerGroups ??= new Set([...kept.tables.values()].flat());
      return layerGroups.has(place.group);
    };
    const { crossed, touched } = placed.shifts;
    if (follows.touched < touched.from) return false;
    for (let i = follows.touched - touched.from; i < touched.entries.length; i++) {
      const refs = touched.entries[i]();
      if (!refs) return false;
      for (const ref of refs) if (selected(ref)) return false;
    }
    follows.touched = touched.from + touched.entries.length;
    if (follows.crossed < crossed.from) return false;
    const end = crossed.from + crossed.entries.length;
    if (follows.crossed === end) return true;
    const documentRows = { ...rows, featureOf: rows.documentFeatureOf ?? rows.featureOf };
    const box = new Float64Array(4);
    const read = newRowBoxRead();
    for (let i = follows.crossed - crossed.from; i < crossed.entries.length; i++) {
      const ref = crossed.entries[i];
      const place = reader.placeOf(ref);
      if (!place) return false;
      // It leaves the set it was read in (another one when moves were stacked on it) for the set
      // that moves it now
      const motion = placed.motionOf(place.group, place.row);
      const all = follows.boxes ?? [];
      let from = 0;
      for (let set = 1; set < all.length && from === 0; set++)
        if (all[set]?.remove(ref)) from = set;
      const boxes = motion === 0 ? null : all[motion];
      if (from === 0 || !boxes) {
        if (from !== 0 || selected(ref)) return false;
        continue;
      }
      if (from !== motion) moving.sets[from] = (all[from] as SetRowBoxes).extents();
      readRowBox(reader, place.group, place.row, documentRows, box, read);
      const area = boxOfRead(read, box);
      if (area === null || (area && moving.areaCount <= 1)) return false;
      boxes.widen(box[0], box[1], box[2], box[3], area);
      moving.sets[motion] = boxes.extents();
    }
    follows.crossed = end;
    this.#moved = null;
    return true;
  }

  /**
   * Whether the row of a reference is selected, for a selection of features or of groups (made
   * once per selection): by the reference alone for a set of rows the document made, else by the
   * ID of the row (a set of the references of the rows selected, made once) or by its group
   */
  #memberOf(store: SelectionDocument, selection: Selection, reader: DrawnRows): RowMember {
    const known = this.#member;
    if (known?.ids === selection.ids && known.reader === reader) return known.has;
    let has: RowMember = () => false;
    if (selection.type === 'feature') {
      const ids = selection.ids;
      const own = store.rowMembershipOf(ids);
      let refs: Set<number> | null = null;
      has =
        own ??
        ((ref) => {
          refs ??= new Set(store.rowsOfFeatureSet(ids));
          return refs.has(ref);
        });
    } else if (selection.type === 'group') {
      const groups = new Set(selection.ids.iterate());
      has = (_ref, group, row) => groups.has(reader.groupIdOf(group, row) ?? '');
    }
    this.#member = { ids: selection.ids, reader, has };
    return has;
  }

  /** The rows whose boxes the reading held keeps (`SetRowBoxes`), counted for the tests */
  get boxesKept(): number {
    let rows = 0;
    for (const boxes of this.#read?.follows?.boxes ?? []) rows += boxes?.size ?? 0;
    return rows;
  }

  /**
   * Forgets the reading held, with the boxes of the rows it kept, and the rows of the IDs selected
   * (a frame where the selection is not of many features): it is read again when many are
   */
  release(): void {
    this.#member = null;
    this.#read = null;
    this.#moved = null;
  }

  /** Forgets what was read */
  clear(): void {
    this.release();
    this.#count = null;
  }

  #same(key: ReadKey, store: DocumentAccess, selection: Selection, rows: ManySelectionRows) {
    if (key.type !== selection.type || key.ids !== selection.ids) return false;
    for (const [id, layer] of key.layers) if (store.getLayer(id) !== layer) return false;
    for (const [id, group] of key.groups) if (store.getGroup(id) !== group) return false;
    // Read with rows of sets: kept while the same sketches hold them and no row came, left or
    // changed its lock, whatever the writes of the shapes and the cuts of the groups written again
    // (the write after the release included), while the rows are boxed as they were
    const framing = rows.framing ?? rows.classification;
    if (key.framing === framing && stillHeld(key.held, placedOf(rows.reader))) return true;
    if (key.classification !== rows.classification) return false;
    if (key.revision !== rows.reader.revision) return false;
    const { styleWrites, valueWrites } = rows.reader;
    if (key.styleWrites !== null && key.styleWrites !== styleWrites) return false;
    if (key.valueWrites !== null && key.valueWrites !== valueWrites) return false;
    return true;
  }
}

/** Reads the rows selected */
function readSelectedRows(
  store: SelectionDocument,
  selection: Selection,
  rows: ManySelectionRows,
): SelectionRead {
  const reader = rows.reader;
  const placed = placedOf(reader);
  /** The boxes of the rows of each set of motion, as the document holds them */
  const sets: Array<SetExtents | null> = new Array(MOTION_SETS + 1).fill(null);
  let firstAreaSet = 0;
  const documentRows = { ...rows, featureOf: rows.documentFeatureOf ?? rows.featureOf };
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
  /** The layers of the rows read (their groups are followed while the reading is held) */
  const layersRead = new Set<string>();
  /**
   * The boxes of the rows of each set, kept while the write of a sketch is being written: a row it
   * writes may be moved by another set from its place written (`HeldRows`)
   */
  const boxes = placed && writing(placed) ? new Array<SetRowBoxes | null>(MOTION_SETS + 1) : null;
  boxes?.fill(null);
  const visit = (group: RowGroup, row: number, layerId: string | undefined): void => {
    if (reader.notDrawn(group, row) || !reader.hasGeometry(group, row)) return;
    if (!groups.has(group)) {
      const of = layerId ?? layerOf(group);
      if (of !== undefined) layersRead.add(of);
    }
    groups.add(group);
    if (!unlocked || !locked) {
      const lockedRow =
        reader.lockedOf(group, row) ||
        groupLocked(reader.groupIdOf(group, row)) ||
        layerLocked(layerId ?? layerOf(group));
      if (lockedRow) locked = true;
      else unlocked = true;
    }
    const motion = placed ? placed.motionOf(group, row) : 0;
    readRowBox(reader, group, row, motion === 0 ? rows : documentRows, box, read);
    if (read.styles) readsStyles = true;
    if (read.values) readsValues = true;
    let into: SetExtents = { all, areas };
    if (motion !== 0) {
      into = sets[motion] ?? { all: newExtent(), areas: newExtent() };
      sets[motion] = into;
    }
    const { type, feature: bbox } = read;
    const area = boxOfRead(read, box);
    if (area !== null && boxes && motion !== 0) {
      boxes[motion] ??= new SetRowBoxes();
      boxes[motion].add(reader.refOf(group, row), box[0], box[1], box[2], box[3], area);
    }
    if (bbox) {
      widen(into.all, box[0], box[1], box[2], box[3]);
      if (area) widen(into.areas, box[0], box[1], box[2], box[3]);
      if (area && areaCount++ === 0) {
        firstArea = bbox;
        firstAreaSet = motion;
      }
      return;
    }
    if (!read.row) return;
    widen(into.all, box[0], box[1], box[2], box[3]);
    if (box[0] === box[2] && box[1] === box[3]) return;
    widen(into.areas, box[0], box[1], box[2], box[3]);
    if (areaCount++ > 0) return;
    firstAreaSet = motion;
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

  const moving = sets.some((set) => set !== null)
    ? { all: { ...all }, areas: { ...areas }, sets, firstAreaSet, areaCount }
    : null;
  const held =
    moving && placed
      ? {
          sets: sets.map((set, k) => (set ? placed.setKeyOf(k) : null)),
          changes: placed.documentChanges,
          arrangement: placed.shifts.arrangement,
        }
      : null;
  const { crossed, touched } = placed?.shifts ?? { crossed: null, touched: null };
  const follows =
    held && crossed && touched
      ? {
          crossed: crossed.from + crossed.entries.length,
          touched: touched.from + touched.entries.length,
          boxes,
        }
      : null;
  // The boxes as the document holds them (as drawn when no row is of a set)
  for (const set of sets) {
    if (!set) continue;
    widen(all, set.all.minX, set.all.minY, set.all.maxX, set.all.maxY);
    widen(areas, set.areas.minX, set.areas.minY, set.areas.maxX, set.areas.maxY);
  }
  return {
    moving,
    follows,
    tables: groupsOfLayers(reader, layersRead),
    key: {
      type: selection.type,
      ids: selection.ids,
      revision: reader.revision,
      styleWrites: readsStyles ? reader.styleWrites : null,
      valueWrites: readsValues ? reader.valueWrites : null,
      classification: rows.classification,
      framing: rows.framing ?? rows.classification,
      layers,
      groups: groupsRead,
      held,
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

/** What a reading of the selection was read from, and what it read */
interface SelectionRead {
  readonly key: ReadKey;
  /** The row groups and the parts of the deltas of the layers of the rows read, as they were */
  readonly tables: LayerGroups;
  /** The reading, with the rows of the sets of motion where the document holds them */
  readonly value: ManySelection;
  /** The boxes of the rows that stay and of the rows of each set (null for no row of a set) */
  readonly moving: MovingRows | null;
  /** What the reading follows of the sketches while it is held (null for no row of a set) */
  readonly follows: HeldRows | null;
}

/**
 * What a reading held while the sketches hold its sets follows of what they change
 * (`SketchShifts`): the numbers of the rows crossed and of the targets touched it followed, and the
 * boxes of the rows of each set read, kept while a write of a sketch is being written (null for
 * none, or not kept), which the rows crossed leave
 */
interface HeldRows {
  crossed: number;
  touched: number;
  readonly boxes: ReadonlyArray<SetRowBoxes | null> | null;
}

/** The boxes of a selection with rows of sets of motion */
interface MovingRows {
  /** The rows of no set */
  readonly all: Extent;
  readonly areas: Extent;
  /**
   * The rows of each set, as the document holds them (by the number of the set): those of the
   * rows crossed since as they were written (`HeldRows`)
   */
  readonly sets: Array<SetExtents | null>;
  /** The set of the feature whose box is the box of the areas when it is the only area */
  readonly firstAreaSet: number;
  readonly areaCount: number;
}

/**
 * A reading of a selection with rows of sets of motion, the boxes of the rows of each set moved by
 * the operation of the set: the box of all of them is the box of the corners of those boxes moved
 * and of the boxes of the rows that stay, and so is the box of the areas; the box of the only area
 * of a set is its box with its corners and its center moved
 */
function movedSelection(
  value: ManySelection,
  moving: MovingRows,
  operations: ReadonlyArray<TransformOperation | null>,
  unders: ReadonlyArray<readonly TransformOperation[] | undefined>,
): ManySelection {
  const all = { ...moving.all };
  const areas = { ...moving.areas };
  const widenMoved = (into: Extent, from: Extent, set: number): void => {
    const operation = operations[set] ?? null;
    if (!Number.isFinite(from.minX)) return;
    if (!operation) {
      widen(into, from.minX, from.minY, from.maxX, from.maxY);
      return;
    }
    const { minX, minY, maxX, maxY } = from;
    const at = movedCorners(operation, minX, minY, maxX, maxY, unders[set]);
    for (let i = 0; i < 8; i += 2) widen(into, at[i], at[i + 1], at[i], at[i + 1]);
  };
  for (let set = 1; set < moving.sets.length; set++) {
    const extents = moving.sets[set];
    if (!extents) continue;
    widenMoved(all, extents.all, set);
    widenMoved(areas, extents.areas, set);
  }
  let areaBbox = moving.areaCount > 1 ? boxOfExtent(areas) : value.areaBbox;
  const only = moving.areaCount === 1 ? operations[moving.firstAreaSet] : null;
  if (only && value.areaBbox) {
    // Every corner moved (the box of a turned image is turned), and the center (that of a Circle
    // is its position)
    const { topLeft, topRight, bottomRight, bottomLeft, center } = value.areaBbox;
    const points = [topLeft, topRight, bottomRight, bottomLeft, center];
    const at = movedFive(only, points, unders[moving.firstAreaSet]);
    areaBbox = {
      topLeft: [at[0], at[1]],
      topRight: [at[2], at[3]],
      bottomRight: [at[4], at[5]],
      bottomLeft: [at[6], at[7]],
      center: [at[8], at[9]],
    };
  }
  return {
    ...value,
    bbox: Number.isFinite(all.minX) ? boxOfExtent(all) : null,
    areaBbox,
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

/** The row groups and the parts of the deltas of layers, in their order, by layer */
type LayerGroups = ReadonlyMap<string, readonly RowGroup[]>;

/** The row groups and the parts of the deltas of layers, as they are now */
function groupsOfLayers(reader: DrawnRows, layers: Iterable<string>): LayerGroups {
  const out = new Map<string, RowGroup[]>();
  for (const id of layers) {
    const table = reader.table(id);
    const groups: RowGroup[] = [];
    if (table) {
      for (let g = 0; g < table.groupCount; g++) groups.push(table.groupAt(g));
      for (const part of reader.deltaParts(table)) groups.push(part.group);
    }
    out.set(id, groups);
  }
  return out;
}

/** Whether the row groups and the parts of the deltas of the layers read are those read */
function sameGroups(tables: LayerGroups, reader: DrawnRows): boolean {
  for (const [id, groups] of tables) {
    const table = reader.table(id);
    if (!table) return groups.length === 0;
    const parts = reader.deltaParts(table);
    if (table.groupCount + parts.length !== groups.length) return false;
    for (let g = 0; g < table.groupCount; g++) if (table.groupAt(g) !== groups[g]) return false;
    for (const [k, part] of parts.entries()) {
      if (part.group !== groups[table.groupCount + k]) return false;
    }
  }
  return true;
}

/**
 * Whether a reading made with rows of sets of motion is still held: the same sketches hold every
 * set of its rows (for the same targets), the arrangement of the sketches is the same (what they
 * changed otherwise is followed, `SelectedRows.#follow`), and no change of the document changed
 * which rows are read
 */
function stillHeld(held: ReadKey['held'], placed: PlacedRows | null): boolean {
  if (!held || !placed || placed.documentChanges !== held.changes) return false;
  if (placed.shifts.arrangement !== held.arrangement) return false;
  for (const [set, key] of held.sets.entries()) {
    if (key !== null && placed.setKeyOf(set) !== key) return false;
  }
  return true;
}

/** Whether the row of a reference (at a place) is selected */
type RowMember = (ref: number, group: RowGroup, row: number) => boolean;

/**
 * A reading held while row groups were written again or parts of the deltas came or left: the
 * groups that left take no place in its groups, and the groups that came (the groups of a next
 * version swapped in, the parts of the deltas that came) take one when they hold a row selected
 * (every group of the layers selected), the rest as it was. The work is that of the groups of the
 * layers, and of the rows of the groups that came: those of a next version (made again whole) and
 * those of the parts (the rows written that left their places); none of the rows selected is read
 */
function withGroupsNow(kept: SelectionRead, member: RowMember, reader: DrawnRows): SelectionRead {
  const tables = groupsOfLayers(reader, kept.tables.keys());
  const before = new Set<RowGroup>();
  for (const list of kept.tables.values()) for (const group of list) before.add(group);
  const now = new Set<RowGroup>();
  for (const list of tables.values()) for (const group of list) now.add(group);
  const layer = kept.key.type === 'layer';
  const groups = new Set<RowGroup>(layer ? now : []);
  if (!layer) {
    for (const group of kept.value.groups) if (now.has(group)) groups.add(group);
    for (const [id, list] of tables) {
      const table = reader.table(id);
      const parts = table ? reader.deltaParts(table) : [];
      for (const group of list) {
        if (before.has(group)) continue;
        const gone = parts.find((part) => part.group === group)?.gone;
        if (holdsSelected(group, gone, member, reader)) groups.add(group);
      }
    }
  }
  return { ...kept, tables, value: { ...kept.value, groups } };
}

/** Whether a row group (or a part of a delta, its rows gone left out) holds a row selected */
function holdsSelected(
  group: RowGroup,
  gone: Uint8Array | undefined,
  member: RowMember,
  reader: DrawnRows,
): boolean {
  for (let row = 0; row < group.data.length; row++) {
    if (gone?.[row] === 1) continue;
    if (member(reader.refOf(group, row), group, row)) return true;
  }
  return false;
}

/** Whether the write of a sketch that holds a set is being written */
function writing(placed: PlacedRows): boolean {
  for (let set = 1; set <= MOTION_SETS; set++) if (placed.setMotionOf(set)?.written) return true;
  return false;
}

/**
 * The box of a row read (`readRowBox`) into `box`: the box of the corners of the box of its
 * feature, or the box of its row
 *
 * @returns Whether the box has an area (null for a row with no box framed)
 */
function boxOfRead(read: RowBoxRead, box: Float64Array): boolean | null {
  const bbox = read.feature;
  if (bbox) {
    const corners = [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft];
    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    box[0] = Math.min(...xs);
    box[1] = Math.min(...ys);
    box[2] = Math.max(...xs);
    box[3] = Math.max(...ys);
    return !hasZeroArea(bbox);
  }
  if (!read.row) return null;
  return box[0] !== box[2] || box[1] !== box[3];
}
