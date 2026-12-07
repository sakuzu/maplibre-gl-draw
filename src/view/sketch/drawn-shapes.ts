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
 * itself, by its group or by its layer) is drawn as the document holds it. Whether a feature a
 * sketch names is drawn moved (`isMoving`: not written yet, nor locked) is answered here and
 * nowhere else: snapping leaves those features out by it. A feature a sketch of vertices names is
 * drawn with the geometry the document holds, its vertices placed as the placements say
 * (`shared/utils/vertex-placements.ts`, the rules the drag of the vertices writes them with), and
 * as the document holds it when it is locked; it is not drawn moved (`isMoving`), so snapping
 * keeps it, its vertices and its edges read where they are drawn (`placed` names those features,
 * which the spatial index of the document may not find where they are drawn). The locks are read
 * from the document as the assembly gives them (by the reference of a row, or of a feature), and
 * the sketches do not know them. What writes reads the document.
 *
 * When a sketch changes, and when a change of the document may lock or unlock features a sketch
 * names (it updates one of them, which may take its own lock or move to or out of a locked group
 * or layer, or it locks or unlocks a group or a layer of them; read from the changes of the
 * document given to `readChange` after the sketches read them), the features whose drawing
 * changed are told once (`subscribe`); the
 * reader of the rows as drawn tells them to the listeners of the rows written in place, as rows
 * whose positions were written, so that the drawing takes them on the path of the rows the
 * document writes in place. Nothing is told per kind of drag. The chunks of the groups of a next
 * version are built before it is swapped in: once it is, the rows of them a sketch draws are told
 * again, as the tables tell again the rows written in place of those groups meanwhile.
 *
 * @internal
 */

