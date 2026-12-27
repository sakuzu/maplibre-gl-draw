// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Parsing without a document: GeoJSON and the native format read into new features, groups,
 * files and layers, with new IDs, and written nowhere
 *
 * The steps are those of a load (the conversion of GeoJSON, the validation of native data and
 * the decoding of embedded images), so the two cannot read a source differently. What a parse
 * adds is the renaming: every feature, group, layer and file gets a new ID, and the references
 * between them are rewritten to the new IDs. The renaming of a document of the library is the
 * one a load does to the IDs `acceptsId` does not take (see native-renames.ts).
 */

import { readDrawProperty } from '../../../shared/properties.js';
import { createId } from '../../../shared/utils/id.js';
import { setOwnProperty } from '../../../shared/utils/own-property.js';
import type { DocumentFeature, FileData } from '../../../store/types.js';
import { DrawError } from '../../errors.js';
import type { DocumentGroup, GroupInput, LayerInput, ParsedDocument } from '../../model.js';
import { invalidInput, isRecord, onlyKeys, optionalBoolean, requireId } from '../shared.js';
import { isNativeFormat, toFeatureCollection } from './format-detection.js';
import { convertGeoJSONFeatures, decodeEmbeddedImages } from './geojson-import.js';
import { renameNativeIds } from './native-renames.js';
import { upgradeNativeData } from './native-upgrade.js';
import { validateNativeData } from './native-validation.js';

type Skipped = ParsedDocument['skipped'];
type IdMap = ParsedDocument['idMap'];

/** An empty map of the IDs of the input to the new ones */
function createIdMap(): IdMap {
  return { features: {}, groups: {}, files: {}, layers: {} };
}

/**
 * Records the new ID of an ID of the input; the first one stays. The ID is an own key, so that
 * an ID such as `__proto__` stays an ordinary key
 */
function recordId(map: Record<string, string>, from: string, to: string): void {
  if (Object.getOwnPropertyDescriptor(map, from) === undefined) setOwnProperty(map, from, to);
}

/** The options of a parse, checked, with the generator resolved */
interface ResolvedParseOptions {
  generateId: () => string;
  layerId: string | undefined;
  flattenMulti: boolean;
}

/** Checks the options of a parse */
function resolveOptions(options: unknown): ResolvedParseOptions {
  if (options === undefined)
    return { generateId: createId, layerId: undefined, flattenMulti: false };
  if (!isRecord(options)) throw invalidInput('The options must be an object');
  onlyKeys(options, ['generateId', 'layerId', 'flattenMulti'], 'The options');
  const { generateId, layerId } = options;
  if (generateId !== undefined && typeof generateId !== 'function') {
    throw invalidInput('generateId must be a function');
  }
  optionalBoolean(options, 'flattenMulti');
  return {
    generateId: generateId === undefined ? createId : () => (generateId as () => string)(),
    layerId: layerId === undefined ? undefined : requireId(layerId, 'layerId'),
    flattenMulti: options.flattenMulti === true,
  };
}

/** Runs a parse so that every failure is a DrawError */
async function asParse(read: () => Promise<ParsedDocument>): Promise<ParsedDocument> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof DrawError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new DrawError('invalidInput', message, { cause: error });
  }
}

/** The skipped entries in input order (a conversion and an image may skip in turn) */
function byIndex(skipped: Skipped): Skipped {
  return [...skipped].sort((a, b) => a.index - b.index);
}

/**
 * Parses GeoJSON (a FeatureCollection, a Feature or a geometry) without writing it
 *
 * @internal
 */
export function parseGeoJSONInput(input: unknown, options?: unknown): Promise<ParsedDocument> {
  return asParse(async () => {
    const { generateId, layerId, flattenMulti } = resolveOptions(options);
    const collection = toFeatureCollection(input);
    if (collection === null) {
      throw new DrawError('unsupportedFormat', 'The input is not GeoJSON');
    }

    // The conversion of a load, with new IDs for every feature and file
    const target = layerId ?? '';
    const { results, skipped: converted } = convertGeoJSONFeatures(
      collection.features,
      target,
      generateId,
      { flattenMulti, keepsId: () => false },
    );
    const skipped: Skipped = converted.map(({ index, reason, detail }) => ({
      index,
      reason,
      detail,
    }));

    // An embedded image that cannot be imported leaves its feature out
    const problems = await decodeEmbeddedImages(results);
    const failed = new Set(problems.map(({ result }) => result));
    for (const { result, problem } of problems) {
      skipped.push({
        index: result.index,
        reason: problem.code,
        detail: `the image data ${problem.detail}`,
      });
    }
    const kept = results.filter((result) => !failed.has(result));

    // The features that name the same group of the input form one new group
    const groups = new Map<string, GroupInput & { featureIds: string[] }>();
    const features: DocumentFeature[] = [];
    const files: FileData[] = [];
    const idMap = createIdMap();
    let valuesLeftOutCount = 0;
    for (const { feature, fileData, sourceId, sourceFileId, leavesValuesOut } of kept) {
      if (leavesValuesOut) valuesLeftOutCount++;
      // The layer a feature names in the input is not one of the target document
      feature.layerId = target;
      if (feature.groupId !== undefined) {
        let group = groups.get(feature.groupId);
        if (!group) {
          const id = generateId();
          group = { id, featureIds: [] };
          groups.set(feature.groupId, group);
          recordId(idMap.groups, feature.groupId, id);
        }
        group.featureIds.push(feature.id);
        feature.groupId = group.id;
      }
      if (sourceId !== undefined) recordId(idMap.features, sourceId, feature.id);
      features.push(feature);
      if (fileData) {
        files.push(fileData);
        if (sourceFileId !== undefined) recordId(idMap.files, sourceFileId, fileData.id);
      }
    }

    return {
      features,
      groups: [...groups.values()],
      files,
      layers: [],
      skipped: byIndex(skipped),
      valuesLeftOutCount,
      idMap,
    };
  });
}

