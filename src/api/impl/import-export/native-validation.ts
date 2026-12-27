// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Validation of native-format data before it replaces the store
 *
 * Loading the native format clears the existing data first, and store.transact does not roll
 * back. Every property the import relies on is therefore checked here, before anything is
 * deleted: a problem throws while the existing data is still intact. The checks follow the
 * native format described in docs/reference/data-format.md.
 */

import type { Geometry } from 'geojson';
import { geometryWithNaN } from '../../../shared/utils/position-axes.js';
import {
  sanitizeBaseStyle,
  sanitizeFeatureStyle,
  sanitizeStyleRule,
} from '../../../store/style-validation.js';
import type { Data, DocumentFeature, FileData, Layer } from '../../../store/types.js';
import { DrawError } from '../../errors.js';
import type { DocumentGroup, DocumentLayer } from '../../model.js';
import { atOnce, type CheckSlices, describeValuesProblem } from './check-slices.js';
import { NATIVE_VERSION } from './constants.js';
import type { EmbeddedFileProblem } from './embedded-file.js';
import { isEmbeddedFileProblem, normalizeEmbeddedFile } from './embedded-file.js';
import { axesToCheck, nameAxes, type ReadCoordinates, readNativeCoordinates } from './file-axes.js';
import { describeGeometryProblem } from './geometry-validation.js';
import { NATIVE_MAJORS_READ } from './native-upgrade.js';

