// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.document`: the whole document, to load, to follow its changes and to write out
 */

import type { FeatureCollection, Geometry } from 'geojson';
import type { BulkItemWork } from '../../operations/bulk-work.js';
import type { DocumentAccess, InstanceDocument } from '../../store/document-access.js';
import type { Coordinate } from '../../store/types.js';
import type { DocumentResource } from '../document.js';
import { DrawError } from '../errors.js';
import type { EditCounts } from '../features.js';
import type { DrawDocument, LoadOptions, LoadResult, LoadSource } from '../model.js';
import type { BulkEdits } from './bulk-edits.js';
import type { GroupShell } from './groups.js';
import { prepareGroupShell } from './groups.js';
import { makeIdSet } from './id-set.js';
import { type CheckSlices, createCheckSlices } from './import-export/check-slices.js';
import { isNativeFormat, toFeatureCollection } from './import-export/format-detection.js';
import { exportGeoJSON } from './import-export/geojson-export.js';
import { prepareGeoJSON } from './import-export/geojson-import.js';
import { prepareImage } from './import-export/image-import.js';
import { exportNative, prepareNative } from './import-export/native-format.js';
import { stringifyDocument } from './import-export/stringify.js';
import { DOCUMENT_REPLACED, type LoadWrites, type PreparedLoad } from './import-export/types.js';
import type { PreparedLayer } from './layers.js';
import { prepareLayer } from './layers.js';
import type { ResourceDeps } from './shared.js';
import { invalidInput, isRecord, isTaken, notFound } from './shared.js';

/** A source after the files and the strings are read */
type ReadSource = { kind: 'data'; data: unknown } | { kind: 'image'; file: File };

/** The source of the writes of a load, of every format, as its notification carries it */
const LOAD_SOURCE = 'load';

/** The keys of the group of the options of a load */
const GROUP_KEYS = ['id', 'name', 'visible', 'locked'] as const;

/** The layer a replacement by a document of the library keeps when the data does not have it */
const DEFAULT_LAYER_ID = 'default-layer';

/** A load read and checked, with the layer and the group it creates when it is written */
interface PreparedItem {
  load: PreparedLoad;
  layer: PreparedLayer | undefined;
  group: GroupShell | undefined;
  /** The layer `LoadOptions.layerId` names */
  layerId: string | undefined;
}

/** What `draw.document` writes with besides the dependencies of the resources */
export interface DocumentOptions {
  /** The bulk edits of the instance, which write the loads */
  readonly edits: BulkEdits;
  /**
   * Called after each load that read something, once its last part is written, with the result
   * of each item and the source its writes carried
   */
  readonly onLoaded?: (result: LoadResult, source: string) => void;
  /** Subscribes to the changes of the document (the events of the instance) */
  readonly subscribe?: DocumentResource['subscribe'];
}

/**
 * Creates `draw.document`
 *
 * @internal
 */
