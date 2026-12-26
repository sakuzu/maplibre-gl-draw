// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The moves, rotations and scalings of any number of features (the bulk edits `translate`,
 * `rotate` and `scale`): what an edit writes to each batch of its features
 *
 * - A batch is read from the rows through the layer as arrays, a run of the rows of one layer at a
 *   time: the positions as the Store gives them, and the fields of rotation, direction and size
 *   of each feature, read with the rules of `shared/transform-fields.ts` (the fields its type
 *   declares, the values they start from, NaN for a field its type does not declare, which is not
 *   written).
 * - The computation (the provider set, or the built-in one) is called once per run with those
 *   arrays, so that it makes no object per feature, with the number of the operation of the edit
 *   in every call.
 * - The values after are written through the layer, feature by feature (`updateFeature`): the
 *   locks, the values before and the writes of the instance are those of every write. A feature
 *   whose values do not change is not written, nor counted; nor is one whose values after are
 *   not all finite numbers, nor one deleted meanwhile. A field is written only when its value
 *   changes, so that a feature without it is not given it for nothing.
 * - A row without a geometry (255) is not written: a move, a rotation and a scaling work from
 *   positions, and it has none, so its fields of rotation, direction and size stay as they are.
 *
 * The rows are read per layer because the Store reads the rows of one layer at a time: the
 * features of one call of the computation are those of one layer, and a height or a measure one of
 * them does not have is NaN in its input. The types of the rows are read with their positions, and the fields their types declare in
 * a second read when there are any.
 */

import type { Geometry, Position } from 'geojson';
import type { EditCounts, EditOptions, FeatureTarget } from '../api/features.js';
import {
  changesAt,
  type Fields,
  type FieldsResolver,
  transformArraysOf,
  withField,
} from '../shared/transform-fields.js';
import type {
  TransformInput,
  TransformOperation,
  TransformOutput,
  TransformProvider,
} from '../shared/types/model.js';
import { valuesOfAxes } from '../shared/utils/position-axes.js';
import { countWork, type WorkCounts } from '../shared/work-counts.js';
import { NO_GEOMETRY_TYPE } from '../store/built-in/geometry-column.js';
import type { FeatureRowField, GeometryColumn } from '../store/built-in/types.js';
import { GEOMETRY_TYPES } from '../store/built-in/types.js';
import type { FeatureValuesRead, InstanceDocument } from '../store/document-access.js';
import type { Feature } from '../store/types.js';
import type { BulkWorkFailure } from './bulk-work.js';

/**
 * What the moves, rotations and scalings read and write
 *
 * @internal
 */
export interface TransformDeps {
  /** The layer over the Store, through which the rows are read as arrays and the features written */
  readonly layer: Pick<
    InstanceDocument,
    'getFeature' | 'readFeatureValues' | 'updateFeature' | 'getTables'
  > &
    Partial<Pick<InstanceDocument, 'markWholeGeometry'>>;
  /** The amounts of work of the Store of the instance, to which the arrays made are added */
  readonly counts: WorkCounts | undefined;
  /** The fields of the features, by their types (the one resolver of the instance) */
  readonly fieldsOf: FieldsResolver;
}

/**
 * What an edit writes to its features several at a time (the shape the bulk edits call)
 *
 * @internal
 */
export interface TransformWork {
  /**
   * Writes the operation to the features, through the layer
   *
   * @param changed - One entry per ID: set to 1 for each feature written, and to 3 for the first
   *   feature the computation threw for
   */
  writeFeatures(ids: readonly string[], changed: Uint8Array): void;
  /** The error the computation threw, after which nothing more is written (undefined for none) */
  outcome(): BulkWorkFailure | undefined;
}

/**
 * What a move, a rotation or a scaling started besides by `features.translate`, `rotate` and
 * `scale` is given besides its target and its operation
 *
 * @internal
 */
export interface TransformStartOptions {
  /** The options of the edit, as `features.translate` takes them */
  readonly edit?: EditOptions;
  /** The number of the operation of the edit, taken before it starts (a new one when left out) */
  readonly operationId?: number;
  /** Whether its first part is written before `start` returns ({@link BulkStartOptions.atOnce}) */
  readonly atOnce?: boolean;
  /** How the center a rotation turns about is decided (a move and a scaling do not read it) */
  readonly rotationCenter: RotationCenterRule;
}

/**
 * How the center a rotation turns about is decided: what the caller means, given as the input of
 * the edit
 *
 * - `'operation'`: the center the operation gives, whatever the target holds then. A drag decides
 *   it when it starts, from the features it started with (`rotationCenterOf` for a single one),
 *   and writes what it showed
 * - `'atWrite'`: decided when the edit is about to write to the target: a target of a single
 *   feature `rotationCenterOf` gives a center turns about it, any other about the center the
 *   operation gives (`features.rotate`, and the rotation of the keys)
 *
 * @internal
 */
