// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The operations on the features selected, and which of them apply.
//
// They are core's (draw.features.union and the rest), which check the features again and throw
// on any they do not take; the interface only offers an operation for types it would take, told
// from how many features of each type there are (a Circle without a radius, which core refuses,
// is not told apart):
//
// - union and intersection: two areas or more (Polygon, MultiPolygon or Circle)
// - difference: two areas or more, the first selected minus the others
// - split: one area and one line (LineString, MultiLineString or Freehand) to cut it along
// - buffer: one feature or more, each a point, a line or an area (not a freehand line, an image
//   or a custom type, which core does not buffer)
//
// The features an operation makes become the selection.

import type { Feature, FeatureType, FeatureTypeCount, IdSet } from '@sakuzu/maplibre-gl-draw';
import { editExisting } from './selected.js';
import type { InspectorDraw, Units } from './types.js';

/** An operation on the features selected */
export type OperationId = 'union' | 'intersection' | 'difference' | 'split' | 'buffer';

/** The operations, in the order they are offered */
export const OPERATION_IDS: readonly OperationId[] = Object.freeze([
  'union',
  'intersection',
  'difference',
  'split',
  'buffer',
]);

const AREAS: ReadonlySet<FeatureType> = new Set(['Polygon', 'MultiPolygon', 'Circle']);
const CUTTING_LINES: ReadonlySet<FeatureType> = new Set([
  'LineString',
  'MultiLineString',
  'Freehand',
]);
const BUFFERABLE: ReadonlySet<FeatureType> = new Set([
  ...AREAS,
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
]);

/** The area and the line of a split, or null when the features are not one of each */
export function splitPair<T extends Pick<Feature, 'type'>>(
  features: readonly T[],
): { area: T; line: T } | null {
  if (features.length !== 2) return null;
  const [a, b] = features;
  if (AREAS.has(a.type) && CUTTING_LINES.has(b.type)) return { area: a, line: b };
  if (AREAS.has(b.type) && CUTTING_LINES.has(a.type)) return { area: b, line: a };
  return null;
}

/**
 * The operations that apply to features, in order
 *
 * @param types - How many features of each type there are
 */
export function applicableOperations(types: readonly FeatureTypeCount[]): OperationId[] {
  const countOf = (set: ReadonlySet<FeatureType>) =>
    types.reduce((sum, { type, count }) => sum + (set.has(type) ? count : 0), 0);
  const count = types.reduce((sum, t) => sum + t.count, 0);
  const areas = countOf(AREAS);
  const out: OperationId[] = [];
  if (count >= 2 && areas === count) out.push('union', 'intersection', 'difference');
  if (count === 2 && areas === 1 && countOf(CUTTING_LINES) === 1) out.push('split');
  if (count >= 1 && countOf(BUFFERABLE) === count) out.push('buffer');
  return out;
}

/** The units of the distance of a buffer */
export type DistanceUnit = 'm' | 'km' | 'ft' | 'mi';

/** The units of the distance offered for a system of units, the first being the default */
export function distanceUnits(units: Units): DistanceUnit[] {
  return units === 'imperial' ? ['ft', 'mi'] : ['m', 'km'];
}

const METERS: Record<DistanceUnit, number> = { m: 1, km: 1000, ft: 0.3048, mi: 1609.344 };

/** A distance in meters */
export function toMeters(value: number, unit: DistanceUnit): number {
  return value * METERS[unit];
}

/**
 * Selects the features an operation made, when it made any. Core gives undefined in the place of one
 * that a listener of the change deleted at once
 */
function selectResults(
  draw: InspectorDraw,
  features: readonly (Feature | undefined)[] | null,
): string[] | null {
  if (!features) return null;
  const ids = features.flatMap((f) => (f ? [f.id] : []));
  if (ids.length > 0) draw.selection.set('feature', ids);
  return ids;
}

/**
 * Runs union, intersection, difference or split on features, and selects what it made
 *
 * @param selected - The features, in the order of the selection (difference subtracts the others
 *   from the first, and is not run without it); one deleted since is left out, and nothing is run
 *   on fewer than two
 * @returns The IDs of the features made (empty when the line did not cut the area), or null when
 *   core refused the operation (read-only, a lock), its result is empty or it was not run
 * @throws `DrawError` of core when the features do not suit the operation
 */
export function runOperation(
  draw: InspectorDraw,
  op: Exclude<OperationId, 'buffer'>,
  selected: IdSet,
): string[] | null {
  const [firstSelected] = selected.iterate();
  const run = (ids: string[]): readonly Feature[] | null => {
    if (ids.length < 2) return null;
    switch (op) {
      case 'union':
        return oneMade(draw.features.union(ids));
      case 'intersection':
        return oneMade(draw.features.intersection(ids));
      case 'difference': {
        const [first, ...rest] = ids;
        // Without the first one there is nothing to subtract the others from
        return first === firstSelected ? oneMade(draw.features.difference(first, rest)) : null;
      }
      case 'split': {
        const pair = splitPair(draw.features.getMany(ids).filter((f) => f !== undefined));
        return pair && draw.features.split(pair.area.id, pair.line.id);
      }
    }
  };
  return selectResults(draw, editExisting(draw, selected, run));
}

/** The feature an operation made, as the features of one that makes several */
function oneMade(feature: Feature | null): Feature[] | null {
  return feature && [feature];
}

/**
 * Makes the buffers of features and selects them
 *
 * @param selected - The features; one deleted since is left out
 * @param distanceMeters - The distance of the outline from the features, in meters
 * @param segments - The segments of a full circle; core's default when left out
 * @returns The IDs of the features made, or null when core refused the operation
 * @throws `DrawError` of core when a feature cannot be buffered or the distance is not finite
 */
export function runBuffer(
  draw: InspectorDraw,
  selected: IdSet,
  distanceMeters: number,
  segments?: number,
): string[] | null {
  const options = segments === undefined ? { distanceMeters } : { distanceMeters, segments };
  const made = editExisting(draw, selected, (ids) => draw.features.buffer(ids, options));
  return selectResults(draw, made);
}
