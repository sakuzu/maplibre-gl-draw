// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.document`: the whole document, to load and to write out
 */

import type { FeatureCollection, Geometry } from 'geojson';
import type { DocumentChange } from './events.js';
import type { UpdateSource } from './extension/store.js';
import type { FeaturesCollection } from './features.js';
import type { DrawDocument, LoadOptions, LoadResult, LoadSource } from './model.js';

/**
 * The whole document: features, layers, groups and metadata.
 */
export interface DocumentResource {
  /**
   * Reads a file, a JSON string, a document of the library or GeoJSON.
   *
   * `options.mode` decides whether the document is replaced or the features are added; it is
   * `replace` for a document of the library and `merge` for GeoJSON when it is left out.
   *
   * The source is read (and an image decoded) first, and checked whole: a load that fails
   * writes nothing; a `File` or a `Blob` is read whole first, as any other source. Then it is
   * written as one bulk edit with the source `load`, whatever the
   * format: one operation, in parts for many features, each part a `document.changed` with the
   * `operationId` of the load and the last one without `hasMoreParts` (see
   * {@link FeaturesCollection}). A replacement (`mode: 'replace'`) marks its first change
   * `reset`. The layer of `options.layer` and the group of `options.group` are created in its
   * first part. A load that the document turning read-only stops keeps the parts written
   * (`stopped`).
   *
   * @returns What was read and written, or `null` when the document is read-only
   * @throws `DrawError` (the promise rejects; every failure is a `DrawError`) with the code
   *   `unsupportedFormat` when the source cannot be read (text that is not JSON, data that is
   *   neither a document of the library nor GeoJSON, an image file that cannot be decoded), or
   *   `invalidInput` when the document is not valid (a document of the library that breaks
   *   its format, an embedded image that is broken, an image without `coordinate`, `layer`
   *   with `layerId`, `layer` or `group` with a document of the library), `notFound` for a
   *   `layerId` the document does not have, or `alreadyExists` for an ID of `layer` or
   *   `group` that is taken
   */
  load(source: LoadSource, options?: LoadOptions): Promise<LoadResult | null>;
  /**
   * Reads several sources and writes all of them as one bulk edit with the source `load`, as
   * `load` writes one: one operation, so that an import of several files is one edit. Every
   * source is read first, in order; the
   * writes then follow in the same order, each as `load` would write it, against the document
   * the earlier items left (a document of the library replaces what the earlier items wrote).
   * `document.loaded` arrives once per item, after the writes.
   *
   * An item may name with `layerId` a layer that an earlier item creates with `layer`, so the
   * items can fill one new layer and a group of it. A layer named by `layerId` that an earlier
   * item removed is replaced with the active layer. With `layer` and `group` in the options of
   * the items, an import of one layer per file and one group per folder is still one
   * operation.
   *
   * @param items - The sources, each with the options `load` takes
   * @returns What was read from each item, in the order of the items, or `null` when the
   *   document is read-only
   * @throws `DrawError` (the promise rejects) as `load` does, for the first item that cannot
   *   be read (`notFound` for a `layerId` that neither the document nor an earlier item has);
   *   nothing is written then. `invalidInput` when `items` is not an array of objects
   *   with a `source`
   */
  loadMany(
    items: readonly { source: LoadSource; options?: LoadOptions }[],
  ): Promise<LoadResult[] | null>;
  /**
   * Subscribes to the changes of the document, as `document.changed` delivers them, and asks
   * for more in them: the values the features had before each change
   * (`DocumentChange.previousValues`), for an extension that writes them back
   * (`features.restore`). The library reads and keeps those values only while a subscriber
   * asks for them, and only for the sources it names, so they cost nothing otherwise.
   *
   * A subscriber that asks for the values before lets go of the ones it no longer needs
   * (`features.releaseValues`): the values of a deletion keep the features deleted.
   *
   * @param listener - Called with each change, after the events of the resources, and after
   *   the Store has told every one of its listeners, so that it can write
   * @param options - What the changes of this subscriber carry besides the IDs
   * @returns The function that unsubscribes (an extension calls it in its `onRemove`)
   */
  subscribe(
    listener: (change: DocumentChange) => void,
    options?: DocumentSubscribeOptions,
  ): () => void;
  /** The whole document in the format of the library. */
  toJSON(): DrawDocument;
  /**
   * The whole document as GeoJSON. The values of the library are kept in `properties` under
   * the prefixed keys.
   */
  toGeoJSON(): FeatureCollection<Geometry | null>;
}

/** What the changes of a subscriber of `draw.document.subscribe` carry besides the IDs. */
export interface DocumentSubscribeOptions {
  /**
   * Whether the changes carry the values the features had before
   * ({@link DocumentChange.previousValues}): true for the changes of every source, the sources
   * whose changes carry them (an extension that writes back the edits of this client leaves out
   * `'remote'` and `'load'`, which it never writes back), `{ except }` with the sources whose
   * changes do not carry them (every other source, those an extension names included), or a
   * function that answers for each change, from its source and the number of its operation
   * (an extension that writes changes of its own, under operation numbers it took, and does not
   * want their values, answers false for those). The function is asked before the change is
   * written, once per change (once per part of a bulk edit), so that the values nobody asks for
   * are never read; it answers at once and writes nothing. False when it is left out.
   */
  previousValues?:
    | boolean
    | readonly UpdateSource[]
    | {
        readonly except: readonly UpdateSource[];
      }
    | ((change: { readonly source: UpdateSource; readonly operationId: number }) => boolean);
}
