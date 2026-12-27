// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Conversion from GeoJSON to the internal Feature format + load of a
 * GeoJSON FeatureCollection
 *
 * A Feature of the geometry `null` (an unlocated feature, RFC 7946 section 3.2) is read as a
 * feature without a geometry, which a load writes as a row without one: its type is the one its
 * featureType marker names, whatever it is (there is no geometry to disagree with), and Point
 * when it names none (`typeWithoutGeometry`); an Image of them takes its embedded image as an
 * Image Point does. A Feature without a geometry member is not read.
 */

import type { DrawPropertyName } from '../../../shared/properties.js';
import {
  DRAW_PROPERTY_NAMES,
  DRAW_PROPERTY_PREFIX,
  drawPropertyKey,
  hasDrawProperty,
  setDrawProperty,
} from '../../../shared/properties.js';
import type { AutoNameGenerator } from '../../../shared/utils/name-generator.js';
import { setOwnProperty } from '../../../shared/utils/own-property.js';
import type { DocumentAccess, InstanceDocument } from '../../../store/document-access.js';
import { isCssColor, sanitizeFeatureStyle } from '../../../store/style-validation.js';
import type { Coordinate, Feature, FeatureStyle, FileData } from '../../../store/types.js';
import { DrawError, type DrawErrorCode } from '../../errors.js';
import { atOnce, type CheckSlices, describeValuesProblem } from './check-slices.js';
import type { EmbeddedFileProblem } from './embedded-file.js';
import { isEmbeddedFileProblem, normalizeEmbeddedFile } from './embedded-file.js';
import {
  axesToCheck,
  COORDINATES_WITH_AXES_KEY,
  nameAxes,
  type ReadCoordinates,
  readGeoJSONCoordinates,
} from './file-axes.js';
import { COORDINATE_DEPTH, describeCoordinateProblem } from './geometry-validation.js';
import { foldLegacyImageStyle } from './legacy-image-style.js';
import {
  type ConvertedFeatureResult,
  type GeoJSONImportOptions,
  type KeptState,
  LAYER_DELETED,
  type LoadTally,
  type PreparedLoad,
} from './types.js';

/**
 * Metadata shared by the Features restored from GeoJSON.
 * It groups the Feature fields other than geometry/coordinates.
 */
interface GeoJSONFeatureMeta {
  id: string;
  layerId: string;
  groupId: string | undefined;
  style: Feature['style'];
  visible: boolean;
  locked: boolean;
}

/**
 * Converts a single geometry (Point/LineString/Polygon) into the Feature format
 */
function convertSingleGeometry(
  geometry: GeoJSON.Point | GeoJSON.LineString | GeoJSON.Polygon,
  meta: GeoJSONFeatureMeta,
  userProperties: Record<string, unknown>,
  featureType: unknown,
  fileData: FileData | undefined,
): ConvertedFeatureResult | null {
  // The fields shared besides geometry (id/layerId/groupId/style/visible/locked)
  const base = {
    id: meta.id,
    layerId: meta.layerId,
    groupId: meta.groupId,
    properties: userProperties,
    style: meta.style,
    locked: meta.locked,
    visible: meta.visible,
  };

  switch (geometry.type) {
    case 'Point': {
      const type = resolveFeatureType('Point', featureType);
      return {
        feature: { ...base, type, geometry },
        // The embedded image belongs only to a feature that really is an Image
        fileData: type === 'Image' ? fileData : undefined,
      };
    }

    case 'LineString': {
      // A custom type with a sequence of points (such as an arrow) is written out as a
      // LineString, so restore the original type when the featureType marker is present
      // (this pairs with the default branch on export).
      const type = resolveFeatureType('LineString', featureType);
      return {
        feature: { ...base, type, geometry },
      };
    }

    case 'Polygon':
      // A custom type whose geometry is an area comes back from its marker as the others do
      return {
        feature: {
          ...base,
          type: resolveFeatureType('Polygon', featureType),
          geometry,
        },
      };

    default:
      return null;
  }
}

/**
 * Converts a Multi* geometry into a single Multi feature (the default behavior)
 *
 * The parts are kept as they are instead of being split, so that properties are not
 * duplicated.
 */
function convertMultiGeometry(
  geometry: GeoJSON.MultiPoint | GeoJSON.MultiLineString | GeoJSON.MultiPolygon,
  meta: GeoJSONFeatureMeta,
  userProperties: Record<string, unknown>,
  featureType: unknown,
): ConvertedFeatureResult[] | null {
  if (geometry.coordinates.length === 0) return null;

  return [
    {
      feature: {
        id: meta.id,
        layerId: meta.layerId,
        groupId: meta.groupId,
        properties: userProperties,
        style: meta.style,
        locked: meta.locked,
        visible: meta.visible,
        type: resolveFeatureType(geometry.type, featureType),
        geometry,
      },
    },
  ];
}

