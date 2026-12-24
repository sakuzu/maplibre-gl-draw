// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rules of the values of the fields of rows (`FeatureRowField`), checked without a Store:
 * `validateRowValues`, which the writes of the built-in Store run before they write anything, so
 * that a value that breaks a rule makes the whole write refused.
 *
 * The values are walked row by row, and in a row field by field (in the order of `fields`), then
 * the geometry, then the deletion: the first value that breaks a rule is the one told. Nothing is
 * made per row: the values of an attribute that holds arrays and objects are walked in place.
 *
 * @internal
 */

import { DrawError } from '../../shared/errors.js';
import type { PositionAxes } from '../../shared/types/model.js';
import {
  axesProblem,
  HEIGHT_AT,
  hasValueAt,
  isSamePosition,
  valuesOfAxes,
} from '../../shared/utils/position-axes.js';
import { NO_GEOMETRY_TYPE } from './geometry-column.js';
import type { FeatureRowField, GeometryColumn, NewRows, RowValues } from './types.js';

/** What `validateRowValues` tells of the first value that breaks a rule */
type RowValuesError = {
  readonly row: number;
  readonly field: FeatureRowField | 'deleted' | 'written';
  readonly reason: string;
} | null;

/** The index of each type of geometry in `GEOMETRY_TYPES` */
const POINT = 0;
const LINE_STRING = 1;
const POLYGON = 2;
const MULTI_POINT = 3;
const MULTI_LINE_STRING = 4;
const MULTI_POLYGON = 5;

/** The start of the fields of the attributes */
const PROPERTY_FIELD = 'properties:';

/** The start of the fields of the keys of the style */
const STYLE_KEY_FIELD = 'style:';

/** The fields of a row that are not keys of the style or attributes */
const PLAIN_FIELDS: ReadonlySet<string> = new Set([
  'type',
  'visible',
  'locked',
  'style',
  'parent',
  'orderKey',
  'sourceKey',
]);

/** The fields a new row is not made without (besides its geometry) */
const NEEDED_FIELDS: readonly FeatureRowField[] = ['type', 'parent', 'orderKey'];

/**
 * The fields of {@link PLAIN_FIELDS} a row may have no value in: a new row has none unless it is
 * given one, and a write of `undefined` takes the value off, as for an attribute
 */
const OPTIONAL_FIELDS: ReadonlySet<string> = new Set(['sourceKey']);

/** The most bytes of a `sourceKey` in UTF-8 */
const MAX_SOURCE_KEY_BYTES = 256;

/** The deepest a value of arrays and objects nests: what a value nested deeper is refused for */
const MAX_DEPTH = 32;

/** Why a string is refused (a lone surrogate has no UTF-8, and is not replaced unseen) */
const LONE_SURROGATE = 'holds a lone surrogate';

/** The error of one value */
function error(
  row: number,
  field: FeatureRowField | 'deleted' | 'written',
  reason: string,
): RowValuesError {
  return { row, field, reason };
}

/**
 * Whether a field is one of a row, and how it is checked: `plain` for the fields of
 * {@link PLAIN_FIELDS}, `style` for a key of the style, `property` for an attribute
 */
export function fieldKind(field: string): 'plain' | 'style' | 'property' | null {
  if (PLAIN_FIELDS.has(field)) return 'plain';
  if (field.startsWith(STYLE_KEY_FIELD) && field.length > STYLE_KEY_FIELD.length) return 'style';
  if (field.startsWith(PROPERTY_FIELD) && field.length > PROPERTY_FIELD.length) return 'property';
  return null;
}

/**
 * Whether a string is well-formed: it holds no lone surrogate (a high surrogate not followed by a
 * low one, or a low one without a high one before it)
 *
 * @internal
 */
export function isWellFormed(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0xd800 || code > 0xdfff) continue;
    if (code > 0xdbff) return false;
    const low = value.charCodeAt(i + 1);
    if (!(low >= 0xdc00 && low <= 0xdfff)) return false;
    i++;
  }
  return true;
}

/**
 * Why a value is not a `sourceKey` (null when it is): a well-formed string of 1 to 256 bytes in
 * UTF-8, counted from its code units without encoding it
 *
 * @internal
 */
