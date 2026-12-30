// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The reader the drawing reads the rows of a built-in Store through
 *
 * The drawing draws the rows of the features from the pages of the tables of the document, without
 * making a feature of a row: the row groups of each layer in their order, the parts of the rows
 * written since (the delta of the layer), where each row is, the state of each row, and the rows
 * written in place. It reads them here, and nowhere else: this file is the one place of the drawing
 * that knows the tables are those of `@sakuzu/kasane`, so the drawing imports nothing of them.
 *
 * The reader is held by the tables of the Store in a field no other module can name
 * (`holdDrawnRows`, once, when the Store is made). A Store of the application that spreads a
 * built-in Store hands out the same tables, so the drawing finds the same reader through it
 * (`drawnRowsOf`); for tables of another Store it finds none, and draws the features as they are
 * read. Nothing here is shared between two Stores.
 *
 * The drawing also takes the work of the tables into its frames through the reader: the new rows
 * gathered into row groups of their own, the next versions of the row groups (`rebuild`), the row
 * groups taken in (`advanceQueuedBlocks`) and the versions swapped in (`swap`), a step of each per
 * frame. The new rows gathered are not drawn until they are taken in as row groups of their own:
 * the tables do not hand them out.
 *
 * @internal
 */

import {
  compareRowKeys,
  type DeltaPart,
  type DeltaRowsChange,
  flagBitOf,
  type GroupVersion,
  type GroupVersionReceiver,
  geometryAt,
  type InPlaceRowWrite,
  listPages,
  type PageDictionary,
  type Pages,
  type PageValues,
  pageRowBox,
  pageValue,
  ROW_WRITE_GEOMETRY,
  ROW_WRITE_STATE,
  ROW_WRITE_STYLE,
  ROW_WRITE_VALUES,
  type RowGeometryAt,
  type RowGroup,
  type RowGroupHandle,
  type RowTable,
  rowColumnLayoutOf,
  rowNumber,
  rowValue,
  ShapeFormReader,
  STATE_DELETED,
  STATE_DELTA,
  STATE_WAIT,
  type TableWorkBudget,
} from '@sakuzu/kasane/render';
import type { Geometry } from 'geojson';
import type { FeatureSample } from '../../shared/feature-sample.js';
import type { FeatureStyle, PositionAxes } from '../../shared/types/model.js';
import { putAddedVertex, type VertexPlace } from '../../shared/utils/vertex-placements.js';
import { getVertexPart } from '../../shared/utils/vertex-ref.js';
import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import type { BoundingBox } from '../types.js';
import type { StoreDocument } from './document.js';
import { shapeDepthOf } from './pages.js';
import { ROW_COLUMNS } from './row-columns.js';

export type {
  DeltaPart,
  DeltaRowsChange,
  GroupVersion,
  GroupVersionReceiver,
  InPlaceRowWrite,
  RowGeometryAt,
  RowGroup,
  RowGroupHandle,
  RowTable,
  ShapeFormReader,
  TableWorkBudget,
};
export {
  geometryAt,
  pageRowBox,
  ROW_WRITE_GEOMETRY,
  ROW_WRITE_STATE,
  ROW_WRITE_STYLE,
  ROW_WRITE_VALUES,
  rowNumber,
  rowValue,
};

/** The place of the column of the type in the `value` columns of a page */
const TYPE_AT = rowColumnLayoutOf(ROW_COLUMNS).wholes.indexOf('type');
/** The place of the column of the axes in the `value` columns of a page */
const AXES_AT = rowColumnLayoutOf(ROW_COLUMNS).wholes.indexOf('axes');
/** The place of the column of the style in the `value` columns of a page */
const STYLE_AT = rowColumnLayoutOf(ROW_COLUMNS).wholes.indexOf('style');
/** The place of the column of the geometry in the `shape` columns of a page */
const GEOMETRY_AT = rowColumnLayoutOf(ROW_COLUMNS).shapes.indexOf('geometry');
/** The bit of the flag `locked` in the flags of a row of a page */
const LOCKED_BIT = flagBitOf(rowColumnLayoutOf(ROW_COLUMNS), 'locked');

