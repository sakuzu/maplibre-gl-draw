// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.document.stringify`: the document written out as text a part at a time, with a task
 * given back between two parts, so that a document of any size is never made at once
 *
 * The parts joined are the text `JSON.stringify` makes of `toJSON` (`native`) or `toGeoJSON`
 * (`geojson`) while the document does not change: each value is written by `JSON.stringify`, and
 * the separators and the keys by hand, in the same order. The features are read as
 * `iterateFeatures` reads them: those there are when it starts (when the first part is asked
 * for), in their order then, each with the values it has when it is reached; one deleted before
 * it is reached is left out, and one created afterwards is not written. A part holds
 * `featuresPerPart` features at most (and, for `native`, the IDs the layers and the groups list,
 * counted with them); a file of `native` is a part of its own.
 *
 * - `native` copies, when it starts, the layers with their items, the stacking order and the
 *   groups with their features, and writes them in parts. A feature then reached whose layer or
 *   group the text written does not have, or whose group is in another layer there, stops it with
 *   `invalidState`: written, the text would be refused by a load as a whole, and left out, the
 *   feature would be lost from the file
 * - `geojson` reads the features twice: first their geometries alone, for the box of the
 *   collection and for which of them are shown (in the order they are drawn) or hidden, a task
 *   given back every `featuresPerPart` features and after the last of them; then the features
 *   shown and the hidden ones in that order, each with the values it has when it is reached
 */

import { documentFeatureOf } from '../../../shared/utils/no-geometry.js';
import type { InstanceDocument } from '../../../store/document-access.js';
import { shownCheck } from '../../../store/local-visibility.js';
import type { Feature } from '../../../store/types.js';
import { DrawError } from '../../errors.js';
import { invalidInput, onlyKeys, requireRecord } from '../shared.js';
import type { SliceClock } from './check-slices.js';
import { NATIVE_VERSION } from './constants.js';
import {
  convertFeatureToGeoJSON,
  createBBoxBuilder,
  exportedGeometryOf,
} from './geojson-export.js';
import {
  documentFilesOf,
  documentGroupOf,
  documentLayerOf,
  imageFileIdOf,
} from './native-format.js';

/** The number of features of a part when `featuresPerPart` is left out */
const DEFAULT_FEATURES_PER_PART = 1_000;

/** The end of a part: the text since the last one is a part, and a task is given back after it */
const CUT = Symbol('cut');
/** A task given back with no text since the last one (the first reading of `geojson`) */
const PAUSE = Symbol('pause');

/** What the text is made of: text, the ends of the parts and the tasks given back */
type Piece = string | typeof CUT | typeof PAUSE;

/** The tasks of the parts and whether the instance was destroyed: those of the bulk edits */
type StringifyClock = Pick<SliceClock, 'schedule' | 'isDestroyed'>;

/**
 * Writes the document out as text, a part at a time (`draw.document.stringify`)
 *
 * @throws `DrawError` with the code `invalidInput` when the format or the options have the wrong
 *   value, at once; the iterator rejects with `invalidState` once the instance is destroyed, and
 *   for `native`, when a feature reached is in a layer or a group the text written does not have
 *
 * @internal
 */
export function stringifyDocument(
  store: InstanceDocument,
  clock: StringifyClock,
  format: unknown,
  options: unknown,
): AsyncIterableIterator<string> {
  if (format !== 'native' && format !== 'geojson') {
    throw invalidInput(`The format must be native or geojson, not ${String(format)}`);
  }
  const perPart = featuresPerPartOf(options);
  return writeParts(clock, () =>
    format === 'native' ? nativePieces(store, perPart) : geoJSONPieces(store, perPart),
  );
}

/** The number of features of a part the options give */
function featuresPerPartOf(options: unknown): number {
  if (options === undefined) return DEFAULT_FEATURES_PER_PART;
  requireRecord(options, 'The options');
  const record = options as Record<string, unknown>;
  onlyKeys(record, ['featuresPerPart'], 'The options');
  const value = record.featuresPerPart;
  if (value === undefined) return DEFAULT_FEATURES_PER_PART;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw invalidInput(`featuresPerPart must be a whole number of 1 or more, not ${String(value)}`);
  }
  return value;
}

