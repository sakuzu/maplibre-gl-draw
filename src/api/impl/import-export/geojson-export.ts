// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Conversion from the internal Feature to the GeoJSON format + export of a
 * GeoJSON FeatureCollection
 *
 * The conversion is pure: it reads only the features it is given and, for the image of an
 * Image, the function that reads an embedded file. The export of the document puts the
 * features of the Store in their order and converts them with the same functions.
 *
 * The output follows RFC 7946: every position is rounded to GEOJSON_COORDINATE_DECIMALS
 * decimal places, the rings of a polygon follow the right-hand rule (the outer ring
 * counter-clockwise, the holes clockwise) whatever orientation they were drawn in, every
 * longitude is brought into [-180, 180], and the FeatureCollection carries a bbox. A height is
 * written as the third value only when it is one above the ellipsoid of WGS 84, the one the format
 * has a place for (see file-axes.ts for the others and the measures). The stored
 * features are not changed. A feature of a row without a geometry (`NO_GEOMETRY`) is written with
 * the geometry `null`, which RFC 7946 (section 3.2) gives an unlocated feature, and with its type
 * in the featureType marker; the bbox leaves it out.
 *
 * A feature drawn across the antimeridian is stored continuous, with longitudes a little
 * beyond ±180 (170 to 190, say). The export brings each position back by a whole turn and
 * does not cut the geometry at the line (RFC 7946 section 3.1.9 recommends cutting): an edge
 * across the line joins its two ends as they come back (170 to -170), which a reader that
 * does not handle the antimeridian draws the other way round the world. The orientation of a
 * ring is judged before the longitudes are brought back, on the continuous ring.
 */

import {
  normalizeMultiPolygonOrientation,
  normalizePolygonOrientation,
} from '../../../geometry/coordinates.js';
import { DRAW_PROPERTY_PREFIX, getDrawProperty } from '../../../shared/properties.js';
import { documentFeatureOf } from '../../../shared/utils/no-geometry.js';
import { setOwnProperty } from '../../../shared/utils/own-property.js';
import type { DocumentAccess } from '../../../store/document-access.js';
import { listShownFeatures } from '../../../store/local-visibility.js';
import type { Coordinate, DocumentFeature, ExportOptions, FileData } from '../../../store/types.js';
import { GEOJSON_COORDINATE_DECIMALS } from './constants.js';
import {
  COORDINATES_WITH_AXES_KEY,
  type CoordinatesWithAxes,
  coordinatesWithAxes,
  geoJSONCoordinates,
} from './file-axes.js';

/** A position: a longitude, a latitude, and the height and the measure its axes name */
type Position = number[];

/** Reads an embedded file by its ID (undefined when there is no such file) */
export type ReadFile = (id: string) => FileData | undefined;

const COORDINATE_SCALE = 10 ** GEOJSON_COORDINATE_DECIMALS;

/** Rounds one coordinate value to the exported number of decimal places */
function roundValue(value: number): number {
  // `+ 0` turns a -0 produced by the rounding into 0
  return Math.round(value * COORDINATE_SCALE) / COORDINATE_SCALE + 0;
}

/**
 * Brings a longitude into [-180, 180] by whole turns
 *
 * A longitude already in the range, 180 and -180 included, is returned as it is.
 */
function wrapLongitude(lng: number): number {
  if (lng >= -180 && lng <= 180) {
    return lng;
  }
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  // Rounding the turn away can leave a value like 1e-13 off the grid; round it again
  return roundValue(wrapped);
}

function roundPosition(position: Position): Position {
  const lng = roundValue(position[0]);
  const lat = roundValue(position[1]);
  // The height and the measure stay as they are
  return position.length > 2 ? [lng, lat, ...position.slice(2)] : [lng, lat];
}

function wrapPosition(position: Position): Position {
  const lng = wrapLongitude(position[0]);
  return position.length > 2 ? [lng, ...position.slice(1)] : [lng, position[1]];
}