/**
 * The bits of the copy of the state of a row that leave it out of the rows drawn: hidden by its own
 * flag or by the flag of its group (the bits `document.ts` declares), deleted, or read elsewhere
 * (from the delta of its table, or from the row group it moved into)
 */
const NOT_DRAWN = (1 << 7) | (1 << 8) | STATE_DELETED | STATE_DELTA | STATE_WAIT;

/**
 * Rows of a layer read outside its row groups, drawn at one place among the rows of its row
 * groups: before the row `at` of the row group at the place `group` of the order of the layer (-1:
 * a layer without row groups), the rows `[from, to)` of `rows`, a part of the delta of the layer
 *
 * @internal
 */
export interface DeltaInsert {
  readonly group: number;
  readonly at: number;
  readonly rows: RowGroup;
  readonly from: number;
  readonly to: number;
}

/**
 * What the drawing reads of the rows of a built-in Store
 *
 * @internal
 */
export interface DrawnRows {
  /** Changes with every change of the rows drawn of any layer */
  readonly revision: number;
  /**
   * The writes of styles in place so far: what is made of the style of a row is made again when it
   * changed (`revision` does not change with them)
   */
  readonly styleWrites: number;
  /**
   * The writes of attributes in place so far (as `styleWrites`): the writes of the rows of the
   * document marked `ROW_WRITE_VALUES`, which this alone reads. The rows a sketch draws told as
   * written in place are not counted (they are marked as written geometries, with the keys of
   * their fields); what the sketches draw changes `revision`
   */
  readonly valueWrites: number;
  /** The rows of a layer (undefined for a layer that holds none) */
  table(layerId: string): RowTable | undefined;
  /** Whether a row is left out of the rows drawn (hidden, deleted, read elsewhere) */
  notDrawn(group: RowGroup, row: number): boolean;
  /** The type of a row */
  typeOf(group: RowGroup, row: number): string;
  /**
   * The axes of the positions of a row of the document (undefined for none): the rows of a page are
   * read with the dimensions of all of them together, which are not those of each
   */
  axesOf(group: RowGroup, row: number): PositionAxes | undefined;
  /**
   * The number of the style of a row (the rows of one style share it; -1 for a row of no style,
   * the style `{}`)
   */
  styleNumberOf(group: RowGroup, row: number): number;
  /** The style of a number (undefined for a number of no style) */
  styleOf(number: number): Readonly<FeatureStyle> | undefined;
  /** The times a number of style was given to another style (what is kept of it is read again) */
  styleEpochOf(number: number): number;
  /** Whether a row has a geometry */
  hasGeometry(group: RowGroup, row: number): boolean;
  /**
   * The geometry of a row as it is drawn: the reader of its form and its row there (undefined for
   * a row without one). The tables give the geometry of the document; the drawing reads the rows
   * through a reader that gives the shapes the sketches draw (`view/sketch/drawn-shapes.ts`)
   */
  geometryOf(group: RowGroup, row: number): RowGeometryAt | undefined;
  /**
   * The box of the positions of a row as it is drawn, written to `out` as
   * `[minX, minY, maxX, maxY]` (false for a row without one), as `geometryOf` gives them
   */
  boxOf(group: RowGroup, row: number, out: Float64Array): boolean;
  /** The value an attribute of a row holds (undefined for none), of any kind */
  attributeOf(group: RowGroup, row: number, key: string): unknown;
  /**
   * The number an attribute of a row holds as it is drawn (undefined for none, or for a value
   * that is not a number): the attribute of the document, or of the shape a sketch draws for a
   * field its type declares (`view/sketch/drawn-shapes.ts`)
   */
  numberOf(group: RowGroup, row: number, key: string): number | undefined;
  /** Whether a row is locked by its own flag (not by its group or its layer) */
  lockedOf(group: RowGroup, row: number): boolean;
  /** The reference of a row of a group */
  refOf(group: RowGroup, row: number): number;
  /** The id of the feature of a reference (undefined for none) */
  idOf(ref: number): string | undefined;
  /** The reference of the row of the id of a feature (undefined for none) */
  refOfId(id: string): number | undefined;
  /** The id of the group of features a row is in (undefined for a row in no group) */
  groupIdOf(group: RowGroup, row: number): string | undefined;
  /** The references of the rows of a group of features in a layer */
  membersOf(layerId: string, groupId: string): readonly number[];
  /**
   * The row group and the row a reference is read from, and the layer of its table (undefined for
   * none)
   */
  placeOf(
    ref: number,
  ): { readonly group: RowGroup; readonly row: number; readonly layerId: string } | undefined;
  /**
   * The box the spatial index of the Store has of a row, written to `out` as
   * `[minX, minY, maxX, maxY]`: the box given for its type (`row-boxes.ts`), or the box of its
   * positions (false for a row without one, which meets no range). A row of a page meets a range
   * just when `forEachRowInBox` finds it there
   */
  indexedBox(group: RowGroup, row: number, out: Float64Array): boolean;
  /**
   * Calls `visit` with the reference of every row whose box meets a box (as `findFeatureIdsInBox`
   * of the layer finds their features: the hidden rows included, the deleted ones not), read from
   * the spatial index of the Store
   */
  forEachRowInBox(bounds: BoundingBox, visit: (ref: number) => void): void;
  /** The row group of a handle (undefined for none) */
  groupOf(handle: RowGroupHandle): RowGroup | undefined;
  /** The parts of the delta of a layer, the oldest first */
  deltaParts(table: RowTable): readonly DeltaPart[];
  /** The part of the delta of a layer of a handle (undefined for none) */
  deltaPart(table: RowTable, handle: RowGroupHandle): DeltaPart | undefined;
  /**
   * The rows of the parts of the delta of a layer at their places among its row groups, in the
   * order they are drawn
   */
  deltaInserts(table: RowTable): DeltaInsert[];
  /**
   * Gives the work of the tables a frame, a step of each within the budget: the next versions of
   * the row groups and the new rows gathered into groups of their own (`rebuild`), the versions
   * swapped in, the row groups built taken in
   *
   * @returns Whether work is left for later frames
   */
  advance(budget: TableWorkBudget): boolean;
  /** Swaps in the next versions whose drawing is ready (the pass before the main one of a frame) */
  swap(): void;
  /** Whether the tables have work left */
  readonly hasPendingWork: boolean;
  /** Makes the next versions of row groups wait until the drawing has drawn them */
  attachReceiver(receiver: GroupVersionReceiver): () => void;
  /** The next versions of the row groups of a layer built and waiting */
  builtVersions(layerId: string): GroupVersion[];
  /** Calls `listener` with the rows of a layer written in place */
  onRowsWritten(
    listener: (layerId: string, writes: readonly InPlaceRowWrite[]) => void,
  ): () => void;
  /** Calls `listener` when the parts of the delta of a layer changed */
  onDeltaChanged(listener: (layerId: string, change: DeltaRowsChange) => void): () => void;
  /** Calls `listener` when work starts waiting */
  onPendingWork(listener: () => void): () => void;
  /** Puts rows of row groups into the delta of their layer (they could not be drawn in place) */
  toDelta(refs: readonly number[]): void;
}

