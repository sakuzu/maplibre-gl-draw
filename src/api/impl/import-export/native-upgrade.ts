// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Upgrades native data written by an earlier major version to the current one
 *
 * Each step takes data of one major version to the next, and the steps run in a chain until
 * the data reaches the version this library writes. A step only renames and moves fields; it
 * checks nothing, and leaves a value it does not understand as it is, so that the validation
 * that follows reports it. Data of a major version this library does not read is returned as it
 * is, and the validation rejects its version. Data of a newer minor version than the last this
 * library knows of its major is warned of before it is upgraded.
 */

import { DRAW_PROPERTY_NAMES, drawPropertyKey } from '../../../shared/properties.js';
import { geometryFromCoordinates } from '../../../shared/utils/coordinates.js';
import type { FeatureCoordinates } from '../../../store/types.js';
import type { CheckSlices } from './check-slices.js';
import { NATIVE_VERSION } from './constants.js';
import { foldLegacyImageStyle } from './legacy-image-style.js';

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether the object has the key as an own property */
function hasOwnKey(value: Json, key: string): boolean {
  return Object.getOwnPropertyDescriptor(value, key) !== undefined;
}

/** The major and the minor version of a semantic version, or null when it is not one */
function majorMinorOf(version: unknown): [number, number] | null {
  if (typeof version !== 'string') return null;
  const match = /^(\d+)\.(\d+)\.\d+(?:[-+].*)?$/.exec(version);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/** The major version of a semantic version, or null when it is not one */
function majorOf(version: unknown): number | null {
  return majorMinorOf(version)?.[0] ?? null;
}

/**
 * Warns on the console when data of a major version is of a newer minor version than the last
 * this library knows of that major: the fields it adds are kept but not interpreted
 *
 * @param version - the version of the data
 * @param known - the last version of the same major this library knows
 */
function warnNewerMinor(version: unknown, known: string): void {
  const read = majorMinorOf(version);
  const last = majorMinorOf(known);
  if (!read || !last || read[0] !== last[0] || read[1] <= last[1]) return;
  console.warn(
    `Native data version ${version} is newer than ${known}; ` +
      'the fields it adds are kept but not interpreted',
  );
}

/**
 * 2.x to 3.0.0: the document model of the 2.0 API
 *
 * - a feature holds a GeoJSON `geometry` instead of `coordinates`
 * - the values of the library in `properties` get the `maplibre-gl-draw:` prefix
 * - the `order` of a layer becomes `items`
 * - the size, the rotation and the opacity in the style of an Image move to the prefixed
 *   `imageWidth`, `imageHeight` and `rotation` in `properties` and to `imageOpacity`
 * - a group gets the `layerId` of the layer whose items list it (or of its first member, and
 *   `''` when it has neither)
 */
function upgradeFrom2(data: Json, upgraded?: unknown[]): Json {
  const layers = Array.isArray(data.layers)
    ? data.layers.map((layer: unknown) => {
        if (!isRecord(layer) || !('order' in layer) || 'items' in layer) return layer;
        const { order, ...rest } = layer;
        return { ...rest, items: order };
      })
    : data.layers;

  const features =
    upgraded ?? (Array.isArray(data.features) ? data.features.map(upgradeEntry) : data.features);

  const layerOfItem = new Map<string, string>();
  if (Array.isArray(layers)) {
    for (const layer of layers) {
      if (!isRecord(layer) || typeof layer.id !== 'string' || !Array.isArray(layer.items)) continue;
      for (const item of layer.items) {
        if (typeof item === 'string' && !layerOfItem.has(item)) layerOfItem.set(item, layer.id);
      }
    }
  }
  const layerOfFeature = new Map<string, string>();
  if (Array.isArray(features)) {
    for (const feature of features) {
      if (isRecord(feature) && typeof feature.id === 'string') {
        if (typeof feature.layerId === 'string') layerOfFeature.set(feature.id, feature.layerId);
      }
    }
  }

  const groups = Array.isArray(data.groups)
    ? data.groups.map((group: unknown) => {
        if (!isRecord(group) || 'layerId' in group || typeof group.id !== 'string') return group;
        const members = Array.isArray(group.featureIds) ? group.featureIds : [];
        const layerId =
          layerOfItem.get(group.id) ??
          members
            .map((id) => (typeof id === 'string' ? layerOfFeature.get(id) : undefined))
            .find((id) => id !== undefined);
        // A group that no layer lists and that has no member belongs to no layer
        return { ...group, layerId: layerId ?? '' };
      })
    : data.groups;

  return { ...data, version: '3.0.0', layers, groups, features };
}

/** An entry of the features of version 2 in the shape of version 3 (one that is not an object as it is) */
function upgradeEntry(feature: unknown): unknown {
  return isRecord(feature) ? upgradeFeature(feature) : feature;
}

/** A feature of version 2 in the shape of version 3 */
function upgradeFeature(feature: Json): Json {
  let result = feature;
  if ('coordinates' in feature && !('geometry' in feature)) {
    const { coordinates, ...rest } = feature;
    const geometry =
      typeof feature.type === 'string' && Array.isArray(coordinates)
        ? geometryFromCoordinates(feature.type, coordinates as FeatureCoordinates)
        : // Left for the validation to report
          { type: undefined, coordinates };
    result = { ...rest, geometry };
  }
  if (isRecord(feature.properties)) {
    const properties: Json = { ...feature.properties };
    for (const name of DRAW_PROPERTY_NAMES) {
      const key = drawPropertyKey(name);
      if (hasOwnKey(properties, name) && !hasOwnKey(properties, key)) {
        properties[key] = properties[name];
        delete properties[name];
      }
    }
    result = { ...result, properties };
    if (feature.type === 'Image' && isRecord(feature.style)) {
      const style: Json = { ...feature.style };
      if (foldLegacyImageStyle(properties, style)) result = { ...result, style };
    }
  }
  return result;
}

/**
 * 3.x to the 4.x this library writes: a feature may have the geometry `null` (a feature without a
 * geometry), and a layer a base style; data of 3.x has none, so only its version changes
 */
function upgradeFrom3(data: Json): Json {
  return { ...data, version: NATIVE_VERSION };
}

/** A major version of the data this library reads */
interface NativeMajor {
  /** The last version of the major this library knows; a newer minor version is warned of */
  readonly last: string;
  /** The step that takes data of the major to the next, absent for the major this library writes */
  readonly step?: (data: Json) => Json;
}

/** The major versions of the data this library reads, by their number */
const NATIVE_MAJORS: ReadonlyMap<number, NativeMajor> = new Map<number, NativeMajor>([
  [2, { last: '2.0.0', step: upgradeFrom2 }],
  [3, { last: '3.0.0', step: upgradeFrom3 }],
  [4, { last: NATIVE_VERSION }],
]);

/** The major versions of the data this library reads, as the error of a version names them */
export const NATIVE_MAJORS_READ = `${Math.min(...NATIVE_MAJORS.keys())}.x to ${Math.max(
  ...NATIVE_MAJORS.keys(),
)}.x`;

/**
 * Upgrades native data of an earlier major version to the version this library writes, warning
 * on the console when the data is of a newer minor version than the last this library knows of
 * its major
 *
 * @param data - the data as it was read
 * @returns the upgraded data, or the data as it is when it is of the current major version,
 *   of a major version this library does not read, or not an object
 */
export function upgradeNativeData(data: unknown): unknown {
  if (!isRecord(data)) return data;
  let result: Json = data;
  for (let major = majorOf(result.version); major !== null; major = majorOf(result.version)) {
    const known = NATIVE_MAJORS.get(major);
    if (!known) break;
    // A step writes the first version of the next major, so the data is warned of once
    warnNewerMinor(result.version, known.last);
    if (!known.step) break;
    result = known.step(result);
  }
  return result;
}

/**
 * Upgrades native data as `upgradeNativeData` does, in the slices of the check of a load: the
 * features of data of version 2 are brought to version 3 with a task given back between two
 * slices
 *
 * @throws `DrawError` with the code `invalidState` once the instance is destroyed
 */
export async function upgradeNativeDataSliced(
  data: unknown,
  slices: CheckSlices,
): Promise<unknown> {
  if (!isRecord(data)) return data;
  let result: Json = data;
  for (let major = majorOf(result.version); major !== null; major = majorOf(result.version)) {
    const known = NATIVE_MAJORS.get(major);
    if (!known) break;
    warnNewerMinor(result.version, known.last);
    if (!known.step) break;
    if (known.step === upgradeFrom2 && Array.isArray(result.features)) {
      const features: unknown[] = [];
      await slices.each(result.features as unknown[], (feature) => {
        features.push(upgradeEntry(feature));
      });
      result = upgradeFrom2(result, features);
    } else {
      result = known.step(result);
    }
  }
  return result;
}
