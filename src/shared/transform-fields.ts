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
 *   and each field whose value changed; nothing when a value after is not a finite number.
 *
 * What reads the definitions registered and the features `appliesTo` is given is passed in by
 * what builds the instance, as functions.
 */

import type { FeatureTypeDefinition, TransformFields } from '../api/extension/feature-type.js';
import { drawPropertyKey } from './properties.js';
import type {
  TransformInput,
  TransformOperation,
  TransformOutput,
  TransformProvider,
} from './types/model.js';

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
}

/**
 * Gives the fields of a feature by its type (and, for some, by the feature itself)
 *
 * @internal
 */
export type FieldsResolver = (type: string, id: string) => Fields;

/**
 * What the fields of the features are read with
 *
 * @internal
 */
export interface FieldsDeps {
  /** The definition registered under the name of a type, or undefined for none */
  readonly typeOf: (type: string) => RegisteredType | undefined;
  /** The feature of an ID as the document holds it, which `appliesTo` is given */
  readonly featureOf: (id: string) => unknown;
}

/** The value a rotation starts from, for a feature that holds none */
export const ROTATION_START = 0;
/** The value a direction starts from, for a feature that holds none */
export const BEARING_START = 0;
/** The value a size starts from, for a feature that holds none */
export const SIZE_START = 1;

/**
 * Makes the function that reads the fields of the features from their types. The definitions
 * are read again at every call, so that a type added, overridden or removed meanwhile counts from
 * the next call on
 *
 * @internal
 */
export function createFieldsResolver(deps: FieldsDeps): FieldsResolver {
  const none: Fields = { rotation: undefined, bearing: undefined, size: undefined, uniform: false };
  const image: Fields = {
    rotation: drawPropertyKey('rotation'),
    bearing: undefined,
    size: drawPropertyKey('scale'),
    uniform: true,
  };
  const circle: Fields = {
    rotation: undefined,
    bearing: undefined,
    size: drawPropertyKey('radiusMeters'),
    uniform: true,
  };
  const builtIn = (type: string): Fields =>
    type === 'Image' ? image : type === 'Circle' ? circle : none;
  // One object of fields per declaration, not per feature
  const declared = new Map<TransformFields, Fields>();
  const fromDeclared = (fields: TransformFields): Fields => {
    let known = declared.get(fields);
    if (!known) {
      known = {
        rotation: fields.rotationDegreesKey,
        bearing: fields.bearingDegreesKey,
        size: fields.sizeKey,
        uniform: fields.isScaledUniformly === true,
      };
      declared.set(fields, known);
    }
    return known;
  };
  return (type, id) => {
    const registered = deps.typeOf(type);
    if (!registered) return builtIn(type);
    const { definition, overrides } = registered;
    const own = definition.transformFields;
    // A custom type has its own fields or none
    if (!overrides) return own ? fromDeclared(own) : none;
    // A definition that overrides a built-in type without fields leaves those of the built-in type
    if (!own) return builtIn(type);
    if (definition.appliesTo) {
      const feature = deps.featureOf(id);
      if (!feature || definition.appliesTo(feature as never) === false) return builtIn(type);
    }
    return fromDeclared(own);
  };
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

/** Whether the numbers of a range of two arrays differ */
function differs(a: Float64Array, b: Float64Array, from: number, to: number): boolean {
  for (let k = from; k < to; k++) if (a[k] !== b[k]) return true;
  return false;
}

/** Whether every number of a range of an array is finite */
function allFinite(values: Float64Array, from: number, to: number): boolean {
  for (let k = from; k < to; k++) if (!Number.isFinite(values[k])) return false;
  return true;
}

/**
 * What a computation changed of feature `i` of its input: whether its positions moved, with the
 * keys of its fields whose values changed and their values after pushed to `keys` and `values`
 * (a field whose value does not change is left as it is, so that a feature without it is not given
 * it for nothing); null when a value after is not a finite number, and the feature is left as it
 * is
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
  if (!allFinite(output.coordinates, from, to)) return null;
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
 * The input and the output of a computation of one feature
 *
 * @internal
 */
export interface OneTransform {
  readonly input: TransformInput;
  readonly output: TransformOutput;
}

/**
 * Computes an operation for one feature with the input the write gives it: its positions, the
 * values of its fields (as the computation is given them, from the values they start from) and
 * whether it keeps its shape. Its positions after are written to `coordinates`; what changed is
 * read with `changesAt(fields, 0, …)`
 *
 * @param apply - The computation
 * @param coordinates - The positions of the feature, `stride` values each (written in place)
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
): OneTransform {
  const valuesOf = (key: string | undefined, start: number): Float64Array | null =>
    key === undefined ? null : Float64Array.of(fieldValueOf(fieldOf(key), start));
  const rotationDegrees = valuesOf(fields.rotation, ROTATION_START);
  const bearingDegrees = valuesOf(fields.bearing, BEARING_START);
  const size = valuesOf(fields.size, SIZE_START);
  const input: TransformInput = {
    operationId: 0,
    featureCount: 1,
    coordinates: coordinates.slice(),
    valuesPerPosition: stride,
    positionStarts: Int32Array.of(0, coordinates.length / stride),
    rotationDegrees,
    bearingDegrees,
    size,
    isScaledUniformly: fields.uniform ? Uint8Array.of(1) : null,
  };
  const like = (values: Float64Array | null) => (values ? new Float64Array(1) : null);
  const output: TransformOutput = {
    coordinates,
    rotationDegrees: like(rotationDegrees),
    bearingDegrees: like(bearingDegrees),
    size: like(size),
  };
  apply(operation, input, output);
  return { input, output };
}
