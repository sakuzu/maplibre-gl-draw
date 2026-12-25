// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes as they are drawn: the document with the sketches applied over it
 *
 * What is drawn reads the shapes here, and nowhere else: the rows drawn from the tables through
 * the reader of the rows as drawn (`rows`), the features drawn one at a time and the box and the
 * handles of the selection through the features as drawn (`over`). The shape of a feature is its
 * geometry and the values of the fields its type declares to the computation of moves (its
 * rotation, its direction and its size, read with the rules of `shared/transform-fields.ts`); its
 * style and its other attributes are those of the document. A feature a sketch names is drawn
 * with the operation of the sketch computed by the built-in computation, with the input the write
 * of a move gives it when none is set (its positions, the values of its fields, whether it keeps
 * its shape), so that the shape drawn while a drag goes on is the shape written when it is let go
 * of: a field is drawn with its value after when the write would write it, and a feature the
 * write would leave as it is (a value after that is not a finite number, or a feature locked by
 * itself, by its group or by its layer) is drawn as the document holds it. A feature a sketch of
 * vertices names is drawn with the geometry the document holds, its vertices placed as the
 * placements say (`shared/utils/vertex-placements.ts`, the rules the drag of the vertices writes
 * them with), and as the document holds it when it is locked. Whether a sketch draws a feature
 * elsewhere, or in another shape (`drawsElsewhere`: a move, vertices placed or a patch of its
 * shape applied to it, not written yet, nor locked), and whether a patch hides it (`hidesRow`), is
 * answered here and nowhere else: what hits the features where they are drawn reads them so
 * (`drawn-hits.ts`). The features that move with the pointer of a drag of this client
 * (`draggedHere`) are answered here too: snapping leaves them out. A
 * feature named by sketches of several kinds is drawn with one of each kind, applied in the order
 * of `sketch-kinds.ts` (the patch, the vertices placed, the move), its looks put in that order
 * too; a locked feature takes none of them. The locks are read
 * from the document as the assembly gives them (by the reference of a row, or of a feature), and
 * the sketches do not know them. What writes reads the document.
 *
 * When a sketch changes, and when a change of the document may lock or unlock features a sketch
 * names (it updates one of them, which may take its own lock or move to or out of a locked group
 * or layer, or it locks or unlocks a group or a layer of them; read from the changes of the
 * document given to `readChange` after the sketches read them), the targets whose drawing changed
 * are told once (`subscribe`), as the sketches hold them (`HeldTarget`: a set of rows is told as
 * it is, and its rows are read without an ID read; a lock of a group or of a layer tells every
 * target, so that its members are not listed); the reader of the rows as drawn tells them to the listeners of the rows written in place, as rows
 * whose positions were written, so that the drawing takes them on the path of the rows the
 * document writes in place. Nothing is told per kind of drag. The chunks of the groups of a next
 * version are built before it is swapped in: once it is, the rows of them a sketch draws are told
 * again, as the tables tell again the rows written in place of those groups meanwhile.
 *
 * The drawing of the rows reads them through the reader of the rows as placed (`placed`): the rows
 * a sketch that holds a set of motion moves (`motion-sets.ts`) are given where the document holds
 * them, with the number of their set (`motionOf`), for the shader to move them; every other row as
 * it is drawn. A change of the operation of such a sketch alone is told apart (`subscribeMoves`):
 * the reader of the rows as placed tells no row of it, but those its operation draws otherwise
 * (a row it moves under a patch or vertices placed), and its revision does not change; the reader
 * of the rows as drawn tells its rows as before, to whoever listens to it.
 *
 * @internal
 */

import type { FeaturePatch, IdSet } from '../../api/model.js';
import type { Sketch } from '../../api/sketches.js';
import { circleBoundingBox } from '../../geometry/circle.js';
import { type FeatureSample, sampleOf } from '../../shared/feature-sample.js';
import { drawPropertyKey } from '../../shared/properties.js';
import type { Fields, FieldsReader, FieldsResolver } from '../../shared/transform-fields.js';
import { mergedRecord } from '../../shared/utils/feature-patch.js';
import { idSetOfIds } from '../../shared/utils/id-set-view.js';
import { setView } from '../../shared/utils/set-view.js';
import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import {
  type DrawnRows,
  type GroupVersion,
  type InPlaceRowWrite,
  movedRowGeometry,
  ROW_WRITE_GEOMETRY,
  ROW_WRITE_STATE,
  ROW_WRITE_STYLE,
  type RowGeometryAt,
  type RowGroup,
} from '../../store/built-in/drawn-rows.js';
import type { DocumentPlaces, LayerRun } from '../../store/document-access.js';
import type { BoundingBox, Feature, StoreChange, TransformOperation } from '../../store/types.js';
import { createDrawnStyles, type StyleOverlays } from './drawn-styles.js';
import { createFrameReading, type FrameBoxesReader } from './frame-boxes.js';
import { rowsWithoutSet } from './rows-without-set.js';
import { SetLocks } from './set-locks.js';
import { type CircleSpread, type RowsSpread, spreadOfRows } from './set-spread.js';
import {
  drawnFeature,
  drawnIndexedBox,
  drawnRowGeometry,
  drawnRowNumber,
  type Moved,
  moveShape,
  type RowAt,
  type RowTools,
} from './sketch-kinds.js';
import type { SketchShifts } from './sketch-shifts.js';
import type { DrawnEdit, HeldTarget, Sketches, SketchMovesListener } from './sketches.js';

/**
 * The operation of a set of motion, and the point the motion falls back to near a pole (the center
 * of the box of the rows of its sketch as the document holds them, `row-motion.ts`)
 *
 * @internal
 */
export interface SetMotion {
  /** The operation on top: that of the sketch that holds it, or of the one stacked over its rows */
  readonly operation: TransformOperation;
  /**
   * The operations its rows are moved by before `operation`, in the order they apply: those of the
   * earlier sketches being written stacked under it (`stacked-moves.ts`; none: empty)
   */
  readonly under: readonly TransformOperation[];
  readonly fallback: readonly [number, number];
  /** The Circles of the rows of its target as the document holds them (null for none) */
  readonly circles: CircleSpread | null;
  /** Whether the sketch that holds the set is being written (its rows written leave the set) */
  readonly written: boolean;
}

/**
 * The reader of the rows as they are placed on the GPU: a row the sketch of a set of motion moves
 * where the document holds it, any other row as it is drawn (`geometryOf`, `numberOf`, `boxOf`,
 * `indexedBox`); the looks, the rows not drawn and the locks as they are drawn. The rows told as
 * written are those whose shape as placed changed, or whose set may have changed (told with
 * `ROW_WRITE_STATE`, without `ROW_WRITE_GEOMETRY` when their shape as placed is the same)
 *
 * @internal
 */
