// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The kinds of the sketches, each read in one place: how a sketch of a kind names its features,
 * whether it may draw shapes of another number of positions, how a feature it names is drawn,
 * and how a row of it is drawn (its geometry, the numbers of its keys, and the box of the index)
 *
 * The sketches (`sketches.ts`) and the shapes as they are drawn (`drawn-shapes.ts`) read a sketch
 * through the kind of its edit (`kindOf`), and branch on the kind nowhere else. A kind holds no
 * state: what it reads of the document is given to it (`RowTools`).
 *
 * - `transform` moves, turns or scales its features as `features.translate`, `rotate` and
 *   `scale` would write them, with the built-in computation
 * - `placeVertices` puts vertices at other positions, or adds them, on the geometry the document
 *   holds (`shared/utils/vertex-placements.ts`)
 * - `update` puts a patch over one feature, as `features.update` would write it
 *   (`shared/utils/feature-patch.ts`)
 *
 * A feature named by sketches of several kinds is drawn with one of each kind (`DrawnEdit`),
 * applied in one order whatever the order they were added in (`STACKED`): the patch over the
 * feature the document holds, then the vertices placed on that (the sketches place none on a
 * feature whose patch gives a geometry), then the moves of earlier sketches being written that
 * have not written it (`stacked-moves.ts`), then the move over all of it, a field moved from the
 * value the patch gives it. A row is drawn so through what each kind reads of the row as the kinds
 * before it draw it (`RowBelow`); a row one kind alone draws reads the document, as it did before
 * the kinds were put together.
 *
 * @internal
 */

import type { FeaturePatch, IdSet } from '../../api/model.js';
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
import { builtInGeometryKind } from '../../shared/utils/coordinates.js';
import { patchUpdates } from '../../shared/utils/feature-patch.js';
import { idSetOfIds } from '../../shared/utils/id-set-view.js';
import { axesField, coordinatesFitAxes } from '../../shared/utils/position-axes.js';
import {
  placeVertices,
  type VertexPlace,
  type VertexPlacement,
} from '../../shared/utils/vertex-placements.js';
import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import {
  type DrawnRows,
  patchedRowGeometry,
  placedRowGeometry,
  ROW_WRITE_GEOMETRY,
  ROW_WRITE_STATE,
  ROW_WRITE_STYLE,
  type RowGeometryAt,
  type RowGroup,
} from '../../store/built-in/drawn-rows.js';
import type { Feature, MadeFeature, PositionAxes, TransformOperation } from '../../store/types.js';
import type { DrawnEdit, Sketch, SketchEdit, SketchTarget } from './sketches.js';

/**
 * A shape moved by an operation with the built-in computation: the positions moved, and the
 * fields the write would write with their values after
 */