/** The field of the tables of a built-in Store that holds the reader of the drawing */
const DRAWN_ROWS = Symbol('drawn rows');

/** A box given for a row that is to be read (again) */
const BOX_UNREAD = 0;
/** A row of a type that gives its box, without one */
const BOX_NONE = 1;
/** A box given for a row, as it was read */
const BOX_READ = 2;

/** The boxes given for rows of a group, kept once read */
interface GivenBoxes {
  /** The set of the boxes they were read of (`RowBoxesSlot.epoch`) */
  readonly epoch: number;
  /** The place of each row among the boxes */
  readonly placeOf: Map<number, number>;
  /** What is known of each box (`BOX_UNREAD`, `BOX_NONE` or `BOX_READ`) */
  readonly known: number[];
  /** The boxes, four values each */
  readonly values: number[];
}

/**
 * Reads the boxes given for the rows of some types, each kept until its row is written or the boxes
 * are set again: giving one makes the feature of the row, and the drawing compares the boxes of the
 * rows drawn one at a time with the view in every frame
 */
function givenBoxReader(
  document: StoreDocument,
  pages: Pages<FeatureStyle>,
): (group: RowGroup, row: number, out: Float64Array) => boolean {
  const kept = new WeakMap<RowGroup, GivenBoxes>();
  // A row written in place is read again (a row written elsewhere is read in another group)
  pages.onRowsWritten((_layerId, writes) => {
    for (const write of writes) {
      const place = pages.placeOf(write.handle);
      if (!place) continue;
      const boxes = kept.get(place.group);
      const at = boxes?.placeOf.get(place.row);
      if (boxes && at !== undefined) boxes.known[at] = BOX_UNREAD;
    }
  });
  return (group, row, out) => {
    const { given, epoch } = document.rowBoxes;
    if (!given) return false;
    let boxes = kept.get(group);
    if (!boxes || boxes.epoch !== epoch) {
      boxes = { epoch, placeOf: new Map(), known: [], values: [] };
      kept.set(group, boxes);
    }
    const { placeOf, known, values } = boxes;
    let at = placeOf.get(row);
    if (at === undefined) {
      at = known.length;
      placeOf.set(row, at);
      known.push(BOX_UNREAD);
      values.push(0, 0, 0, 0);
    }
    if (known[at] === BOX_UNREAD) {
      const has = given.boxOf(group.data.rows[row], out);
      let finite = has;
      for (let k = 0; has && k < 4; k++) {
        values[at * 4 + k] = out[k];
        if (!Number.isFinite(out[k])) finite = false;
      }
      known[at] = finite ? BOX_READ : BOX_NONE;
    }
    if (known[at] === BOX_NONE) return false;
    for (let k = 0; k < 4; k++) out[k] = values[at * 4 + k];
    return true;
  };
}

