// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The geometry a feature of a row without one is read with (`Feature.geometry`), and the one rule
 * that tells it
 *
 * A row may have no geometry (255 in the geometries of the `/store` entry). Its feature is read
 * with the Point of no position, which no feature of a row with a geometry has (a Point has one
 * position). It is what core hands out, never what it writes: where core turns a feature back
 * into a row or into a file (a copy, an export), it reads that geometry as none (a row of 255, a
 * GeoJSON geometry `null`), and a write of the features API refuses it as a Point without a
 * position.
 */

import type { Geometry } from 'geojson';

/**
 * The geometry of the feature of a row without one: the Point of no position, frozen and shared
 *
 * @internal
 */
export const NO_GEOMETRY: Geometry = Object.freeze({
  type: 'Point',
  coordinates: Object.freeze([]) as unknown as number[],
});

/**
 * Whether a geometry is the one of the feature of a row without one: a Point of no position
 *
 * @internal
 */
export function isNoGeometry(geometry: Geometry): boolean {
  return geometry.type === 'Point' && geometry.coordinates.length === 0;
}