function fail(message: string): never {
  throw new DrawError('invalidInput', `Invalid native data: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function validateLayer(layer: unknown, index: number): DocumentLayer {
  if (!isRecord(layer)) fail(`layers[${index}] is not an object`);
  const where = `layer "${String(layer.id)}"`;
  if (!isNonEmptyString(layer.id)) fail(`layers[${index}] has no valid string id`);
  if (typeof layer.name !== 'string') fail(`${where} has no string name`);
  if (typeof layer.visible !== 'boolean') fail(`${where} has no boolean visible`);
  if (typeof layer.locked !== 'boolean') fail(`${where} has no boolean locked`);
  if (typeof layer.opacity !== 'number' || !Number.isFinite(layer.opacity)) {
    fail(`${where} has no finite opacity`);
  }
  if (!Array.isArray(layer.items) || !layer.items.every((id) => typeof id === 'string')) {
    fail(`${where} has no items array of strings`);
  }
  if (layer.metadata !== undefined && !isRecord(layer.metadata)) {
    fail(`${where} has a metadata that is not an object`);
  }
  if (layer.styleRule !== undefined && !isRecord(layer.styleRule)) {
    fail(`${where} has a styleRule that is not an object`);
  }
  if (layer.baseStyle !== undefined && !isRecord(layer.baseStyle)) {
    fail(`${where} has a baseStyle that is not an object`);
  }
  if (!('baseStyle' in layer || 'styleRule' in layer)) return layer as unknown as DocumentLayer;
  // What is of the wrong type or form is dropped rather than rejecting the file, as in the style
  // of a feature
  const known = { ...layer };
  delete known.baseStyle;
  delete known.styleRule;
  const styleRule = sanitizeStyleRule(layer.styleRule);
  const baseStyle = sanitizeBaseStyle(layer.baseStyle);
  return {
    ...known,
    ...(styleRule && { styleRule }),
    ...(baseStyle && { baseStyle }),
  } as unknown as DocumentLayer;
}

function validateGroup(group: unknown, index: number): DocumentGroup {
  if (!isRecord(group)) fail(`groups[${index}] is not an object`);
  const where = `group "${String(group.id)}"`;
  if (!isNonEmptyString(group.id)) fail(`groups[${index}] has no valid string id`);
  if (typeof group.name !== 'string') fail(`${where} has no string name`);
  if (typeof group.visible !== 'boolean') fail(`${where} has no boolean visible`);
  if (typeof group.locked !== 'boolean') fail(`${where} has no boolean locked`);
  if (typeof group.layerId !== 'string') fail(`${where} has no string layerId`);
  if (!Array.isArray(group.featureIds) || !group.featureIds.every((id) => typeof id === 'string')) {
    fail(`${where} has no featureIds array of strings`);
  }
  return group as unknown as DocumentGroup;
}

/** Parses a semantic version (major.minor.patch, with an optional pre-release or build) */
function parseVersion(value: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * Checks the version of the data against the version this library writes
 *
 * Another major version is rejected, because it can change the meaning of any field (data of an
 * older one this library reads was upgraded before, see `native-upgrade.ts`). A newer
 * minor version only adds fields, so it is read: the upgrade warned of it, and the fields it
 * adds are kept as they are but not interpreted.
 */
function validateVersion(version: unknown): void {
  if (typeof version !== 'string') fail('version is not a string');
  const parsed = parseVersion(version);
  if (!parsed) fail(`version "${version}" is not a semantic version`);
  const [supportedMajor] = parseVersion(NATIVE_VERSION) as [number, number, number];
  if (parsed[0] !== supportedMajor) {
    fail(`version ${version} is not supported (this library reads ${NATIVE_MAJORS_READ})`);
  }
}

/**
 * Validates a feature and returns it with its style reduced to the usable keys: its geometry is
 * a geometry of its type, with the values its axes name, or `null` for a feature without one,
 * which has no axes
 *
 * @returns The feature, and whether a value, or the name of an axis, was left out of it
 */
function validateFeature(
  feature: unknown,
  index: number,
  layerIds: ReadonlySet<string>,
  groupIds: ReadonlySet<string>,
): { readonly feature: DocumentFeature; readonly leavesValuesOut: boolean } {
  if (!isRecord(feature)) fail(`features[${index}] is not an object`);
  if (!isNonEmptyString(feature.id)) fail('feature without a valid string id');
  const where = `feature "${feature.id}"`;
  if (!isNonEmptyString(feature.type)) fail(`${where} has no string type`);

  const { axes: givenAxes, geometry: givenGeometry, ...known } = feature;
  let geometry: unknown = givenGeometry;
  let axes: ReadCoordinates['axes'];
  let leavesValuesOut = false;
  if (geometry !== null) {
    if (isRecord(geometry)) {
      const read = readNativeCoordinates(String(geometry.type), geometry.coordinates, givenAxes);
      if (typeof read === 'string') fail(`${where} has axes that cannot be read: ${read}`);
      ({ axes, leftOut: leavesValuesOut } = read);
      if (read.coordinates !== geometry.coordinates) {
        geometry = { ...geometry, coordinates: read.coordinates };
      }
    }
    const problem = describeGeometryProblem(feature.type, geometry, axesToCheck({ axes }));
    if (problem) fail(`${where} has ${problem}`);
    geometry = geometryWithNaN(geometry as Geometry);
  }

  if (typeof feature.layerId !== 'string' || !layerIds.has(feature.layerId)) {
    fail(`${where} refers to a layer that does not exist`);
  }
  if (
    feature.groupId !== undefined &&
    (typeof feature.groupId !== 'string' || !groupIds.has(feature.groupId))
  ) {
    fail(`${where} refers to a group that does not exist`);
  }
  if (!isRecord(feature.properties)) fail(`${where} has no properties object`);
  if (feature.style !== undefined && !isRecord(feature.style)) {
    fail(`${where} has a style that is not an object`);
  }
  if (typeof feature.visible !== 'boolean') fail(`${where} has no boolean visible`);
  if (typeof feature.locked !== 'boolean') fail(`${where} has no boolean locked`);

  // A style key of the wrong type or form is dropped rather than rejecting the file: the
  // store accepts any value through its API, so the library's own export can carry one. A
  // feature without a usable style gets the empty style
  const style = feature.style === undefined ? undefined : sanitizeFeatureStyle(feature.style);
  const made = { ...known, geometry, style: style ?? {} } as unknown as DocumentFeature;
  return { feature: nameAxes(made, axes), leavesValuesOut };
}

/**
 * Validates the shape of the files and normalizes their images; an image that cannot be
 * imported is returned as a problem instead of throwing
 */
async function validateFiles(
  files: unknown,
  slices: CheckSlices,
): Promise<{ files: FileData[]; fileProblems: Map<string, EmbeddedFileProblem> }> {
  const result: FileData[] = [];
  const fileProblems = new Map<string, EmbeddedFileProblem>();
  if (files === undefined) return { files: result, fileProblems };
  if (!isRecord(files)) fail('files is not an object');
  for (const [key, file] of Object.entries(files)) {
    if (!isRecord(file) || !isNonEmptyString(file.id) || file.id !== key) {
      fail(`file "${key}" is not an object whose id matches its key`);
    }
  }
  for (const [key, file] of Object.entries(files)) {
    const content = await normalizeEmbeddedFile(
      (file as Record<string, unknown>).dataURL,
      (file as Record<string, unknown>).mimeType,
    );
    if (isEmbeddedFileProblem(content)) {
      fileProblems.set(key, content);
    } else {
      result.push({ ...(file as unknown as FileData), ...content });
    }
    // An image is a slice of its own
    await slices.yield();
  }
  return { files: result, fileProblems };
}

/**
 * Validates the stacking order: distinct non-empty strings that list every layer of the data
 *
 * Entries that are not layers belong to the application and are kept as they are.
 */
function validateLayerOrder(value: unknown, layers: readonly Layer[]): string[] {
  if (!Array.isArray(value)) fail('layerOrder is not an array');
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (!isNonEmptyString(entry)) fail(`layerOrder[${index}] is not a non-empty string`);
    if (seen.has(entry)) fail(`layerOrder lists "${entry}" twice`);
    seen.add(entry);
  }
  for (const layer of layers) {
    if (!seen.has(layer.id)) fail(`layerOrder does not list layer "${layer.id}"`);
  }
  return value as string[];
}

/** Native data that passed validation, with the files normalized */
export interface ValidatedNativeData {
  layers: DocumentLayer[];
  /** The stacking order, from the back */
  layerOrder: string[];
  groups: DocumentGroup[];
  /** The features in data order, each style reduced to its usable keys */
  features: DocumentFeature[];
  /** The features a value, or the name of an axis, was left out of, by their index in the data */
  leavesValuesOut: ReadonlySet<number>;
  /** The files whose image could be imported, normalized */
  files: FileData[];
  /** The files whose image cannot be imported, by ID, with the reason */
  fileProblems: Map<string, EmbeddedFileProblem>;
}

/**
 * Validates native data before the destructive part of the import: the step that a load and
 * a parse share
 *
 * @param data - the data to load
 * @param retainedLayerIds - IDs of the layers that remain in the store after it is cleared
 * @throws when anything the import relies on is missing or malformed, or when the data has
 *   another major version. A file whose image cannot be imported does not throw: it is
 *   returned in `fileProblems`
 */
export function validateNativeData(
  data: Data,
  retainedLayerIds: ReadonlySet<string>,
): Promise<ValidatedNativeData> {
  return validate(data, retainedLayerIds, atOnce(), false);
}

/**
 * Validates native data as `validateNativeData` does, in the slices of the check of a load, a
 * task given back between two of them, and checks besides that the properties and the style of
 * every feature are values the Store holds (`describeValuesProblem`)
 *
 * @throws As `validateNativeData` throws, and `DrawError` with the code `invalidState` once the
 *   instance is destroyed
 */
export function validateNativeDataSliced(
  data: Data,
  retainedLayerIds: ReadonlySet<string>,
  slices: CheckSlices,
): Promise<ValidatedNativeData> {
  return validate(data, retainedLayerIds, slices, true);
}

/** Validates native data in the slices given, the values of the features too when asked */
async function validate(
  data: Data,
  retainedLayerIds: ReadonlySet<string>,
  slices: CheckSlices,
  checksValues: boolean,
): Promise<ValidatedNativeData> {
  validateVersion(data.version);
  if (!Array.isArray(data.features)) fail('features is not an array');
  if (data.layers !== undefined && !Array.isArray(data.layers)) fail('layers is not an array');
  if (data.groups !== undefined && !Array.isArray(data.groups)) fail('groups is not an array');
  if (data.metadata !== undefined && !isRecord(data.metadata)) fail('metadata is not an object');

  const layers: DocumentLayer[] = [];
  await slices.each(data.layers ?? [], (layer, index) => {
    layers.push(validateLayer(layer, index));
  });
  const layerIds = new Set(retainedLayerIds);
  const seenLayerIds = new Set<string>();
  for (const layer of layers) {
    if (seenLayerIds.has(layer.id)) fail(`duplicate layer id "${layer.id}"`);
    seenLayerIds.add(layer.id);
    layerIds.add(layer.id);
  }
  const layerOrder = validateLayerOrder(data.layerOrder, layers);

  // Feature and group IDs share the entries of layer.items, so they must not collide either
  const itemIds = new Set<string>();
  const groups: DocumentGroup[] = [];
  const groupIds = new Set<string>();
  await slices.each(data.groups ?? [], (entry, index) => {
    groups.push(validateGroup(entry, index));
  });
  for (const group of groups) {
    if (itemIds.has(group.id)) fail(`duplicate group id "${group.id}"`);
    itemIds.add(group.id);
    groupIds.add(group.id);
  }

  const features: DocumentFeature[] = [];
  const leavesValuesOut = new Set<number>();
  await slices.each(data.features, (entry, index) => {
    const read = validateFeature(entry, index, layerIds, groupIds);
    const { feature } = read;
    if (read.leavesValuesOut) leavesValuesOut.add(index);
    if (itemIds.has(feature.id)) fail(`duplicate feature id "${feature.id}"`);
    itemIds.add(feature.id);
    if (checksValues) {
      const problem = describeValuesProblem(
        feature.properties,
        feature.style as Record<string, unknown>,
      );
      if (problem) fail(`feature "${feature.id}" has ${problem}`);
    }
    features.push(feature);
  });

  const { files, fileProblems } = await validateFiles(data.files, slices);
  return { layers, layerOrder, groups, features, leavesValuesOut, files, fileProblems };
}