/** The reader of the drawing over the tables of a document */
function drawnRowsOfDocument(document: StoreDocument): DrawnRows {
  const pages = listPages(document.rows) as Pages<FeatureStyle>;
  const givenBox = givenBoxReader(document, pages);
  let styleWrites = 0;
  let valueWrites = 0;
  pages.onRowsWritten((_layerId, writes) => {
    let what = 0;
    for (const write of writes) what |= write.what;
    if ((what & ROW_WRITE_STYLE) !== 0) styleWrites++;
    if ((what & ROW_WRITE_VALUES) !== 0) valueWrites++;
  });
  // The value of the type is made once per value of a page, and read shared (`pageValue`)
  const typeOf = (group: RowGroup, row: number): string => {
    const column = group.data.wholes[TYPE_AT] as PageValues | null;
    const type = column ? pageValue(column, row) : undefined;
    return typeof type === 'string' ? type : '';
  };
  return {
    get revision() {
      return pages.revision;
    },
    get styleWrites() {
      return styleWrites;
    },
    get valueWrites() {
      return valueWrites;
    },
    table: (layerId) => pages.rowTable(layerId),
    notDrawn: (group, row) => (group.state[row] & NOT_DRAWN) !== 0,
    typeOf,
    axesOf(group, row) {
      const column = group.data.wholes[AXES_AT] as PageValues | null;
      return column ? (pageValue(column, row) as PositionAxes | undefined) : undefined;
    },
    // Every page holds the numbers of the styles; the number 0 is no style, the style {} (-1 here)
    attributeOf: (group, row, key) => rowValue(group, row, key),
    styleNumberOf: (group, row) => {
      const number = (group.data.wholes[STYLE_AT] as PageDictionary).indexes[row];
      return number !== 0 ? number : -1;
    },
    styleOf: (number) => (number < 0 ? undefined : pages.styles.get(number)),
    styleEpochOf: (number) => (number < 0 ? 0 : pages.styles.epochOf(number)),
    hasGeometry: (group, row) => {
      const shapes = group.data.shapes[GEOMETRY_AT];
      if (shapes && shapes.types[row] >= 0) return true;
      return group.geometries?.geometry(row) !== undefined;
    },
    geometryOf: (group, row) => geometryAt(group, row),
    boxOf: (group, row, out) => pageRowBox(group.data, row, out),
    numberOf: (group, row, key) => rowNumber(group, row, key),
    lockedOf: (group, row) => (group.data.flags[row] & LOCKED_BIT) !== 0,
    refOf: (group, row) => group.data.rows[row],
    idOf: (ref) => pages.ids.idOf(ref),
    refOfId: (id) => document.rows.getRowRef(id),
    groupIdOf: (group, row) => {
      const ref = group.data.groups[row];
      return ref >= 0 ? pages.groups.idOf(ref) : undefined;
    },
    membersOf: (layerId, groupId) => {
      const ref = document.rows.getGroupRef(groupId);
      return ref === undefined ? [] : pages.membersIn(layerId, ref);
    },
    placeOf: (ref) => {
      const place = pages.placeOf(ref);
      return place
        ? { group: place.group, row: place.row, layerId: place.table.tableId }
        : undefined;
    },
    indexedBox: (group, row, out) =>
      document.rowBoxes.given?.gives(typeOf(group, row)) === true
        ? givenBox(group, row, out)
        : pageRowBox(group.data, row, out),
    forEachRowInBox: ({ minX, minY, maxX, maxY }, visit) => {
      const batches = document.rows.scan({ bbox: [minX, minY, maxX, maxY] });
      for (let batch = batches.next(); !batch.done; batch = batches.next()) {
        for (let i = 0; i < batch.value.length; i++) visit(batch.value[i]);
      }
    },
    groupOf: (handle) => pages.rowGroup(handle)?.group,
    deltaParts: (table) => table.delta.parts,
    deltaPart: (table, handle) => table.delta.part(handle),
    deltaInserts: (table) => deltaInsertsOf(table),
    advance: (budget) => {
      // The new rows gathered wait a few rebuilds for more rows to come before they are built into
      // groups of their own (in the Worker of the Store when it has one), and are drawn from the
      // frame their groups are taken in; a frame gives the tables one rebuild, one swap and one
      // take-in, and asks for the next frame while work is left
      if (!pages.hasPendingWork) return false;
      pages.rebuild(budget);
      pages.swap();
      if (pages.hasQueuedBlocks) pages.advanceQueuedBlocks(budget);
      return pages.hasPendingWork;
    },
    swap: () => pages.swap(),
    get hasPendingWork() {
      return pages.hasPendingWork;
    },
    attachReceiver: (receiver) => pages.attachReceiver(receiver),
    builtVersions: (layerId) => pages.builtVersions(layerId),
    onRowsWritten: (listener) => pages.onRowsWritten(listener),
    onDeltaChanged: (listener) => pages.onDeltaChanged(listener),
    onPendingWork: (listener) => pages.onPendingWork(listener),
    toDelta: (refs) => pages.toDelta(refs),
  };
}

