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
 * (`movedCorners`), moved again whenever an operation changes, without the rows read again. Under
 * operations that do not turn (moves and scalings alone), the box of the rows of a set that do not
 * keep their shape is widened instead by the vertices of their hull that can be extreme, moved
 * (`bulk-selection-hull.ts`): the hull of the corners of their boxes, built as the rows are read,
 * with the positions of the large rows at its vertices read, and a row as large as a country moved
 * by its simplified outline beside it. The rows of a locked feature take no set, so the box of a
 * selection with locked features is the box of the rows moved and that of the rows that stay.
 *
 * The select mode answers the pointer from the same reading, so that what can be grabbed is what is
 * drawn. It is read again only when the selection changes, when the rows of the Store change, when the
 * rows are classified again, when a layer or a group of the rows selected changes (its lock), and
 * when a style or an attribute is written in place and a box read was made from one (that of a
 * Circle from its radius, that of a feature from both); a frame that changes nothing reads nothing.
 * The features made are those of the rows whose box is that of their features (the images, the
 * custom types), once a reading.
 *
 * A reading made from the rows as placed (`PlacedRows`) is held while the same sketches hold the
 * sets of the rows it read for the same targets (`PlacedRows.setKeyOf`), whatever the shapes of the
 * rows written and the groups cut again: the write after a release, in parts, reads no row again,
 * and the box and the handles stay where the sets move them, the rows written included (they are
 * written where the sets drew them). Only a change of the document that creates or deletes rows
 * or writes their locks, their visibility, their types or their parents
 * (`PlacedRows.documentChanges`), a lock of a layer or of a group, the selection, or which types are
 * boxed by their features reads it again, as does a change of which sketch of a set moves the rows
 * (`SketchShifts.arrangement`: a sketch with a set added or removed, its set given back; a sketch
 * put again over other rows): once, from the document. Meanwhile it follows, row by row, what
 * changes otherwise, with the box of every row it read kept by its class (`ReadBoxes`: no set, or
 * the set that moves it; about 40 bytes a row):
 *
 * - Each row told written (`PlacedRows.onRowsWritten`: a write of the document in place, a sketch
 *   without a set put, put again or removed, a row written by the write of one sketch that the set
 *   of another moves from then) leaves its class with its box as read and joins the class of its
 *   row now with its box as it is, but for a row written where its set drew it (the write of the
 *   sketch of that set): the work is that of the rows told, so that the write of another person
 *   moving 20 features selected among many reads 20 boxes, and a sketch without a set (the arrow
 *   keys, a transform of the API, values written back) is followed with the work of the rows it writes. A row
 *   told that was not read reads it again when it is selected and drawn now
 * - A drag of the select mode started again while the write of the one before arrives, composed
 *   over its set (`SketchShifts.composed`), keeps the reading when every row it read that may move
 *   is of that set: the box of the set as read, moved by both operations, holds them, and the press
 *   reads none of the rows selected (the rows the earlier write wrote come told, as they move to
 *   the set of the later sketch)
 * - The row groups that left (those a next version replaced, the parts of the deltas that left)
 *   leave its groups, and those that came take places in them when they hold a row selected (read
 *   from the rows of the groups that came, not from the rows selected); their rows are told as
 *   written (rows written that left their places)
 *
 * @internal
 */