export function createDocument(
  deps: Pick<
    ResourceDeps,
    | 'store'
    | 'autoNameGenerator'
    | 'generateId'
    | 'getActiveLayerId'
    | 'setActiveLayerId'
    | 'acceptedIds'
  >,
  { edits, onLoaded, subscribe }: DocumentOptions,
): DocumentResource {
  const { store } = deps;
  /**
   * Whether an ID the load brings or is given can be kept (`acceptsId`, what it throws a
   * DrawError); none when every ID is
   */
  const acceptsId = deps.acceptedIds?.asks ? deps.acceptedIds.acceptsLoaded : undefined;

  /**
   * Reads the sources of a load, checks them and writes them as one bulk edit, in the place the
   * load took in the queue of the bulk edits when it was called; null when the document is
   * read-only. Every failure is a DrawError, and one before the first part writes nothing
   */
  const loadItems = async (
    items: readonly { source: LoadSource; options?: LoadOptions }[],
  ): Promise<LoadResult[] | null> => {
    const slot = edits.reserve();
    const slices = createCheckSlices(edits);
    // Everything is read before anything is written, so a failure writes nothing
    const prepared: PreparedItem[] = [];
    try {
      const pending = new Set<string>();
      const createdLayers = new Set<string>();
      for (const { source, options } of items) {
        const item = await prepare(source, options, pending, createdLayers, slices);
        if (!item) {
          slot.abandon();
          return null;
        }
        prepared.push(item);
      }
    } catch (error) {
      slot.abandon();
      throw error;
    }
    const written = loadWork(store, prepared, edits, deps);
    const counts = await slot.begin(written.work, LOAD_SOURCE);
    if (!counts) return null;
    const results = prepared.map((item) => resultOf(store, item, counts));
    for (const result of results) onLoaded?.(result, LOAD_SOURCE);
    return results;
  };

  /**
   * Reads a source, or null when the document is read-only; every failure is a DrawError
   *
   * @param pending - The IDs the layers and groups of the same write take, added to
   * @param createdLayers - The IDs of the layers the earlier items of the same write create,
   *   added to: a later item may name one with `layerId`
   */
  const prepare = async (
    source: LoadSource,
    options: LoadOptions | undefined,
    pending: Set<string>,
    createdLayers: Set<string>,
    slices: CheckSlices,
  ) => {
    try {
      return await read(source, options, pending, createdLayers, slices);
    } catch (error) {
      // Whatever went wrong, the promise rejects with a DrawError
      throw asDrawError('invalidInput', error);
    }
  };

  return {
    subscribe(listener, options) {
      if (!subscribe) {
        throw new DrawError('invalidState', 'The changes of this document are not followed');
      }
      return subscribe(listener, options);
    },

    async load(source, options) {
      return (await loadItems([{ source, options }]))?.[0] ?? null;
    },

    async loadMany(items) {
      if (!Array.isArray(items)) throw invalidInput('The items must be an array');
      for (const item of items as unknown[]) {
        if (!isRecord(item) || !('source' in item)) {
          throw invalidInput('Each item must be an object with a source');
        }
      }
      return loadItems(items);
    },

    toJSON: (): DrawDocument => exportNative(store),

    toGeoJSON: (): FeatureCollection<Geometry | null> => exportGeoJSON(store),

    stringify: (format, options) => stringifyDocument(store, edits, format, options),
  };

  async function read(
    source: LoadSource,
    given: LoadOptions | undefined,
    pending: Set<string>,
    createdLayers: Set<string>,
    slices: CheckSlices,
  ): Promise<PreparedItem | null> {
    const options = given ?? {};
    if (!isRecord(options as unknown)) throw invalidInput('The options must be an object');
    const mode = options.mode;
    if (mode !== undefined && mode !== 'replace' && mode !== 'merge') {
      throw invalidInput('mode must be replace or merge');
    }
    if (options.layer !== undefined && options.layerId !== undefined) {
      throw invalidInput('layer and layerId cannot be given together');
    }
    // A layer an earlier item of the same write creates is known: it is written before this one
    if (
      options.layerId !== undefined &&
      !store.getLayer(options.layerId) &&
      !createdLayers.has(options.layerId)
    ) {
      throw notFound('layer', options.layerId);
    }
    // The new layer and group take their IDs now, so that the items of one write differ; an ID
    // given to them is asked as the creations ask it
    const layer =
      options.layer !== undefined
        ? prepareLayer(deps, options.layer, pending, acceptsId)
        : undefined;
    if (layer) {
      pending.add(layer.layer.id);
      createdLayers.add(layer.layer.id);
    }
    const group =
      options.group !== undefined
        ? prepareGroupShell(deps, options.group, GROUP_KEYS, pending, acceptsId)
        : undefined;
    if (group) pending.add(group.id);
    if (store.isReadOnly()) return null;
    const load = await readLoad(source, options, layer?.layer.id ?? options.layerId, {
      groupId: group?.id,
      creates: layer !== undefined || group !== undefined,
      reservedIds: pending,
      slices,
    });
    return { load, layer, group, layerId: options.layerId };
  }

  /**
   * Reads a source into a load of its format
   *
   * @param layerId - The layer every feature goes into: the one given, or the one the load
   *   creates
   */
  async function readLoad(
    source: LoadSource,
    options: LoadOptions,
    layerId: string | undefined,
    extra: {
      groupId: string | undefined;
      creates: boolean;
      reservedIds: ReadonlySet<string>;
      slices: CheckSlices;
    },
  ): Promise<PreparedLoad> {
    const mode = options.mode;

    const read = await readSource(source);
    const importDeps = {
      store,
      autoNameGenerator: deps.autoNameGenerator,
      generateFeatureId: deps.generateId,
      getCurrentLayerId: deps.getActiveLayerId,
      slices: extra.slices,
      acceptsId,
    };

    if (read.kind === 'image') {
      if (!options.coordinate) throw invalidInput('An image needs the coordinate option');
      return prepareImage(
        read.file,
        {
          coordinate: options.coordinate as Coordinate,
          zoom: options.zoom,
          layerId,
          flattenMulti: options.flattenMulti,
        },
        importDeps,
        { replace: mode === 'replace', groupId: extra.groupId },
      );
    }

    const { data } = read;
    if (isNativeFormat(data)) {
      if (mode === 'merge') {
        throw invalidInput('A document of the library can only replace the document');
      }
      if (extra.creates) {
        throw invalidInput('A document of the library brings its own layers and groups');
      }
      try {
        return await prepareNative(data, {
          store,
          slices: extra.slices,
          acceptsId,
          generateId: deps.generateId,
        });
      } catch (error) {
        throw asDrawError('invalidInput', error);
      }
    }
    const collection = toFeatureCollection(data);
    if (collection === null) {
      throw new DrawError(
        'unsupportedFormat',
        'The source is neither a document of the library nor GeoJSON',
      );
    }
    // The layer given to the load wins over the one a feature names
    return prepareGeoJSON(collection, importDeps, {
      flattenMulti: options.flattenMulti,
      layerId,
      replace: mode === 'replace',
      groupId: extra.groupId,
      reservedIds: extra.reservedIds,
    });
  }
}