export type RotationCenterRule = 'operation' | 'atWrite';

/**
 * Starts the moves, rotations and scalings of features through the implementation of
 * `features.translate`, `rotate` and `scale`: the computation set (or the built-in one), the
 * fields the types declare, the center of the rotation of a single point, and the bulk edits
 *
 * @internal
 */
export interface TransformStarter {
  /**
   * Starts a move, a rotation or a scaling
   *
   * @param read - Gives the operation (a wrong input it throws rejects the promise)
   * @returns What `features.translate` returns
   */
  start(
    target: FeatureTarget,
    read: () => TransformOperation,
    options: TransformStartOptions,
  ): Promise<EditCounts | null>;
  /**
   * The center a rotation of a single feature turns about, the one rule of it: its position when
   * it has a `Point` geometry and a field of rotation, undefined otherwise (the rotation turns
   * about the center it is given). `start` reads it when the edit writes (`'atWrite'`), and a
   * drag when it starts
   */
  rotationCenterOf(featureId: string): Position | undefined;
}

/**
 * The center a rotation of a single feature turns about: the position of that feature when it
 * has a `Point` geometry and a field of rotation, or undefined
 *
 * @param id - The feature, when the target of the edit has one feature only
 * @internal
 */
export function rotationCenterOf(
  deps: TransformDeps,
  id: string | undefined,
): Position | undefined {
  if (id === undefined) return undefined;
  const feature = deps.layer.getFeature(id);
  if (feature?.geometry?.type !== 'Point') return undefined;
  if (deps.fieldsOf(feature.type, id).rotation === undefined) return undefined;
  const [lon, lat] = feature.geometry.coordinates;
  if (typeof lon !== 'number' || typeof lat !== 'number') return undefined;
  return [lon, lat];
}

/** The GeoJSON geometry of one row of a column, with the positions of `coordinates` */
function geometryAt(column: GeometryColumn, coordinates: Float64Array, row: number): Geometry {
  const type = GEOMETRY_TYPES[column.types[row]];
  const { valuesPerPosition, partStarts, ringStarts, positionStarts } = column;
  // The values its own axes take, whatever the number of those of the column
  const values = valuesOfAxes(column.axes?.[row]);
  const positionAt = (index: number): Position => {
    const base = index * valuesPerPosition;
    const position: number[] = new Array(values);
    for (let k = 0; k < values; k++) position[k] = coordinates[base + k];
    return position;
  };
  const parts: Position[][][] = [];
  for (let p = partStarts[row]; p < partStarts[row + 1]; p++) {
    const rings: Position[][] = [];
    for (let r = ringStarts[p]; r < ringStarts[p + 1]; r++) {
      const ring: Position[] = [];
      for (let q = positionStarts[r]; q < positionStarts[r + 1]; q++) ring.push(positionAt(q));
      rings.push(ring);
    }
    parts.push(rings);
  }
  switch (type) {
    case 'Point':
      return { type, coordinates: parts[0]?.[0]?.[0] ?? [] };
    case 'LineString':
      return { type, coordinates: parts[0]?.[0] ?? [] };
    case 'Polygon':
      return { type, coordinates: parts[0] ?? [] };
    case 'MultiPoint':
      return { type, coordinates: parts.map((rings) => rings[0]?.[0] ?? []) };
    case 'MultiLineString':
      return { type, coordinates: parts.map((rings) => rings[0] ?? []) };
    default:
      return { type: 'MultiPolygon', coordinates: parts };
  }
}

/**
 * The arrays of a run of rows of one layer, as the computation takes them: the input, the
 * output to be written, and what each row declares
 *
 * @internal
 */
export interface TransformRun {
  readonly input: TransformInput;
  readonly output: TransformOutput;
  readonly geometry: GeometryColumn;
  /** The fields of each row (one shared object per kind of row) */
  readonly fields: readonly Fields[];
  /** The position among the IDs of the ID of each row */
  readonly indices: Int32Array;
  /** The position among the IDs of the first ID the run did not look at, where the next starts */
  readonly end: number;
}

/**
 * The values of one field for each row of a read, from another read of the same IDs: entry `i`
 * for row `i` of `read`, undefined for a row the other read does not have
 */
function alignedValues(
  read: FeatureValuesRead,
  other: FeatureValuesRead,
  field: FeatureRowField,
): (i: number) => unknown {
  const values = other.values.fields.get(field);
  if (!values) return () => undefined;
  // The two reads have the same rows unless one of them was deleted between them
  const { indices } = read;
  if (other.indices.length === indices.length && other.end === read.end) {
    return (i) => values[i];
  }
  const match = new Int32Array(indices.length).fill(-1);
  let j = 0;
  for (let i = 0; i < indices.length; i++) {
    while (j < other.indices.length && other.indices[j] < indices[i]) j += 1;
    if (j < other.indices.length && other.indices[j] === indices[i]) match[i] = j;
  }
  return (i) => (match[i] < 0 ? undefined : values[match[i]]);
}

