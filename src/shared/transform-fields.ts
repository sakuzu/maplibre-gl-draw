// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The fields of a feature that the moves, rotations and scalings change with its geometry: the
 * one place their rules are kept, for what writes the moves (`operations/bulk-transform.ts`) and
 * for what draws them before they are written (`view/sketch/drawn-shapes.ts`)
 *
 * - The fields of a feature are read from its type: those the definition registered under its
 *   name declares (`FeatureTypeDefinition.transformFields`), or those of the built-in types (the
 *   rotation and the scale of an image, the radius of a circle). A definition that overrides a
 *   built-in type and declares fields gives them to the features it takes (`appliesTo`) in place
 *   of all those of the built-in type; one that declares none leaves those of the built-in type.
 * - A field a type declares and a feature does not hold (or holds as anything but a finite
 *   number) starts from 0 for a rotation and a direction, and from 1 for a size. A feature whose
 *   type declares no such field is given NaN there.
 * - What a computation changed of a feature is what is written: its positions when they moved,
 *   and each field whose value changed; nothing when a value after is not a finite number, a height
 *   or a measure that was not there (NaN) aside, which has to be NaN after too.
 *
 * What reads the definitions registered and the features `appliesTo` is given is passed in by
 * what builds the instance, as functions.
 */

import type { FeatureTypeDefinition, TransformFields } from '../api/extension/feature-type.js';
import type { FeatureSample } from './feature-sample.js';
import { drawPropertyKey } from './properties.js';
import type {
  TransformInput,
  TransformOperation,
  TransformOutput,
  TransformProvider,
} from './types/model.js';
import { HEIGHT_AT, isSameNumber } from './utils/position-axes.js';
import { countWork, type WorkCounts } from './work-counts.js';

/**
 * The definition registered under the name of a type, and whether it overrides a built-in type
 *
 * @internal
 */
export interface RegisteredType {
  readonly definition: FeatureTypeDefinition;
  /** True for a definition that overrides a built-in type (`featureTypes.override`) */
  readonly overrides: boolean;
}

/**
 * The keys of the fields of a feature that an operation changes with its geometry
 *
 * @internal
 */
export interface Fields {
  readonly rotation: string | undefined;
  readonly bearing: string | undefined;
  readonly size: string | undefined;
  readonly uniform: boolean;
  /** The keys of the fields declared (rotation, direction, size, those it has), in that order */
  readonly keys: readonly string[];
}

/** The fields of keys, with the list of their keys made once */
function fieldsOfKeys(
  rotation: string | undefined,
  bearing: string | undefined,
  size: string | undefined,
  uniform: boolean,
): Fields {
  const keys: string[] = [];
  for (const key of [rotation, bearing, size]) if (key !== undefined) keys.push(key);
  return Object.freeze({ rotation, bearing, size, uniform, keys: Object.freeze(keys) });
}

/**
 * The fields of a feature that declares none, whose positions do not keep its shape
 *
 * @internal
 */
export const NO_FIELDS: Fields = Object.freeze({
  rotation: undefined,
  bearing: undefined,
  size: undefined,
  uniform: false,
  keys: Object.freeze([]),
});

/**
 * The fields of a feature that declares none, whose positions keep its shape
 *
 * @internal
 */
export const NO_FIELDS_UNIFORM: Fields = Object.freeze({ ...NO_FIELDS, uniform: true });

/**
 * Gives the fields of a feature by its type (and, for some, by the feature itself)
 *
 * @internal
 */
export type FieldsResolver = (type: string, id: string) => Fields;

/**
 * Gives the fields of a feature by its type and, for a definition that overrides a built-in type
 * and takes only some of its features (`appliesTo`), by the sample `sampleOf(key)` gives, which is
 * read only then
 *
 * @internal
 */
export type FieldsReader = <K>(
  type: string,
  sampleOf: (key: K) => FeatureSample | undefined,
  key: K,
) => Fields;

/**
 * What the fields of the features are read with
 *
 * @internal
 */
export interface FieldsDeps {
  /** The definition registered under the name of a type, or undefined for none */
  readonly typeOf: (type: string) => RegisteredType | undefined;
  /** The sample of the feature of an ID as the document holds it, which `appliesTo` is given */
  readonly sampleOf: (id: string) => FeatureSample | undefined;
}

/** The value a rotation starts from, for a feature that holds none */
export const ROTATION_START = 0;
/** The value a direction starts from, for a feature that holds none */
export const BEARING_START = 0;
/** The value a size starts from, for a feature that holds none */
export const SIZE_START = 1;

/**
 * Makes the function that reads the fields of the features from their types: the one place
 * their rules are read, for the features of the document and for a feature given as it is. The
 * definitions are read again at every call, so that a type added, overridden or removed
 * meanwhile counts from the next call on
 *
 * @param typeOf - The definition registered under the name of a type, or undefined for none
 * @internal
 */