import type { DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { DocumentAccess, InstanceDocument } from '../../store/document-access.js';
import type { Feature, Group, Layer, Selection, TransformOperation } from '../../store/types.js';
import { drawnRowBox } from '../layer/table-partition.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import type { FrameShape } from '../sketch/convex-hull.js';
import type { PlacedRows } from '../sketch/drawn-shapes.js';
import { shapeOfRow } from '../sketch/simplified-outline.js';
import { placedOf } from './bulk-frames-motion.js';
import { NO_BOX, newExtent, ReadBoxes, type SetExtents, widen } from './bulk-selection-held.js';
import { HullRows, type SetHulls } from './bulk-selection-hull.js';
import { boxOfExtent, type MovingRows, movedSelection } from './bulk-selection-moved.js';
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
  /**
   * The simplified outlines the sketches move, each to the one it is simplified again to (none
   * before a move): those the box is moved from (of the corners of the small rows of a set, of each
   * large row, of a large only area) and those of the features framed one at a time beside it
   * (`ManySelectionRows.besides`), fitted together for each sketch to one tolerance within the
   * positions it moves at most (`MOST_OUTLINE_POSITIONS`), for `FrameBoxesReader.frameBoxes`
   */
  readonly fitted?: ReadonlyMap<FrameShape, FrameShape>;
}