/** Rounds a position and brings its longitude into [-180, 180] */
function exportPosition(position: Position): Position {
  return wrapPosition(roundPosition(position));
}

function exportLine(line: Position[]): Position[] {
  return line.map(exportPosition);
}

function roundLine(line: Position[]): Position[] {
  return line.map(roundPosition);
}

function wrapRings(rings: Position[][]): Position[][] {
  return rings.map((ring) => ring.map(wrapPosition));
}

/**
 * Rounds the rings of a polygon, orients them by the right-hand rule and brings the
 * longitudes into [-180, 180] (in this order, so that the orientation is judged on the
 * continuous ring)
 */
function exportPolygon(rings: Position[][]): Position[][] {
  return wrapRings(normalizePolygonOrientation(rings.map(roundLine) as Coordinate[][]));
}

/**
 * The geometry with its positions as they are exported, each with every value it has: the
 * longitudes and the latitudes rounded, the rings oriented by the right-hand rule and the
 * longitudes brought into [-180, 180] (null for a GeometryCollection, which no feature holds)
 */
function exportGeometry(geometry: GeoJSON.Geometry): GeoJSON.Geometry | null {
  switch (geometry.type) {
    case 'Point':
      return { type: 'Point', coordinates: exportPosition(geometry.coordinates as Position) };
    case 'LineString':
      return { type: 'LineString', coordinates: exportLine(geometry.coordinates as Position[]) };
    case 'Polygon':
      return { type: 'Polygon', coordinates: exportPolygon(geometry.coordinates as Position[][]) };
    case 'MultiPoint':
      return { type: 'MultiPoint', coordinates: exportLine(geometry.coordinates as Position[]) };
    case 'MultiLineString':
      return {
        type: 'MultiLineString',
        coordinates: (geometry.coordinates as Position[][]).map(exportLine),
      };
    case 'MultiPolygon':
      return {
        type: 'MultiPolygon',
        coordinates: normalizeMultiPolygonOrientation(
          (geometry.coordinates as Position[][][]).map(
            (rings) => rings.map(roundLine) as Coordinate[][],
          ),
        ).map(wrapRings),
      };
    default:
      return null;
  }
}

/**
 * The geometry of a feature as it is exported (see `exportGeometry`), with every value of its
 * positions: null for a feature without one (null, or the one a row without one is read with),
 * which is an unlocated feature, and undefined for a geometry GeoJSON export does not hold, which
 * leaves the feature out
 */
function wholeGeometryOf(feature: DocumentFeature): GeoJSON.Geometry | null | undefined {
  const source = documentFeatureOf(feature).geometry;
  if (source === null) return null;
  return exportGeometry(source) ?? undefined;
}

/** The geometry of a feature as GeoJSON writes it */
interface ExportedGeometry {
  /** With the values the format has a place for; null for a feature without a geometry */
  readonly geometry: GeoJSON.Geometry | null;
  /** The value of the key of the whole positions, for a feature with axes */
  readonly whole?: CoordinatesWithAxes;
}

/**
 * The one conversion of a geometry of the exports: undefined for a geometry GeoJSON export does
 * not hold
 */
function convertGeometry(
  feature: DocumentFeature,
  withWhole: boolean,
): ExportedGeometry | undefined {
  const geometry = wholeGeometryOf(feature);
  if (geometry === undefined) return undefined;
  const { axes } = feature;
  if (geometry === null || geometry.type === 'GeometryCollection' || axes == null) {
    return { geometry };
  }
  const coordinates = geoJSONCoordinates(geometry.coordinates, axes);
  return {
    geometry: { type: geometry.type, coordinates } as GeoJSON.Geometry,
    ...(withWhole && { whole: coordinatesWithAxes(geometry.coordinates, axes) }),
  };
}

/**
 * The geometry of a feature as GeoJSON writes it, for the box of `draw.document.stringify`: null
 * for a feature without one, and undefined for one GeoJSON export does not hold
 */
export function exportedGeometryOf(feature: DocumentFeature): GeoJSON.Geometry | null | undefined {
  return convertGeometry(feature, false)?.geometry;
}

