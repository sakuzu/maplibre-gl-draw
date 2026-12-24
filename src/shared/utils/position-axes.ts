// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The axes of the positions of a feature past the longitude and the latitude (`PositionAxes`):
 * what its heights are measured from and what its measures are
 *
 * The place of a value in a position says what it is: the third is a height, and the fourth a
 * measure. A feature of a measure and no height has four values, the third NaN. NaN is a value
 * that is not there: two of them are the same value.
 *
 * A pure module, so that a Worker that builds pages runs it as well.
 */

import type { Geometry } from 'geojson';
import type { PositionAxes } from '../types/model.js';

/** The place of the height among the values of a position */
export const HEIGHT_AT = 2;
/** The place of the measure among the values of a position */
export const MEASURE_AT = 3;

/** The name of an axis nobody named: a height, or a measure, of an unknown meaning */
export const UNKNOWN_AXIS = 'unknown';

/** The most bytes the name of an axis has in UTF-8 */
const MAX_NAME_BYTES = 256;

/** The number of values of a position of a feature of these axes: 2, 3 or 4 */
export function valuesOfAxes(axes: PositionAxes | undefined): 2 | 3 | 4 {
  if (axes === undefined) return 2;
  if (axes.m !== undefined) return 4;
  return axes.z !== undefined ? 3 : 2;
}

/** Whether a position of a feature of these axes has a value at a place (0 to 3) */
export function hasValueAt(axes: PositionAxes | undefined, place: number): boolean {
  if (place < HEIGHT_AT) return true;
  return place === HEIGHT_AT ? axes?.z !== undefined : axes?.m !== undefined;
}

/**
 * Which axes there are, as a number: 0 for none, 1 for a height, 2 for a measure, 3 for both.
 * What a geometry is checked for depends on it, and not on the number of values alone: a measure
 * takes four values with a height or without one
 */
export function kindOfAxes(axes: PositionAxes | undefined): number {
  return (axes?.z !== undefined ? 1 : 0) | (axes?.m !== undefined ? 2 : 0);
}

/** Whether two axes are the same, their names included */
export function isSameAxes(a: PositionAxes | undefined, b: PositionAxes | undefined): boolean {
  return a === b || (a?.z === b?.z && a?.m === b?.m);
}

/** Whether two numbers are the same value, two that are not there (NaN) included */
export function isSameNumber(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

/**
 * Whether two positions have the same values, read with the number of values each array holds
 * them with: a value past the number of one of them is not there (NaN)
 *
 * @param at - Where the values of the position start in `a`, `n` of them (`bt` and `m` in `b`)
 */
export function isSamePosition(
  a: ArrayLike<number>,
  at: number,
  n: number,
  b: ArrayLike<number>,
  bt: number,
  m: number,
): boolean {
  if (a[at] !== b[bt] || a[at + 1] !== b[bt + 1]) return false;
  const most = n > m ? n : m;
  for (let k = HEIGHT_AT; k < most; k++) {
    if (!isSameNumber(k < n ? a[at + k] : Number.NaN, k < m ? b[bt + k] : Number.NaN)) return false;
  }
  return true;
}

/** Why the name of an axis is not one (null when it is) */
function nameProblem(axis: 'z' | 'm', name: unknown): string | null {
  if (typeof name !== 'string') return `the name of the axis ${axis} is not a string`;
  let bytes = 0;
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      const low = name.charCodeAt(i + 1);
      if (code > 0xdbff || !(low >= 0xdc00 && low <= 0xdfff)) {
        return `the name of the axis ${axis} holds a lone surrogate`;
      }
      bytes += 4;
      i++;
    } else {
      bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    }
  }
  if (bytes === 0 || bytes > MAX_NAME_BYTES) {
    return `the name of the axis ${axis} has ${bytes} bytes in UTF-8, not 1 to ${MAX_NAME_BYTES}`;
  }
  return null;
}

/**
 * Why a value is not axes (null when it is): an object that names a height (`z`), a measure (`m`)
 * or both, and nothing else, each name a well-formed string of 1 to 256 bytes in UTF-8
 */
export function axesProblem(axes: unknown): string | null {
  if (typeof axes !== 'object' || axes === null || Array.isArray(axes)) {
    return 'the axes are not an object';
  }
  let named = 0;
  for (const key of Object.keys(axes)) {
    if (key !== 'z' && key !== 'm') return `${JSON.stringify(key)} is not an axis (z or m)`;
    const name = (axes as Record<string, unknown>)[key];
    if (name === undefined) continue;
    const problem = nameProblem(key, name);
    if (problem !== null) return problem;
    named++;
  }
  return named === 0 ? 'the axes name neither z nor m' : null;
}

/** Gives the frozen object of axes, the same one for the axes of the same names */
export type SharedAxes = (axes: PositionAxes | undefined) => PositionAxes | undefined;

/**
 * Makes a function that gives one frozen object for the axes of the same names, for the rows of
 * one read or one write: rows next to each other mostly have the same axes, looked at first
 */