/** The error of a text whose instance is destroyed while it is written */
function destroyedError(): DrawError {
  return new DrawError(
    'invalidState',
    'The draw instance was destroyed while the document was written out',
  );
}

/**
 * The parts of the text the pieces make, a task given back after each part (and at each pause).
 * The pieces are made when the parts are asked for, and let go of when the iterator ends, whether
 * it was read to its end, stopped by `return()` or by an error
 */
async function* writeParts(
  clock: StringifyClock,
  makePieces: () => Generator<Piece, void, undefined>,
): AsyncGenerator<string, void, undefined> {
  if (clock.isDestroyed()) throw destroyedError();
  let text = '';
  for (const piece of makePieces()) {
    if (typeof piece === 'string') {
      text += piece;
      continue;
    }
    if (piece === CUT) {
      if (text === '') continue;
      yield text;
      text = '';
      if (clock.isDestroyed()) throw destroyedError();
    }
    await new Promise<void>((resolve) => clock.schedule(resolve));
    if (clock.isDestroyed()) throw destroyedError();
  }
  if (text !== '') {
    yield text;
    if (clock.isDestroyed()) throw destroyedError();
  }
}

/**
 * Counts what a part holds: true when the one counted fills the part, which then ends
 */
function partCounter(perPart: number): () => boolean {
  let filled = 0;
  return () => {
    filled += 1;
    if (filled < perPart) return false;
    filled = 0;
    return true;
  };
}

/** The text of a key and its value in an object, after the separator given */
function member(separator: string, key: string, valueText: string): string {
  return `${separator}${JSON.stringify(key)}:${valueText}`;
}

/**
 * The text of an object as `JSON.stringify` writes it, the values of one key of it (an array of
 * IDs) counted in the parts
 */
function* objectPieces(
  record: object,
  listKey: string,
  counts: () => boolean,
): Generator<Piece, void, undefined> {
  yield '{';
  let separator = '';
  for (const key of Object.keys(record)) {
    const value = (record as Record<string, unknown>)[key];
    if (key === listKey && Array.isArray(value)) {
      yield member(separator, key, '[');
      separator = ',';
      for (let i = 0; i < value.length; i++) {
        yield `${i === 0 ? '' : ','}${JSON.stringify(value[i]) ?? 'null'}`;
        if (counts()) yield CUT;
      }
      yield ']';
      continue;
    }
    const text = JSON.stringify(value);
    if (text === undefined) continue;
    yield member(separator, key, text);
    separator = ',';
  }
  yield '}';
}

/**
 * The features there are now, in their order now, each read when it is reached, as
 * `iterateFeatures` reads them. The iterator reads its rows when it is first asked, so it is
 * asked now; the first feature, read then, is read again when it is reached
 */
function featuresFromNow(store: InstanceDocument): {
  readonly features: Iterable<Feature>;
  /** Lets go of the iterator, read to its end or not */
  readonly release: () => void;
} {
  const iterator = store.iterateFeatures();
  const first = iterator.next();
  function* features(): Generator<Feature, void, undefined> {
    if (first.done) return;
    const again = store.getFeature(first.value.id);
    if (again) yield again;
    yield* iterator;
  }
  return { features: { [Symbol.iterator]: features }, release: () => iterator.return?.() };
}

/** The error of a feature of `native` the text written cannot hold */
function changedError(feature: Feature, what: string): DrawError {
  return new DrawError(
    'invalidState',
    `The document changed while it was written out: the feature "${feature.id}" is in ${what}. ` +
      'Write it out again after draw.waitForWrites(), with the document read-only',
  );
}