export function createFieldsReader(
  typeOf: (type: string) => RegisteredType | undefined,
): FieldsReader {
  const none = NO_FIELDS;
  const image = fieldsOfKeys(
    drawPropertyKey('rotation'),
    undefined,
    drawPropertyKey('scale'),
    true,
  );
  const circle = fieldsOfKeys(undefined, undefined, drawPropertyKey('radiusMeters'), true);
  const builtIn = (type: string): Fields =>
    type === 'Image' ? image : type === 'Circle' ? circle : none;
  // One object of fields per declaration, not per feature
  const declared = new WeakMap<TransformFields, Fields>();
  const fromDeclared = (fields: TransformFields): Fields => {
    let known = declared.get(fields);
    if (!known) {
      known = fieldsOfKeys(
        fields.rotationDegreesKey,
        fields.bearingDegreesKey,
        fields.sizeKey,
        fields.isScaledUniformly === true,
      );
      declared.set(fields, known);
    }
    return known;
  };
  return (type, sampleOf, key) => {
    const registered = typeOf(type);
    if (!registered) return builtIn(type);
    const { definition, overrides } = registered;
    const own = definition.transformFields;
    // A custom type has its own fields or none
    if (!overrides) return own ? fromDeclared(own) : none;
    // A definition that overrides a built-in type without fields leaves those of the built-in type
    if (!own) return builtIn(type);
    if (definition.appliesTo) {
      const sample = sampleOf(key);
      if (!sample || definition.appliesTo(sample) === false) return builtIn(type);
    }
    return fromDeclared(own);
  };
}

/**
 * Makes the function that reads the fields of the features of the document from their types
 * (see {@link createFieldsReader}), the sample `appliesTo` is given read by its ID
 *
 * @internal
 */
export function createFieldsResolver(deps: FieldsDeps): FieldsResolver {
  const read = createFieldsReader(deps.typeOf);
  return (type, id) => read(type, deps.sampleOf, id);
}

/**
 * The value of a field of a feature as the computation is given it: its value, or the value it
 * starts from when it holds none (or holds anything but a finite number)
 *
 * @param start - `ROTATION_START`, `BEARING_START` or `SIZE_START`
 * @internal
 */
export function fieldValueOf(value: unknown, start: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : start;
}

/** Whether the numbers of a range of two arrays differ (two that are not there, NaN, do not) */
function differs(a: Float64Array, b: Float64Array, from: number, to: number): boolean {
  for (let k = from; k < to; k++) if (!isSameNumber(a[k], b[k])) return true;
  return false;
}

/**
 * Whether the positions of a range are ones a feature can have after `before`: their longitudes
 * and latitudes finite, and a height or a measure finite where there was one, and not there (NaN)
 * where there was none
 */
function arePositions(
  before: Float64Array,
  after: Float64Array,
  from: number,
  to: number,
  stride: number,
): boolean {
  for (let at = from; at < to; at += stride) {
    if (!Number.isFinite(after[at]) || !Number.isFinite(after[at + 1])) return false;
    for (let k = at + HEIGHT_AT; k < at + stride; k++) {
      if (Number.isNaN(before[k]) ? !Number.isNaN(after[k]) : !Number.isFinite(after[k])) {
        return false;
      }
    }
  }
  return true;
}

/**
 * What a computation changed of feature `i` of its input: whether its positions moved, with the
 * keys of its fields whose values changed and their values after pushed to `keys` and `values`
 * (a field whose value does not change is left as it is, so that a feature without it is not given
 * it for nothing); null when a value after is not one the feature can have (`arePositions`, and a
 * finite number for a field), and the feature is left as it is
 *
 * @param fields - The fields of the feature
 * @internal
 */
export function changesAt(
  fields: Fields,
  i: number,
  input: TransformInput,
  output: TransformOutput,
  keys: string[],
  values: number[],
): boolean | null {
  const stride = input.valuesPerPosition;
  const from = input.positionStarts[i] * stride;
  const to = input.positionStarts[i + 1] * stride;
  if (!arePositions(input.coordinates, output.coordinates, from, to, stride)) return null;
  const field = (
    key: string | undefined,
    before: Float64Array | null,
    after: Float64Array | null,
  ): boolean => {
    if (key === undefined || !before || !after) return true;
    const value = after[i];
    if (!Number.isFinite(value)) return false;
    if (value !== before[i]) {
      keys.push(key);
      values.push(value);
    }
    return true;
  };
  if (
    !field(fields.rotation, input.rotationDegrees, output.rotationDegrees) ||
    !field(fields.bearing, input.bearingDegrees, output.bearingDegrees) ||
    !field(fields.size, input.size, output.size)
  ) {
    return null;
  }
  return differs(input.coordinates, output.coordinates, from, to);
}