export function createSharedAxes(): SharedAxes {
  let lastGiven: PositionAxes | undefined;
  let last: PositionAxes | undefined;
  let byNames: Map<string, PositionAxes> | undefined;
  return (axes) => {
    if (axes === undefined) return undefined;
    if (axes === lastGiven) return last;
    if (last === undefined || !isSameAxes(axes, last)) {
      const { z, m } = axes;
      // A name has no lone surrogate: the character that parts the names is in none
      const key = `${z ?? ''}\ud800${m ?? ''}`;
      byNames ??= new Map();
      let shared = byNames.get(key);
      if (!shared) {
        shared = Object.freeze({ ...(z !== undefined && { z }), ...(m !== undefined && { m }) });
        byNames.set(key, shared);
      }
      last = shared;
    }
    lastGiven = axes;
    return last;
  };
}

/**
 * The field `axes` of a feature, or of a column of geometries, being made: the key is left out
 * when there are none, as what is handed out has it, while the type inside asks for the field to
 * be written, so that a copy made field by field that forgets it does not pass the type check
 */
export function axesField<T>(axes: T | undefined): { readonly axes: T | undefined } {
  return (axes === undefined ? {} : { axes }) as { readonly axes: T | undefined };
}

/**
 * An object just made without the field `axes`, given it when there are some: what `axesField`
 * does, for the features made one after another by the hundred thousand (spreading a field into
 * each took a twentieth of the time of making the rows)
 */
export function withAxes<T extends { readonly axes: PositionAxes | undefined }>(
  made: Omit<T, 'axes'>,
  axes: PositionAxes | undefined,
): T {
  if (axes !== undefined) (made as { axes?: PositionAxes }).axes = axes;
  return made as T;
}

/**
 * The axes a caller gave as a feature holds them: frozen, with no key left undefined (undefined
 * for `null`, and for none)
 */
export function heldAxes(axes: PositionAxes | null | undefined): PositionAxes | undefined {
  if (axes === undefined || axes === null) return undefined;
  const { z, m } = axes;
  if (z === undefined && m === undefined) return undefined;
  return Object.freeze({ ...(z !== undefined && { z }), ...(m !== undefined && { m }) });
}

/** The nested arrays of the positions of a geometry (a position: an array of numbers) */
type Positions = readonly unknown[];

/** The number of values of the first position of the coordinates of a geometry (0 for none) */
export function valuesOfCoordinates(coordinates: unknown): number {
  let at = coordinates;
  while (Array.isArray(at) && Array.isArray(at[0])) at = at[0];
  return Array.isArray(at) ? at.length : 0;
}

/** Whether a position of nested coordinates has a height that is there */
function holdsHeight(positions: Positions): boolean {
  if (!Array.isArray(positions)) return false;
  if (Array.isArray(positions[0])) return (positions as readonly Positions[]).some(holdsHeight);
  return Number.isFinite(positions[HEIGHT_AT]);
}

/**
 * Whether checked coordinates can be written to a feature of these axes: they have as many values,
 * and no height for axes that name none
 */
export function coordinatesFitAxes(coordinates: unknown, axes: PositionAxes | undefined): boolean {
  if (valuesOfCoordinates(coordinates) !== valuesOfAxes(axes)) return false;
  return axes === undefined || axes.z !== undefined || !holdsHeight(coordinates as Positions);
}

/** Whether nested positions hold a `null` */
function holdsNull(positions: Positions): boolean {
  for (const value of positions) {
    if (value === null) return true;
    if (Array.isArray(value) && holdsNull(value)) return true;
  }
  return false;
}

/** Nested positions with NaN in place of each `null` */
function withoutNull(positions: Positions): unknown[] {
  return positions.map((value) =>
    value === null ? Number.NaN : Array.isArray(value) ? withoutNull(value) : value,
  );
}

/**
 * A geometry checked (`describeGeometryProblem`), with the heights and the measures that are not
 * there as NaN: a caller may give them as `null`, as `JSON.stringify` writes them. The geometry
 * itself when it holds none
 */
export function geometryWithNaN(geometry: Geometry): Geometry {
  if (geometry.type === 'GeometryCollection') return geometry;
  if (valuesOfCoordinates(geometry.coordinates) <= HEIGHT_AT) return geometry;
  if (!holdsNull(geometry.coordinates)) return geometry;
  return { ...geometry, coordinates: withoutNull(geometry.coordinates) } as Geometry;
}

/**
 * Coordinates with the longitude and the latitude of each position alone: the coordinates
 * themselves when they have no more
 */
export function lngLatOnly<T>(coordinates: T): T {
  if (valuesOfCoordinates(coordinates) <= HEIGHT_AT) return coordinates;
  const cut = (value: Positions): unknown[] =>
    Array.isArray(value[0]) ? (value as readonly Positions[]).map(cut) : value.slice(0, HEIGHT_AT);
  return cut(coordinates as Positions) as T;
}