/** The pieces of the text of `native` (see the head of the file) */
function* nativePieces(
  store: InstanceDocument,
  perPart: number,
): Generator<Piece, void, undefined> {
  // What is written as it is when it starts
  const metadata = store.getMetadata();
  const now = new Date().toISOString();
  let layers = store.listLayers().map((layer) => documentLayerOf(store, layer));
  const layerOrder = [...store.getLayerOrder()];
  let groups = store.listGroups().map((group) => documentGroupOf(store, group));
  const headLayers = new Set(layers.map((layer) => layer.id));
  const headGroups = new Map(groups.map((group) => [group.id, group.layerId]));
  const { features, release } = featuresFromNow(store);
  const counts = partCounter(perPart);
  try {
    yield `{"version":${JSON.stringify(NATIVE_VERSION)}`;
    yield `,"created":${JSON.stringify(now)},"modified":${JSON.stringify(now)}`;
    if (Object.keys(metadata).length > 0) yield member(',', 'metadata', JSON.stringify(metadata));
    yield ',"layers":[';
    for (let i = 0; i < layers.length; i++) {
      if (i > 0) yield ',';
      yield* objectPieces(layers[i], 'items', counts);
    }
    // The items are let go of once written
    layers = [];
    yield `],"layerOrder":${JSON.stringify(layerOrder)},"groups":[`;
    for (let i = 0; i < groups.length; i++) {
      if (i > 0) yield ',';
      yield* objectPieces(groups[i], 'featureIds', counts);
    }
    groups = [];
    yield '],"features":[';
    /** The files the features written name */
    const usedFileIds = new Set<string>();
    let separator = '';
    for (const feature of features) {
      if (!headLayers.has(feature.layerId)) {
        throw changedError(feature, `the layer "${feature.layerId}" the text does not have`);
      }
      const { groupId } = feature;
      if (groupId !== undefined) {
        const groupLayerId = headGroups.get(groupId);
        if (groupLayerId === undefined) {
          throw changedError(feature, `the group "${groupId}" the text does not have`);
        }
        if (groupLayerId !== feature.layerId) {
          throw changedError(
            feature,
            `the group "${groupId}", which the text has in another layer`,
          );
        }
      }
      const written = documentFeatureOf(feature);
      const fileId = imageFileIdOf(written);
      if (fileId) usedFileIds.add(fileId);
      yield `${separator}${JSON.stringify(written)}`;
      separator = ',';
      if (counts()) yield CUT;
    }
    yield ']';
    // The files the features written name, as `toJSON` holds them, a part each
    const files = documentFilesOf(store, usedFileIds);
    let fileSeparator = ',"files":{';
    for (const id of Object.keys(files)) {
      yield CUT;
      yield member(fileSeparator, id, JSON.stringify(files[id]));
      fileSeparator = ',';
    }
    if (fileSeparator === ',') yield '}';
    yield '}';
  } finally {
    release();
  }
}

/** The pieces of the text of `geojson` (see the head of the file) */
function* geoJSONPieces(
  store: InstanceDocument,
  perPart: number,
): Generator<Piece, void, undefined> {
  const box = createBBoxBuilder();
  /** The features shown, in the order they are drawn, then the hidden ones, by their IDs */
  const shownIds: string[] = [];
  const hiddenIds: string[] = [];
  // The first reading: the geometries alone, and whether each feature is shown, judged as
  // `toGeoJSON` judges it (a feature of a layer on the stacking order that `shownCheck` shows)
  const { features, release } = featuresFromNow(store);
  try {
    let onOrder = new Set(store.getLayerOrder());
    let shown = shownCheck(store);
    let read = 0;
    for (const feature of features) {
      const geometry = exportedGeometryOf(feature);
      if (geometry !== undefined) box.add(geometry);
      (onOrder.has(feature.layerId) && shown(feature) ? shownIds : hiddenIds).push(feature.id);
      read += 1;
      if (read === perPart) {
        read = 0;
        yield PAUSE;
        // The layers and the groups are read again after the task
        onOrder = new Set(store.getLayerOrder());
        shown = shownCheck(store);
      }
    }
    // The features read since the last pause are a slice of their own: the first part comes in a
    // task after them
    if (read > 0) yield PAUSE;
  } finally {
    release();
  }
  const bbox = box.result();
  yield `{"type":"FeatureCollection"${bbox ? member(',', 'bbox', JSON.stringify(bbox)) : ''}`;
  yield ',"features":[';
  // The second reading: each feature with the values it has when it is reached
  const readFile = (id: string) => store.getFile(id);
  const counts = partCounter(perPart);
  let separator = '';
  for (const ids of [shownIds, hiddenIds]) {
    for (const id of ids) {
      const feature = store.getFeature(id);
      if (!feature) continue;
      const written = convertFeatureToGeoJSON(feature, readFile);
      if (!written) continue;
      yield `${separator}${JSON.stringify(written)}`;
      separator = ',';
      if (counts()) yield CUT;
    }
  }
  yield ']}';
}