/**
 * Converts an internal Feature into a GeoJSON Feature
 *
 * Conforms to docs/reference/data-format.md. The geometry and the properties are written as
 * they are: the values of this library already carry the maplibre-gl-draw: prefix, and name
 * and description are plain keys. Besides:
 *   - the fields of the feature (id, layer, group, visibility, lock, style) are added to the
 *     properties with the maplibre-gl-draw: prefix
 *   - the positions are rounded and the rings oriented (see the top of this file)
 *   - the positions of a feature with axes are written whole under the key of
 *     `COORDINATES_WITH_AXES_KEY` too, as GeoJSON has no place for every height and measure
 *   - a type that is not the type of its geometry is identified by featureType
 *   - a feature without a geometry is written with the geometry null, its type in featureType
 *   - for an Image feature, the image data is embedded as Base64, when `readFile` is given
 *     and finds its file
 *
 * @param readFile - Reads the file of an Image by its ID
 */
export function convertFeatureToGeoJSON(
  feature: DocumentFeature,
  readFile?: ReadFile,
): GeoJSON.Feature<GeoJSON.Geometry | null> | null {
  const properties: Record<string, unknown> = {};

  // Add the properties as they are (the values of this library already carry the prefix).
  // They are defined as own properties so that a `__proto__` key is written out instead of
  // replacing the prototype of the output object.
  for (const [key, value] of Object.entries(feature.properties)) {
    // Positions left in the properties are not those the feature has now
    if (key !== COORDINATES_WITH_AXES_KEY) setOwnProperty(properties, key, value);
  }

  // Add the metadata
  properties[`${DRAW_PROPERTY_PREFIX}id`] = feature.id;
  properties[`${DRAW_PROPERTY_PREFIX}layerId`] = feature.layerId;
  // A feature given from outside a drawing may carry `null` for no group, which is read as
  // undefined at the boundary
  if (feature.groupId != null) {
    properties[`${DRAW_PROPERTY_PREFIX}groupId`] = feature.groupId;
  }
  if (!feature.visible) {
    properties[`${DRAW_PROPERTY_PREFIX}visible`] = false;
  }
  if (feature.locked) {
    properties[`${DRAW_PROPERTY_PREFIX}locked`] = true;
  }
  if (Object.keys(feature.style).length > 0) {
    // A copy, so that changing the output does not change the feature given
    properties[`${DRAW_PROPERTY_PREFIX}style`] = structuredClone(feature.style);
  }

  // A feature without a geometry (null, or the one a row without one is read with) is an
  // unlocated feature
  const exported = convertGeometry(feature, true);
  if (exported === undefined) {
    console.warn(`Unsupported geometry for GeoJSON export: ${feature.geometry?.type}`);
    return null;
  }

  const { geometry, whole } = exported;
  if (whole) properties[COORDINATES_WITH_AXES_KEY] = whole;

  // A type that GeoJSON has no geometry for (Image, Circle, Freehand and custom types) makes
  // the round trip through the featureType marker, which carries the type name as it is (a
  // name such as MyShape keeps its inner capital). The import restores the type from it. A
  // feature without a geometry has no geometry to give its type, so the marker carries it.
  if (geometry === null || feature.type !== geometry.type) {
    properties[`${DRAW_PROPERTY_PREFIX}featureType`] = feature.type;
  }

  // Embed the image data of an Image as Base64
  if (feature.type === 'Image') {
    const imageFileId = getDrawProperty(feature, 'imageFileId');
    const fileData = imageFileId && readFile ? readFile(imageFileId) : undefined;
    if (fileData) {
      properties[`${DRAW_PROPERTY_PREFIX}imageData`] = fileData.dataURL;
      properties[`${DRAW_PROPERTY_PREFIX}imageMimeType`] = fileData.mimeType;
    }
  }

  return {
    type: 'Feature',
    id: feature.id,
    geometry,
    properties,
  };
}

/**
 * Exports the current data as a GeoJSON FeatureCollection
 */