/**
 * The rows of the parts of the delta of a table at their places among its row groups: the rows of
 * every part, the oldest first, merged in the order of their keys (each holds its rows in that
 * order), the rows gone of a part left out, the rows that follow each other at one place of one
 * part in one insert
 */
function deltaInsertsOf(table: RowTable): DeltaInsert[] {
  const parts = table.delta.parts;
  const out: DeltaInsert[] = [];
  if (parts.length === 0) return out;
  const groups: RowGroup[] = parts.map((part) => part.group);
  const gone: Array<Uint8Array | null> = parts.map((p) => p.gone);
  const places = parts.map((part) => table.partPlaces(part));
  const at = new Int32Array(groups.length);
  /** Passes the rows gone of a part */
  const pass = (s: number): void => {
    const marks = gone[s];
    if (!marks) return;
    const n = groups[s].data.length;
    while (at[s] < n && marks[at[s]] === 1) at[s]++;
  };
  for (let s = 0; s < groups.length; s++) pass(s);
  for (;;) {
    // The source whose next row comes first (the one before first at the same key)
    let next = -1;
    for (let s = 0; s < groups.length; s++) {
      if (at[s] >= groups[s].data.length) continue;
      if (next < 0) {
        next = s;
        continue;
      }
      const order = compareRowKeys(
        groups[s].data,
        at[s],
        groups[next].data,
        at[next],
        table.groupKeys,
      );
      if (order < 0) next = s;
    }
    if (next < 0) return out;
    const rows = groups[next];
    const row = at[next];
    const group = places[next].groups[row];
    const cut = places[next].cuts[row];
    const last = out[out.length - 1];
    if (last && last.rows === rows && last.to === row && last.group === group && last.at === cut) {
      out[out.length - 1] = { ...last, to: row + 1 };
    } else {
      out.push({ group, at: cut, rows, from: row, to: row + 1 });
    }
    at[next]++;
    pass(next);
  }
}