/** Where the items of a load are: the head is item 0, then those of each load in their order */
interface Segment {
  readonly item: number;
  readonly kind: 'files' | 'groups' | 'features';
  /** The first item of the segment */
  readonly start: number;
  readonly count: number;
}

/**
 * The work of the bulk edit of a load: its items are the head of the operation (item 0), then
 * the files, the groups and the features of each load in the order of the loads. A load that a
 * later replacement of the same operation would replace writes only what that replacement
 * keeps: nothing before a document of the library, its head and its files before a GeoJSON or an
 * image, so that the document at the end is the one the loads written one after another give
 *
 * The head clears the document for a replacement, with what it keeps written again, and then
 * writes the head of each load: the layer of `LoadOptions.layer`, the head of the load, and the
 * group of `LoadOptions.group`. What the checks before it refuse (`prepare`) writes nothing.
 *
 * @param current - The current layer of the instance, read by the checks, and set by the head
 *   of an item to the layer that stands for it once it is gone
 */
function loadWork(
  document: DocumentAccess & Parameters<PreparedLoad['head']>[0],
  prepared: readonly PreparedItem[],
  clock: Pick<BulkEdits, 'now' | 'budgetMs'>,
  current: Pick<ResourceDeps, 'getActiveLayerId' | 'setActiveLayerId'>,
): { work: BulkItemWork } {
  let firstReplace = -1;
  let lastReplace = -1;
  let lastNative = -1;
  prepared.forEach(({ load }, i) => {
    if (!load.replace) return;
    if (firstReplace < 0) firstReplace = i;
    lastReplace = i;
    if (load.format === 'native') lastNative = i;
  });
  /** Whether a load writes nothing (a later document of the library replaces all of it) */
  const writesNothing = (i: number): boolean => i < lastNative;
  /** Whether a load writes no group nor feature (a later replacement replaces them) */
  const writesNoFeatures = (i: number): boolean => i < lastReplace;
  // What a replacement keeps of the document: what the last document of the library keeps, or
  // else what a GeoJSON or an image keeps
  const keeper = prepared[lastNative >= 0 ? lastNative : firstReplace]?.load;

  const segments: Segment[] = [];
  let itemCount = 1;
  prepared.forEach(({ load }, i) => {
    if (writesNothing(i)) return;
    const counts: [Segment['kind'], number][] = [['files', load.fileCount]];
    if (!writesNoFeatures(i)) {
      counts.push(['groups', load.groupCount], ['features', load.featureCount]);
    }
    for (const [kind, count] of counts) {
      if (count === 0) continue;
      segments.push({ item: i, kind, start: itemCount, count });
      itemCount += count;
    }
  });
  /** The features of each load the writes went through */
  const featuresDone = prepared.map(() => 0);
  let wroteAny = false;
  let refused = false;
  let failure: { readonly error: unknown } | undefined;
  const writes: LoadWrites = {
    note(applied) {
      if (applied) wroteAny = true;
      else refused = true;
      return applied;
    },
    get refused() {
      return refused;
    },
  };
  let segment = 0;
  /** The current layer of each item, decided by the check before the head */
  let currents: readonly (CurrentLayer | undefined)[] = [];

  /** Writes the head of the operation; nothing more once the Store refused a write */
  const writeHead = (): void => {
    if (keeper) {
      const kept = keeper.keeps(document);
      if (!writes.note(document.clear())) return;
      for (const { layer, options } of kept.layers) {
        if (!writes.note(document.createLayer(layer, options))) return;
      }
      if (kept.layerOrder && !writes.note(document.setLayerOrder([...kept.layerOrder]))) return;
      if (kept.metadata && Object.keys(kept.metadata).length > 0) {
        if (!writes.note(document.setMetadata(kept.metadata))) return;
      }
      for (const file of kept.files) {
        if (!writes.note(document.createFile(file))) return;
      }
    }
    for (let i = 0; i < prepared.length; i++) {
      const { load, layer, group } = prepared[i];
      if (writesNothing(i)) continue;
      if (layer && writes.note(document.createLayer(layer.layer))) {
        load.tally.layerId = layer.layer.id;
        if (layer.index !== undefined) {
          const order = document.getLayerOrder().filter((id) => id !== layer.layer.id);
          order.splice(Math.min(layer.index, order.length), 0, layer.layer.id);
          writes.note(document.setLayerOrder(order));
        }
      }
      if (refused) return;
      load.head(document, writes, currents[i]?.id);
      if (refused) return;
      // The layer that stands for the current layer of the instance, gone, becomes it, as it
      // does when a load written alone asks for the current layer
      const decided = currents[i];
      if (decided?.standsIn) current.setActiveLayerId(decided.id);
      const layerId = load.targetLayerId();
      // No group is created when nothing is read, or the features are not written
      if (group && layerId !== undefined && load.featureCount > 0 && !writesNoFeatures(i)) {
        if (!writes.note(document.createGroup({ ...group, layerId }))) return;
        load.tally.groupId = group.id;
      }
    }
  };

  /**
   * Brings the group of `LoadOptions.group` to the front of its layer before its first feature is
   * written, where the features land: the features of the earlier items went in front of it
   */
  const frontOfLayer = (groupId: string | undefined): void => {
    const group = groupId === undefined ? undefined : document.getGroup(groupId);
    if (!group || groupId === undefined) return;
    const count = document.countItems(group.layerId);
    if (document.listItemIds(group.layerId, count - 1, count)[0] === groupId) return;
    writes.note(document.moveGroups([groupId], group.layerId, undefined));
  };

  /** Writes items of one segment from the item `at`, `most` of them at most; those written */
  const writeSegment = (at: number, most: number): number => {
    while (at >= segments[segment].start + segments[segment].count) segment += 1;
    const { item, kind, start, count } = segments[segment];
    const { load } = prepared[item];
    const from = at - start;
    // A file is heavy: one at a time, so that the time is read after each
    const n = Math.min(count - from, most, kind === 'files' ? 1 : most);
    if (kind === 'files') return load.writeFiles(document, writes, from, n);
    if (kind === 'groups') return load.writeGroups(document, writes, from, n);
    if (from === 0) frontOfLayer(load.tally.groupId);
    const wrote = load.writeFeatures(document, writes, from, n);
    featuresDone[item] = from + wrote;
    failure ??= load.failure();
    return wrote;
  };

  const work: BulkItemWork = {
    itemCount,
    appliesFirst: false,
    prepare: () => {
      currents = checkBeforeHead(
        document,
        prepared,
        writesNothing,
        writesNoFeatures,
        current.getActiveLayerId(),
      );
    },
    writeItems(from, count) {
      // Once the Store refused a write, the load writes nothing more and goes to its end
      if (refused) return count;
      const started = clock.now();
      let done = 0;
      while (done < count) {
        if (from + done === 0) {
          writeHead();
          done += 1;
        } else {
          const most = count - done;
          const wrote = writeSegment(from + done, most);
          done += wrote;
          if (failure) return done;
        }
        if (refused) return count;
        if (clock.now() - started >= clock.budgetMs) break;
      }
      return done;
    },
    outcome() {
      if (failure) return failure;
      if (refused) return wroteAny ? 'stopped' : 'refused';
      return undefined;
    },
    end(stopped) {
      let changed = 0;
      prepared.forEach(({ load }, i) => {
        // The features a change with reset of another operation kept the load from writing
        if (!stopped && !refused && !writesNothing(i) && !writesNoFeatures(i)) {
          for (let k = featuresDone[i]; k < load.featureCount; k++) {
            load.tally.skipped.push({ index: load.indexOf(k), reason: DOCUMENT_REPLACED });
          }
        }
        if (!writesNothing(i)) load.end(document, stopped);
        changed += load.tally.changedCount;
      });
      return changed;
    },
    createdIds: () => prepared.flatMap(({ load }) => load.tally.featureIds),
  };
  return { work };
}