export function exportGeoJSON(
  store: DocumentAccess,
  options?: ExportOptions,
): GeoJSON.FeatureCollection<GeoJSON.Geometry | null> {
  // In addition to the draw order (visible), hidden features are also included at the end
  // of the export. listShownFeatures returns only the visible features, so on its own it
  // would lose visible:false across the GeoJSON round trip. Including the hidden ones
  // preserves it across the round trip.
  const visibleOrdered = listShownFeatures(store);
  const visibleIds = new Set(visibleOrdered.map((f) => f.id));
  const hiddenFeatures = store.listFeatures().filter((f) => !visibleIds.has(f.id));
  let features = [...visibleOrdered, ...hiddenFeatures];

  if (options?.featureIds && options.featureIds.length > 0) {
    const featureIdSet = new Set(options.featureIds);
    features = features.filter((f) => featureIdSet.has(f.id));
  }
  if (options?.layerIds && options.layerIds.length > 0) {
    const layerIdSet = new Set(options.layerIds);
    features = features.filter((f) => layerIdSet.has(f.layerId));
  }

  return convertFeaturesToGeoJSON(features, (id) => store.getFile(id));
}

/**
 * Converts internal Features into a GeoJSON FeatureCollection, in the order given
 *
 * A feature whose geometry cannot be exported is left out. The collection carries the bbox of
 * every exported position, unless no position was exported.
 *
 * @param readFile - Reads the file of an Image by its ID
 */
export function convertFeaturesToGeoJSON(
  features: readonly DocumentFeature[],
  readFile?: ReadFile,
): GeoJSON.FeatureCollection<GeoJSON.Geometry | null> {
  const geoJSONFeatures: GeoJSON.Feature<GeoJSON.Geometry | null>[] = [];
  for (const feature of features) {
    const geoFeature = convertFeatureToGeoJSON(feature, readFile);
    if (geoFeature) {
      geoJSONFeatures.push(geoFeature);
    }
  }

  const bbox = featureCollectionBBox(geoJSONFeatures);
  return {
    type: 'FeatureCollection',
    ...(bbox ? { bbox } : {}),
    features: geoJSONFeatures,
  };
}

/**
 * The bounding box of every exported position (see `BBoxBuilder`)
 *
 * null when no position was exported (a feature without a geometry has none).
 */
function featureCollectionBBox(
  features: GeoJSON.Feature<GeoJSON.Geometry | null>[],
): GeoJSON.BBox | null {
  const box = createBBoxBuilder();
  for (const { geometry } of features) box.add(geometry);
  return box.result();
}

/**
 * The bounding box of exported geometries, added one at a time: the box of the collection of
 * `toGeoJSON` and of `draw.document.stringify`
 *
 * @internal
 */
export interface BBoxBuilder {
  /** Adds the positions of an exported geometry (none for null) */
  add(geometry: GeoJSON.Geometry | null): void;
  /**
   * [west, south, east, north] of the positions added, or [west, south, lowest, east, north,
   * highest] when one of them has a height; null when none was added
   */
  result(): GeoJSON.BBox | null;
}

/**
 * Makes an empty {@link BBoxBuilder}
 *
 * @internal
 */
export function createBBoxBuilder(): BBoxBuilder {
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  let lowest = Number.POSITIVE_INFINITY;
  let highest = Number.NEGATIVE_INFINITY;
  const visit = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    if (typeof value[0] === 'number') {
      const [lng, lat, height] = value as Position;
      if (lng < west) west = lng;
      if (lng > east) east = lng;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
      if (height < lowest) lowest = height;
      if (height > highest) highest = height;
      return;
    }
    for (const item of value) visit(item);
  };
  return {
    add(geometry) {
      if (geometry !== null && geometry.type !== 'GeometryCollection') visit(geometry.coordinates);
    },
    result() {
      if (!(west <= east)) return null;
      return lowest <= highest
        ? [west, south, lowest, east, north, highest]
        : [west, south, east, north];
    },
  };
}