import type { FeaturePatch } from '../../api/model.js';
import { applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import {
  changesAt,
  type Fields,
  type FieldsResolver,
  NO_FIELDS,
  NO_FIELDS_UNIFORM,
  transformArraysOf,
  transformOne,
  withField,
} from '../../shared/transform-fields.js';
import { patchUpdates } from '../../shared/utils/feature-patch.js';
import { setView } from '../../shared/utils/set-view.js';
import { placeVertices, type VertexPlace } from '../../shared/utils/vertex-placements.js';
import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import {
  type DrawnRows,
  type GroupVersion,
  type InPlaceRowWrite,
  movedRowGeometry,
  patchedRowGeometry,
  placedRowGeometry,
  ROW_WRITE_GEOMETRY,
  type RowGeometryAt,
  type RowGroup,
} from '../../store/built-in/drawn-rows.js';
import type { BoundingBox, Feature, StoreChange, TransformOperation } from '../../store/types.js';
import type { DrawnEdit, Sketches, SketchMembers } from './sketches.js';
import { createTargetRows } from './target-rows.js';

/**
 * The shapes as they are drawn, for one instance
 *
 * @internal
 */
export interface DrawnShapes {
  /**
   * The reader of the rows as they are drawn, over the reader of the rows of the document: the
   * geometry and the box of a row as the sketches draw it, and the rows whose drawing a sketch
   * changed told with the rows written in place. Every other member is that of `reader`
   */
  rows(reader: DrawnRows): DrawnRows;
  /** A feature as it is drawn (the same object when no sketch moves it) */
  over<F extends Feature | undefined>(feature: F): F;
  /**
   * Whether a sketch draws a feature moved: a sketch names it, its write did not write it, and it
   * is not locked
   */
  isMoving(id: string): boolean;
  /** The features a sketch draws moved (`isMoving`), read as a set when it is asked */
  readonly moving: ReadonlySet<string>;
  /**
   * The features a sketch of vertices draws with vertices placed (not written, not locked), each
   * once, read when they are iterated: where they are drawn, the spatial index of the document
   * may not find them
   */
  placed(): Iterable<string>;
  /**
   * Tells `listener` the features whose drawing a sketch changed, and whether their shapes may
   * have changed (the number of their positions)
   */
  subscribe(listener: (features: Iterable<string>, reshaped: boolean) => void): () => void;
  /**
   * Reads a change of the document, once the sketches have read what their writes wrote in it
   * (`connectSketchWrites` calls both, in this order): the features a sketch names whose locks it
   * may have changed are told, but those the write of a sketch wrote, which the change itself
   * tells
   */
  readChange(change: StoreChange): void;
}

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
  /** Whether a feature is locked: by itself, by its group or by its layer */
  readonly isFeatureLocked: (feature: Feature) => boolean;
  /** The reference of the row of a feature (undefined for none) */
  readonly rowOf: (id: string) => number | undefined;
  /** The features of groups or of layers, read from the document */
  readonly membersOf: SketchMembers;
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
 * A shape moved by an operation with the built-in computation: the positions moved, and the
 * fields the write would write with their values after
 */
interface Moved {
  /** Whether the positions moved */
  readonly moved: boolean;
  /** The keys of the fields whose values change, and their values after */
  readonly keys: readonly string[];
  readonly values: readonly number[];
}

/**
 * Moves the positions of `coords` (`stride` values each) of a feature by an operation, in place,
 * with the values of its fields read by `fieldOf`: what the write would write of it, or null for
 * a feature the write would leave as it is (`coords` is left as it was then)
 */
function moveShape(
  operation: TransformOperation,
  fields: Fields,
  coords: Float64Array,
  stride: number,
  fieldOf: (key: string) => unknown,
  counts: WorkCounts | undefined,
): Moved | null {
  const { input, output } = transformOne(
    applyBuiltInTransform,
    operation,
    fields,
    coords,
    stride,
    fieldOf,
    counts,
  );
  const keys: string[] = [];
  const values: number[] = [];
  const moved = changesAt(fields, 0, input, output, keys, values);
  // What changed (its keys and values) and the result
  countWork(counts, 'objectsCreated', 3);
  if (moved === null) return null;
  coords.set(output.coordinates);
  return { moved, keys, values };
}

/**
 * Writes to `out` the box of the four corners of a box moved by an operation: moved as the
 * positions of a feature of these fields are, and as those of a feature that keeps its shape, so
 * that it holds what is drawn whichever way the type draws a size that changes by `sizeFactor`
 */
function moveBox(
  operation: TransformOperation,
  fields: Fields,
  out: Float64Array,
  counts: WorkCounts | undefined,
): void {
  const corners = [out[0], out[1], out[2], out[1], out[2], out[3], out[0], out[3]];
  const coords = Float64Array.from([...corners, ...corners]);
  const { input, output } = transformArraysOf(
    {
      operationId: 0,
      coordinates: coords,
      valuesPerPosition: 2,
      positionStarts: Int32Array.of(0, 4, 8),
      fields: [fields.uniform ? NO_FIELDS_UNIFORM : NO_FIELDS, NO_FIELDS_UNIFORM],
      fieldOf: () => undefined,
    },
    counts,
  );
  // The corners, their starts and the fields of the two
  countWork(counts, 'objectsCreated', 4);
  applyBuiltInTransform(operation, input, output);
  const moved = output.coordinates;
  out[0] = Number.POSITIVE_INFINITY;
  out[1] = Number.POSITIVE_INFINITY;
  out[2] = Number.NEGATIVE_INFINITY;
  out[3] = Number.NEGATIVE_INFINITY;
  for (let k = 0; k < moved.length; k += 2) {
    if (moved[k] < out[0]) out[0] = moved[k];
    if (moved[k + 1] < out[1]) out[1] = moved[k + 1];
    if (moved[k] > out[2]) out[2] = moved[k];
    if (moved[k + 1] > out[3]) out[3] = moved[k + 1];
  }
}

/** The nested arrays of the positions of a geometry (a position: an array of numbers) */
type Positions = readonly number[] | readonly Positions[];

/** Calls `visit` with every position of nested positions, in order */
function forEachPosition(positions: Positions, visit: (position: readonly number[]) => void): void {
  if (typeof positions[0] === 'number') visit(positions as readonly number[]);
  else for (const child of positions as readonly Positions[]) forEachPosition(child, visit);
}

/** Nested positions with each position given by `map`, in order (`made` counts the arrays) */
function mapPositions(
  positions: Positions,
  map: (position: readonly number[]) => number[],
  made: { count: number },
): Positions {
  made.count++;
  if (typeof positions[0] === 'number') return map(positions as readonly number[]);
  return (positions as readonly Positions[]).map((child) => mapPositions(child, map, made));
}

/**
 * A feature moved by an operation as the write would write it: its geometry, each position moved
 * as a row of it is (its longitude and its latitude; the values past them kept), and the fields
 * of `fields` whose values change set to their values after (the feature itself when the write
 * would leave it as it is)
 */
function movedFeature(
  feature: Feature,
  operation: TransformOperation,
  fields: Fields,
  counts: WorkCounts | undefined,
): Feature {
  const positions = (feature.geometry as { coordinates?: Positions }).coordinates;
  if (!Array.isArray(positions)) return feature;
  let count = 0;
  forEachPosition(positions, () => {
    count++;
  });
  const coords = new Float64Array(count * 2);
  let at = 0;
  forEachPosition(positions, (position) => {
    coords[at++] = position[0];
    coords[at++] = position[1];
  });
  const properties = (feature.properties ?? {}) as Record<string, unknown>;
  const moved = moveShape(
    operation,
    fields,
    coords,
    2,
    (key) => Object.getOwnPropertyDescriptor(properties, key)?.value,
    counts,
  );
  // The positions read
  countWork(counts, 'objectsCreated', 1);
  if (!moved || (!moved.moved && moved.keys.length === 0)) return feature;
  let geometry = feature.geometry;
  if (moved.moved) {
    at = 0;
    const made = { count: 0 };
    const coordinates = mapPositions(
      positions,
      (position) => {
        const out = position.slice();
        out[0] = coords[at++];
        out[1] = coords[at++];
        return out;
      },
      made,
    );
    geometry = { ...feature.geometry, coordinates } as Feature['geometry'];
    countWork(counts, 'objectsCreated', made.count + 1);
  }
  // The feature, and its properties when a field changed
  countWork(counts, 'objectsCreated', moved.keys.length === 0 ? 1 : 2);
  if (moved.keys.length === 0) return { ...feature, geometry };
  let changed: Record<string, unknown> = { ...properties };
  for (let k = 0; k < moved.keys.length; k++) {
    changed = withField(changed, moved.keys[k], moved.values[k]);
  }
  return { ...feature, geometry, properties: changed };
}

/**
 * A feature with vertices placed (`shared/utils/vertex-placements.ts`): its geometry with the
 * vertices placed, or the feature itself when no placement is there
 */
function placedFeature(
  feature: Feature,
  places: readonly VertexPlace[],
  counts: WorkCounts | undefined,
): Feature {
  const geometry = placeVertices(feature.geometry, places);
  if (geometry === feature.geometry) return feature;
  // The feature and its geometry
  countWork(counts, 'objectsCreated', 2);
  return { ...feature, geometry };
}

/**
 * A feature with a patch put over it, as `features.update` would write it
 * (`shared/utils/feature-patch.ts`)
 */
function patchedFeature(feature: Feature, patch: FeaturePatch, counts?: WorkCounts): Feature {
  const updates = patchUpdates(feature, patch);
  // The feature, its values, and the records merged
  countWork(counts, 'objectsCreated', 4);
  return { ...feature, ...updates };
}

/** A feature drawn with how it is drawn (`edit`) */
function drawnFeatureOf(
  feature: Feature,
  edit: DrawnEdit,
  fieldsOf: FieldsResolver,
  counts: WorkCounts | undefined,
): Feature {
  if (edit.kind === 'transform') {
    return movedFeature(feature, edit.operation, fieldsOf(feature.type, feature.id), counts);
  }
  if (edit.kind === 'update') return patchedFeature(feature, edit.patch, counts);
  return placedFeature(feature, edit.places, counts);
}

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
  /** Who is told the features whose drawing changed */
  const listeners = new Set<(features: Iterable<string>, reshaped: boolean) => void>();
  /** Stops listening to the sketches (null while no one listens) */
  let stopListening: (() => void) | null = null;
  /** Changes with every change of the document that may change the locks of what they name */
  let lockChanges = 0;

  /** Tells the listeners the features `features` lists (read anew by each, no copy is made) */
  const told = (features: () => Iterator<string>, reshaped: boolean): void => {
    const ids: Iterable<string> = { [Symbol.iterator]: features };
    for (const listener of listeners) listener(ids, reshaped);
  };

  /**
   * The features a sketch names (and its write did not write) whose locks a change of the
   * document may have changed: every feature it updated (its own lock, or its group or its layer
   * it was moved to or out of), and the features of the groups and of the layers it locked or
   * unlocked
   */
  function* lockedBy(change: StoreChange): IterableIterator<string> {
    for (const { id } of change.features?.updated ?? []) {
      if (sketches.draws(id)) yield id;
    }
    for (const { id, group, previous } of change.groups?.updated ?? []) {
      if (group.locked !== previous.locked) yield* namedOf('group', id);
    }
    for (const { id, layer, previous } of change.layers?.updated ?? []) {
      if (layer.locked !== previous.locked) yield* namedOf('layer', id);
    }
  }

  /** The features of a group or of a layer a sketch names */
  function* namedOf(type: 'group' | 'layer', id: string): IterableIterator<string> {
    const members = deps.membersOf(type, {
      has: (other) => other === id,
      iterate: () => [id][Symbol.iterator](),
    });
    for (const feature of members.iterate()) if (sketches.draws(feature)) yield feature;
  }

  /**
   * Reads a change of the document: the features a sketch names whose locks it may have changed
   * are told. The sketches have read the change first (`connectSketchWrites`), so that the
   * features the write of a sketch wrote in it are drawn as the document holds them, and are not
   * told again
   */
  const readChange = (change: StoreChange): void => {
    if (sketches.empty) return;
    const first = lockedBy(change).next();
    if (first.done) return;
    lockChanges++;
    // A feature drawn with a vertex added has another number of positions locked
    told(() => lockedBy(change), sketches.reshapes);
  };

  /**
   * Tells `listener` the features whose drawing changed: listens to the sketches while someone
   * listens (the changes of the document are given to `readChange`)
   */
  const subscribe = (
    listener: (features: Iterable<string>, reshaped: boolean) => void,
  ): (() => void) => {
    listeners.add(listener);
    stopListening ??= sketches.subscribe((features, reshaped) =>
      told(() => features[Symbol.iterator](), reshaped),
    );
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
  /** The rows of the features the sketches name, so that the others are passed by reference */
  const targetRows = createTargetRows(sketches);

  /**
   * How a row is drawn: moved by the operation of a sketch, or with vertices placed (null for
   * none, and for a locked row)
   */
  const editOfRow = (reader: DrawnRows, group: RowGroup, row: number): DrawnEdit | null => {
    if (sketches.empty) return null;
    const ref = reader.refOf(group, row);
    if (!targetRows.mayName(reader, ref)) return null;
    const id = reader.idOf(ref);
    const edit = id === undefined ? null : sketches.drawnEditOf(id);
    return edit && !isRowLocked(ref) ? edit : null;
  };

  /** How a feature is drawn (null for none, and for a locked feature) */
  const editOfFeature = (feature: Feature): DrawnEdit | null => {
    const edit = sketches.drawnEditOf(feature.id);
    return edit && !isFeatureLocked(feature) ? edit : null;
  };

  /** Whether a sketch draws a feature with vertices placed */
  const isPlaced = (id: string): boolean => {
    if (sketches.empty || !sketches.placesOf(id)) return false;
    const ref = rowOf(id);
    return ref === undefined || !isRowLocked(ref);
  };

  /** Whether a sketch draws a feature moved */
  const isMoving = (id: string): boolean => {
    if (sketches.empty || !sketches.transformOf(id)) return false;
    const ref = rowOf(id);
    return ref === undefined || !isRowLocked(ref);
  };

  /** The fields of the feature of a row */
  const fieldsOfRow = (reader: DrawnRows, group: RowGroup, row: number): Fields =>
    fieldsOf(reader.typeOf(group, row), reader.idOf(reader.refOf(group, row)) ?? '');

  /**
   * A row moved by an operation as the write would write it: its geometry moved (a form of its
   * own) and its fields, or null for a row the write would leave as it is
   */
  const movedRow = (
    reader: DrawnRows,
    group: RowGroup,
    row: number,
    geometry: RowGeometryAt,
    operation: TransformOperation,
  ): { geometry: RowGeometryAt; moved: Moved } | null => {
    const fields = fieldsOfRow(reader, group, row);
    let moved: Moved | null = null;
    const drawn = movedRowGeometry(
      geometry,
      (coords, stride) => {
        moved = moveShape(
          operation,
          fields,
          coords,
          stride,
          (key) => reader.numberOf(group, row, key),
          counts,
        );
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
      what: ROW_WRITE_GEOMETRY,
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

  /** The rows of features as rows whose positions were written, by the layer of their tables */
  const rowWritesOf = (
    reader: DrawnRows,
    features: Iterable<string>,
    reshaped: boolean,
  ): Map<string, InPlaceRowWrite[]> => {
    const out = new Map<string, InPlaceRowWrite[]>();
    countWork(counts, 'objectsCreated', 1);
    for (const id of features) {
      const ref = reader.refOfId(id);
      const place = ref === undefined ? undefined : reader.placeOf(ref);
      if (!place) continue;
      const write = rowWriteOf(reader, place.group, place.row, reshaped);
      if (write) addWrite(out, place.layerId, write);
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
  ): Map<string, InPlaceRowWrite[]> => {
    const out = new Map<string, InPlaceRowWrite[]>();
    countWork(counts, 'objectsCreated', 1);
    for (const group of version.groups ?? []) {
      for (let row = 0; row < group.data.length; row++) {
        if (!editOfRow(reader, group, row)) continue;
        const place = reader.placeOf(reader.refOf(group, row));
        const write = place && rowWriteOf(reader, group, row, sketches.reshapes);
        if (write) addWrite(out, place.layerId, write);
      }
    }
    return out;
  };

  /** The features the sketches name that are drawn moved, each once */
  function* drawnTargets(): IterableIterator<string> {
    for (const id of sketches.targets()) if (isMoving(id)) yield id;
  }

  /** The features the sketches of vertices name that are drawn with vertices placed, each once */
  function* placedTargets(): IterableIterator<string> {
    for (const id of sketches.placedTargets()) if (isPlaced(id)) yield id;
  }

  /** A feature as it is drawn (the same object when no sketch draws it otherwise) */
  function over<F extends Feature | undefined>(feature: F): F {
    if (!feature || sketches.empty) return feature;
    const edit = editOfFeature(feature);
    if (!edit) return feature;
    const kept = drawnFeatures.get(feature);
    if (kept?.revision === revision()) return kept.feature as F;
    const drawn = drawnFeatureOf(feature, edit, fieldsOf, counts);
    drawnFeatures.set(feature, { revision: revision(), feature: drawn });
    return drawn as F;
  }

  /**
   * The number a key of a row drawn with a patch holds: the value the patch gives it (undefined
   * for one removed, or that is not a number), or that of the document for a key it does not give
   */
  const patchedNumberOf = (
    patch: FeaturePatch,
    key: string,
    reader: DrawnRows,
    group: RowGroup,
    row: number,
  ): number | undefined => {
    const given = patch.properties as Record<string, unknown> | undefined;
    const own = given && Object.getOwnPropertyDescriptor(given, key);
    if (!own) return reader.numberOf(group, row, key);
    return typeof own.value === 'number' ? own.value : undefined;
  };

  /**
   * The box of the index of a row drawn with a patch: the box the spatial index gives its feature
   * drawn so (a patch may change its positions, or a value its type sizes it by, such as the
   * radius of a circle)
   */
  const patchedIndexedBox = (
    reader: DrawnRows,
    group: RowGroup,
    row: number,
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

  const rowsAsDrawn = (reader: DrawnRows): DrawnRows => {
    const drawn = Object.create(reader) as DrawnRows;
    /** The listeners of the rows written in place, told the rows whose drawing a sketch changed */
    const rowListeners = new Set<Parameters<DrawnRows['onRowsWritten']>[0]>();
    let stopShapes: (() => void) | null = null;
    const tell = (writes: Map<string, InPlaceRowWrite[]>): void => {
      for (const [layerId, rows] of writes) {
        if (rows.length === 0) continue;
        for (const listener of rowListeners) listener(layerId, rows);
      }
    };
    const overrides: Pick<
      DrawnRows,
      'geometryOf' | 'numberOf' | 'boxOf' | 'indexedBox' | 'onRowsWritten' | 'attachReceiver'
    > = {
      geometryOf(group, row) {
        const geometry = reader.geometryOf(group, row);
        const edit = geometry ? editOfRow(reader, group, row) : null;
        if (!geometry || !edit) return geometry;
        if (edit.kind === 'placeVertices') return placedRowGeometry(geometry, edit.places, counts);
        if (edit.kind === 'update') {
          const patched = edit.patch.geometry;
          return patched ? patchedRowGeometry(geometry, patched, counts) : geometry;
        }
        return movedRow(reader, group, row, geometry, edit.operation)?.geometry ?? geometry;
      },
      // A field the type of the row declares, with its value after when the write would write it;
      // a key a patch gives, with the value it gives
      numberOf(group, row, key) {
        const edit = editOfRow(reader, group, row);
        if (edit?.kind === 'update') return patchedNumberOf(edit.patch, key, reader, group, row);
        const operation = edit?.kind === 'transform' ? edit.operation : null;
        if (!operation || !fieldsOfRow(reader, group, row).keys.includes(key)) {
          return reader.numberOf(group, row, key);
        }
        const geometry = reader.geometryOf(group, row);
        const moved = geometry && movedRow(reader, group, row, geometry, operation)?.moved;
        const at = moved ? moved.keys.indexOf(key) : -1;
        return moved && at >= 0 ? moved.values[at] : reader.numberOf(group, row, key);
      },
      boxOf(group, row, out) {
        if (!editOfRow(reader, group, row)) return reader.boxOf(group, row, out);
        const geometry = drawn.geometryOf(group, row);
        return geometry !== undefined && boxOfGeometry(geometry, out);
      },
      // The box of the index moved as the row is: the box of its four corners moved, so that a
      // row compared with a view by its box is compared where it is drawn
      indexedBox(group, row, out) {
        if (!reader.indexedBox(group, row, out)) return false;
        const edit = editOfRow(reader, group, row);
        if (edit?.kind === 'transform') {
          moveBox(edit.operation, fieldsOfRow(reader, group, row), out, counts);
          return true;
        }
        if (edit?.kind === 'update') return patchedIndexedBox(reader, group, row, out);
        // The box of the index with the positions the vertices are placed at
        for (const { position } of edit?.places ?? []) {
          if (position[0] < out[0]) out[0] = position[0];
          if (position[1] < out[1]) out[1] = position[1];
          if (position[0] > out[2]) out[2] = position[0];
          if (position[1] > out[3]) out[3] = position[1];
        }
        return true;
      },
      onRowsWritten(listener) {
        const stopWrites = reader.onRowsWritten(listener);
        rowListeners.add(listener);
        stopShapes ??= subscribe((features, reshaped) =>
          tell(rowWritesOf(reader, features, reshaped)),
        );
        return () => {
          stopWrites();
          rowListeners.delete(listener);
          if (rowListeners.size > 0) return;
          stopShapes?.();
          stopShapes = null;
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

  return {
    rows(reader) {
      let drawn = readers.get(reader);
      if (!drawn) {
        drawn = rowsAsDrawn(reader);
        readers.set(reader, drawn);
      }
      return drawn;
    },
    over,
    subscribe,
    readChange,
    isMoving,
    moving: setView(isMoving, drawnTargets),
    placed: () => ({ [Symbol.iterator]: placedTargets }),
  };
}