export interface PlacedRows extends DrawnRows {
  /** The reader of the rows as drawn over the same rows */
  readonly drawn: DrawnRows;
  /**
   * The set of motion of a row (0 to 7): that of the sketch that moves it when it holds one, and
   * no patch, no vertex placed and no lock applies to the row; 0 otherwise
   */
  motionOf(group: RowGroup, row: number): number;
  /** Whether a row keeps its shape when it is scaled (its type moves it so) */
  keepsShapeOf(group: RowGroup, row: number): boolean;
  /**
   * Reads the locks of the rows of runs of one layer at once (one read of the values of each run),
   * before their sets are read one at a time (`motionOf`): kept as `motionOf` keeps the lock it
   * reads, so that it reads none of these rows again
   */
  readLocks(runs: readonly LayerRun[]): void;
  /**
   * The sketch that moves a row moved by a sketch without a set alone (no patch, no vertex placed
   * and no lock applies to it); null for any other row, which is placed as it is drawn or moved by
   * its set
   */
  movingSketchOf(group: RowGroup, row: number): Sketch | null;
  /**
   * The box of a row as the document holds it: of its positions, and of its circle for a Circle
   * (false for none)
   */
  documentBoxOf(group: RowGroup, row: number, out: Float64Array): boolean;
  /** Whether a sketch draws the row of a reference otherwise than the document holds it */
  drawnOtherwise(ref: number): boolean;
  /** The set of motion of the row of a reference (as `motionOf`), with no place looked up */
  motionOfRow(ref: number): number;
  /** The rows of each sketch that moves rows without a set of motion (`rows-without-set.ts`) */
  rowsWithoutSet(): readonly Int32Array[];
  /** The operation of the sketch that holds a set (null for none) */
  setMotionOf(set: number): SetMotion | null;
  /**
   * What a set is held for: the same object while the same sketch holds it with the same target,
   * another one when another sketch takes it or its target changes (null when no sketch holds it).
   * What was read of the rows of a set is still theirs while it is the same
   */
  setKeyOf(set: number): object | null;
  /**
   * Advances with every change of the document that may change which rows are read, or how a
   * reading of many rows takes them (`readChange`): rows created or deleted, their locks, their
   * visibility, their types or their parents written, the document replaced. A write of the shapes
   * of rows alone does not advance it
   */
  readonly documentChanges: number;
  /**
   * What the sketches changed of where they move rows (`SketchShifts`): which sketch of a set moves
   * a row may have changed, rows written moved by a set from their places written, the targets of
   * sketches without a set touched. Not the operation of a set alone, nor a write of rows only the
   * sketch that writes them names
   */
  readonly shifts: SketchShifts;
  /**
   * Advances whenever the rows that name a set may change (`MotionSets.generation`): what was made
   * of the sets of the rows before is older
   */
  readonly setsGeneration: number;
  /**
   * Keeps sets from the sketches added (bit s for set s; `MotionSets.keep`): the drawing still
   * draws rows with them
   */
  keepSets(mask: number): void;
  /** The sets kept from the sketches added (bit s for set s; `keepSets`) */
  keptSets(): number;
  /** Tells `listener` the sets whose operation alone changed */
  onMoves(listener: SketchMovesListener): () => void;
  /**
   * Tells `listener` the rows whose state alone changed as they are placed, by their references:
   * a row that took a set, or left one, whose placed shape is the one the document holds (the
   * rows written in place are not told them). Told only while the rows written are listened to
   */
  onStatesWritten(listener: (refs: readonly number[]) => void): () => void;
}

/**
 * The shapes as they are drawn, for one instance, and the boxes the frames of a selection of a few
 * features are drawn from with them (`FrameBoxesReader`)
 *
 * @internal
 */
export interface DrawnShapes extends FrameBoxesReader {
  /**
   * The reader of the rows as they are drawn, over the reader of the rows of the document: the
   * geometry and the box of a row as the sketches draw it, and the rows whose drawing a sketch
   * changed told with the rows written in place. Every other member is that of `reader`
   */
  rows(reader: DrawnRows): DrawnRows;
  /** The reader of the rows as they are placed on the GPU, over the reader of the rows */
  placed(reader: DrawnRows): PlacedRows;
  /** Tells `listener` the sets of motion whose operation alone changed (no target is told) */
  subscribeMoves(listener: SketchMovesListener): () => void;
  /**
   * The target of the sketch that holds a set of motion, as it holds it (null for none): what the
   * layer drops the shapes it keeps of when the operation of the set alone changes and its rows
   * are not drawn from their tables (no row is told then)
   */
  targetOfSet(set: number): HeldTarget | null;
  /** A feature as it is drawn (the same object when no sketch moves it) */
  over<F extends Feature | undefined>(feature: F): F;
  /**
   * Whether a sketch draws a feature elsewhere, or in another shape: the sketches applied to it
   * hold a move, vertices placed, or a patch that changes its shape (one that writes its geometry,
   * or a field its type gives to the computation of moves, such as the radius of a circle); false
   * for a locked feature, and for a kind whose write wrote it. What hits a feature where it is
   * drawn reads it where it is drawn when this is true, and where the document holds it otherwise
   */
  drawsElsewhere(id: string): boolean;
  /** Whether a sketch draws the feature of a row elsewhere (`drawsElsewhere`), without an ID read */
  drawsElsewhereRow(ref: number): boolean;
  /**
   * Whether the patch of a sketch hides the feature of a row (`visible: false`; not for a locked
   * row), without an ID read
   */
  hidesRow(ref: number): boolean;
  /**
   * What the sketches do to the feature of a row, as `drawsElsewhereRow` and `hidesRow` read it
   * but for the lock, which is not read (what reads many rows reads their locks at once):
   * `SKETCH_DRAWS_ELSEWHERE` and `SKETCH_HIDES`, of those `want` names, without an ID read
   */
  sketchedRow(ref: number, want: number): number;
  /**
   * The features the move of a sketch a drag of the select mode of this client added is applied to
   * (not locked, not written yet): the features that move with the pointer, which snapping leaves
   * out. Asked by the reference of the row of an ID, its rows read without an ID read; listed from
   * the targets of those sketches (`Sketches.dragTransformTargets`)
   */
  readonly draggedHere: ReadonlySet<string>;
  /**
   * Whether a sketch other than that of a drag of the select mode that goes on draws a feature with
   * a geometry its patch gives (not written, not locked): the vertices of the feature are not named
   * on the geometry the document holds then, so the select mode shows no handle of them and drags
   * none of them
   */
  givesGeometry(id: string): boolean;
  /**
   * Tells `listener` the targets whose drawing a sketch or a lock changed, what of them may have
   * changed, and whether their shapes may have changed (the number of their positions)
   */
  subscribe(listener: ShapesListener): () => void;
  /**
   * Reads a change of the document, once the sketches have read what their writes wrote in it
   * (`connectSketchWrites` calls both, in this order): the features a sketch names whose locks it
   * may have changed are told, but those the write of a sketch wrote, which the change itself
   * tells. `rowsChanged` says whether it created or deleted rows, or wrote their locks, their
   * visibility, their types or their parents (`PlacedRows.documentChanges`): when it says it did
   * not, the features it updated kept their locks, and none of them is told (when it is not given,
   * each feature a sketch draws that it updated is told)
   */
  readChange(change: StoreChange, rowsChanged?: boolean): void;
}