/** The current layer the check of a load decided for an item */
interface CurrentLayer {
  readonly id: string;
  /** Whether it stands for the current layer of the instance, gone */
  readonly standsIn: boolean;
}

/**
 * The checks of a load just before its head is written, the items in their order: what they
 * refuse writes nothing
 *
 * - A `layerId` no longer in the document, nor created by an earlier item: `notFound`
 * - An ID of `layer` or `group` taken in the document, or brought by an earlier document of the
 *   library: `alreadyExists`
 * - Features of a GeoJSON or an image with no layer to go into, when no layer is expected in the
 *   document as the item is written (those an earlier item creates and those a document of the
 *   library leaves counted): `invalidState`
 * - Features with positions whose layer, as the head will decide it, has positions of other
 *   than two values: those of a GeoJSON or an image (a layer of the document, kept by a
 *   replacement or not), and those of a document of the library that name the `default-layer` it
 *   keeps. The features read have two values, and the Store would refuse them once the writes
 *   started: `invalidInput`
 *
 * The current layer each item's head takes is decided here, and handed to the head, so that the
 * check and the head cannot disagree: the current layer of the instance while it is there. Once
 * it is gone, a layer stands for it, which the head makes the current layer of the instance: the
 * first layer the head of a replacement by a document of the library creates (the
 * `default-layer` it keeps, or else the first of its `layers`), or else the first layer an item
 * creates. That is the first layer the built-in Store lists, the one the instance takes when a
 * load written alone finds its current layer gone
 *
 * @param currentLayerId - The current layer of the instance now
 * @returns The current layer of each item, undefined when none is decided
 */