/** The offsets of a row level by level, from 0, and the run of its points */
function ownOffsetsOf({ reader, at }: RowGeometryAt): {
  offsets: Int32Array[];
  from: number;
  to: number;
} {
  const offsets: Int32Array[] = [];
  let from = at;
  let to = at + 1;
  for (const level of reader.offsets) {
    const first = level[from];
    const out = new Int32Array(to - from + 1);
    for (let k = from; k <= to; k++) out[k - from] = level[k] - first;
    offsets.push(out);
    from = first;
    to = level[to];
  }
  return { offsets, from, to };
}

/**
 * The geometry of a row of a form with its positions moved: a form of one row whose points are a
 * copy of those of the row, moved by `move` in place (as many points as the row has, with the
 * values of the dimensions of the form, `stride` values each), read at its row 0. The objects made
 * are added to `counts`
 *
 * @internal
 */
export function movedRowGeometry(
  geometry: RowGeometryAt,
  move: (coords: Float64Array, stride: number) => void,
  counts?: WorkCounts,
): RowGeometryAt {
  const { reader } = geometry;
  const { offsets, from, to } = ownOffsetsOf(geometry);
  const { stride } = reader;
  const coords = reader.coords.slice(from * stride, to * stride);
  move(coords, stride);
  const form = { type: reader.type, coords, dimensions: reader.dimensions, offsets };
  // Its offsets level by level and their list, its positions, the form, its reader and the row
  countWork(counts, 'objectsCreated', reader.offsets.length + 5);
  return { reader: new ShapeFormReader(form, 1), at: 0 };
}

/** The types of geometry whose members are parts of their own (one ring each) */
const PART_PER_LIST: ReadonlySet<string> = new Set(['MultiPoint', 'MultiLineString']);
/** The types of geometry whose rings are closed */
const CLOSED_RING_TYPES: ReadonlySet<string> = new Set(['Polygon', 'MultiPolygon']);

/**
 * Where the positions of a ring of a row of its own form (`ownOffsetsOf`) are: `[from, to)`, and
 * the place of the ring in the offsets of its positions (the last level; -1 for a form without
 * one), or null for a ring that is not there. The part and the ring are those of a `VertexRef`
 */
function ringRunOf(
  type: string,
  offsets: readonly Int32Array[],
  part: number,
  ring: number,
): [number, number, number] | null {
  if (part < 0 || ring < 0) return null;
  switch (offsets.length) {
    case 0:
      return part === 0 && ring === 0 ? [0, 1, -1] : null;
    case 1: {
      const n = offsets[0][1];
      if (PART_PER_LIST.has(type)) return ring === 0 && part < n ? [part, part + 1, -1] : null;
      return part === 0 && ring === 0 ? [0, n, 0] : null;
    }
    case 2: {
      const lists = offsets[0][1];
      const list = PART_PER_LIST.has(type) ? (ring === 0 ? part : -1) : part === 0 ? ring : -1;
      if (list < 0 || list >= lists) return null;
      return [offsets[1][list], offsets[1][list + 1], list];
    }
    default: {
      const parts = offsets[0][1];
      if (part >= parts) return null;
      const r = offsets[1][part] + ring;
      if (r >= offsets[1][part + 1]) return null;
      return [offsets[2][r], offsets[2][r + 1], r];
    }
  }
}