export function sourceKeyProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'the key of the source is not a string';
  if (!isWellFormed(value)) return `the key of the source ${LONE_SURROGATE}`;
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    // A surrogate is half of a pair (the string is well-formed), 4 bytes the pair
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code <= 0xdfff ? 2 : 3;
  }
  if (bytes === 0 || bytes > MAX_SOURCE_KEY_BYTES) {
    return `the key of the source has ${bytes} bytes in UTF-8, not 1 to ${MAX_SOURCE_KEY_BYTES}`;
  }
  return null;
}

/**
 * Whether a value is a plain object (made by `{}`, or with no prototype)
 *
 * @internal
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * The style a key of the style is in, as the first of the arrays and objects a value of a key
 * written alone is in: the whole style is one value, nested at most 32 deep with the style itself
 */
const THE_STYLE: Readonly<Record<string, never>> = Object.freeze({});

/**
 * Whether a style is the style `{}`, an object of no key, which the tables hold as no style
 *
 * @internal
 */
export function isEmptyStyle(style: unknown): boolean {
  if (typeof style !== 'object' || style === null) return false;
  for (const _ in style) return false;
  return true;
}

/**
 * Why a style is not one (null when it is): a plain object whose values are values JSON holds, as
 * those of an attribute, the style nested at most 32 deep with itself, every key well-formed
 *
 * @internal
 */
export function styleProblem(style: unknown): string | null {
  if (!isPlainObject(style)) return 'the style is not an object';
  const within: unknown[] = [];
  // A plain object inherits no key it lists
  for (const key in style) {
    if (!isWellFormed(key)) return `a key of the style ${LONE_SURROGATE}`;
    const value = style[key];
    if (value === undefined) return `the key ${JSON.stringify(key)} of the style has no value`;
    within.length = 0;
    within.push(style);
    const problem = jsonProblem(value, within);
    if (problem !== null) return `the key ${JSON.stringify(key)} of the style: ${problem}`;
  }
  return null;
}

/**
 * Why a value of an attribute is not one JSON holds (null when it is): a string, a finite number,
 * a boolean, `null`, or arrays and plain objects of them, nested at most 32 deep, every string of
 * them (the keys included) well-formed
 *
 * @param within - The arrays and objects the value is in, from the value of the attribute: a value
 *   that is in itself is not one JSON holds, and one inside 32 of them nests too deep
 * @internal
 */
export function jsonProblem(value: unknown, within: unknown[]): string | null {
  if (typeof value === 'string') return isWellFormed(value) ? null : `a string ${LONE_SURROGATE}`;
  if (value === null || typeof value === 'boolean') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? null : `${value} is not a finite number`;
  }
  if (typeof value === 'function') return 'a function is not a value JSON holds';
  if (typeof value !== 'object') return `a ${typeof value} is not a value JSON holds`;
  if (within.includes(value)) return 'the value is in itself';
  if (within.length >= MAX_DEPTH) return `the value nests more than ${MAX_DEPTH} deep`;
  if (Array.isArray(value)) {
    within.push(value);
    for (let i = 0; i < value.length; i++) {
      const problem = i in value ? jsonProblem(value[i], within) : `the array has no entry ${i}`;
      if (problem !== null) return problem;
    }
    within.pop();
    return null;
  }
  if (!isPlainObject(value))
    return 'an object that is not a plain object is not a value JSON holds';
  within.push(value);
  for (const key in value) {
    if (!isWellFormed(key)) return `a key of an object ${LONE_SURROGATE}`;
    const item = value[key];
    const problem =
      item === undefined
        ? `the key ${JSON.stringify(key)} has no value`
        : jsonProblem(item, within);
    if (problem !== null) return problem;
  }
  within.pop();
  return null;
}

/**
 * Why a value of a field is not one of the field (null when it is)
 *
 * @param created - Whether the row is a new one: a value `undefined` takes the value of a new
 *   feature then, and a field it is not made without is missing
 */