/**
 * Flattens the coordinates of a Multi* geometry into individual features
 *
 * A compatibility behavior used only when `flattenMulti: true` is given.
 */
function flattenMultiGeometry<T>(
  coordsArray: T[],
  toGeometry: (coords: T) => GeoJSON.Point | GeoJSON.LineString | GeoJSON.Polygon,
  generateFeatureId: () => string,
  meta: Omit<GeoJSONFeatureMeta, 'id'>,
  userProperties: Record<string, unknown>,
  featureType: unknown,
  fileData: FileData | undefined,
): ConvertedFeatureResult[] | null {
  const results: ConvertedFeatureResult[] = [];
  for (const coords of coordsArray) {
    // Each part of the Multi becomes an individual Feature, so assign it a new ID
    const result = convertSingleGeometry(
      toGeometry(coords),
      { ...meta, id: generateFeatureId() },
      { ...userProperties },
      featureType,
      fileData,
    );
    if (result) results.push(result);
  }
  return results.length > 0 ? results : null;
}

/**
 * Folds the sub-geometries of a GeometryCollection by type
 *
 * A GeometryCollection is not made a first-class feature type; it is gathered into one
 * geometry per type. Sub-geometries of the same kind become a single Multi
 * (a GC of three Polygons becomes one MultiPolygon feature), and even when they are
 * mixed, they grow to at most three features, one per type
 * (MultiPoint / MultiLineString / MultiPolygon). Duplication of the properties is thus
 * held down to those three.
 *
 * A nested GeometryCollection is expanded recursively into the same buckets.
 */
function collectGeometryCollectionParts(
  geometry: GeoJSON.GeometryCollection,
  buckets: {
    points: Coordinate[];
    lines: Coordinate[][];
    polygons: Coordinate[][][];
  },
): void {
  for (const sub of geometry.geometries) {
    switch (sub.type) {
      case 'Point':
        buckets.points.push(sub.coordinates as Coordinate);
        break;
      case 'MultiPoint':
        buckets.points.push(...(sub.coordinates as Coordinate[]));
        break;
      case 'LineString':
        buckets.lines.push(sub.coordinates as Coordinate[]);
        break;
      case 'MultiLineString':
        buckets.lines.push(...(sub.coordinates as Coordinate[][]));
        break;
      case 'Polygon':
        buckets.polygons.push(sub.coordinates as Coordinate[][]);
        break;
      case 'MultiPolygon':
        buckets.polygons.push(...(sub.coordinates as Coordinate[][][]));
        break;
      case 'GeometryCollection':
        collectGeometryCollectionParts(sub, buckets);
        break;
      default:
        // Unreachable: readGeometry rejects every other type before conversion
        break;
    }
  }
}

/**
 * Converts a GeometryCollection into a set of Features folded by type
 */
function convertGeometryCollection(
  geometry: GeoJSON.GeometryCollection,
  meta: Omit<GeoJSONFeatureMeta, 'id'>,
  userProperties: Record<string, unknown>,
  generateFeatureId: () => string,
): ConvertedFeatureResult[] | null {
  const buckets = {
    points: [] as Coordinate[],
    lines: [] as Coordinate[][],
    polygons: [] as Coordinate[][][],
  };
  collectGeometryCollectionParts(geometry, buckets);

  const results: ConvertedFeatureResult[] = [];

  // The folded features multiply out of the original single feature, so a new id is
  // assigned and the properties are copied for each folded feature.
  const push = (
    type: 'MultiPoint' | 'MultiLineString' | 'MultiPolygon',
    coordinates: Coordinate[] | Coordinate[][] | Coordinate[][][],
  ): void => {
    results.push({
      feature: {
        id: generateFeatureId(),
        layerId: meta.layerId,
        groupId: meta.groupId,
        properties: { ...userProperties },
        style: meta.style,
        locked: meta.locked,
        visible: meta.visible,
        type,
        geometry: { type, coordinates } as GeoJSON.Geometry,
      },
    });
  };

  if (buckets.points.length > 0) push('MultiPoint', buckets.points);
  if (buckets.lines.length > 0) push('MultiLineString', buckets.lines);
  if (buckets.polygons.length > 0) push('MultiPolygon', buckets.polygons);

  return results.length > 0 ? results : null;
}

/** The names of the GeoJSON geometry types, lower-cased */
const GEOMETRY_TYPE_NAMES: ReadonlySet<string> = new Set([
  'point',
  'linestring',
  'polygon',
  'multipoint',
  'multilinestring',
  'multipolygon',
  'geometrycollection',
]);