function checkBeforeHead(
  document: InstanceDocument,
  prepared: readonly PreparedItem[],
  writesNothing: (i: number) => boolean,
  writesNoFeatures: (i: number) => boolean,
  currentLayerId: string,
): (CurrentLayer | undefined)[] {
  const currents: (CurrentLayer | undefined)[] = prepared.map(() => undefined);
  /** The layer that stands for the current layer of the instance once it is gone */
  let fallback: string | undefined;
  const tables = document.getTables();
  /** The layers of the document there after the replacements so far; all of them when undefined */
  let surviving: ReadonlySet<string> | undefined;
  /** The layers the items so far create or bring, all of two values */
  const newLayers = new Set<string>();
  const isThere = (id: string): boolean =>
    newLayers.has(id) || (surviving ? surviving.has(id) : document.getLayer(id) !== undefined);
  /** The number of values of a position of a layer that is there */
  const valuesOf = (id: string): number =>
    newLayers.has(id) ? 2 : (tables.getValuesPerPosition(id) ?? 2);
  let layers = document.listLayers().length;
  let hasDefault = document.getLayer(DEFAULT_LAYER_ID) !== undefined;
  const createdLayers = new Set<string>();
  const brought: NonNullable<PreparedLoad['brings']>[] = [];
  prepared.forEach(({ load, layer, group, layerId }, i) => {
    if (writesNothing(i)) return;
    if (layerId !== undefined && !document.getLayer(layerId) && !createdLayers.has(layerId)) {
      throw notFound('layer', layerId);
    }
    for (const id of [layer?.layer.id, group?.id]) {
      if (id === undefined) continue;
      const taken =
        isTaken(document as Parameters<typeof isTaken>[0], id) ||
        brought.some((b) => b.layerIds.includes(id) || b.hasItem(id));
      if (taken) {
        throw new DrawError('alreadyExists', `The ID ${JSON.stringify(id)} is already taken`, {
          id,
        });
      }
    }
    if (load.brings) {
      // A document of the library leaves its layers, and the default-layer it keeps
      surviving = new Set(load.keeps(document).layers.map(({ layer }) => layer.id));
      const { onKeptLayer } = load.brings;
      if (onKeptLayer !== undefined && !writesNoFeatures(i) && surviving.has(DEFAULT_LAYER_ID)) {
        const values = valuesOf(DEFAULT_LAYER_ID);
        if (values !== 2) {
          throw new DrawError(
            'invalidInput',
            `Invalid native data: feature "${onKeptLayer}" names the layer "${DEFAULT_LAYER_ID}" of the document, whose positions have ${values} values`,
            { id: onKeptLayer },
          );
        }
      }
      for (const id of load.brings.layerIds) newLayers.add(id);
      fallback = surviving.has(DEFAULT_LAYER_ID) ? DEFAULT_LAYER_ID : load.brings.layerIds[0];
      const own = load.brings.layerIds.includes(DEFAULT_LAYER_ID);
      layers = load.brings.layerIds.length + (hasDefault && !own ? 1 : 0);
      hasDefault ||= own;
      brought.push(load.brings);
    }
    if (layer) {
      layers += 1;
      createdLayers.add(layer.layer.id);
      newLayers.add(layer.layer.id);
      fallback ??= layer.layer.id;
      if (layer.layer.id === DEFAULT_LAYER_ID) hasDefault = true;
    }
    const needsLayer =
      load.format !== 'native' &&
      load.featureCount > 0 &&
      !writesNoFeatures(i) &&
      layer === undefined &&
      layerId === undefined;
    if (needsLayer && layers === 0) {
      throw new DrawError('invalidState', 'There is no layer to put the feature in');
    }
    const there = isThere(currentLayerId);
    const current = there ? currentLayerId : fallback;
    if (current !== undefined) currents[i] = { id: current, standsIn: !there };
    if (load.targetsAt && load.featureCount > 0 && !writesNoFeatures(i)) {
      for (const id of load.targetsAt(isThere, current ?? '')) {
        if (id === '' || !isThere(id) || valuesOf(id) === 2) continue;
        throw new DrawError(
          'invalidInput',
          `The layer ${JSON.stringify(id)} has positions of ${valuesOf(id)} values: the features read have two`,
          { layerId: id },
        );
      }
    }
  });
  return currents;
}