/**
 * A sketch draws the feature of a row elsewhere, or in another shape (`DrawnShapes.sketchedRow`)
 *
 * @internal
 */
export const SKETCH_DRAWS_ELSEWHERE = 1;
/**
 * The patch of a sketch hides the feature of a row (`DrawnShapes.sketchedRow`)
 *
 * @internal
 */
export const SKETCH_HIDES = 2;

/**
 * Who is told the targets whose drawing changed, what of them may have changed
 * (`ROW_WRITE_GEOMETRY`, `ROW_WRITE_STYLE`, `ROW_WRITE_STATE`), and whether their shapes may have
 * changed
 *
 * @internal
 */
export type ShapesListener = (
  targets: readonly HeldTarget[],
  what: number,
  reshaped: boolean,
) => void;

/**
 * What the shapes as they are drawn read
 *
 * @internal
 */
export interface DrawnShapesDeps {
  readonly sketches: Sketches;
  /** The fields of the features, by their types */
  readonly fieldsOf: FieldsResolver;
  /**
   * Whether the row of a reference is locked: by itself, by its group or by its layer (read
   * without the feature being made)
   */
  readonly isRowLocked: (ref: number) => boolean;
  /**
   * Whether the rows of runs of one layer are there and locked, one read of the values of each run
   * (`lockedRowsOf`): the locks of the rows whose sets are written are read so (`readLocks`).
   * Without it, each is read alone (`isRowLocked`)
   */
  readonly lockedRowsOf?: DocumentPlaces['lockedRowsOf'];
  /**
   * The fields of the features read from their types, the feature given to `appliesTo` read only
   * when a type asks for it: whether a row keeps its shape reads its ID only then. Without it, the
   * ID of each row is read
   */
  readonly fieldsReader?: FieldsReader;
  /** Whether a feature is locked: by itself, by its group or by its layer */
  readonly isFeatureLocked: (feature: Feature) => boolean;
  /** The reference of the row of a feature (undefined for none) */
  readonly rowOf: (id: string) => number | undefined;
  /**
   * The references of the rows of the features of a set, in its order (`rowsOfFeatureSet`: a set of
   * rows the document made is read without an ID read)
   */
  readonly rowsOf: (ids: IdSet) => Int32Array;
  /** A feature as the document holds it (undefined for none) */
  readonly featureOf: (id: string) => Feature | undefined;
  /**
   * The box the spatial index gives a feature (that of its type, or of its positions): the box of a
   * row drawn with a patch is that of its feature drawn so
   */
  readonly indexedBoxOf: (feature: Feature) => BoundingBox;
  /** The amounts of work of the Store of the instance, to which the objects made are added */
  readonly counts?: WorkCounts;
}

/**
 * What of a row of a reference told is written (`ROW_WRITE_GEOMETRY` and the others), from what the
 * sketches may draw otherwise
 */
type WhatOfRow = (group: RowGroup, row: number, ref: number, what: number) => number;

/** The key of the radius of a Circle among the numbers of its row */
const RADIUS_KEY = drawPropertyKey('radiusMeters');

/** No operation under that of a set */
const NO_UNDER: readonly TransformOperation[] = Object.freeze([]);

/** Every row told with what the sketches may draw otherwise */
const sameWhat: WhatOfRow = (_group, _row, _ref, what) => what;

/** The members the reader of the rows as placed gives otherwise than that of the rows as drawn */
type PlacedOwn =
  | 'geometryOf'
  | 'numberOf'
  | 'boxOf'
  | 'indexedBox'
  | 'onRowsWritten'
  | 'attachReceiver';

/** The number of positions of a row */
function positionCount({ reader, at }: RowGeometryAt): number {
  return reader.depth === 0 ? 1 : reader.vertexStart(at + 1) - reader.vertexStart(at);
}

/** Writes the box of the positions of a geometry to `out` (false for none) */
function boxOfGeometry({ reader, at }: RowGeometryAt, out: Float64Array): boolean {
  const first = reader.vertexStart(at);
  const end = first + positionCount({ reader, at });
  if (end <= first) return false;
  const { coords, stride } = reader;
  out[0] = Number.POSITIVE_INFINITY;
  out[1] = Number.POSITIVE_INFINITY;
  out[2] = Number.NEGATIVE_INFINITY;
  out[3] = Number.NEGATIVE_INFINITY;
  for (let v = first; v < end; v++) {
    const x = coords[v * stride];
    const y = coords[v * stride + 1];
    if (x < out[0]) out[0] = x;
    if (y < out[1]) out[1] = y;
    if (x > out[2]) out[2] = x;
    if (y > out[3]) out[3] = y;
  }
  return true;
}

/**
 * Makes the shapes as they are drawn of an instance
 *
 * @internal
 */