/**
 * Resolves the feature type of a geometry from the featureType marker
 *
 * The marker restores a type that GeoJSON has no geometry for (Image, Circle, Freehand and
 * custom types, whatever their geometry). The export writes the type name as it is, and the
 * marker is read as that exact name: it wins over the kind of the geometry. It is used only
 * when it is a non-empty string, does not name a GeoJSON geometry type (in any letter case),
 * and does not name a built-in type whose coordinates have another shape. Anything else is
 * ignored and the geometry type is kept, so the marker can never pair a built-in type with
 * coordinates of another shape.
 */
function resolveFeatureType(
  geometryType:
    | 'Point'
    | 'LineString'
    | 'Polygon'
    | 'MultiPoint'
    | 'MultiLineString'
    | 'MultiPolygon',
  marker: unknown,
): string {
  if (typeof marker !== 'string' || marker === '') return geometryType;
  if (GEOMETRY_TYPE_NAMES.has(marker.toLowerCase())) return geometryType;
  const expectedDepth = COORDINATE_DEPTH[marker];
  const actualDepth = COORDINATE_DEPTH[geometryType];
  return expectedDepth === undefined || expectedDepth === actualDepth ? marker : geometryType;
}

/**
 * The type of a feature of the geometry `null` from its featureType marker: the type the marker
 * names, whatever it is (there is no geometry to disagree with), a GeoJSON geometry type named
 * in any letter case by its name (a GeometryCollection, which no feature is, as a Point), and a
 * Point when the marker is not a non-empty string
 */
function typeWithoutGeometry(marker: unknown): string {
  if (typeof marker !== 'string' || marker === '') return 'Point';
  const name = marker.toLowerCase();
  if (!GEOMETRY_TYPE_NAMES.has(name)) return marker;
  return [...SUPPORTED_GEOMETRY_TYPES].find((type) => type.toLowerCase() === name) ?? 'Point';
}

/** The keys of `properties` that hold the values of this library */
const LIBRARY_KEYS: ReadonlySet<string> = new Set(
  DRAW_PROPERTY_NAMES.map((name) => drawPropertyKey(name)),
);

/** The values of a Circle that an earlier export wrote without the prefix */
const LEGACY_CIRCLE_PROPERTIES: readonly DrawPropertyName[] = ['radiusMeters', 'radiusHandleAngle'];