/** The result of one item of a load, from what it wrote and the counts of the operation */
function resultOf(store: DocumentAccess, item: PreparedItem, counts: EditCounts): LoadResult {
  const { load } = item;
  const { tally } = load;
  const result: LoadResult = {
    operationId: counts.operationId,
    changedCount: tally.changedCount,
    lockedCount: 0,
    missingCount: 0,
    stopped: counts.stopped,
    format: load.format,
    featureIds: makeIdSet(tally.featureIds),
    replaced: load.replace,
  };
  if (counts.createdIds) result.createdIds = counts.createdIds;
  // The features left out, in the order of the input, each once
  const skipped = [...tally.skipped]
    .sort((a, b) => a.index - b.index)
    .filter(
      (s, k, all) => k === 0 || s.index !== all[k - 1].index || s.reason !== all[k - 1].reason,
    );
  if (load.format === 'geojson' || skipped.length > 0) result.skipped = skipped;
  // The layer and the group created, when they are in the document at the end
  if (tally.layerId !== undefined && store.getLayer(tally.layerId)) result.layerId = tally.layerId;
  if (tally.groupId !== undefined && store.getGroup(tally.groupId)) result.groupId = tally.groupId;
  return result;
}

/** Reads a file or a string into data, or keeps an image file as it is */
async function readSource(source: LoadSource): Promise<ReadSource> {
  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    const name = typeof File !== 'undefined' && source instanceof File ? source.name : '';
    if (source.type.startsWith('image/')) {
      const file =
        typeof File !== 'undefined' && source instanceof File
          ? source
          : new File([source], name || 'image', { type: source.type });
      return { kind: 'image', file };
    }
    let text: string;
    try {
      text = await source.text();
    } catch (error) {
      throw asDrawError('unsupportedFormat', error);
    }
    return { kind: 'data', data: parseJSON(text) };
  }
  if (typeof source === 'string') return { kind: 'data', data: parseJSON(source) };
  return { kind: 'data', data: source };
}

/** Parses JSON text; text that is not JSON cannot be read */
function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw asDrawError('unsupportedFormat', error);
  }
}

/** Wraps an error of a reader into a DrawError with the code */
function asDrawError(code: 'invalidInput' | 'unsupportedFormat', error: unknown): DrawError {
  if (error instanceof DrawError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new DrawError(code, message, { cause: error });
}