/** Whether two lists of the outlines beside the box, by sketch, hold the same outlines */
function sameBesides(
  a: ReadonlyMap<TransformOperation, readonly FrameShape[]> | undefined,
  b: ReadonlyMap<TransformOperation, readonly FrameShape[]> | undefined,
): boolean {
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
  if (!a || !b) return true;
  for (const [operation, shapes] of a) {
    const other = b.get(operation);
    if (other?.length !== shapes.length) return false;
    for (let i = 0; i < shapes.length; i++) if (other[i] !== shapes[i]) return false;
  }
  return true;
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
  /**
   * The simplified outlines of the features framed one at a time, by the top operation of the
   * sketch that moves them (`FrameBoxesReader.frameOutlines`): fitted with those of the box
   */
  readonly besides?: ReadonlyMap<TransformOperation, readonly FrameShape[]>;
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
  /**
   * @param toldKept - The most rows told written the reading held keeps to follow, between two
   *   readings of it ({@link TOLD_KEPT}; fewer for the tests)
   */
  constructor(readonly toldKept = TOLD_KEPT) {}

  #count: { type: Selection['type']; ids: unknown; revision: number; count: number } | null = null;
  #read: SelectionRead | null = null;
  /** Whether a row is selected, for the selection of features or groups of its IDs */
  #member: { ids: unknown; reader: DrawnRows; has: RowMember } | null = null;
  /** The reading moved by the operations of the sets it was moved for last */
  #moved: {
    operations: Array<TransformOperation | null>;
    unders: Array<readonly TransformOperation[] | undefined>;
    besides: ReadonlyMap<TransformOperation, readonly FrameShape[]> | undefined;
    value: ManySelection;
  } | null = null;
  /**
   * The rows told written by the rows as placed since the reading held followed them (their
   * references, up to `toldKept`: more read the selection again)
   */
  #told: { placed: PlacedRows; refs: number[]; over: boolean; stop: () => void } | null = null;
  /** The readings made, counted for the tests */
  readings = 0;
  /** The rows told written the readings held followed, counted for the tests */
  followed = 0;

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
        // The rows not deleted (a deleted row a listener keeps stays in its row group), hidden
        // ones included as they are in the features of the layers selected (`membersOf`) and in
        // the members of a group; a selection of features never holds a hidden one
        for (const id of selection.ids.iterate()) count += reader.table(id)?.liveRowCount ?? 0;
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
    this.#listen(placedOf(rows.reader));
    let kept = this.#read;
    if (kept && !this.#same(kept.key, store, selection, rows)) kept = null;
    if (kept?.key.held && !sameGroups(kept.tables, rows.reader)) {
      // Kept while the sketches hold the sets: the row groups written again and the parts of the
      // deltas come in its groups in place of those they replace
      kept = withGroupsNow(
        kept,
        this.#memberOf(store, selection, rows.reader),
        rows.reader,
        (group, gone) => this.#tellGroup(group, gone, rows.reader),
      );
      this.#read = kept;
      this.#moved = null;
    }
    if (kept?.key.held && !this.#follow(kept, store, selection, rows)) kept = null;
    if (!kept) {
      if (this.#told) {
        this.#told.refs.length = 0;
        this.#told.over = false;
      }
      kept = readSelectedRows(store, selection, rows);
      this.readings++;
      this.#read = kept;
      this.#moved = null;
    }
    const { moving, follows } = kept;
    const placed = placedOf(rows.reader);
    if (!moving || !follows || !placed) return kept.value;
    const operations: Array<TransformOperation | null> = [];
    const unders: Array<readonly TransformOperation[] | undefined> = [];
    for (let set = 0; set <= MOTION_SETS; set++) {
      const motion = set !== 0 && follows.boxes.of(set) ? placed.setMotionOf(set) : null;
      operations.push(motion?.operation ?? null);
      unders.push(motion?.under);
    }
    const moved = this.#moved;
    if (
      moved?.operations.every((operation, set) => operation === operations[set]) &&
      moved.unders.every((under, set) => under === unders[set]) &&
      sameBesides(moved.besides, rows.besides)
    ) {
      return moved.value;
    }
    const value = movedSelection(kept, moving, follows.boxes, operations, unders, rows.besides);
    this.#moved = { operations, unders, besides: rows.besides, value };
    return value;
  }

  /**
   * Follows the rows as placed with the reading held while the sketches hold the same sets: a drag
   * of the select mode started again composed over the set of the one before, which leaves the
   * rows where the set moves them when the reading holds no other rows that may move; and each row
   * told written since (a write of the document, a sketch without a set that moves it, a row written
   * by the write of one sketch that the set of another moves from then), whose box as read leaves
   * the class it was read in and whose box as it is now joins the class of its row now, but for a
   * row written where its set drew it (the write of the sketch of that set), which the box of its
   * set still holds. The work is that of the rows told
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
    const { composed } = placed.shifts;
    if (follows.composed < composed.from) return false;
    for (let i = follows.composed - composed.from; i < composed.entries.length; i++) {
      if (!composesOver(follows, composed.entries[i].over)) return false;
    }
    follows.composed = composed.from + composed.entries.length;
    const told = this.#told;
    if (!told || told.placed !== placed || told.over) return false;
    if (told.refs.length === 0) return true;
    // The slots of the rows that left and came again are many: read again, in fewer
    if (follows.boxes.slots > 2 * follows.boxes.size + this.toldKept) return false;
    const reader = rows.reader;
    let layerGroups: Set<RowGroup> | null = null;
    const selected = (ref: number, group: RowGroup, row: number): boolean => {
      if (selection.type !== 'layer') {
        return this.#memberOf(store, selection, reader)(ref, group, row);
      }
      layerGroups ??= new Set([...kept.tables.values()].flat());
      return layerGroups.has(group);
    };
    const documentRows = { ...rows, featureOf: rows.documentFeatureOf ?? rows.featureOf };
    const box = new Float64Array(4);
    const read = newRowBoxRead();
    const { boxes } = follows;
    for (const ref of told.refs) {
      const cls = boxes.classOf(ref);
      // Of its set still: the box of the set as read holds it (no place looked up)
      if (cls > 0 && stillOfSet(placed, cls, placed.motionOfRow(ref), ref)) continue;
      const place = reader.placeOf(ref);
      if (cls === -1) {
        // A row not read: one selected and drawn with a geometry now is read with the others
        if (!place || reader.notDrawn(place.group, place.row)) continue;
        if (!reader.hasGeometry(place.group, place.row)) continue;
        if (selected(ref, place.group, place.row)) return false;
        continue;
      }
      if (!place) return false;
      const now = placed.motionOf(place.group, place.row);
      readRowBox(reader, place.group, place.row, now === 0 ? rows : documentRows, box, read);
      const area = boxOfRead(read, box);
      this.followed++;
      // Read without a box, and without one still: nothing changes
      if (cls === NO_BOX && area === null) continue;
      const keeps = now !== 0 && placed.keepsShapeOf(place.group, place.row);
      // Where it was read (a group made again, a write that moved it not): nothing changes
      if (
        area !== null &&
        boxes.holds(ref, now, box[0], box[1], box[2], box[3]) &&
        boxes.keepsOf(ref) === keeps
      )
        continue;
      // The boxes of the areas made of the only area, or of a row that has one no longer (or now)
      if (ref === moving.firstAreaRef && moving.areaCount <= 1) return false;
      if ((area ?? false) !== boxes.areaOf(ref)) return false;
      boxes.remove(ref);
      if (area === null) continue;
      boxes.add(ref, now, box[0], box[1], box[2], box[3], area, keeps);
      if (now === 0 && cls !== 0) follows.movable++;
    }
    told.refs.length = 0;
    this.#moved = null;
    return true;
  }

  /**
   * Tells the reading held the rows of a row group that came (a next version swapped in, a part of
   * a delta, which holds rows written that left their places), as rows written: their boxes as they
   * are now replace those read
   */
  #tellGroup(group: RowGroup, gone: Uint8Array | undefined, reader: DrawnRows): void {
    const told = this.#told;
    const boxes = this.#read?.follows?.boxes;
    if (!told || told.over || !boxes) return;
    if (told.refs.length + group.data.length > this.toldKept) {
      told.over = true;
      told.refs.length = 0;
      return;
    }
    const { placed } = told;
    for (let row = 0; row < group.data.length; row++) {
      if (gone?.[row] === 1) continue;
      const ref = reader.refOf(group, row);
      const cls = boxes.classOf(ref);
      if (cls > 0 && stillOfSet(placed, cls, placed.motionOfRow(ref), ref)) continue;
      told.refs.push(ref);
    }
  }

  /**
   * Listens to the rows told written by the rows as placed, for the reading held to follow them
   * (none without the rows as placed)
   */
  #listen(placed: PlacedRows | null): void {
    if (this.#told?.placed === placed) return;
    if (this.#told) {
      // The rows told written by other rows as placed: the reading follows those no more
      this.#told.stop();
      this.#read = null;
      this.#moved = null;
    }
    this.#told = null;
    if (!placed) return;
    const told = { placed, refs: [] as number[], over: false, stop: () => {} };
    told.stop = placed.onRowsWritten((_layerId, writes) => {
      if (told.over) return;
      if (told.refs.length + writes.length > this.toldKept) {
        told.over = true;
        told.refs.length = 0;
        return;
      }
      for (const { handle } of writes) told.refs.push(handle);
    });
    this.#told = told;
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

  /** The rows whose boxes the reading held keeps (`ReadBoxes`), counted for the tests */
  get boxesKept(): number {
    return this.#read?.follows?.boxes.size ?? 0;
  }

  /**
   * Forgets the reading held, with the boxes of the rows it kept, and the rows of the IDs selected
   * (a frame where the selection is not of many features): it is read again when many are
   */
  release(): void {
    this.#member = null;
    this.#read = null;
    this.#moved = null;
    this.#told?.stop();
    this.#told = null;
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
  let firstAreaRef = -1;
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
  const rowLocked = (group: RowGroup, row: number, layerId: string | undefined): boolean =>
    reader.lockedOf(group, row) ||
    groupLocked(reader.groupIdOf(group, row)) ||
    layerLocked(layerId ?? layerOf(group));
  /** The layers of the rows read (their groups are followed while the reading is held) */
  const layersRead = new Set<string>();
  /**
   * The box of every row read, by its class, with the rows as placed: what the reading held
   * follows (`HeldRows`). The rows of no set that may move are counted while a set is held (the
   * rows of a lock alone stay where they are whatever the sketches do)
   */
  const boxes = placed ? new ReadBoxes() : null;
  /** The rows of each set of motion, but those that keep their shape, of which its hull is built */
  const hullRows: Array<HullRows | null> = new Array(MOTION_SETS + 1).fill(null);
  /** Whether the box of the first feature with an area is that of its positions */
  let firstAreaPositions = false;
  /**
   * Whether a row selected is not drawn yet (no group of a table holds it), or a layer selected has
   * no rows
   */
  let unplaced = false;
  let movable = 0;
  const anySet = placed !== null && heldSets(placed);
  const visit = (group: RowGroup, row: number, layerId: string | undefined): void => {
    if (reader.notDrawn(group, row) || !reader.hasGeometry(group, row)) return;
    if (!groups.has(group)) {
      const of = layerId ?? layerOf(group);
      if (of !== undefined) layersRead.add(of);
      // A row of no group of a table yet (the rows not cut into groups): read again with them
      else unplaced = true;
    }
    groups.add(group);
    if (!unlocked || !locked) {
      if (rowLocked(group, row, layerId)) locked = true;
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
    if (area !== null && boxes) {
      const ref = reader.refOf(group, row);
      // Whether a row of a set keeps its shape: a scaling moves it by `sizeFactor`
      const keeps = motion !== 0 && placed !== null && placed.keepsShapeOf(group, row);
      boxes.add(ref, motion, box[0], box[1], box[2], box[3], area, keeps);
      // Whether its box is that of its positions (else the corners of its box are taken)
      const positions = bbox === null && type !== 'Circle';
      if (motion !== 0 && !keeps) {
        // The rows of the set, of which its hull is built
        const taken = hullRows[motion] ?? new HullRows();
        hullRows[motion] = taken;
        taken.add(ref, box[0], box[1], box[2], box[3], positions, area);
      }
      if (motion === 0 && !(anySet && rowLocked(group, row, layerId))) movable++;
      if (area && areaCount === 0) {
        firstAreaRef = ref;
        firstAreaPositions = positions && !keeps;
      }
    } else boxes?.addEmpty(reader.refOf(group, row));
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
    else unplaced = true;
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
        // Its groups are followed whether it holds rows drawn yet or not
        layersRead.add(layerId);
        const table = reader.table(layerId);
        if (!table) {
          unplaced = true;
          continue;
        }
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

  // Held with a row of a set, or with every row selected read: the rows not drawn yet come with
  // no change of the document (`PlacedRows.documentChanges`), so such a reading is read again
  // whenever the rows change, as one without the rows as placed
  const holds = placed !== null && (sets.some((set) => set !== null) || !unplaced);
  // The hull of the positions of a row, or their simplified outline for a large row, where the
  // document holds it (as the rows as placed give a row of a set): the rows at the vertices of the
  // hull of a set, the large rows, and the only area
  const known = new Map<number, FrameShape | null>();
  const documentHull = (ref: number): FrameShape | null => {
    if (known.has(ref)) return known.get(ref) ?? null;
    const place = reader.placeOf(ref);
    const geometry = place ? reader.geometryOf(place.group, place.row) : undefined;
    const shape = geometry ? shapeOfRow(geometry) : null;
    known.set(ref, shape);
    return shape;
  };
  const areaHull =
    holds && areaCount === 1 && firstAreaSet !== 0 && firstAreaPositions
      ? documentHull(firstAreaRef)
      : null;
  const moving = holds ? { firstAreaSet, firstAreaRef, areaCount, areaHull } : null;
  const held = holds
    ? {
        sets: sets.map((set, k) => (set ? placed.setKeyOf(k) : null)),
        changes: placed.documentChanges,
        arrangement: placed.shifts.arrangement,
      }
    : null;
  const follows =
    holds && boxes
      ? {
          composed: placed.shifts.composed.from + placed.shifts.composed.entries.length,
          boxes,
          movable,
        }
      : null;
  // The hull of the rows of each set, built from the boxes read, with the positions of the rows
  // at its vertices and of the large rows read
  const hulls = hullRows.map((taken, set) => {
    const of = boxes?.of(set);
    if (!taken || !holds || !of) return null;
    return taken.hulls(documentHull, of.extents().shaped, of.slots);
  });
  // The boxes as the document holds them (as drawn when no row is of a set)
  for (const set of sets) {
    if (!set) continue;
    widen(all, set.all.minX, set.all.minY, set.all.maxX, set.all.maxY);
    widen(areas, set.areas.minX, set.areas.minY, set.areas.maxX, set.areas.maxY);
  }
  return {
    moving,
    follows,
    hulls,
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
  /**
   * The hull of the rows of each set of motion, of all of its rows and of those with an area, but
   * those that keep their shape (null for a set of none)
   */
  readonly hulls: ReadonlyArray<SetHulls | null>;
}

/**
 * What a reading held while the sketches hold its sets follows (with the rows as placed): the number
 * of the compositions it followed (`SketchShifts.composed`), the box of every row read by its class
 * (no set, or the set of motion that moves it), which the rows told written leave and join, and the
 * rows of no set that may move (read unlocked while a set was held, or joined since)
 *
 * @internal
 */
export interface HeldRows {
  composed: number;
  readonly boxes: ReadBoxes;
  movable: number;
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

/**
 * The layer of every row group and of every part of the deltas the rows are read from (of the
 * layers of `only`, when it is given)
 */
function layersOfGroups(
  store: DocumentAccess,
  reader: DrawnRows,
  only?: ReadonlySet<string>,
): Map<RowGroup, string> {
  const layers = new Map<RowGroup, string>();
  for (const { id } of store.listLayers()) {
    if (only && !only.has(id)) continue;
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
function withGroupsNow(
  kept: SelectionRead,
  member: RowMember,
  reader: DrawnRows,
  came: (group: RowGroup, gone: Uint8Array | undefined) => void,
): SelectionRead {
  const tables = groupsOfLayers(reader, kept.tables.keys());
  const before = new Set<RowGroup>();
  for (const list of kept.tables.values()) for (const group of list) before.add(group);
  const now = new Set<RowGroup>();
  for (const list of tables.values()) for (const group of list) now.add(group);
  const layer = kept.key.type === 'layer';
  const groups = new Set<RowGroup>(layer ? now : []);
  for (const group of kept.value.groups) if (now.has(group)) groups.add(group);
  for (const [id, list] of tables) {
    const table = reader.table(id);
    const parts = table ? reader.deltaParts(table) : [];
    for (const group of list) {
      if (before.has(group)) continue;
      const gone = parts.find((part) => part.group === group)?.gone;
      came(group, gone);
      if (!layer && holdsSelected(group, gone, member, reader)) groups.add(group);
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

/**
 * Whether the box of a row read in a set (`cls`) as the document held it still holds the row, moved
 * by the operations of the set: the row is of that set still, or written where the set drew it
 * (by the write of the sketch of that set, and drawn so). A write of the document to a row of a
 * set while the set holds it is not followed (the box of the set is as read until the sketch goes)
 */
function stillOfSet(placed: PlacedRows, cls: number, now: number, ref: number): boolean {
  if (now === cls) return true;
  return now === 0 && placed.setMotionOf(cls)?.written === true && !placed.drawnOtherwise(ref);
}

/** Whether a sketch holds a set of motion */
function heldSets(placed: PlacedRows): boolean {
  for (let set = 1; set <= MOTION_SETS; set++) if (placed.setMotionOf(set)) return true;
  return false;
}

/**
 * Whether a reading held still holds the rows where they are drawn once a drag of the select mode
 * started again is composed over a set (`SketchShifts.compose`): every row it read that may move is
 * of that set (the rows of that set not written yet are moved by both operations, and those
 * written, as the set drew them, by the later operation from there: the box of the set as read,
 * moved by its operations now, holds them)
 *
 * @internal
 */
export function composesOver(follows: HeldRows, over: number): boolean {
  if (follows.movable > 0) return false;
  for (let set = 1; set <= MOTION_SETS; set++) {
    if (set !== over && (follows.boxes.of(set)?.size ?? 0) > 0) return false;
  }
  return true;
}

/** The most rows told written a reading held keeps to follow, between two readings of it */
const TOLD_KEPT = 1 << 17;

/**
 * The rows of the features selected, read without an ID: those of a selection of features, of the
 * members of the groups, or of the layers selected
 */
function selectedRefs(store: SelectionDocument, reader: DrawnRows): Iterable<number> {
  const { type, ids } = store.getSelection();
  if (type === 'feature') return store.rowsOfFeatureSet(ids);
  // Each row once: a row in a part of the delta has a place in its row group too
  const refs = new Set<number>();
  if (type === 'group') {
    for (const id of ids.iterate()) {
      const group = store.getGroup(id);
      for (const ref of group ? reader.membersOf(group.layerId, id) : []) refs.add(ref);
    }
  } else if (type === 'layer') {
    for (const [group] of layersOfGroups(store, reader, new Set(ids.iterate()))) {
      for (let row = 0; row < group.data.length; row++) refs.add(reader.refOf(group, row));
    }
  }
  return refs;
}

/**
 * A selection of a few features while a sketch moves some of them, as the gathering pass of the
 * extents reads it (`motion-extents/extent-gather.ts`)
 *
 * @internal
 */
export interface FewSelected {
  /** The references of the rows selected and drawn a sketch moves */
  readonly moved: readonly number[];
  /**
   * The level box of the rows selected and drawn no sketch moves, and of those of them with an area
   * (null for none), an image and a custom type by the box of its feature
   */
  readonly still: BoundingBoxCoords | null;
  readonly stillAreas: BoundingBoxCoords | null;
  /** Whether a row of it has an area, moved or not (moving a row does not change it) */
  readonly hasArea: boolean;
  /** The rows of it, and those of them with an area, by the set that moves them (0: none) */
  readonly bySet: ArrayLike<number>;
  readonly areasBySet: ArrayLike<number>;
}

/**
 * Reads a selection of a few features for the gathering pass of the extents: the rows a sketch
 * moves, and the box of the others. The work is that of the features selected
 *
 * @param isDrawn Whether a row is selected and drawn as the state of the rows marks it, which the
 *   pass reads too
 * @param movedBy The set of motion a row is drawn moved by (0 for a row a sketch moves without a
 *   set), or null for a row no sketch moves
 * @internal
 */
export function readFewSelected(
  store: SelectionDocument,
  rows: Omit<ManySelectionRows, 'classification'>,
  isDrawn: (group: RowGroup, row: number) => boolean,
  movedBy: (ref: number, group: RowGroup, row: number) => number | null,
): FewSelected {
  const { reader } = rows;
  const moved: number[] = [];
  const all = newExtent();
  const areas = newExtent();
  const bySet = new Int32Array(MOTION_SETS + 1);
  const areasBySet = new Int32Array(MOTION_SETS + 1);
  const box = new Float64Array(4);
  const read = newRowBoxRead();
  for (const ref of selectedRefs(store, reader)) {
    const place = reader.placeOf(ref);
    if (!place || !isDrawn(place.group, place.row)) continue;
    if (!reader.hasGeometry(place.group, place.row)) continue;
    const area = boxOfRead(readRowBox(reader, place.group, place.row, rows, box, read), box);
    const set = movedBy(ref, place.group, place.row);
    bySet[set ?? 0]++;
    if (area) areasBySet[set ?? 0]++;
    if (set !== null) {
      moved.push(ref);
      continue;
    }
    if (area !== null) widen(all, box[0], box[1], box[2], box[3]);
    if (area) widen(areas, box[0], box[1], box[2], box[3]);
  }
  return {
    moved,
    still: Number.isFinite(all.minX) ? boxOfExtent(all) : null,
    stillAreas: Number.isFinite(areas.minX) ? boxOfExtent(areas) : null,
    hasArea: areasBySet.some((n) => n > 0),
    bySet,
    areasBySet,
  };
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