/**
 * `properties` with one key set, as an own key whatever its name
 *
 * @internal
 */
export function withField(
  properties: Record<string, unknown>,
  key: string,
  value: number,
): Record<string, unknown> {
  Object.defineProperty(properties, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return properties;
}

/**
 * The input and the output of a computation
 *
 * @internal
 */
export interface TransformArrays {
  readonly input: TransformInput;
  readonly output: TransformOutput;
}

/**
 * Features as a computation is given them: their positions and the fields of each, with the
 * values of their fields read by `fieldOf`
 *
 * @internal
 */
export interface TransformFeatures {
  readonly operationId: number;
  /** The positions of every feature, one after the other (given to the computation as they are) */
  readonly coordinates: Float64Array;
  readonly valuesPerPosition: number;
  /** Where the positions of each feature start, in positions (one more entry than features) */
  readonly positionStarts: Int32Array;
  /** The fields of each feature */
  readonly fields: readonly Fields[];
  /** The value of a field of a feature, by its place and the key of the field */
  readonly fieldOf: (feature: number, key: string) => unknown;
}

/**
 * The input and the output of a computation of features: the input the write of a move gives
 * them (their positions, the values of their fields from the values they start from, NaN for a
 * field a feature does not declare, a column only when a feature declares the field, and whether
 * each keeps its shape), and the output arrays of the same lengths. What writes calls it with the
 * features of a run of rows, what draws with a feature, and a box with its corners
 *
 * @param counts - The amounts of work, to which the arrays and objects made are added
 * @internal
 */
export function transformArraysOf(
  features: TransformFeatures,
  counts: WorkCounts | undefined,
): TransformArrays {
  const { fields, fieldOf } = features;
  const n = fields.length;
  let made = 3;
  /** The column of one field: its value per feature, the value it starts from, NaN without it */
  const column = (keyOf: (own: Fields) => string | undefined, start: number) => {
    let declared = false;
    for (let i = 0; i < n && !declared; i++) declared = keyOf(fields[i]) !== undefined;
    if (!declared) return null;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const key = keyOf(fields[i]);
      out[i] = key === undefined ? Number.NaN : fieldValueOf(fieldOf(i, key), start);
    }
    made += 2;
    return out;
  };
  const rotationDegrees = column((own) => own.rotation, ROTATION_START);
  const bearingDegrees = column((own) => own.bearing, BEARING_START);
  const size = column((own) => own.size, SIZE_START);
  let isScaledUniformly: Uint8Array | null = null;
  if (fields.some((own) => own.uniform)) {
    isScaledUniformly = new Uint8Array(n);
    for (let i = 0; i < n; i++) isScaledUniformly[i] = fields[i].uniform ? 1 : 0;
    made += 1;
  }
  const input: TransformInput = {
    operationId: features.operationId,
    featureCount: n,
    coordinates: features.coordinates,
    valuesPerPosition: features.valuesPerPosition,
    positionStarts: features.positionStarts,
    rotationDegrees,
    bearingDegrees,
    size,
    isScaledUniformly,
  };
  const like = (values: Float64Array | null) => (values ? new Float64Array(values.length) : null);
  const output: TransformOutput = {
    coordinates: new Float64Array(features.coordinates.length),
    rotationDegrees: like(rotationDegrees),
    bearingDegrees: like(bearingDegrees),
    size: like(size),
  };
  // The input, the output and its positions, two arrays per column, whether each keeps its shape:
  // as many whatever the number of features
  countWork(counts, 'objectsCreated', made);
  return { input, output };
}

/**
 * Computes an operation for one feature with the input the write gives it: its positions
 * (`stride` values each, read and not changed), the values of its fields and whether it keeps
 * its shape; what changed is read with `changesAt(fields, 0, …)`
 *
 * @param apply - The computation
 * @param fieldOf - The value of a field of the feature, by its key
 * @internal
 */
export function transformOne(
  apply: TransformProvider['apply'],
  operation: TransformOperation,
  fields: Fields,
  coordinates: Float64Array,
  stride: number,
  fieldOf: (key: string) => unknown,
  counts: WorkCounts | undefined,
): TransformArrays {
  const arrays = transformArraysOf(
    {
      operationId: 0,
      coordinates,
      valuesPerPosition: stride,
      positionStarts: Int32Array.of(0, coordinates.length / stride),
      fields: [fields],
      fieldOf: (_, key) => fieldOf(key),
    },
    counts,
  );
  // The starts and the list of the fields of the feature
  countWork(counts, 'objectsCreated', 2);
  apply(operation, arrays.input, arrays.output);
  return arrays;
}