/**
 * The geometry of a row with vertices placed, by the rules of `shared/utils/vertex-placements.ts`
 * (the same as `placeVertices` puts them on a GeoJSON geometry): each vertex named put at its
 * position (the values past the longitude and the latitude kept; the first and the last positions
 * of a closed ring of a polygon are one vertex), and each vertex added put just before the vertex
 * it names (its values past the longitude and the latitude the means of those of the two vertices
 * of the segment, put by `putAddedVertex` as on a GeoJSON geometry). A form of one row read at its
 * row 0, or the geometry itself when no placement is there. The objects made are added to `counts`
 *
 * @internal
 */
export function placedRowGeometry(
  geometry: RowGeometryAt,
  places: readonly VertexPlace[],
  counts?: WorkCounts,
): RowGeometryAt {
  const { reader } = geometry;
  const { type, stride } = reader;
  const { offsets, from, to } = ownOffsetsOf(geometry);
  const source = reader.coords;
  const moved: { at: number; place: VertexPlace }[] = [];
  const added: { ring: number; at: number; run: [number, number, number]; place: VertexPlace }[] =
    [];
  const closed = CLOSED_RING_TYPES.has(type);
  for (const place of places) {
    const run = ringRunOf(type, offsets, getVertexPart(place.vertex), place.vertex.ring);
    if (!run) continue;
    const length = run[1] - run[0];
    const { index } = place.vertex;
    if (place.added) {
      // A point and the points of a MultiPoint have no segment
      if (run[2] < 0) continue;
      if (index < 0 || index > length) continue;
      added.push({ ring: run[2], at: run[0] + index, run, place });
      continue;
    }
    if (index < 0 || index >= length) continue;
    moved.push({ at: run[0] + index, place });
    const first = (from + run[0]) * stride;
    const last = (from + run[1] - 1) * stride;
    const isClosed =
      closed &&
      length >= 2 &&
      source[first] === source[last] &&
      source[first + 1] === source[last + 1];
    if (isClosed && (index === 0 || index === length - 1)) {
      moved.push({ at: index === 0 ? run[1] - 1 : run[0], place });
    }
  }
  // Its offsets level by level and their list, the placements read
  countWork(counts, 'objectsCreated', reader.offsets.length + 3);
  if (moved.length === 0 && added.length === 0) return geometry;
  const count = to - from;
  const coords = new Float64Array((count + added.length) * stride);
  coords.set(source.subarray(from * stride, to * stride));
  for (const { at, place } of moved) {
    coords[at * stride] = place.position[0];
    coords[at * stride + 1] = place.position[1];
  }
  if (added.length > 0) {
    // The vertices added from the last to the first, so that the places named stay those of the
    // row before
    added.sort((a, b) => b.at - a.at);
    let end = count;
    for (const { at, run, place } of added) {
      coords.copyWithin((at + 1) * stride, at * stride, end * stride);
      // The vertices next to it as the row has them (the values past the longitude and the
      // latitude are those of the row whatever is placed)
      const before = at > run[0] ? source : undefined;
      const after = at < run[1] ? source : undefined;
      putAddedVertex(
        place.position,
        coords,
        at * stride,
        stride,
        before,
        (from + at - 1) * stride,
        after,
        (from + at) * stride,
      );
      end++;
    }
    // The positions of the rings past each vertex added start later by one
    const positions = offsets[offsets.length - 1];
    for (const { ring } of added) {
      for (let k = ring + 1; k < positions.length; k++) positions[k]++;
    }
  }
  const form = { type, coords, dimensions: reader.dimensions, offsets };
  // Its positions, the form, its reader and the row
  countWork(counts, 'objectsCreated', 4);
  return { reader: new ShapeFormReader(form, 1), at: 0 };
}

/** Nested positions of a GeoJSON geometry (a position: an array of numbers) */
type NestedPositions = readonly number[] | readonly NestedPositions[];