function valueProblem(
  field: FeatureRowField,
  kind: 'plain' | 'style' | 'property',
  value: unknown,
  created: boolean,
  within: unknown[],
): string | null {
  if (kind === 'property') {
    if (value === undefined) return null;
    within.length = 0;
    return jsonProblem(value, within);
  }
  if (kind === 'style') {
    if (value === undefined) return null;
    within.length = 0;
    within.push(THE_STYLE);
    return jsonProblem(value, within);
  }
  if (value === undefined) {
    if (OPTIONAL_FIELDS.has(field)) return null;
    if (created) return NEEDED_FIELDS.includes(field) ? 'a new row needs it' : null;
    return 'the value is missing';
  }
  if (typeof value === 'string' && !isWellFormed(value)) return `the value ${LONE_SURROGATE}`;
  switch (field) {
    case 'type':
      return typeof value === 'string' && value !== ''
        ? null
        : 'the type is not a non-empty string';
    case 'visible':
    case 'locked':
      return typeof value === 'boolean' ? null : `${field} is not a boolean`;
    case 'style':
      return styleProblem(value);
    case 'parent':
      return typeof value === 'string' && value !== ''
        ? null
        : 'the parent is not the id of a layer or a group';
    case 'orderKey':
      return typeof value === 'string' && value !== ''
        ? null
        : 'the key of the order is not a non-empty string';
    case 'sourceKey':
      return sourceKeyProblem(value);
    default:
      return `${JSON.stringify(field)} is not a field of a row`;
  }
}

/** Whether a value is an array of `Int32Array` */
function isInt32(value: unknown): value is Int32Array {
  return value instanceof Int32Array;
}

/**
 * Why the arrays of a geometry column do not hold the geometries of `rows` rows (null when they
 * do): the starts of the parts, the rings and the positions from 0 and never decreasing, one more
 * entry than what they start, the values of every position (2, 3 or 4 of them; whether they are
 * enough for the axes of a row is a rule of the rows that have a geometry), and an entry of the
 * axes per row, when they are given
 */
function columnProblem(geometry: GeometryColumn, rows: number): string | null {
  const { types, axes, coordinates, partStarts, ringStarts, positionStarts } = geometry;
  if (!(types instanceof Uint8Array) || types.length !== rows) {
    return `the types are not a Uint8Array of ${rows} entries`;
  }
  if (!(coordinates instanceof Float64Array)) return 'the coordinates are not a Float64Array';
  const valuesPerPosition = geometry.valuesPerPosition;
  if (valuesPerPosition !== 2 && valuesPerPosition !== 3 && valuesPerPosition !== 4) {
    return `${String(valuesPerPosition)} is not a number of values of a position (2, 3 or 4)`;
  }
  if (axes !== undefined && (!Array.isArray(axes) || axes.length !== rows)) {
    return `the axes are not an array of ${rows} entries`;
  }
  const levels: Array<[string, unknown, number]> = [
    ['parts', partStarts, rows],
    ['rings', ringStarts, isInt32(partStarts) ? partStarts[partStarts.length - 1] : 0],
    ['positions', positionStarts, isInt32(ringStarts) ? ringStarts[ringStarts.length - 1] : 0],
  ];
  for (const [name, starts, count] of levels) {
    if (!isInt32(starts) || starts.length !== count + 1 || starts[0] !== 0) {
      return `the starts of the ${name} are not an Int32Array of ${count + 1} entries from 0`;
    }
    for (let i = 1; i < starts.length; i++) {
      if (starts[i] < starts[i - 1]) return `the starts of the ${name} decrease at ${i}`;
    }
  }
  const positions = positionStarts[positionStarts.length - 1];
  if (coordinates.length !== positions * valuesPerPosition) {
    return `the coordinates have ${coordinates.length} values for ${positions} positions`;
  }
  return null;
}

/** Whether the first and the last position of a ring are the same, every value of them */
function isClosed(geometry: GeometryColumn, ring: number): boolean {
  const { coordinates, positionStarts, valuesPerPosition: n } = geometry;
  const first = positionStarts[ring];
  const last = positionStarts[ring + 1] - 1;
  if (last < first) return false;
  return isSamePosition(coordinates, first * n, n, coordinates, last * n, n);
}

/**
 * Why a value of a position of a row is not one (null when it is): a finite longitude or latitude,
 * or a height or a measure that is a finite number or not there (NaN), and is not there in a row
 * whose axes do not have it
 *
 * @param place - The place of the value in the position, from 0
 * @internal
 */
export function positionValueProblem(
  value: unknown,
  place: number,
  axes: PositionAxes | undefined,
): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (hasValueAt(axes, place)) return null;
    return place === HEIGHT_AT
      ? 'a position has a height, and the axes do not name one (z)'
      : 'a position has a measure, and the axes do not name one (m)';
  }
  if (place >= HEIGHT_AT && Number.isNaN(value)) return null;
  return 'a position has a value that is not a finite number';
}

