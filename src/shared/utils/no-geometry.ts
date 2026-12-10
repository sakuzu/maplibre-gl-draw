// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The geometry a feature of a row without one is read with (`Feature.geometry`), and the one rule
 * that tells it
 *
 * A row may have no geometry (255 in the geometries of the `/store` entry). Its feature is read
 * with the Point of no position, which no feature of a row with a geometry has (a Point has one
 * position). It is what core hands out, never what it writes: where core turns a feature back
 * into a row (`geometryColumnOf` of `feature-rows.ts`, which a copy goes through) or into a file
 * (`documentFeatureOf`, which both exports go through), it reads that geometry as none (a row of
 * 255, a geometry `null`), and a write of the features API refuses it as a Point without a
 * position.
 */

import type { Geometry } from 'geojson';
import type { DocumentFeature, Feature } from '../types/model.js';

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

/**
 * A feature as a document holds it (the native format and GeoJSON): the geometry `null` for a
 * feature without one, of the geometry `null` or of the one of a row without one
 *
 * @internal
 */
export function documentFeatureOf(feature: Feature | DocumentFeature): DocumentFeature {
  return feature.geometry !== null && isNoGeometry(feature.geometry)
    ? { ...feature, geometry: null }
    : feature;
}