export function createDrawnShapes(deps: DrawnShapesDeps): DrawnShapes {
  const { sketches, fieldsOf, counts, isRowLocked, isFeatureLocked, rowOf } = deps;
  /** The features as drawn, kept while the sketches draw as they did */
  const drawnFeatures = new WeakMap<Feature, { revision: number; feature: Feature }>();
  /** Who is told the targets whose drawing changed */
  const listeners = new Set<ShapesListener>();
  /** Stops listening to the sketches (null while no one listens) */
  let stopListening: (() => void) | null = null;
  /** Changes with every change of the document that may change the locks of what they name */
  let lockChanges = 0;
  /** Changes with every change of the document that changes which rows are read (`readChange`) */
  let documentChanges = 0;

  /** Tells the listeners the targets whose drawing changed (the sets themselves, not copied) */
  const told = (targets: readonly HeldTarget[], what: number, reshaped: boolean): void => {
    for (const listener of listeners) listener(targets, what, reshaped);
  };

  /**
   * The targets whose features a change of the document may have locked or unlocked: every
   * target, for a lock of a group or of a layer changed (so that their members are not listed);
   * the features a sketch draws that it updated otherwise (their own locks, or the group or the
   * layer they were moved to or out of), as one set, but those the write of a sketch wrote in it
   * when `rows` says it wrote no lock, no parent and no layer of a row (the part of a write that a
   * drag started again draws over: those rows are told by the change); none when it changed
   * neither
   */
  const lockTargetsOf = (change: StoreChange, rows: boolean | undefined): readonly HeldTarget[] => {
    const placeLocked =
      (change.groups?.updated?.some(({ group, previous }) => group.locked !== previous.locked) ??
        false) ||
      (change.layers?.updated?.some(({ layer, previous }) => layer.locked !== previous.locked) ??
        false);
    if (placeLocked) return sketches.held();
    const ids: string[] = [];
    const { updates } = sketches;
    for (const { id } of change.features?.updated ?? []) {
      const ref = rows === false ? rowOf(id) : undefined;
      if (!(ref !== undefined && updates.wrote(ref)) && sketches.draws(id, ref)) ids.push(id);
    }
    return ids.length > 0 ? [{ set: idSetOfIds(ids), except: null }] : [];
  };

  /**
   * Reads a change of the document: the targets whose features it may have locked or unlocked
   * are told. The sketches have read the change first (`connectSketchWrites`), so that the
   * features the write of a sketch wrote in it are drawn as the document holds them, and are not
   * told again
   */
  const readChange = (change: StoreChange, rowsChanged?: boolean): void => {
    if (rowsChanged === true || change.reset === true) documentChanges++;
    if (sketches.empty) return;
    const targets = lockTargetsOf(change, change.reset === true ? undefined : rowsChanged);
    if (targets.length === 0) return;
    lockChanges++;
    // A locked feature is drawn as the document holds it: whatever the sketches draw of it
    // changes (a feature drawn with a vertex added has another number of positions locked)
    const what =
      ROW_WRITE_GEOMETRY |
      (sketches.styles ? ROW_WRITE_STYLE : 0) |
      (sketches.states ? ROW_WRITE_STATE : 0);
    told(targets, what, sketches.reshapes);
  };

  /**
   * Tells `listener` the targets whose drawing changed: listens to the sketches while someone
   * listens (the changes of the document are given to `readChange`)
   */
  const subscribe = (listener: ShapesListener): (() => void) => {
    listeners.add(listener);
    stopListening ??= sketches.subscribe(told);
    return () => {
      listeners.delete(listener);
      if (listeners.size > 0 || !stopListening) return;
      stopListening();
      stopListening = null;
    };
  };

  /** Changes with every change of what the sketches draw, and of the locks of what they name */
  const revision = (): number => sketches.revision + lockChanges;
  /** The readers of the rows as drawn, one per reader of the rows */
  const readers = new WeakMap<DrawnRows, DrawnRows>();
  /** The readers of the rows as placed, one per reader of the rows */
  const placedReaders = new WeakMap<DrawnRows, PlacedRows>();
  /** The changes of the operation of a set alone so far, and who is told them */
  let moves = 0;
  const moveListeners = new Set<SketchMovesListener>();
  sketches.subscribeMoves((set) => {
    moves++;
    for (const listener of moveListeners) listener(set);
  });
  const subscribeMoves = (listener: SketchMovesListener): (() => void) => {
    moveListeners.add(listener);
    return () => moveListeners.delete(listener);
  };
  /** Changes with every change of what the sketches place: not with the operation of a set alone */
  const placedRevision = (): number => sketches.revision - moves + lockChanges;

  /**
   * The set of motion of the row of a reference: that of the sketch that moves it, when it holds
   * one and no patch, no vertex placed and no lock applies to the row (0 otherwise), read from the
   * references of the rows the sketches name (`Sketches.atRow`), without an ID read
   */
  const motionOfRef = (ref: number): number => {
    const motion = setOfRef(ref);
    return motion !== 0 && lockedOfSet(ref) ? 0 : motion;
  };

  /**
   * Whether a row of a set is locked, kept until the locks may have changed (`lockChanges`) or no
   * sketch holds a set: read once per row while a set is held, those of the rows whose sets are
   * written read at once (`readLocks`)
   */
  const locks = new SetLocks(isRowLocked, deps.lockedRowsOf);
  const lockedOfSet = (ref: number): boolean => locks.locked(ref, lockChanges);
  const readLocks = (runs: readonly LayerRun[]): void => {
    if (sketches.motionSets.any) locks.readRuns(runs, lockChanges);
  };

  /**
   * The set of motion of the row of a reference as the sketches give it, its lock not read (the lock
   * is read where the row is read, so that what tells rows reads no ID)
   */
  const setOfRef = (ref: number): number => {
    if (!sketches.motionSets.any) {
      locks.clear();
      return 0;
    }
    const { transform, update, places, motion } = sketches.atRow(ref);
    return motion === 0 || transform === null || update !== null || places ? 0 : motion;
  };

  /**
   * Whether a sketch may draw the row of a reference otherwise than the document holds it (moves
   * it, patches it or places vertices of it; its lock not read), read without an ID read
   */
  const drawnOtherwise = (ref: number): boolean => {
    if (sketches.empty || !sketches.namesRow(ref)) return false;
    const { transform, update, places } = sketches.atRow(ref);
    return transform !== null || update !== null || places;
  };

  /** The target of the sketch that holds a set, as it holds it (null for none) */
  const heldOfSet = (set: number): HeldTarget | null => {
    const id = sketches.motionSets.holderOf(set);
    const at = id === null ? -1 : sketches.list().findIndex((sketch) => sketch.id === id);
    return at < 0 ? null : (sketches.held()[at] ?? null);
  };

  /**
   * How a row is drawn: the patch, the vertices placed and the move applied to it (null for none,
   * and for a locked row). A row no sketch names is told by its reference, without its ID being
   * read (`Sketches.namesRow`). The lock of a row of a set is the one kept for the sets
   * (`lockedOfSet`), so that the rows of a set the drawing packs as drawn (its exceptions) read no
   * lock alone
   */
  const editOfRow = (reader: DrawnRows, group: RowGroup, row: number): DrawnEdit | null => {
    if (sketches.empty) return null;
    const ref = reader.refOf(group, row);
    if (!sketches.namesRow(ref)) return null;
    // While a set is held, a row no sketch draws (one its write wrote since the mark) is told
    // without its ID read: the frames after the parts of the write read every row of a group
    if (sketches.motionSets.any) {
      const { transform, update, places } = sketches.atRow(ref);
      if (transform === null && update === null && !places) return null;
    }
    const id = reader.idOf(ref);
    const edit = id === undefined ? null : sketches.drawnEditOf(id, ref);
    if (!edit) return null;
    return (setOfRef(ref) !== 0 ? lockedOfSet(ref) : isRowLocked(ref)) ? null : edit;
  };

  /**
   * The looks a sketch puts over a row (none for a locked row): read only while a sketch puts
   * looks, and for a row a sketch names (`Sketches.namesRow`, without an ID read)
   */
  const overlaysOfRow = (reader: DrawnRows, group: RowGroup, row: number): StyleOverlays | null => {
    if (!sketches.styles) return null;
    const ref = reader.refOf(group, row);
    if (!sketches.namesRow(ref)) return null;
    const id = reader.idOf(ref);
    const overlays = id === undefined ? null : sketches.overlaysOf(id, ref);
    return overlays && overlays.length > 0 && !isRowLocked(ref) ? overlays : null;
  };

  /**
   * The patch drawn over a row that gives its visibility or its lock (null for none): read only
   * while a sketch gives them
   */
  const statePatchOf = (reader: DrawnRows, group: RowGroup, row: number): FeaturePatch | null => {
    if (!sketches.states) return null;
    return editOfRow(reader, group, row)?.update ?? null;
  };

  /** How a feature is drawn (null for none, and for a locked feature) */
  const editOfFeature = (feature: Feature): DrawnEdit | null => {
    const edit = sketches.drawnEditOf(feature.id);
    return edit && !isFeatureLocked(feature) ? edit : null;
  };

  /**
   * Whether a patch changes the shape of its feature: it writes its geometry, or a field the type
   * of the feature gives to the computation of moves
   */
  const reshapedBy = ({ featureId, patch }: { featureId: string; patch: FeaturePatch }) => {
    if (patch.geometry !== undefined) return true;
    const given = patch.properties as Record<string, unknown> | undefined;
    if (!given) return false;
    const type = deps.featureOf(featureId)?.type;
    return type !== undefined && fieldsOf(type, featureId).keys.some((key) => key in given);
  };

  /** What the sketches do to the feature of a row, of what `want` names, the lock not read */
  const sketchedRow = (ref: number, want: number): number => {
    if (sketches.empty) return 0;
    const hides = (want & SKETCH_HIDES) !== 0 && sketches.states;
    if ((want & SKETCH_DRAWS_ELSEWHERE) === 0 && !hides) return 0;
    const { update, transform, places } = sketches.atRow(ref);
    let out = hides && update?.patch.visible === false ? SKETCH_HIDES : 0;
    if (
      (want & SKETCH_DRAWS_ELSEWHERE) !== 0 &&
      (transform || places || (update && reshapedBy(update)))
    ) {
      out |= SKETCH_DRAWS_ELSEWHERE;
    }
    return out;
  };

  /** Whether a sketch draws the feature of a row elsewhere, or in another shape */
  const drawsElsewhereRow = (ref: number): boolean =>
    sketchedRow(ref, SKETCH_DRAWS_ELSEWHERE) !== 0 && !isRowLocked(ref);

  /** Whether the patch of a sketch hides the feature of a row */
  const hidesRow = (ref: number): boolean =>
    sketchedRow(ref, SKETCH_HIDES) !== 0 && !isRowLocked(ref);

  /** Whether a sketch draws a feature elsewhere, or in another shape */
  const drawsElsewhere = (id: string): boolean => {
    if (sketches.empty) return false;
    const ref = rowOf(id);
    return ref !== undefined && drawsElsewhereRow(ref);
  };

  /** Whether the move of a sketch of a drag of this client is applied to a feature */
  const isDraggedHere = (id: string): boolean => {
    if (sketches.empty) return false;
    const ref = rowOf(id);
    return ref !== undefined && sketches.atRow(ref).dragged && !isRowLocked(ref);
  };

  /** Whether a sketch other than that of a drag that goes on draws a feature with a geometry */
  const givesGeometry = (id: string): boolean => {
    if (sketches.empty || !sketches.patchesGeometry(id)) return false;
    const ref = rowOf(id);
    return ref === undefined || !isRowLocked(ref);
  };

  /** The fields of the feature of a row */
  const fieldsOfRow = (reader: DrawnRows, group: RowGroup, row: number): Fields =>
    fieldsOf(reader.typeOf(group, row), reader.idOf(reader.refOf(group, row)) ?? '');

  /**
   * Whether a row keeps its shape: its fields read from its type, its ID read only when its type
   * asks for its feature (when the fields are read from the types)
   */
  const keepsShapeOf = (reader: DrawnRows, group: RowGroup, row: number): boolean => {
    const read = deps.fieldsReader;
    if (!read) return fieldsOfRow(reader, group, row).uniform;
    const sampleOfRow = (ref: number): FeatureSample | undefined => {
      const feature = deps.featureOf(reader.idOf(ref) ?? '');
      return feature && sampleOf(feature);
    };
    return read(reader.typeOf(group, row), sampleOfRow, reader.refOf(group, row)).uniform;
  };

  /**
   * A row moved by an operation as the write would write it: its geometry moved (a form of its
   * own) and its fields, from their values in the document or those given (the values a patch
   * applied before the move gives), or null for a row the write would leave as it is
   */
  const movedRow = (
    reader: DrawnRows,
    group: RowGroup,
    row: number,
    geometry: RowGeometryAt,
    operation: TransformOperation,
    numberOf: (key: string) => number | undefined = (key) => reader.numberOf(group, row, key),
  ): { geometry: RowGeometryAt; moved: Moved } | null => {
    const fields = fieldsOfRow(reader, group, row);
    let moved: Moved | null = null;
    const drawn = movedRowGeometry(
      geometry,
      (coords, stride) => {
        moved = moveShape(operation, fields, coords, stride, numberOf, counts);
      },
      counts,
    );
    // The result
    countWork(counts, 'objectsCreated', 1);
    return moved ? { geometry: drawn, moved } : null;
  };

  /**
   * A row as one whose positions were written, with the fields its type declares (null for a row
   * without a geometry)
   */
  const rowWriteOf = (
    reader: DrawnRows,
    group: RowGroup,
    row: number,
    what: number,
    reshaped: boolean,
  ): InPlaceRowWrite | null => {
    const geometry = reader.geometryOf(group, row);
    if (!geometry) return null;
    const fields = fieldsOfRow(reader, group, row);
    const { keys } = fields;
    return {
      group: group.handle,
      row,
      handle: reader.refOf(group, row),
      // The fields are told by their keys, which the drawing reads; the writes of attributes
      // (`ROW_WRITE_VALUES`) are counted from the writes of the rows of the document alone
      // (`DrawnRows.valueWrites`), and what a sketch draws changes `revision`
      what,
      sameShape: !reshaped,
      from: 0,
      to: positionCount(geometry),
      keys,
    };
  };

  /** Adds the write of a row to the writes of its layer */
  const addWrite = (
    out: Map<string, InPlaceRowWrite[]>,
    layerId: string,
    write: InPlaceRowWrite,
  ): void => {
    let writes = out.get(layerId);
    if (!writes) {
      writes = [];
      out.set(layerId, writes);
      countWork(counts, 'objectsCreated', 1);
    }
    writes.push(write);
    countWork(counts, 'objectsCreated', 1);
  };

  /**
   * The rows of targets as rows whose positions were written, by the layer of their tables: the
   * rows of each set read without an ID read (`rowsOf`), but those of the features it leaves out,
   * and each row once when several targets are told
   */
  const rowWritesOf = (
    reader: DrawnRows,
    targets: readonly HeldTarget[],
    what: number,
    reshaped: boolean,
    whatOfRow: WhatOfRow = sameWhat,
  ): Map<string, InPlaceRowWrite[]> => {
    const out = new Map<string, InPlaceRowWrite[]>();
    countWork(counts, 'objectsCreated', 1);
    const seen = targets.length > 1 ? new Set<number>() : null;
    for (const { set, except } of targets) {
      const rows = deps.rowsOf(set);
      const left = except && except.count() > 0 ? new Set(deps.rowsOf(except)) : null;
      for (let i = 0; i < rows.length; i++) {
        const ref = rows[i];
        if (left?.has(ref) || seen?.has(ref)) continue;
        seen?.add(ref);
        const place = reader.placeOf(ref);
        if (!place) continue;
        const rowWhat = whatOfRow(place.group, place.row, ref, what);
        if (rowWhat === 0) continue;
        const write = rowWriteOf(reader, place.group, place.row, rowWhat, reshaped);
        if (write) addWrite(out, place.layerId, write);
      }
    }
    return out;
  };

  /**
   * The rows a sketch draws moved of the groups a next version put in, as rows whose positions
   * were written: the drawing built their chunks before it was swapped in, with the sketches as
   * they were then. Read from the rows of those groups, which the drawing has just built, so that
   * the work is that of the groups swapped in and not that of every feature the sketches name
   */
  const sketchedRowsOf = (
    reader: DrawnRows,
    version: GroupVersion,
    whatOfRow: WhatOfRow = sameWhat,
    ofSet: WhatOfRow | null = null,
  ): Map<string, InPlaceRowWrite[]> => {
    const out = new Map<string, InPlaceRowWrite[]>();
    countWork(counts, 'objectsCreated', 1);
    // What the sketches may draw otherwise, read once for every row
    const what =
      ROW_WRITE_GEOMETRY |
      (sketches.styles ? ROW_WRITE_STYLE : 0) |
      (sketches.states ? ROW_WRITE_STATE : 0);
    const reshaped = sketches.reshapes;
    for (const group of version.groups ?? []) {
      for (let row = 0; row < group.data.length; row++) {
        if (!editOfRow(reader, group, row)) continue;
        const ref = reader.refOf(group, row);
        const place = reader.placeOf(ref);
        // A row of a set is answered by `ofSet`, when given
        const answer = ofSet !== null && setOfRef(ref) !== 0 ? ofSet : whatOfRow;
        const rowWhat = answer(group, row, ref, what);
        if (rowWhat === 0) continue;
        const write = place && rowWriteOf(reader, group, row, rowWhat, reshaped);
        if (write) addWrite(out, place.layerId, write);
      }
    }
    return out;
  };

  /**
   * The rows a set draws otherwise than the shader moves them (its move applied under a patch or
   * vertices placed), as rows whose positions were written: read from the features the sketches
   * of a patch and of vertices name, so that the work is that of those features
   */
  const stackedWritesOf = (reader: DrawnRows, set: number): Map<string, InPlaceRowWrite[]> => {
    const out = new Map<string, InPlaceRowWrite[]>();
    const what = ROW_WRITE_GEOMETRY | (sketches.styles ? ROW_WRITE_STYLE : 0);
    for (const { edit } of sketches.list()) {
      if (edit.kind === 'transform') continue;
      const ids = edit.kind === 'update' ? [edit.featureId] : edit.vertices.map((v) => v.featureId);
      for (const id of ids) {
        const ref = rowOf(id);
        if (ref === undefined || sketches.atRow(ref).motion !== set || motionOfRef(ref) !== 0) {
          continue;
        }
        const place = reader.placeOf(ref);
        const write = place && rowWriteOf(reader, place.group, place.row, what, sketches.reshapes);
        if (place && write) addWrite(out, place.layerId, write);
      }
    }
    return out;
  };

  /** The features the move of a sketch of a drag of this client is applied to, each once */
  function* draggedTargets(): IterableIterator<string> {
    for (const id of sketches.dragTransformTargets().iterate()) if (isDraggedHere(id)) yield id;
  }

  /** A feature as it is drawn (the same object when no sketch draws it otherwise) */
  function over<F extends Feature | undefined>(feature: F): F {
    if (!feature || sketches.empty) return feature;
    const edit = editOfFeature(feature);
    if (!edit) return feature;
    const kept = drawnFeatures.get(feature);
    if (kept?.revision === revision()) return kept.feature as F;
    let drawn = drawnFeature(feature, edit, fieldsOf, counts);
    // The looks of the sketches put over it, after that of its patch
    const style = sketches.styleOf(feature.id);
    if (style) {
      drawn = {
        ...drawn,
        style: mergedRecord(
          drawn.style as Record<string, unknown>,
          style as Record<string, unknown>,
        ),
      };
      // The feature and its look
      countWork(counts, 'objectsCreated', 2);
    }
    drawnFeatures.set(feature, { revision: revision(), feature: drawn });
    return drawn as F;
  }

  /**
   * The box of the index of a row drawn with a patch: the box the spatial index gives its feature
   * drawn so (a patch may change its positions, or a value its type sizes it by, such as the
   * radius of a circle)
   */
  const patchedIndexedBox = (
    { reader, group, row }: RowAt,
    _patch: FeaturePatch,
    out: Float64Array,
  ): boolean => {
    const id = reader.idOf(reader.refOf(group, row));
    const feature = id === undefined ? undefined : deps.featureOf(id);
    if (!feature) return true;
    const box = deps.indexedBoxOf(over(feature));
    out[0] = box.minX;
    out[1] = box.minY;
    out[2] = box.maxX;
    out[3] = box.maxY;
    // The feature made and its box
    countWork(counts, 'objectsCreated', 2);
    return true;
  };

  /** What the kinds read of a row */
  const tools: RowTools = {
    counts,
    stacking: sketches.stackingWork,
    fieldsOfRow: ({ reader, group, row }) => fieldsOfRow(reader, group, row),
    movedRow: ({ reader, group, row }, geometry, operation, numberOf) =>
      movedRow(reader, group, row, geometry, operation, numberOf),
    patchedIndexedBox,
  };

  const rowsAsDrawn = (reader: DrawnRows): DrawnRows => {
    const drawn = Object.create(reader) as DrawnRows;
    /** The listeners of the rows written in place, told the rows whose drawing a sketch changed */
    const rowListeners = new Set<Parameters<DrawnRows['onRowsWritten']>[0]>();
    let stopShapes: (() => void) | null = null;
    let stopMoves: (() => void) | null = null;
    const tell = (writes: Map<string, InPlaceRowWrite[]>): void => {
      for (const [layerId, rows] of writes) {
        if (rows.length === 0) continue;
        for (const listener of rowListeners) listener(layerId, rows);
      }
    };
    // The numbers of the looks the sketches put over rows, over those of the document; the
    // numbers of looks no sketch shows any more are let go of once the sketches changed
    const styles = createDrawnStyles({
      styleOf: (number) => reader.styleOf(number),
      epochOf: (number) => reader.styleEpochOf(number),
    });
    let stylesAt = sketches.revision;
    const overrides: Pick<
      DrawnRows,
      | 'geometryOf'
      | 'numberOf'
      | 'attributeOf'
      | 'boxOf'
      | 'indexedBox'
      | 'styleNumberOf'
      | 'styleOf'
      | 'styleEpochOf'
      | 'notDrawn'
      | 'lockedOf'
      | 'onRowsWritten'
      | 'attachReceiver'
    > = {
      geometryOf(group, row) {
        const geometry = reader.geometryOf(group, row);
        const edit = geometry ? editOfRow(reader, group, row) : null;
        if (!geometry || !edit) return geometry;
        return drawnRowGeometry({ reader, group, row }, geometry, edit, tools);
      },
      numberOf(group, row, key) {
        const edit = editOfRow(reader, group, row);
        if (!edit) return reader.numberOf(group, row, key);
        return drawnRowNumber({ reader, group, row }, key, edit, tools);
      },
      attributeOf(group, row, key) {
        const edit = editOfRow(reader, group, row);
        if (!edit) return reader.attributeOf(group, row, key);
        // A move writes numbers only; a patch may write any value
        if (!edit.update) {
          return drawn.numberOf(group, row, key) ?? reader.attributeOf(group, row, key);
        }
        const id = reader.idOf(reader.refOf(group, row));
        return id === undefined ? undefined : over(deps.featureOf(id))?.properties[key];
      },
      boxOf(group, row, out) {
        if (!editOfRow(reader, group, row)) return reader.boxOf(group, row, out);
        const geometry = drawn.geometryOf(group, row);
        return geometry !== undefined && boxOfGeometry(geometry, out);
      },
      // The number of the look of the row with the looks a sketch puts over it
      styleNumberOf(group, row) {
        const number = reader.styleNumberOf(group, row);
        const overlays = overlaysOfRow(reader, group, row);
        if (!overlays) return number;
        if (stylesAt !== sketches.revision) {
          stylesAt = sketches.revision;
          styles.retain(sketches.overlays());
        }
        return styles.numberOf(number, overlays);
      },
      styleOf: (number) => (styles.owns(number) ? styles.styleOf(number) : reader.styleOf(number)),
      styleEpochOf: (number) =>
        styles.owns(number) ? styles.epochOf(number) : reader.styleEpochOf(number),
      // A patch that hides the row leaves it out; one that shows it draws no row the document
      // hides (a feature hidden is drawn by no sketch)
      notDrawn(group, row) {
        if (statePatchOf(reader, group, row)?.visible === false) return true;
        return reader.notDrawn(group, row);
      },
      lockedOf(group, row) {
        const patch = statePatchOf(reader, group, row);
        return patch?.locked ?? reader.lockedOf(group, row);
      },
      // The box of the index of the row drawn as it is drawn
      indexedBox(group, row, out) {
        if (!reader.indexedBox(group, row, out)) return false;
        const edit = editOfRow(reader, group, row);
        return edit ? drawnIndexedBox({ reader, group, row }, out, edit, tools) : true;
      },
      onRowsWritten(listener) {
        const stopWrites = reader.onRowsWritten(listener);
        rowListeners.add(listener);
        stopShapes ??= subscribe((targets, what, reshaped) =>
          tell(rowWritesOf(reader, targets, what, reshaped)),
        );
        // The rows of a set whose operation alone changed are drawn elsewhere too
        stopMoves ??= subscribeMoves((set) => {
          const held = heldOfSet(set);
          const what = ROW_WRITE_GEOMETRY | (sketches.styles ? ROW_WRITE_STYLE : 0);
          if (held) tell(rowWritesOf(reader, [held], what, sketches.reshapes));
        });
        return () => {
          stopWrites();
          rowListeners.delete(listener);
          if (rowListeners.size > 0) return;
          stopShapes?.();
          stopMoves?.();
          stopShapes = null;
          stopMoves = null;
        };
      },
      // The groups of a next version are drawn from chunks built before it is swapped in: the
      // rows of them a sketch draws are told again once it is, as the tables tell again the rows
      // written in place of its groups since it started
      attachReceiver(receiver) {
        return reader.attachReceiver({
          uploaded: (version) => receiver.uploaded(version),
          swapped: (version) => {
            receiver.swapped(version);
            if (!sketches.empty) tell(sketchedRowsOf(reader, version));
          },
          dropped: (version) => receiver.dropped(version),
        });
      },
    };
    // Changes with every change of the rows drawn: of the document, or of what the sketches draw
    Object.defineProperty(drawn, 'revision', {
      get: () => reader.revision + revision(),
    });
    return Object.assign(drawn, overrides);
  };

  const drawnOf = (reader: DrawnRows): DrawnRows => {
    let drawn = readers.get(reader);
    if (!drawn) {
      drawn = rowsAsDrawn(reader);
      readers.set(reader, drawn);
    }
    return drawn;
  };

  const rowsAsPlaced = (reader: DrawnRows): PlacedRows => {
    const drawn = drawnOf(reader);
    const placed = Object.create(drawn) as PlacedRows;
    const rowListeners = new Set<Parameters<DrawnRows['onRowsWritten']>[0]>();
    let stopShapes: (() => void) | null = null;
    let stopMoves: (() => void) | null = null;
    const tell = (writes: Map<string, InPlaceRowWrite[]>): void => {
      for (const [layerId, rows] of writes) {
        if (rows.length === 0) continue;
        for (const listener of rowListeners) listener(layerId, rows);
      }
    };
    /** The rows told with a set, by their references: their chunks hold the document's shapes */
    const setRows = new Set<number>();
    /**
     * The rows told with the shape a sketch draws them with and no set, by their references: their
     * chunks hold that shape (a sketch without a set moves them, or a patch or vertices placed
     * apply to them)
     */
    const otherRows = new Set<number>();
    /**
     * The rows a sketch drew otherwise whose shapes the document wrote since, by their references:
     * read when rows are next told (the sketches read the change after the rows are written)
     */
    const rewritten = new Set<number>();
    const noteWritten = (_layerId: string, writes: readonly InPlaceRowWrite[]): void => {
      if (otherRows.size === 0) return;
      for (const { handle, what } of writes) {
        if ((what & ROW_WRITE_GEOMETRY) !== 0 && otherRows.has(handle)) rewritten.add(handle);
      }
    };
    let stopWritten: (() => void) | null = null;
    /**
     * Forgets the rows written since that no sketch draws otherwise any more (the write of the
     * sketch that drew them wrote them): their chunks hold the shapes written. The work is that of
     * the rows written
     */
    const forgetWritten = (): void => {
      if (rewritten.size === 0) return;
      for (const ref of rewritten) if (!drawnOtherwise(ref)) otherRows.delete(ref);
      rewritten.clear();
    };
    /** Both a shape and a set written */
    const SHAPE_AND_STATE = ROW_WRITE_GEOMETRY | ROW_WRITE_STATE;
    /**
     * What of a row told is written as placed. A row of a set is written its set (its state), and
     * its shape when its chunk may hold a shape a sketch drew (it was told so, or another sketch
     * names it): the document holds the shape it is placed with. A row that was of a set is
     * written its state only when it is drawn as the document holds it (its chunk holds that
     * shape), and its shape with its state when a sketch draws it otherwise. Any other row is
     * written as it is told
     */
    const whatOfRow: WhatOfRow = (_group, _row, ref, what) => {
      // A locked row of a set is drawn as the document holds it, as its chunk holds it: its state
      // tells it (read where the byte of the row is)
      const set = setOfRef(ref);
      const wasSet = setRows.size > 0 && setRows.delete(ref);
      const wasOther = otherRows.size > 0 && otherRows.delete(ref);
      if (set !== 0) {
        setRows.add(ref);
        if (wasOther || sketches.namedOutsideSet(ref, set)) return what | SHAPE_AND_STATE;
        states.push(ref);
        return 0;
      }
      // Kept only while a set is held: a set taken later over a row a sketch draws otherwise finds
      // that sketch naming the row (`namedOutsideSet`)
      const otherwise = (wasSet || sketches.motionSets.any) && drawnOtherwise(ref);
      if (otherwise) otherRows.add(ref);
      if (!wasSet) return what;
      if (otherwise) return what | SHAPE_AND_STATE;
      states.push(ref);
      return 0;
    };
    /**
     * What of a row of a set of a group a next version put in is written as placed: the version
     * packed it as placed, its set in its state (made with the sets of now, `uploadState`), so it
     * is told only when its chunk may hold a shape a sketch drew; its state is not told again
     */
    const whatOfSwapped: WhatOfRow = (_group, _row, ref, what) => {
      const wasOther = otherRows.size > 0 && otherRows.delete(ref);
      setRows.add(ref);
      return wasOther || sketches.namedOutsideSet(ref, setOfRef(ref)) ? what | SHAPE_AND_STATE : 0;
    };
    /** The rows whose state alone changed, told after the rows written, and who is told them */
    const states: number[] = [];
    const stateListeners = new Set<(refs: readonly number[]) => void>();
    const tellStates = (): void => {
      if (states.length === 0) return;
      const refs = states.splice(0);
      for (const listener of stateListeners) listener(refs);
    };
    const motionOfRow = (ref: number): number =>
      sketches.motionSets.any && sketches.namesRow(ref) ? motionOfRef(ref) : 0;
    const motionOf = (group: RowGroup, row: number): number =>
      motionOfRow(reader.refOf(group, row));
    /**
     * The point a set falls back to: the center of the box of the rows of its target where the
     * document held them when it was first asked for that target (the box the target started
     * from), with the spread of its Circles read in the same pass (`spreadOfRows`), kept while the
     * same sketch holds the set with the same target, so that a write of the document reads no row
     * of the target again
     */
    const fallbacks = new Map<number, { id: string; target: object; spread: RowsSpread }>();
    const overrides: Omit<
      PlacedRows,
      keyof Omit<DrawnRows, PlacedOwn> | 'documentChanges' | 'setsGeneration'
    > = {
      drawn,
      geometryOf: (group, row) =>
        motionOf(group, row) !== 0 ? reader.geometryOf(group, row) : drawn.geometryOf(group, row),
      numberOf: (group, row, key) =>
        motionOf(group, row) !== 0
          ? reader.numberOf(group, row, key)
          : drawn.numberOf(group, row, key),
      boxOf: (group, row, out) =>
        motionOf(group, row) !== 0 ? reader.boxOf(group, row, out) : drawn.boxOf(group, row, out),
      indexedBox: (group, row, out) =>
        motionOf(group, row) !== 0
          ? reader.indexedBox(group, row, out)
          : drawn.indexedBox(group, row, out),
      motionOf,
      motionOfRow,
      keepsShapeOf: (group, row) => keepsShapeOf(reader, group, row),
      readLocks,
      movingSketchOf(group, row) {
        if (sketches.empty) return null;
        const ref = reader.refOf(group, row);
        if (!sketches.namesRow(ref)) return null;
        const { transform, update, places, motion, under } = sketches.atRow(ref);
        if (!transform || motion !== 0 || update || places || under.length > 0) return null;
        return isRowLocked(ref) ? null : transform;
      },
      drawnOtherwise,
      rowsWithoutSet: () => rowsWithoutSet(sketches),
      documentBoxOf(group, row, out) {
        if (!reader.boxOf(group, row, out)) return false;
        if (reader.typeOf(group, row) !== 'Circle') return true;
        const radius = reader.numberOf(group, row, RADIUS_KEY);
        const circle =
          radius !== undefined && radius > 0 ? circleBoundingBox([out[0], out[1]], radius) : null;
        if (circle) out.set(circle);
        return true;
      },
      setMotionOf(set) {
        const id = sketches.motionSets.holderOf(set);
        const sketch = id === null ? undefined : sketches.get(id);
        const edit = sketch?.edit;
        if (id === null || edit?.kind !== 'transform') return null;
        let kept = fallbacks.get(set);
        const target = sketches.targetSetOf(id);
        if (kept?.id !== id || target !== kept.target) {
          const rows = target ? sketches.targetRows(id) : null;
          if (!target || !rows) return null;
          kept = { id, target, spread: spreadOfRows(reader, rows.refs) };
          fallbacks.set(set, kept);
        }
        const { center: fallback, circles } = kept.spread;
        // A set of rows with moves stacked on them: they leave it as the earlier sketch writes them
        const chain = sketches.stacks.chainOfSet(set, id);
        if (chain) return { ...chain, fallback, circles, written: true };
        const { operation } = edit;
        return { operation, under: NO_UNDER, fallback, circles, written: !!sketch?.isBeingWritten };
      },
      // The point a set falls back to is kept per holder and target: what it is kept in is the key
      setKeyOf: (set) => (placed.setMotionOf(set) ? (fallbacks.get(set) ?? null) : null),
      keepSets: (mask) => sketches.motionSets.keep(mask),
      keptSets: () => sketches.motionSets.kept,
      shifts: sketches.motionSets.shifts,
      onMoves: subscribeMoves,
      onStatesWritten(listener) {
        stateListeners.add(listener);
        return () => stateListeners.delete(listener);
      },
      onRowsWritten(listener) {
        const stopWrites = reader.onRowsWritten(listener);
        rowListeners.add(listener);
        stopShapes ??= subscribe((targets, what, reshaped) => {
          forgetWritten();
          tell(rowWritesOf(reader, targets, what, reshaped, whatOfRow));
          tellStates();
        });
        stopMoves ??= subscribeMoves((set) => {
          forgetWritten();
          const writes = stackedWritesOf(reader, set);
          // Told with the shape a sketch draws them with, and no set
          for (const rows of writes.values()) {
            for (const { handle } of rows) {
              setRows.delete(handle);
              otherRows.add(handle);
            }
          }
          tell(writes);
        });
        stopWritten ??= reader.onRowsWritten(noteWritten);
        return () => {
          stopWrites();
          rowListeners.delete(listener);
          if (rowListeners.size > 0) return;
          stopShapes?.();
          stopMoves?.();
          stopWritten?.();
          stopShapes = null;
          stopMoves = null;
          stopWritten = null;
        };
      },
      attachReceiver(receiver) {
        return reader.attachReceiver({
          uploaded: (version) => receiver.uploaded(version),
          swapped: (version) => {
            receiver.swapped(version);
            if (sketches.empty) return;
            forgetWritten();
            tell(sketchedRowsOf(reader, version, whatOfRow, whatOfSwapped));
            tellStates();
          },
          dropped: (version) => receiver.dropped(version),
        });
      },
    };
    Object.defineProperty(placed, 'revision', {
      get: () => reader.revision + placedRevision(),
    });
    Object.defineProperty(placed, 'documentChanges', { get: () => documentChanges });
    Object.defineProperty(placed, 'setsGeneration', { get: () => sketches.motionSets.generation });
    return Object.assign(placed, overrides);
  };

  return {
    rows: drawnOf,
    placed(reader) {
      let placed = placedReaders.get(reader);
      if (!placed) {
        placed = rowsAsPlaced(reader);
        placedReaders.set(reader, placed);
      }
      return placed;
    },
    subscribeMoves,
    targetOfSet: heldOfSet,
    over,
    ...createFrameReading({ ...deps, over }),
    subscribe,
    readChange,
    drawsElsewhere,
    drawsElsewhereRow,
    hidesRow,
    sketchedRow,
    givesGeometry,
    draggedHere: setView(isDraggedHere, draggedTargets),
  };
}