export interface Moved {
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
export function moveShape(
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
 * Whether the geometry of a patch fits a feature as it is now: of the kind of geometry of its type
 * (any for a custom type), its positions of the values its axes take, unless the patch gives its
 * axes. A patch of a feature that was not there when its sketch was added was checked without
 * them, so its geometry is drawn only once it fits the feature that came
 *
 * @param axes - The axes of the feature
 */
function patchGeometryFits(
  type: string,
  axes: PositionAxes | undefined,
  patch: FeaturePatch,
): boolean {
  const geometry = patch.geometry as { type?: unknown; coordinates?: unknown } | undefined;
  if (!geometry) return true;
  const kind = builtInGeometryKind(type);
  if (kind !== undefined && geometry.type !== kind) return false;
  return patch.axes !== undefined || coordinatesFitAxes(geometry.coordinates, axes);
}

/** A patch without its geometry when its geometry does not fit the feature (`patchGeometryFits`) */
function fittingPatch(
  type: string,
  axes: PositionAxes | undefined,
  patch: FeaturePatch,
): FeaturePatch {
  if (patchGeometryFits(type, axes, patch)) return patch;
  const { geometry: _geometry, axes: _axes, ...rest } = patch;
  return rest;
}

/**
 * A feature with a patch put over it, as `features.update` would write it
 * (`shared/utils/feature-patch.ts`), the geometry of the patch left out when it does not fit it
 */
function patchedFeature(feature: Feature, given: FeaturePatch, counts?: WorkCounts): Feature {
  const patch = fittingPatch(feature.type, feature.axes, given);
  const updates = patchUpdates(feature, patch);
  // The feature, its values, and the records merged
  countWork(counts, 'objectsCreated', 4);
  const { axes: _axes, ...rest } = { ...feature, ...updates };
  const patched: MadeFeature = {
    ...rest,
    ...axesField('axes' in updates ? updates.axes : feature.axes),
  };
  return patched as Feature;
}

/**
 * The sketches applied to a row, as `Sketches.atRow` reads them
 *
 * @internal
 */
export interface RowSketches {
  /** The sketch of a patch applied (null for none) */
  update: Extract<SketchEdit, { kind: 'update' }> | null;
  /** The sketch that moves it applied (null for none) */
  transform: Sketch | null;
  /** Whether a drag of the select mode added that sketch */
  dragged: boolean;
  /** Whether a sketch of vertices places vertices of it */
  places: boolean;
  /**
   * The set of motion that moves it (0 for none, and when none moves it): that of the sketch that
   * moves it, or the set decided for the moves stacked on it (`stacked-moves.ts`)
   */
  motion: number;
  /**
   * The earlier sketches being written whose moves are stacked under that of `transform`, in the
   * order they were added (none: empty)
   */
  readonly under: Sketch[];
}

/** What a sketch names as it is given: its target, its placements, or the ID of its feature */
export type Given = SketchTarget | readonly VertexPlacement[] | string;

/** What is read of a sketch when it is added: the IDs it names, and its placements by feature */
export interface ReadSketch {
  /** The IDs of the features it names */
  readonly ids: IdSet;
  /** The placements of a sketch of vertices, by their features (null for another sketch) */
  readonly places: ReadonlyMap<string, readonly VertexPlace[]> | null;
}

/** A row of the tables, as the reader of the rows gives it */
export interface RowAt {
  readonly reader: DrawnRows;
  readonly group: RowGroup;
  readonly row: number;
}

/** What the kinds read of a row through the shapes as they are drawn */
export interface RowTools {
  /** The amounts of work of the Store of the instance */
  readonly counts: WorkCounts | undefined;
  /**
   * The objects made to read a row as sketches of several kinds draw it, counted for the tests
   * (`Sketches.stackingWork`; none counted when left out)
   */
  readonly stacking?: { objectsMade: number };
  /** The fields of the feature of a row */
  fieldsOfRow(at: RowAt): Fields;
  /**
   * A row moved by an operation as the write would write it: its geometry and its fields, or null
   * for a row the write would leave as it is
   *
   * @param numberOf - The values of its fields before it is moved (those of the document when
   *   left out)
   */
  movedRow(
    at: RowAt,
    geometry: RowGeometryAt,
    operation: TransformOperation,
    numberOf?: (key: string) => number | undefined,
  ): { geometry: RowGeometryAt; moved: Moved } | null;
  /**
   * Writes the box of the index of a row drawn with a patch to `out`: that of its feature as it is
   * drawn, with every kind applied to it
   */
  patchedIndexedBox(at: RowAt, patch: FeaturePatch, out: Float64Array): boolean;
}

/**
 * What a kind applied to a row reads of the row as the kinds before it draw it: its geometry and
 * the numbers of its keys (those of the document for the first kind, `DOCUMENT`)
 */
interface RowBelow {
  /** Its geometry as the kinds before draw it (undefined for none) */
  geometry(at: RowAt): RowGeometryAt | undefined;
  /** The number a key holds as the kinds before draw it */
  numberOf(at: RowAt, key: string): number | undefined;
}

/** The row as the document holds it, what the first kind applied to it reads */
const DOCUMENT: RowBelow = Object.freeze({
  geometry: ({ reader, group, row }: RowAt) => reader.geometryOf(group, row),
  numberOf: ({ reader, group, row }: RowAt, key: string) => reader.numberOf(group, row, key),
});

/**
 * The values of the fields of a row as the kinds before draw them, for a move (undefined for those
 * of the document, which the move reads itself)
 */
function fieldsBelow(
  at: RowAt,
  below: RowBelow,
): ((key: string) => number | undefined) | undefined {
  return below === DOCUMENT ? undefined : (key) => below.numberOf(at, key);
}

/**
 * A kind of sketch: what is read of its edit, and how what it names is drawn with the value of
 * it applied to a feature (`V`: the patch, the vertices placed, or the operation)
 *
 * @internal
 */
export interface SketchKind<E extends SketchEdit, V> {
  /** What it names as it is given (the same value given again is not read again) */
  given(edit: E): Given;
  /** Whether it may draw shapes of another number of positions */
  reshapes(edit: E): boolean;
  /**
   * What of its rows it may draw otherwise (`ROW_WRITE_GEOMETRY`, `ROW_WRITE_STYLE`,
   * `ROW_WRITE_STATE`): the bits the rows it names are told with when it changes
   */
  what(edit: E): number;
  /** The IDs it names, and its placements */
  read(edit: E): ReadSketch;
  /** Its value in how a feature is drawn (undefined when it is not applied) */
  valueOf(drawn: DrawnEdit): V | undefined;
  /** A feature drawn with it applied (the feature itself when nothing changes) */
  feature(feature: Feature, value: V, fieldsOf: FieldsResolver, counts?: WorkCounts): Feature;
  /** The geometry of a row drawn with it applied over a geometry */
  geometry(
    at: RowAt,
    geometry: RowGeometryAt,
    value: V,
    tools: RowTools,
    below: RowBelow,
  ): RowGeometryAt;
  /** The number a key of a row drawn with it applied holds */
  numberOf(at: RowAt, key: string, value: V, tools: RowTools, below: RowBelow): number | undefined;
  /** Makes the box of the index of a row, read in `out`, the box of the row drawn with it applied */
  indexedBox(at: RowAt, out: Float64Array, value: V, tools: RowTools): boolean;
}

/**
 * The IDs of a target as a set: the set given, or a set of the IDs of an array (the sketches read
 * a target of layers themselves, from the rows of the layers: none here)
 */
function setOf(target: SketchTarget): IdSet {
  if (Array.isArray(target)) return idSetOfIds(target as readonly string[]);
  return typeof (target as Partial<IdSet>).iterate === 'function'
    ? (target as IdSet)
    : idSetOfIds([]);
}

/** The placements of a sketch of vertices by their features */
function placesByFeature(vertices: readonly VertexPlacement[]): Map<string, VertexPlace[]> {
  const out = new Map<string, VertexPlace[]>();
  for (const placement of vertices) {
    const list = out.get(placement.featureId);
    if (list) list.push(placement);
    else out.set(placement.featureId, [placement]);
  }
  return out;
}

/**
 * The number a key of a row drawn with a patch holds: the value the patch gives it (undefined for
 * one removed, or that is not a number), or the one before for a key it does not give
 */
function patchedNumberOf(
  patch: FeaturePatch,
  at: RowAt,
  key: string,
  below: RowBelow,
): number | undefined {
  const given = patch.properties as Record<string, unknown> | undefined;
  const own = given && Object.getOwnPropertyDescriptor(given, key);
  if (!own) return below.numberOf(at, key);
  return typeof own.value === 'number' ? own.value : undefined;
}

type TransformEdit = Extract<SketchEdit, { kind: 'transform' }>;
type PlacementEdit = Extract<SketchEdit, { kind: 'placeVertices' }>;
type UpdateEdit = Extract<SketchEdit, { kind: 'update' }>;

/** A sketch that moves, turns or scales its features */
const TRANSFORM = Object.freeze<SketchKind<TransformEdit, TransformOperation>>({
  given: (edit) => edit.target,
  reshapes: () => false,
  what: () => ROW_WRITE_GEOMETRY,
  // A set given is kept as it is (the features it names are read when it is read); an array is
  // read as a set of its IDs
  read: (edit) => ({ ids: setOf(edit.target), places: null }),
  valueOf: (drawn) => drawn.transform,
  feature: (feature, operation, fieldsOf, counts) =>
    movedFeature(feature, operation, fieldsOf(feature.type, feature.id), counts),
  // The fields moved from their values as the kinds before draw them
  geometry: (at, geometry, operation, tools, below) =>
    tools.movedRow(at, geometry, operation, fieldsBelow(at, below))?.geometry ?? geometry,
  // A field the type of the row declares, with its value after when the write would write it
  numberOf(at, key, operation, tools, below) {
    if (!tools.fieldsOfRow(at).keys.includes(key)) return below.numberOf(at, key);
    const geometry = below.geometry(at);
    const moved =
      geometry && tools.movedRow(at, geometry, operation, fieldsBelow(at, below))?.moved;
    const index = moved ? moved.keys.indexOf(key) : -1;
    return moved && index >= 0 ? moved.values[index] : below.numberOf(at, key);
  },
  // The box of its four corners moved, so that a row compared with a view by its box is compared
  // where it is drawn
  indexedBox(at, out, operation, tools) {
    moveBox(operation, tools.fieldsOfRow(at), out, tools.counts);
    return true;
  },
});

/**
 * The moves of earlier sketches being written stacked under the move of a later one, each applied
 * as `TRANSFORM` applies its operation, in the order they were added
 */
const UNDER = Object.freeze<SketchKind<TransformEdit, readonly TransformOperation[]>>({
  given: (edit) => edit.target,
  reshapes: () => false,
  what: () => ROW_WRITE_GEOMETRY,
  read: TRANSFORM.read,
  valueOf: (drawn) => drawn.under,
  feature(feature, operations, fieldsOf, counts) {
    let out = feature;
    for (const operation of operations) out = TRANSFORM.feature(out, operation, fieldsOf, counts);
    return out;
  },
  geometry(at, geometry, operations, tools, below) {
    let out = geometry;
    let under = below;
    for (const operation of operations) {
      const before = under;
      const moved = TRANSFORM.geometry(at, out, operation, tools, before);
      out = moved;
      under = {
        geometry: () => moved,
        numberOf: (row, key) => TRANSFORM.numberOf(row, key, operation, tools, before),
      };
    }
    return out;
  },
  numberOf(at, key, operations, tools, below) {
    let under = below;
    for (const operation of operations) {
      const before = under;
      under = {
        geometry: (row) => {
          const geometry = before.geometry(row);
          return geometry && TRANSFORM.geometry(row, geometry, operation, tools, before);
        },
        numberOf: (row, name) => TRANSFORM.numberOf(row, name, operation, tools, before),
      };
    }
    return under.numberOf(at, key);
  },
  indexedBox(at, out, operations, tools) {
    for (const operation of operations) TRANSFORM.indexedBox(at, out, operation, tools);
    return true;
  },
});

/** A sketch that places vertices of its features */
const PLACEMENT = Object.freeze<SketchKind<PlacementEdit, readonly VertexPlace[]>>({
  given: (edit) => edit.vertices,
  reshapes: (edit) => edit.vertices.some((placement) => placement.added),
  what: () => ROW_WRITE_GEOMETRY,
  read(edit) {
    const places = placesByFeature(edit.vertices);
    return { ids: idSetOfIds(places.keys()), places };
  },
  valueOf: (drawn) => drawn.places,
  feature: (feature, places, _fieldsOf, counts) => placedFeature(feature, places, counts),
  geometry: (_at, geometry, places, tools) => placedRowGeometry(geometry, places, tools.counts),
  numberOf: (at, key, _places, _tools, below) => below.numberOf(at, key),
  // The box of the index with the positions the vertices are placed at
  indexedBox(_at, out, places) {
    for (const { position } of places) {
      if (position[0] < out[0]) out[0] = position[0];
      if (position[1] < out[1]) out[1] = position[1];
      if (position[0] > out[2]) out[2] = position[0];
      if (position[1] > out[3]) out[3] = position[1];
    }
    return true;
  },
});

/** A sketch that puts a patch over one feature */
const UPDATE = Object.freeze<SketchKind<UpdateEdit, FeaturePatch>>({
  given: (edit) => edit.featureId,
  reshapes: (edit) => edit.patch.geometry !== undefined,
  // Its geometry and its attributes, its look, its visibility and its lock, as the patch gives them
  what: ({ patch }) =>
    (patch.geometry !== undefined || patch.properties !== undefined ? ROW_WRITE_GEOMETRY : 0) |
    (patch.style !== undefined ? ROW_WRITE_STYLE : 0) |
    (patch.visible !== undefined || patch.locked !== undefined ? ROW_WRITE_STATE : 0),
  read(edit) {
    const { featureId } = edit;
    return { ids: idSetOfIds([featureId]), places: null };
  },
  valueOf: (drawn) => drawn.update,
  feature: (feature, patch, _fieldsOf, counts) => patchedFeature(feature, patch, counts),
  // The geometry the patch gives, when it fits the row (`patchGeometryFits`)
  geometry({ reader, group, row }, geometry, patch, tools) {
    const patched = patch.geometry;
    if (!patched) return geometry;
    // The axes of the row, not those its page is read with (the rows beside it may have more)
    const axes = reader.axesOf(group, row);
    if (!patchGeometryFits(reader.typeOf(group, row), axes, patch)) return geometry;
    return patchedRowGeometry(geometry, patched, tools.counts);
  },
  // A key the patch gives, with the value it gives
  numberOf: (at, key, patch, _tools, below) => patchedNumberOf(patch, at, key, below),
  // The box the spatial index gives its feature drawn with every kind applied (a patch may change
  // its positions, or a value its type sizes it by, such as the radius of a circle)
  indexedBox: (at, out, patch, tools) => tools.patchedIndexedBox(at, patch, out),
});

/** A kind, with the value of it applied to a feature */
type AnyKind = SketchKind<SketchEdit, unknown>;

/** The kinds, by the kind of their edits */
const SKETCH_KINDS = {
  transform: TRANSFORM,
  placeVertices: PLACEMENT,
  update: UPDATE,
} as const;

/**
 * The kinds in the order they are applied to a feature: the patch over the feature the document
 * holds, then the vertices placed on it, then the moves stacked under the move, then the move over
 * all of it
 */
const STACKED: readonly AnyKind[] = [UPDATE, PLACEMENT, UNDER, TRANSFORM] as unknown as AnyKind[];

/**
 * The kind of an edit
 *
 * @internal
 */
export function kindOf(edit: Pick<SketchEdit, 'kind'>): SketchKind<SketchEdit, unknown> {
  return SKETCH_KINDS[edit.kind] as unknown as AnyKind;
}

/**
 * A feature drawn with the kinds applied to it, in their order (the feature itself when nothing
 * changes)
 *
 * @internal
 */
export function drawnFeature(
  feature: Feature,
  drawn: DrawnEdit,
  fieldsOf: FieldsResolver,
  counts?: WorkCounts,
): Feature {
  let out = feature;
  for (const kind of STACKED) {
    const value = kind.valueOf(drawn);
    if (value !== undefined) out = kind.feature(out, value, fieldsOf, counts);
  }
  return out;
}

/**
 * What the kind at `level` of `STACKED` reads of a row: the row as the kinds applied before it
 * draw it, the document (`DOCUMENT`) when none is
 */
function belowOf(drawn: DrawnEdit, tools: RowTools, level: number): RowBelow {
  let last = level - 1;
  while (last >= 0 && STACKED[last].valueOf(drawn) === undefined) last--;
  if (last < 0) return DOCUMENT;
  const kind = STACKED[last];
  const value = kind.valueOf(drawn);
  const before = belowOf(drawn, tools, last);
  // The record and its two functions
  if (tools.stacking) tools.stacking.objectsMade += 3;
  return {
    geometry: (at) => {
      const geometry = before.geometry(at);
      return geometry && kind.geometry(at, geometry, value, tools, before);
    },
    numberOf: (at, key) => kind.numberOf(at, key, value, tools, before),
  };
}

/**
 * The geometry of a row drawn with the kinds applied to it, in their order, over its geometry in
 * the document
 *
 * @internal
 */
export function drawnRowGeometry(
  at: RowAt,
  geometry: RowGeometryAt,
  drawn: DrawnEdit,
  tools: RowTools,
): RowGeometryAt {
  let out = geometry;
  let applied = false;
  for (let level = 0; level < STACKED.length; level++) {
    const kind = STACKED[level];
    const value = kind.valueOf(drawn);
    if (value === undefined) continue;
    // The first kind reads the document; a kind after it reads the values the kinds before give
    out = kind.geometry(at, out, value, tools, applied ? belowOf(drawn, tools, level) : DOCUMENT);
    applied = true;
  }
  return out;
}

/**
 * The reads of the rows a sketch changes: what the reader of the rows as drawn makes its own
 *
 * @internal
 */
export type SketchedReads = Pick<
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
>;

/**
 * The number a key of a row drawn with the kinds applied to it holds
 *
 * @internal
 */
export function drawnRowNumber(
  at: RowAt,
  key: string,
  drawn: DrawnEdit,
  tools: RowTools,
): number | undefined {
  // One kind alone applied reads the document, as it did before the kinds were put together
  let only: AnyKind | null = null;
  let value: unknown;
  let applied = 0;
  for (const kind of STACKED) {
    const own = kind.valueOf(drawn);
    if (own === undefined) continue;
    only = kind;
    value = own;
    applied += 1;
  }
  if (!only) return DOCUMENT.numberOf(at, key);
  if (applied === 1) return only.numberOf(at, key, value, tools, DOCUMENT);
  return belowOf(drawn, tools, STACKED.length).numberOf(at, key);
}

/**
 * Makes the box of the index of a row, read in `out`, the box of the row drawn with the kinds
 * applied to it: for a row drawn with a patch, the box of its feature drawn with every kind (which
 * the kinds after it do not move again); otherwise the box with the vertices placed, then moved
 *
 * @internal
 */
export function drawnIndexedBox(
  at: RowAt,
  out: Float64Array,
  drawn: DrawnEdit,
  tools: RowTools,
): boolean {
  if (drawn.update !== undefined) return UPDATE.indexedBox(at, out, drawn.update, tools);
  for (const kind of STACKED) {
    const value = kind.valueOf(drawn);
    if (value !== undefined && !kind.indexedBox(at, out, value, tools)) return false;
  }
  return true;
}