/**
 * Reads a run of rows of one layer through the layer, as the arrays of the computation: the
 * rows of the IDs from `start` on, up to the first of another layer
 *
 * @internal
 */
export function readTransformRun(
  deps: TransformDeps,
  ids: readonly string[],
  start: number,
  operationId: number,
): TransformRun {
  const { counts } = deps;
  const read = deps.layer.readFeatureValues(ids, ['type', 'geometry'], start);
  const { indices } = read;
  const types = read.values.fields.get('type') ?? [];
  const n = indices.length;
  const fields: Fields[] = new Array(n);
  const keys = new Set<string>();
  for (let i = 0; i < n; i++) {
    const own = deps.fieldsOf(String(types[i] ?? ''), ids[indices[i]]);
    fields[i] = own;
    for (const key of own.keys) keys.add(key);
  }
  const geometry = read.values.geometry as GeometryColumn;
  // The fields the types declare, read for the same IDs
  const named: FeatureRowField[] = [];
  for (const key of keys) named.push(`properties:${key}`);
  const declared = named.length > 0 ? deps.layer.readFeatureValues(ids, named, start) : undefined;
  // The positions of each row start at the first position of its first ring
  const positionStarts = new Int32Array(n + 1);
  for (let i = 0; i <= n; i++) {
    positionStarts[i] = geometry.positionStarts[geometry.ringStarts[geometry.partStarts[i]]];
  }
  const valuesOf = new Map<string, (i: number) => unknown>();
  for (const key of keys) {
    if (declared) valuesOf.set(key, alignedValues(read, declared, `properties:${key}`));
  }
  const { input, output } = transformArraysOf(
    {
      operationId,
      coordinates: geometry.coordinates,
      valuesPerPosition: geometry.valuesPerPosition,
      positionStarts,
      fields,
      fieldOf: (i, key) => valuesOf.get(key)?.(i),
    },
    counts,
  );
  // The reads, the starts, the fields of the rows, the keys and the readers of their values: as
  // many whatever the number of rows
  countWork(counts, 'objectsCreated', 9 + keys.size);
  return { input, output, geometry, fields, indices, end: read.end };
}

/**
 * Writes the values after of a run, feature by feature, through the layer
 */
function writeRun(
  deps: TransformDeps,
  run: TransformRun,
  ids: readonly string[],
  changed: Uint8Array,
): void {
  const { input, output, geometry, fields, indices } = run;
  for (let i = 0; i < input.featureCount; i++) {
    if (geometry.types[i] === NO_GEOMETRY_TYPE) continue;
    const keys: string[] = [];
    const after: number[] = [];
    const moved = changesAt(fields[i], i, input, output, keys, after);
    if (moved === null || (!moved && keys.length === 0)) continue;
    const id = ids[indices[i]];
    const updates: { -readonly [K in keyof Feature]?: Feature[K] } = {};
    if (moved) updates.geometry = geometryAt(geometry, output.coordinates, i);
    if (keys.length > 0) {
      const feature = deps.layer.getFeature(id);
      if (!feature) continue;
      let properties: Record<string, unknown> = { ...feature.properties };
      for (let k = 0; k < keys.length; k++) properties = withField(properties, keys[k], after[k]);
      updates.properties = properties;
    }
    if (deps.layer.updateFeature(id, updates)) changed[indices[i]] = 1;
  }
}

/**
 * The work of a move, a rotation or a scaling of features: each batch is read as arrays, a run
 * of the rows of one layer at a time, computed by `provider` in one call per run, and written
 * through the layer. An error the computation throws stops the edit (`outcome`), and reaches no
 * other write: the edit may be applied first to a feature that a write of this client touches
 *
 * @param provider - The computation used for the whole edit (the one set when it started, or the
 *   built-in one)
 * @param operation - The operation, as `provider.accepts` took it
 * @param operationId - The number of the operation of the edit, given in every call
 * @internal
 */
export function createTransformWork(
  deps: TransformDeps,
  provider: TransformProvider,
  operation: TransformOperation,
  operationId: number,
): TransformWork {
  let failure: BulkWorkFailure | undefined;
  return {
    writeFeatures(ids, changed) {
      // The change of the part writes whole geometries: what it wrote is taken back whole
      deps.layer.markWholeGeometry?.();
      // A run of the rows of one layer at a time (a row deleted meanwhile is passed over)
      let at = 0;
      while (at < ids.length) {
        const run = readTransformRun(deps, ids, at, operationId);
        at = run.end;
        if (run.input.featureCount === 0) continue;
        try {
          provider.apply(operation, run.input, run.output);
        } catch (error) {
          failure = { error };
          changed[run.indices[0]] = 3;
          return;
        }
        writeRun(deps, run, ids, changed);
      }
    },
    outcome: () => failure,
  };
}