/**
 * Why the geometry of one row is not one (null when it is): a type of `GEOMETRY_TYPES` with its
 * parts, rings and positions (a Point one part of one ring of one position, a LineString one part
 * of one ring, a Polygon one part, a MultiPoint parts of one ring of one position, a
 * MultiLineString parts of one ring), its axes and the values of its positions by them, the rings
 * of the polygons closed; a row of none (a new row among them) has no part
 */
function geometryProblem(geometry: GeometryColumn, row: number): string | null {
  const { types, coordinates, partStarts, ringStarts, positionStarts } = geometry;
  const n = geometry.valuesPerPosition;
  const type = types[row];
  const firstPart = partStarts[row];
  const parts = partStarts[row + 1] - firstPart;
  if (type === NO_GEOMETRY_TYPE) return parts === 0 ? null : 'a row without a geometry has parts';
  if (type > MULTI_POLYGON) return `${type} is not the index of a type of geometry`;
  if ((type === POINT || type === LINE_STRING || type === POLYGON) && parts !== 1) {
    return `the geometry has ${parts} parts, its type one`;
  }
  const axes = geometry.axes?.[row];
  if (axes !== undefined) {
    const problem = axesProblem(axes);
    if (problem !== null) return problem;
    if (valuesOfAxes(axes) > n) {
      return `the positions have ${n} values, the axes of the row ${valuesOfAxes(axes)}`;
    }
  }
  // The values of a position any finite number is one of: those before a height nobody named
  const free = axes?.z === undefined ? HEIGHT_AT : valuesOfAxes(axes);
  const single = type === POINT || type === LINE_STRING || type === MULTI_POINT;
  const oneRing = single || type === MULTI_LINE_STRING;
  for (let part = firstPart; part < firstPart + parts; part++) {
    const rings = ringStarts[part + 1] - ringStarts[part];
    if (oneRing && rings !== 1)
      return `the part ${part - firstPart} has ${rings} rings, its type one`;
    for (let ring = ringStarts[part]; ring < ringStarts[part + 1]; ring++) {
      const from = positionStarts[ring];
      const to = positionStarts[ring + 1];
      if ((type === POINT || type === MULTI_POINT) && to - from !== 1) {
        return `a point has ${to - from} positions`;
      }
      for (let at = from * n; at < to * n; at += n) {
        for (let k = 0; k < n; k++) {
          const value = coordinates[at + k];
          if (k < free && Number.isFinite(value)) continue;
          const problem = positionValueProblem(value, k, axes);
          if (problem !== null) return problem;
        }
      }
      if ((type === POLYGON || type === MULTI_POLYGON) && !isClosed(geometry, ring)) {
        return `the ring ${ring - ringStarts[firstPart]} is not closed`;
      }
    }
  }
  return null;
}

/**
 * Why marks of the rows each field of a write is written to (`RowValues.written`) are not marks:
 * not a Map of a `Uint8Array` of one entry per row by a field (null when they are, or are absent)
 */
function marksProblem(written: unknown, rows: number): string | null {
  if (written === undefined) return null;
  if (!(written instanceof Map)) return 'written is not a Map';
  for (const [field, mark] of written as Map<unknown, unknown>) {
    if (typeof field !== 'string') return 'a key of written is not a field';
    if (!(mark instanceof Uint8Array) || mark.length !== rows) {
      return `the marks of ${JSON.stringify(field)} are not a Uint8Array of one entry per row`;
    }
  }
  return null;
}

/**
 * The marks of the rows each field of a write is written to (`RowValues.written`), checked:
 * undefined when every row is written every field
 *
 * @param what - The call the marks are given to, for the message of an error
 * @throws `DrawError` with the code `invalidInput` when they are not a Map of a `Uint8Array` of
 *   one entry per row by a field
 * @internal
 */
export function writtenMarksOf(
  what: string,
  written: unknown,
  rows: number,
): ReadonlyMap<string, Uint8Array> | undefined {
  const problem = marksProblem(written, rows);
  if (problem !== null) throw new DrawError('invalidInput', `${what}: ${problem}`);
  const marks = written as ReadonlyMap<string, Uint8Array> | undefined;
  return marks !== undefined && marks.size > 0 ? marks : undefined;
}