/** The geometry types the import converts */
const SUPPORTED_GEOMETRY_TYPES: ReadonlySet<string> = new Set([
  'Point',
  'LineString',
  'Polygon',
  'MultiPoint',
  'MultiLineString',
  'MultiPolygon',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A geometry of the input, checked, with what is known of the axes of its positions */
interface ReadGeometry extends Pick<ReadCoordinates, 'axes' | 'leftOut'> {
  readonly geometry: GeoJSON.Geometry;
}

/**
 * Reads a geometry with the heights and the measures of its positions (`readGeoJSONCoordinates`),
 * or gives the reason it cannot be imported
 *
 * Every geometry of a GeometryCollection must be valid for the GeometryCollection to be imported.
 * The library writes no GeometryCollection, so that the whole positions of one are not read.
 *
 * @param whole - The whole positions the feature has besides its geometry (undefined for none)
 */
function readGeometry(geometry: unknown, whole: unknown): ReadGeometry | string {
  if (geometry === null || geometry === undefined) return 'the geometry is missing';
  if (!isRecord(geometry)) return 'the geometry is not an object';
  const { type } = geometry;
  if (type === 'GeometryCollection') {
    if (!Array.isArray(geometry.geometries)) {
      return 'the GeometryCollection has no geometries array';
    }
    const geometries: GeoJSON.Geometry[] = [];
    let axes: ReadGeometry['axes'];
    let leftOut = whole !== undefined;
    for (const sub of geometry.geometries) {
      const read = readGeometry(sub, undefined);
      if (typeof read === 'string') return `a geometry of the GeometryCollection: ${read}`;
      geometries.push(read.geometry);
      axes ??= read.axes;
      leftOut ||= read.leftOut;
    }
    return { geometry: { type, geometries }, axes, leftOut };
  }
  if (typeof type !== 'string' || !SUPPORTED_GEOMETRY_TYPES.has(type)) {
    return `unsupported geometry type "${String(type)}"`;
  }
  const read = readGeoJSONCoordinates(type, geometry.coordinates, whole);
  const { coordinates, axes, leftOut } = read;
  const problem = describeCoordinateProblem(type, coordinates, axesToCheck(read));
  if (problem) return `the ${type} has ${problem}`;
  return { geometry: { type, coordinates } as GeoJSON.Geometry, axes, leftOut };
}

/**
 * Copies the properties of simplestyle-spec into a FeatureStyle (an import fallback)
 *
 * Plain GeoJSON (the output of a GPS logger or of another tool) does not carry a style
 * with the maplibre-gl-draw: prefix, but it may express colors and line widths through the
 * keys of simplestyle-spec. Only when the round-trip key is absent are these read as the
 * internal style. Keys whose type or form does not match (a color that is not #rgb or
 * #rrggbb, an opacity outside 0-1, a negative width) are silently ignored, and undefined is
 * returned if not a single one could be copied. The original properties are not rewritten,
 * so the simplestyle keys remain as user-defined properties.
 */
function simplestyleToFeatureStyle(
  properties: GeoJSON.GeoJsonProperties,
): FeatureStyle | undefined {
  if (!properties) return undefined;

  const style: FeatureStyle = {};
  let found = false;

  const copyString = (key: string, target: 'strokeColor' | 'fillColor' | 'pointColor'): void => {
    const value = properties[key];
    if (isCssColor(value)) {
      style[target] = value as string;
      found = true;
    }
  };
  const copyNumber = (
    key: string,
    target: 'strokeWidth' | 'strokeOpacity' | 'fillOpacity',
  ): void => {
    const value = properties[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      style[target] = value;
      found = true;
    }
  };

  copyString('stroke', 'strokeColor');
  copyNumber('stroke-width', 'strokeWidth');
  copyNumber('stroke-opacity', 'strokeOpacity');
  copyString('fill', 'fillColor');
  copyNumber('fill-opacity', 'fillOpacity');
  copyString('marker-color', 'pointColor');

  // The numbers are checked against the ranges of FeatureStyle by the same rules as the
  // round-trip style
  return found ? sanitizeFeatureStyle(style) : undefined;
}

/** How a GeoJSON Feature is converted */
export interface GeoJSONConvertOptions {
  /** Whether Multi* geometries are expanded into features with a single geometry */
  flattenMulti?: boolean;
  /**
   * Whether a feature keeps the ID the input gives it, asked for each ID given (a load resolves
   * the collisions when it writes); a feature whose ID is not kept gets a new ID
   */
  keepsId: (id: string) => boolean;
}

/**
 * Converts a GeoJSON Feature into the internal Feature format
 *
 * The geometry is read and validated first, and a feature that cannot be imported is
 * returned as a reason instead of throwing. A Multi* geometry is kept as a Multi feature by
 * default (it is expanded into individual features only when `flattenMulti: true`). A
 * GeometryCollection is folded by type into at most three features. visible/locked/groupId
 * are restored from the properties with the maplibre-gl-draw: prefix. Nothing is written.
 *
 * @param generateId - Makes the IDs of new features and of the files of embedded images
 */
export function convertGeoJSONToFeature(
  geoFeature: unknown,
  layerId: string,
  generateId: () => string,
  options: GeoJSONConvertOptions,
): { results: ConvertedFeatureResult[] } | { reason: string } {
  if (!isRecord(geoFeature)) return { reason: 'the entry is not a GeoJSON Feature object' };
  const rawProperties = geoFeature.properties;
  if (rawProperties !== null && rawProperties !== undefined && !isRecord(rawProperties)) {
    return { reason: 'the properties are not an object' };
  }
  const properties = (rawProperties ?? null) as GeoJSON.GeoJsonProperties;
  if (!('geometry' in geoFeature)) return { reason: 'the feature has no geometry member' };
  // A geometry null is a feature without one (see the head of the file)
  const whole: unknown = properties?.[COORDINATES_WITH_AXES_KEY];
  const read =
    geoFeature.geometry === null
      ? { geometry: null, axes: undefined, leftOut: whole !== undefined }
      : readGeometry(geoFeature.geometry, whole);
  if (typeof read === 'string') return { reason: read };
  const { geometry } = read;

  const flattenMulti = options.flattenMulti === true;

  // An id is a string; a number (allowed for a GeoJSON id) is normalized into its string
  // form, and anything else gets a new id. The prefixed property takes precedence, then the
  // standard id member of the Feature. Whether it collides with existing data is resolved by
  // the caller, which knows the store. The id is taken only for a feature that keeps one
  // (the parts of a flattened Multi and of a GeometryCollection get their own).
  const prefixedId = properties?.[`${DRAW_PROPERTY_PREFIX}id`];
  const rawId =
    prefixedId === undefined || prefixedId === null || prefixedId === ''
      ? geoFeature.id
      : prefixedId;
  const sourceId =
    typeof rawId === 'string' && rawId !== ''
      ? rawId
      : typeof rawId === 'number' && Number.isFinite(rawId)
        ? String(rawId)
        : undefined;
  const takeId = (): string =>
    sourceId !== undefined && options.keepsId(sourceId) ? sourceId : generateId();
  const rawLayerId = properties?.[`${DRAW_PROPERTY_PREFIX}layerId`];
  const featureLayerId = typeof rawLayerId === 'string' && rawLayerId !== '' ? rawLayerId : layerId;
  const rawGroupId = properties?.[`${DRAW_PROPERTY_PREFIX}groupId`];
  const groupId = typeof rawGroupId === 'string' && rawGroupId !== '' ? rawGroupId : undefined;
  // The round-trip style key takes precedence; only when it is absent is the style built
  // from simplestyle-spec (they are not merged). Either way the keys are validated.
  const roundTripStyle = properties?.[`${DRAW_PROPERTY_PREFIX}style`];
  const style: Feature['style'] =
    (roundTripStyle !== undefined && roundTripStyle !== null
      ? sanitizeFeatureStyle(roundTripStyle)
      : simplestyleToFeatureStyle(properties)) ?? {};
  const featureType: unknown = properties?.[`${DRAW_PROPERTY_PREFIX}featureType`];
  // visible is hidden only when it is explicitly false, and locked is treated as locked
  // only when it is explicitly true
  const visible = properties?.[`${DRAW_PROPERTY_PREFIX}visible`] !== false;
  const locked = properties?.[`${DRAW_PROPERTY_PREFIX}locked`] === true;

  // The type of a feature without a geometry, null for one with a geometry
  const typeOfNone = geometry === null ? typeWithoutGeometry(featureType) : null;

  // Extract the embedded image data. It is taken only for a single point, or a feature without
  // a geometry, that really is an Image.
  const imageData = properties?.[`${DRAW_PROPERTY_PREFIX}imageData`] as string | undefined;
  const imageMimeType = properties?.[`${DRAW_PROPERTY_PREFIX}imageMimeType`] as string | undefined;
  const embedsImage =
    Boolean(imageData && imageMimeType) &&
    (geometry === null
      ? typeOfNone === 'Image'
      : geometry.type === 'Point' && resolveFeatureType('Point', featureType) === 'Image');

  // Extract the properties
  // - without a prefix: added as is as a user-defined property
  // - with a prefix and one of this library's own values: added as is
  // - any other prefixed key (id, layerId, style, visible, locked and so on): excluded
  //   (they are handled separately)
  // Keys are defined as own properties so that a `__proto__` key stays an ordinary key.
  const userProperties: Record<string, unknown> = {};
  if (properties) {
    for (const [key, value] of Object.entries(properties)) {
      if (key.startsWith(DRAW_PROPERTY_PREFIX)) {
        // When there is image data, imageFileId is replaced with a new ID, so it is not
        // added here. Anything else that is not a value of this library (id, layerId, style,
        // featureType, visible, locked, imageData and so on) is excluded
        if (LIBRARY_KEYS.has(key) && (key !== drawPropertyKey('imageFileId') || !embedsImage)) {
          setOwnProperty(userProperties, key, value);
        }
      } else {
        setOwnProperty(userProperties, key, value);
      }
    }
  }

  // An earlier export wrote the radius of a Circle and the direction of its handle without
  // the prefix; they are read as the values of this library when the prefixed ones are absent
  if (geometry?.type === 'Point' && resolveFeatureType('Point', featureType) === 'Circle') {
    for (const name of LEGACY_CIRCLE_PROPERTIES) {
      if (userProperties[name] !== undefined && !hasDrawProperty(userProperties, name)) {
        setOwnProperty(userProperties, drawPropertyKey(name), userProperties[name]);
        delete userProperties[name];
      }
    }
  }

  // The style of an Image written by an earlier export can carry its size, a rotation and an
  // opacity of its own; they are read as the values of this library and imageOpacity
  if (geometry?.type === 'Point' && resolveFeatureType('Point', featureType) === 'Image') {
    foldLegacyImageStyle(userProperties, style as Record<string, unknown>);
  }

  // When there is image data on a single Image point, create the FileData and set a new
  // imageFileId
  let fileData: FileData | undefined;
  let sourceFileId: string | undefined;
  if (embedsImage) {
    const namedFileId = properties?.[drawPropertyKey('imageFileId')];
    if (typeof namedFileId === 'string' && namedFileId !== '') sourceFileId = namedFileId;
    const newFileId = generateId();
    fileData = {
      id: newFileId,
      mimeType: imageMimeType as string,
      dataURL: imageData as string,
    };
    setDrawProperty(userProperties, 'imageFileId', newFileId);
  }

  const meta: Omit<GeoJSONFeatureMeta, 'id'> = {
    layerId: featureLayerId,
    groupId,
    style,
    visible,
    locked,
  };

  const convert = (): ConvertedFeatureResult[] | null => {
    if (geometry === null) {
      const type = typeOfNone ?? 'Point';
      const feature = { ...meta, id: takeId(), type, geometry, properties: userProperties };
      return [{ feature, fileData }];
    }
    switch (geometry.type) {
      case 'Point':
      case 'LineString':
      case 'Polygon': {
        const result = convertSingleGeometry(
          geometry,
          { ...meta, id: takeId() },
          userProperties,
          featureType,
          fileData,
        );
        return result ? [result] : null;
      }

      case 'MultiPoint':
        if (!flattenMulti) {
          return convertMultiGeometry(
            geometry,
            { ...meta, id: takeId() },
            userProperties,
            featureType,
          );
        }
        return flattenMultiGeometry(
          geometry.coordinates,
          (coords) => ({ type: 'Point', coordinates: coords }) as GeoJSON.Point,
          generateId,
          meta,
          userProperties,
          featureType,
          fileData,
        );

      case 'MultiLineString':
        if (!flattenMulti) {
          return convertMultiGeometry(
            geometry,
            { ...meta, id: takeId() },
            userProperties,
            featureType,
          );
        }
        return flattenMultiGeometry(
          geometry.coordinates,
          (coords) => ({ type: 'LineString', coordinates: coords }) as GeoJSON.LineString,
          generateId,
          meta,
          userProperties,
          undefined,
          undefined,
        );

      case 'MultiPolygon':
        if (!flattenMulti) {
          return convertMultiGeometry(
            geometry,
            { ...meta, id: takeId() },
            userProperties,
            featureType,
          );
        }
        return flattenMultiGeometry(
          geometry.coordinates,
          (coords) => ({ type: 'Polygon', coordinates: coords }) as GeoJSON.Polygon,
          generateId,
          meta,
          userProperties,
          undefined,
          undefined,
        );

      case 'GeometryCollection':
        return convertGeometryCollection(geometry, meta, userProperties, generateId);

      default:
        // Unreachable: readGeometry rejects every other type
        return null;
    }
  };

  const results = convert();
  // Only a GeometryCollection without any member produces nothing
  if (!results) return { reason: 'the geometry has no parts' };
  // Each feature has the axes its own positions have values of
  for (const result of results) result.feature = nameAxes(result.feature, read.axes);
  const [first] = results;
  if (read.leftOut) first.leavesValuesOut = true;
  if (sourceId !== undefined) first.sourceId = sourceId;
  if (sourceFileId !== undefined && first.fileData) first.sourceFileId = sourceFileId;
  return { results };
}

/** A feature of the input that a conversion left out, with the code and the reason */
export interface ConversionSkip {
  /** The index of the feature in the input */
  index: number;
  /** Why it was left out */
  reason: DrawErrorCode;
  /** Why it was left out, in English, for logs */
  detail: string;
}

/** A converted feature with the index of the feature of the input it came from */
export interface IndexedConversion extends ConvertedFeatureResult {
  index: number;
}

/**
 * Converts the features of a GeoJSON FeatureCollection: the step that a load and a parse share
 *
 * A feature that cannot be converted is skipped with `invalidInput` and its reason. The
 * embedded images are not decoded yet (see {@link decodeEmbeddedImages}).
 */
export function convertGeoJSONFeatures(
  features: readonly unknown[],
  layerId: string,
  generateId: () => string,
  options: GeoJSONConvertOptions,
): { results: IndexedConversion[]; skipped: ConversionSkip[] } {
  const results: IndexedConversion[] = [];
  const skipped: ConversionSkip[] = [];
  features.forEach((geoFeature: unknown, index) => {
    convertInto(results, skipped, geoFeature, index, layerId, generateId, options);
  });
  return { results, skipped };
}

/**
 * Converts the features of a GeoJSON FeatureCollection as `convertGeoJSONFeatures` does, in the
 * slices of the check of a load
 *
 * @throws `DrawError` with the code `invalidState` once the instance is destroyed
 */
export async function convertGeoJSONFeaturesSliced(
  features: readonly unknown[],
  layerId: string,
  generateId: () => string,
  options: GeoJSONConvertOptions,
  slices: CheckSlices,
): Promise<{ results: IndexedConversion[]; skipped: ConversionSkip[] }> {
  const results: IndexedConversion[] = [];
  const skipped: ConversionSkip[] = [];
  await slices.each(features, (geoFeature, index) => {
    convertInto(results, skipped, geoFeature, index, layerId, generateId, options);
  });
  return { results, skipped };
}

/** Converts one feature of the input into the results, or into the features skipped */
function convertInto(
  results: IndexedConversion[],
  skipped: ConversionSkip[],
  geoFeature: unknown,
  index: number,
  layerId: string,
  generateId: () => string,
  options: GeoJSONConvertOptions,
): void {
  const converted = convertGeoJSONToFeature(geoFeature, layerId, generateId, options);
  if ('reason' in converted) {
    skipped.push({ index, reason: 'invalidInput', detail: converted.reason });
  } else {
    for (const result of converted.results) results.push({ ...result, index });
  }
}

/**
 * Validates and normalizes the embedded images of converted features, in place: the step that
 * a load and a parse share
 *
 * Embedded images are accepted only as PNG / JPEG / WebP / GIF data URLs, and an oversized one
 * is scaled down. Nothing is thrown; the features whose image cannot be imported are returned
 * with the problem, in input order.
 */
export async function decodeEmbeddedImages(
  results: readonly IndexedConversion[],
  slices: CheckSlices = atOnce(),
): Promise<Array<{ result: IndexedConversion; problem: EmbeddedFileProblem }>> {
  const problems: Array<{ result: IndexedConversion; problem: EmbeddedFileProblem }> = [];
  for (const result of results) {
    if (!result.fileData) continue;
    const content = await normalizeEmbeddedFile(result.fileData.dataURL, result.fileData.mimeType);
    if (isEmbeddedFileProblem(content)) {
      problems.push({ result, problem: content });
    } else {
      result.fileData = { ...result.fileData, ...content };
    }
    // An image is a slice of its own
    await slices.yield();
  }
  return problems;
}

/** How many times a colliding feature id is regenerated before the import gives up */
const MAX_ID_ATTEMPTS = 1000;

/**
 * What a GeoJSON or an image replacing the document keeps of it: its layers, its
 * stacking order, its metadata and its files
 *
 * @internal
 */
export function keepsOfDocument(document: InstanceDocument): KeptState {
  return {
    layers: document.listLayers(),
    layerOrder: [...document.getLayerOrder()],
    metadata: document.getMetadata(),
    files: document.listFiles(),
  };
}

/**
 * Reads a GeoJSON FeatureCollection for a load: the features are converted and checked, in the
 * slices given, and the embedded images decoded, so that what is left is to write the items of
 * the load (see `PreparedLoad`): the embedded images are its files, and its features are written
 * a batch at a time. The IDs and the references to groups are resolved when a batch is written,
 * against the document as it is then; the layers are resolved once, when the head is written.
 *
 * @param deps - The layer over the Store, what names the features and makes their IDs, the
 *   current layer, and the slices the check is cut into (none when left out)
 */
export async function prepareGeoJSON(
  data: GeoJSON.FeatureCollection<GeoJSON.Geometry>,
  deps: {
    store: DocumentAccess;
    autoNameGenerator: AutoNameGenerator;
    generateFeatureId: () => string;
    getCurrentLayerId: () => string;
    slices?: CheckSlices;
    /**
     * Whether a feature keeps the ID the input gives it (`acceptsId`, what it throws a
     * DrawError); every ID is kept when it is left out
     */
    acceptsId?: (id: string) => boolean;
  },
  options?: GeoJSONImportOptions,
): Promise<PreparedLoad> {
  const { autoNameGenerator, generateFeatureId, getCurrentLayerId } = deps;
  const slices = deps.slices ?? atOnce();

  // 1. Validate and convert everything, and decode the embedded images, before writing. A
  //    feature that cannot be imported is skipped with its reason instead of rejecting the whole
  //    load. The features keep the IDs of the file that acceptsId takes, the others getting new
  //    ones; the collisions are resolved when they are written.
  // A feature that names no layer is given none here: the layer it goes into is decided once,
  // when the head is written, as the layer current then (no layer has the empty ID)
  const converted = await convertGeoJSONFeaturesSliced(
    data.features,
    '',
    generateFeatureId,
    { flattenMulti: options?.flattenMulti, keepsId: deps.acceptsId ?? (() => true) },
    slices,
  );
  const { results } = converted;
  const tally: LoadTally = {
    changedCount: 0,
    featureIds: [],
    skipped: converted.skipped.map(({ index, detail }) => ({ index, reason: detail })),
    valuesLeftOutCount: 0,
  };
  // A value the Store does not hold refuses the whole load, as the Store would refuse a part
  const numbers = autoNameGenerator.collectNumbers();
  await slices.each(results, ({ feature }) => {
    numbers.add(feature);
    const problem = describeValuesProblem(
      feature.properties,
      feature.style as Record<string, unknown>,
    );
    if (problem) {
      throw new DrawError(
        'invalidInput',
        `Invalid GeoJSON: feature "${feature.id}" has ${problem}`,
      );
    }
  });

  // Unlike a malformed geometry, a bad image rejects the whole load: the image fields are
  // written only by this library's export, so a bad one means the file was altered, and the
  // load is refused rather than trusted in part. An image the browser cannot encode is refused
  // as unsupportedFormat, the same as when an image file is loaded.
  const [problem] = await decodeEmbeddedImages(results, slices);
  if (problem) {
    const { result } = problem;
    throw new DrawError(
      problem.problem.code,
      `Invalid GeoJSON: the image data of feature "${result.feature.id}" ${problem.problem.detail}`,
      problem.problem.cause === undefined ? undefined : { cause: problem.problem.cause },
    );
  }
  const files = results.flatMap((result) => (result.fileData ? [result.fileData] : []));
  // The layers the features name, resolved once when the head is written
  const named = new Set<string>();
  for (const { feature } of results) named.add(feature.layerId);

  const forcedLayerId = options?.layerId;
  const groupId = options?.groupId;
  /** The layer every feature goes into, or undefined when they go into the layers they name */
  let target: string | undefined;
  /** The layer each layer a feature names stands for: itself, or the current layer */
  const destinations = new Map<string, string>();
  /** The IDs this load gave its features */
  const takenIds = new Set<string>();
  let failure: { readonly error: unknown } | undefined;

  const isTaken = (document: InstanceDocument, id: string): boolean =>
    takenIds.has(id) ||
    options?.reservedIds?.has(id) === true ||
    document.hasFeature(id) ||
    document.getGroup(id) !== undefined;
  /** An ID of a feature not taken, or undefined when none was found */
  const resolveId = (document: InstanceDocument, id: string): string | undefined => {
    let resolved = id;
    for (let attempt = 0; isTaken(document, resolved); attempt++) {
      if (attempt >= MAX_ID_ATTEMPTS) return undefined;
      resolved = generateFeatureId();
    }
    takenIds.add(resolved);
    return resolved;
  };

  return {
    format: 'geojson',
    replace: options?.replace === true,
    tally,
    keeps: keepsOfDocument,
    head(document, _writes, currentLayerId) {
      const current = currentLayerId ?? getCurrentLayerId();
      // A layer given to the load wins over the one a feature names; one an earlier item of the
      // operation removed falls back to the current layer, as do all the features of a group
      if (forcedLayerId !== undefined && document.getLayer(forcedLayerId)) {
        target = forcedLayerId;
      } else if (forcedLayerId !== undefined || groupId !== undefined) {
        target = current;
      }
      for (const id of named) {
        destinations.set(id, id !== '' && document.getLayer(id) ? id : current);
      }
    },
    targetLayerId: () => target,
    fileCount: files.length,
    writeFiles(document, writes, from, count) {
      for (let i = from; i < from + count; i++) writes.note(document.createFile(files[i]));
      return count;
    },
    groupCount: 0,
    writeGroups: () => 0,
    featureCount: results.length,
    writeFeatures(document, writes, from, count) {
      // In every part: the count starts again when the first part of a replacement is told
      numbers.apply();
      const batch: Feature[] = [];
      let leavingOut = 0;
      const groupThere = new Map<string, string | undefined>();
      const layerOf = (id: string): string | undefined => {
        if (!groupThere.has(id)) groupThere.set(id, document.getGroup(id)?.layerId);
        return groupThere.get(id);
      };
      const layerThere = new Map<string, boolean>();
      for (let i = from; i < from + count; i++) {
        const { feature, index, leavesValuesOut } = results[i];
        const layerId = target ?? (destinations.get(feature.layerId) as string);
        let there = layerThere.get(layerId);
        if (there === undefined) {
          there = document.getLayer(layerId) !== undefined;
          layerThere.set(layerId, there);
        }
        if (!there) {
          tally.skipped.push({ index, reason: LAYER_DELETED });
          continue;
        }
        const id = resolveId(document, feature.id);
        if (id === undefined) {
          failure = {
            error: new DrawError(
              'invalidInput',
              'Failed to generate a unique feature id for the GeoJSON import',
            ),
          };
          // The batch where it failed writes nothing; the parts written before it stay
          return i - from;
        }
        feature.id = id;
        feature.layerId = layerId;
        // The features of a load that makes a group of them go into it, leaving the group they
        // name; a group the document does not have, or a group of another layer, is dropped: a
        // feature pointing at a missing group would belong to no layer order and never be drawn
        const groupOf = groupId ?? feature.groupId;
        if (groupOf !== undefined && layerOf(groupOf) === layerId) feature.groupId = groupOf;
        else delete feature.groupId;
        // When name is not set, generate an automatic name
        if (feature.properties.name === undefined) {
          const autoName = autoNameGenerator.generateName(feature.type);
          if (autoName !== undefined) feature.properties.name = autoName;
        }
        batch.push(feature as Feature);
        if (leavesValuesOut) leavingOut++;
      }
      writeBatch(document, writes, batch, leavingOut);
      return count;
    },
    indexOf: (i) => results[i].index,
    failure: () => failure,
    end() {},
  };

  /**
   * Writes the features of a batch, in their order, and adds them to the tally, `leavingOut` of
   * them first of a feature of the input that lost a value
   */
  function writeBatch(
    document: InstanceDocument,
    writes: { note(applied: boolean): boolean },
    batch: Feature[],
    leavingOut: number,
  ): void {
    if (batch.length === 0 || !writes.note(document.createFeatures(batch))) return;
    for (const feature of batch) tally.featureIds.push(feature.id);
    tally.changedCount += batch.length;
    tally.valuesLeftOutCount += leavingOut;
  }
}