/**
 * Parses a document of the library without writing it
 *
 * @internal
 */
export function parseNativeInput(input: unknown, options?: unknown): Promise<ParsedDocument> {
  return asParse(async () => {
    const { generateId, layerId } = resolveOptions(options);
    if (!isNativeFormat(input)) {
      throw new DrawError('unsupportedFormat', 'The input is not a document of the library');
    }

    // The validation of a load: a malformed document throws, and an image that cannot be
    // imported is returned as a problem of its file
    const upgraded = upgradeNativeData(input) as typeof input;
    const validated = await validateNativeData(upgraded, new Set());
    const skipped: Skipped = [];

    // A feature whose image file cannot be imported is left out, and takes no new ID
    const kept: DocumentFeature[] = [];
    let valuesLeftOutCount = 0;
    validated.features.forEach((feature, index) => {
      const fileId = readDrawProperty(feature.properties, 'imageFileId');
      const problem = fileId === undefined ? undefined : validated.fileProblems.get(fileId);
      if (problem) {
        skipped.push({
          index,
          reason: problem.code,
          detail: `the image of file "${fileId}" ${problem.detail}`,
        });
        return;
      }
      kept.push(feature);
      if (validated.leavesValuesOut.has(index)) valuesLeftOutCount++;
    });
    // The files the features kept name, in the order they are first named
    const fileById = new Map(validated.files.map((file) => [file.id, file]));
    const named = new Map<string, FileData>();
    for (const feature of kept) {
      const fileId = readDrawProperty(feature.properties, 'imageFileId');
      const file = fileId === undefined ? undefined : fileById.get(fileId);
      if (fileId !== undefined && file && !named.has(fileId)) named.set(fileId, file);
    }

    // Every feature, group, file and layer gets a new ID, the references naming it; the layers
    // keep theirs when every feature goes into one layer, as they are not read then
    const { parts, renamed } = await renameNativeIds(
      {
        layers: validated.layers,
        layerOrder: validated.layerOrder,
        groups: validated.groups,
        features: kept,
        files: [...named.values()],
      },
      (kind) => kind !== 'layer' || layerId === undefined,
      { make: generateId },
    );

    // The layers, from the back; none when every feature goes into one layer
    const layers: LayerInput[] = [];
    if (layerId === undefined) {
      const byId = new Map(parts.layers.map((layer) => [layer.id, layer]));
      for (const entry of parts.layerOrder) {
        const layer = byId.get(entry);
        if (!layer) continue;
        layers.push({
          id: layer.id,
          name: layer.name,
          visible: layer.visible,
          locked: layer.locked,
          opacity: layer.opacity,
          ...(layer.styleRule !== undefined && { styleRule: layer.styleRule }),
          ...(layer.baseStyle !== undefined && { baseStyle: layer.baseStyle }),
          ...(layer.metadata !== undefined && { metadata: layer.metadata }),
        });
      }
    }
    const features = parts.features.map((feature) =>
      layerId === undefined ? feature : { ...feature, layerId },
    );
    const groups = parseGroups(validated.groups, kept, renamed.groups, renamed.features);

    // Every ID of the input with the new one of what was read
    const idMap = createIdMap();
    const keptGroups = new Set(groups.map((group) => group.id));
    for (const [from, to] of renamed.features) recordId(idMap.features, from, to);
    for (const [from, to] of renamed.groups) {
      if (keptGroups.has(to)) recordId(idMap.groups, from, to);
    }
    for (const [from, to] of renamed.files) recordId(idMap.files, from, to);
    for (const [from, to] of renamed.layers) recordId(idMap.layers, from, to);
    const parsedFiles = [...parts.files];

    return { features, groups, files: parsedFiles, layers, skipped, valuesLeftOutCount, idMap };
  });
}

/**
 * The groups of a document of the library with their new IDs and the new IDs of their members,
 * in the order of the group, then those that name the group without being listed. A group
 * whose members were all left out is left out too.
 */
function parseGroups(
  groups: readonly DocumentGroup[],
  features: readonly DocumentFeature[],
  groupIds: ReadonlyMap<string, string>,
  featureIds: ReadonlyMap<string, string>,
): GroupInput[] {
  // The group each kept feature names, by the ID of the input
  const groupOf = new Map<string, string>();
  for (const feature of features) {
    if (feature.groupId !== undefined && featureIds.has(feature.id)) {
      groupOf.set(feature.id, feature.groupId);
    }
  }
  const membersOf = new Map<string, Set<string>>(groups.map((group) => [group.id, new Set()]));
  for (const group of groups) {
    const members = membersOf.get(group.id);
    for (const id of group.featureIds) if (groupOf.get(id) === group.id) members?.add(id);
  }
  for (const [id, groupId] of groupOf) membersOf.get(groupId)?.add(id);
  const result: GroupInput[] = [];
  for (const group of groups) {
    const members = membersOf.get(group.id) ?? new Set<string>();
    if (members.size === 0) continue;
    result.push({
      id: groupIds.get(group.id) as string,
      name: group.name,
      visible: group.visible,
      locked: group.locked,
      featureIds: [...members].map((id) => featureIds.get(id) as string),
    });
  }
  return result;
}
