// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Property helpers
 *
 * Utilities for handling the properties of a feature (feature.properties) in a type-safe way.
 * The values of the library are read and written through the accessors of
 * shared/properties.ts, which own their keys.
 */

import {
  drawProperties,
  getDrawProperty,
  readDrawProperty,
  setDrawProperty,
} from '../properties.js';
import type { Feature, FeatureType, ImageProperties, Layer } from '../types/model.js';

/**
 * Gets the zoom at which the feature was created (`maplibre-gl-draw:createdZoom` in
 * `properties`)
 *
 * The drawing modes record it. Line widths follow the map from that zoom, and an Image is
 * drawn at its size in pixels at that zoom (see {@link FeatureStyle.strokeWidth}).
 *
 * @returns The zoom, or undefined when the feature has none (it then keeps the same width on
 *   the screen)
 */
export function getCreatedZoom(feature: Feature): number | undefined {
  return getDrawProperty(feature, 'createdZoom');
}

/** The types drawn with a line or an outline, whose width a zoom of reference scales */
const STROKED_TYPES: ReadonlySet<FeatureType> = new Set([
  'LineString',
  'MultiLineString',
  'Freehand',
  'Polygon',
  'MultiPolygon',
  'Circle',
]);

/**
 * Whether the zoom of reference of a layer applies to a type: the lines and the areas the library
 * draws, and no other (a point keeps its size on the screen, and an Image its own zoom)
 *
 * @internal
 */
export function takesLayerZoom(type: FeatureType): boolean {
  return STROKED_TYPES.has(type);
}

/**
 * The zoom of reference a layer holds for the widths of its lines and outlines
 * (`maplibre-gl-draw:createdZoom` in `metadata`), undefined for none
 *
 * @internal
 */
export function layerCreatedZoom(layer: Pick<Layer, 'metadata'> | undefined): number | undefined {
  const zoom = readDrawProperty(layer?.metadata, 'createdZoom');
  return Number.isFinite(zoom) ? zoom : undefined;
}

/**
 * The zoom the width of a feature is measured at (see `resolveCreatedZoom` of the public entry)
 *
 * @internal
 */
export function resolveCreatedZoom(
  feature: Pick<Feature, 'type' | 'properties'>,
  layer: Pick<Layer, 'metadata'> | undefined,
): number | undefined {
  const own = getDrawProperty(feature, 'createdZoom');
  if (own !== undefined) return own;
  return takesLayerZoom(feature.type) ? layerCreatedZoom(layer) : undefined;
}

/**
 * The attributes a feature takes from a layer to another: the zoom its width is measured at, when it
 * has it from the first and the other would give it another, so that its width stays (undefined when
 * it takes nothing)
 *
 * @internal
 */
export function zoomTaken(
  feature: Pick<Feature, 'type' | 'properties'>,
  from: Pick<Layer, 'metadata'> | undefined,
  to: Pick<Layer, 'metadata'> | undefined,
): Pick<Feature, 'properties'> | undefined {
  if (!takesLayerZoom(feature.type)) return undefined;
  const createdZoom = layerCreatedZoom(from);
  if (createdZoom === undefined || createdZoom === layerCreatedZoom(to)) return undefined;
  if (getDrawProperty(feature, 'createdZoom') !== undefined) return undefined;
  return { properties: { ...feature.properties, ...drawProperties({ createdZoom }) } };
}

/**
 * Sets the zoom at which a feature was created, in a `properties` object
 *
 * Use it on the properties of a {@link FeatureInput} before it is created, so that the new
 * feature scales with the map from the current zoom like a drawn one.
 */
export function setCreatedZoom(properties: Record<string, unknown>, zoom: number): void {
  setDrawProperty(properties, 'createdZoom', zoom);
}

/**
 * Gets the rotation of the feature in degrees (`maplibre-gl-draw:rotation` in `properties`, 0
 * when unset)
 */
export function getRotation(feature: Feature): number {
  return getDrawProperty(feature, 'rotation') ?? 0;
}

/**
 * Gets the scale of the feature (`maplibre-gl-draw:scale` in `properties`, 1 when unset),
 * which resizing an Image changes
 */
export function getScale(feature: Feature): number {
  return getDrawProperty(feature, 'scale') ?? 1;
}

/**
 * Gets the properties of an Image feature in a type-safe way.
 *
 * It validates and extracts each field from feature.properties (Record<string, unknown>).
 * Use it instead of a dangerous cast such as `as unknown as ImageProperties`.
 */
export function getImageProperties(feature: Feature): ImageProperties {
  return {
    imageFileId: getDrawProperty(feature, 'imageFileId') ?? '',
    imageWidth: getDrawProperty(feature, 'imageWidth') ?? 0,
    imageHeight: getDrawProperty(feature, 'imageHeight') ?? 0,
    createdZoom: getDrawProperty(feature, 'createdZoom') ?? 0,
    rotation: getDrawProperty(feature, 'rotation'),
    scale: getDrawProperty(feature, 'scale'),
  };
}

/**
 * Gets the radius (meters) of a Circle feature. undefined when it is unset or invalid.
 */
export function getCircleRadius(feature: Feature): number | undefined {
  return getDrawProperty(feature, 'radiusMeters');
}

/**
 * Gets the angle (degrees) of the radius handle of a Circle feature. The default is 135
 * (toward the southwest).
 */
export function getRadiusHandleAngle(feature: Feature): number {
  return getDrawProperty(feature, 'radiusHandleAngle') ?? 135;
}