/**
 * Checks values of rows against the rules of their fields ({@link FeatureRowField}) before they
 * are written, without a Store: for a caller that writes values that came from elsewhere (from
 * another program), so that one wrong value does not make a whole write refused. It checks the
 * values themselves (their kinds, the geometries, and the values of their positions by the axes of
 * each row, see {@link GeometryColumn.axes}), not the rows they name nor what
 * depends on the document (a reference that names no row or is given twice, an id in use, a parent
 * that is not there). A field of a row the values do not mark (`RowValues.written`) is not
 * written, and its entry is not checked.
 *
 * @param values - The values, as they would be given to `writeRows` or `createRows`
 * @returns The first value that breaks a rule: the index of its row in the values, its field
 *   (`'deleted'` for the deletion; `'written'`, at row 0, for marks that are not marks of the rows)
 *   and the reason in English, for logs; or `null` when every value keeps the rules
 */
export function validateRowValues(values: RowValues | NewRows): {
  readonly row: number;
  readonly field: FeatureRowField | 'deleted' | 'written';
  readonly reason: string;
} | null {
  if (typeof values !== 'object' || values === null) {
    throw new DrawError('invalidInput', 'validateRowValues: the values are not values of rows');
  }
  const created = 'ids' in values;
  const count = created ? (values as NewRows).ids?.length : (values as RowValues).rows?.length;
  if (typeof count !== 'number') {
    throw new DrawError(
      'invalidInput',
      `validateRowValues: the values have no ${created ? 'ids' : 'rows'}`,
    );
  }
  const { fields, geometry } = values;
  if (!(fields instanceof Map)) {
    throw new DrawError('invalidInput', 'validateRowValues: the fields are not a Map');
  }

  // The fields, their kinds and their values, once
  const names: FeatureRowField[] = [];
  const kinds: Array<'plain' | 'style' | 'property'> = [];
  const columns: Array<readonly unknown[]> = [];
  for (const [field, column] of fields) {
    if (field === 'geometry') {
      return error(0, 'geometry', 'the geometries are given as a GeometryColumn, not as values');
    }
    const kind = typeof field === 'string' ? fieldKind(field) : null;
    if (kind === null) return error(0, field, `${JSON.stringify(field)} is not a field of a row`);
    if (kind !== 'plain' && !isWellFormed(field)) {
      return error(0, field, `the key of the field ${LONE_SURROGATE}`);
    }
    if (!Array.isArray(column) || column.length !== count) {
      return error(0, field, `the field has no array of ${count} values`);
    }
    names.push(field);
    kinds.push(kind);
    columns.push(column);
  }
  if (created) {
    if (geometry === undefined) return error(0, 'geometry', 'new rows need their geometries');
    for (const field of NEEDED_FIELDS) {
      if (!fields.has(field)) return error(0, field, 'a new row needs it');
    }
  }
  if (geometry !== undefined) {
    if (typeof geometry !== 'object' || geometry === null) {
      return error(0, 'geometry', 'the geometries are not a GeometryColumn');
    }
    const problem = columnProblem(geometry, count);
    if (problem !== null) return error(0, 'geometry', problem);
  }
  const deleted = created ? undefined : (values as RowValues).deleted;
  if (deleted !== undefined && (!(deleted instanceof Uint8Array) || deleted.length !== count)) {
    return error(0, 'deleted', `the deletion is not a Uint8Array of ${count} entries`);
  }
  // The rows each field is written to: a row a field is not written to is not checked
  const written = created ? undefined : (values as RowValues).written;
  const marksError = marksProblem(written, count);
  if (marksError !== null) return error(0, 'written', marksError);
  const marks = writtenMarksOf('validateRowValues', written, count);
  const fieldMarks = names.map((name) => marks?.get(name));
  const geometryMarks = marks?.get('geometry');

  // The arrays and objects an attribute is walked in (one for every value)
  const within: unknown[] = [];
  for (let row = 0; row < count; row++) {
    for (let f = 0; f < names.length; f++) {
      if (fieldMarks[f]?.[row] === 0) continue;
      const problem = valueProblem(names[f], kinds[f], columns[f][row], created, within);
      if (problem !== null) return error(row, names[f], problem);
    }
    if (geometry !== undefined && geometryMarks?.[row] !== 0) {
      const problem = geometryProblem(geometry, row);
      if (problem !== null) return error(row, 'geometry', problem);
    }
  }
  return null;
}