/**
 * The geometry of a row drawn with another geometry (a patch gives it): a form of one row of the
 * type of that geometry, with the dimensions of the form of the row (a value a position does not
 * have is NaN, and a value past them is not kept), read at its row 0; the geometry of the row
 * itself for a geometry that has no form (a GeometryCollection). The objects made are added to
 * `counts`
 *
 * @internal
 */
export function patchedRowGeometry(
  geometry: RowGeometryAt,
  patched: Geometry,
  counts?: WorkCounts,
): RowGeometryAt {
  const depth = shapeDepthOf(patched.type);
  const positions = (patched as { coordinates?: NestedPositions }).coordinates;
  if (depth === undefined || !Array.isArray(positions)) return geometry;
  const { stride, dimensions } = geometry.reader;
  const levels: number[][] = [];
  for (let level = 0; level < depth; level++) levels.push([0]);
  const values: number[] = [];
  const walk = (nested: NestedPositions, level: number): void => {
    if (level === depth) {
      const position = nested as readonly number[];
      // A height or a measure that is not there may be given as null
      for (let k = 0; k < stride; k++) values.push(position[k] ?? Number.NaN);
      return;
    }
    const list = nested as readonly NestedPositions[];
    for (const child of list) walk(child, level + 1);
    const offsets = levels[level];
    offsets.push(offsets[offsets.length - 1] + list.length);
  };
  walk(positions, 0);
  const offsets = levels.map((level) => Int32Array.from(level));
  const form = { type: patched.type, coords: Float64Array.from(values), dimensions, offsets };
  // Its offsets level by level and their list, its positions, the form, its reader and the row
  countWork(counts, 'objectsCreated', depth * 2 + 5);
  return { reader: new ShapeFormReader(form, 1), at: 0 };
}

/**
 * Gives the tables of a built-in Store the reader of the drawing, once, when it is made
 *
 * The field is not enumerable, so the tables read, copy and serialize as before.
 *
 * @internal
 */
export function holdDrawnRows(tables: object, document: StoreDocument): void {
  // Made when the drawing first asks: a Store no instance draws makes none
  let reader: DrawnRows | null = null;
  Object.defineProperty(tables, DRAWN_ROWS, {
    get: () => {
      reader ??= drawnRowsOfDocument(document);
      return reader;
    },
  });
}

/**
 * The reader of the drawing the tables of a Store hold (undefined for tables that are not those of
 * a built-in Store)
 *
 * @internal
 */
export function drawnRowsOf(tables: unknown): DrawnRows | undefined {
  if (typeof tables !== 'object' || tables === null) return undefined;
  return (tables as { [DRAWN_ROWS]?: DrawnRows })[DRAWN_ROWS];
}

/** The style of a row whose number names none */
const NO_STYLE: FeatureStyle = Object.freeze({});

/**
 * The sample of the feature of a row (what an extension is asked about it with), read from its
 * columns without the feature
 *
 * @param layerId The layer the row is drawn in
 * @internal
 */
export function sampleOfDrawnRow(
  rows: DrawnRows,
  group: RowGroup,
  row: number,
  layerId: string,
): FeatureSample {
  return {
    type: rows.typeOf(group, row),
    style: rows.styleOf(rows.styleNumberOf(group, row)) ?? NO_STYLE,
    getProperty: (key) => rows.attributeOf(group, row, key),
    layerId,
  };
}

/**
 * The number of positions the rows of references hold in the tables of a Store, counted until past
 * `most` (0 for tables that are not those of a built-in Store)
 *
 * @internal
 */
export function positionsOfRows(tables: unknown, refs: Int32Array, most: number): number {
  const reader = drawnRowsOf(tables);
  let positions = 0;
  for (let k = 0; reader && k < refs.length && positions <= most; k++) {
    const place = reader.placeOf(refs[k]);
    const geometry = place && reader.geometryOf(place.group, place.row);
    if (!geometry) continue;
    const { reader: form, at } = geometry;
    positions += form.depth === 0 ? 1 : form.vertexStart(at + 1) - form.vertexStart(at);
  }
  return positions;
}
