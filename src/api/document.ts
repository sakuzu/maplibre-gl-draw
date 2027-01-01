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
   * before it is written writes nothing; a `File` or a `Blob` is read whole first, as any other
   * source. An object given is not to be changed until the promise settles. Then it is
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
   *   `group` that is taken, or `invalidState` when the document has no layer for the features
   *   of a GeoJSON or an image loaded without `layer` and `layerId`, when the `acceptsId` option
   *   throws (its error is `details.cause`), or when the instance is destroyed before the load ends
   *   (the parts written before then stay)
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
  /**
   * The whole document in the format of the library, made at once: for a large document, it is
   * written out a part at a time with {@link DocumentResource.stringify} instead.
   */
  toJSON(): DrawDocument;
  /**
   * The whole document as GeoJSON, made at once. The values of the library are kept in
   * `properties` under the prefixed keys, the heights and the measures GeoJSON has no place for
   * among them (see {@link featuresToGeoJSON}). For a large document, see
   * {@link DocumentResource.stringify}.
   */
  toGeoJSON(): FeatureCollection<Geometry | null>;
  /**
   * Writes the whole document out as text, given as an iterator of strings, a part at a time,
   * for a document of any size: the
   * parts joined are the text of `JSON.stringify(draw.document.toJSON())` (`native`) or of
   * `JSON.stringify(draw.document.toGeoJSON())` (`geojson`), and the map is drawn between two
   * parts, so that 100,000 features are never made at once.
   *
   * It writes the features there are when it starts, in their order then, each with the
   * values it has when it is reached, as {@link FeaturesCollection.iterate} reads them: a
   * feature deleted before it is reached is left out, and one created afterwards is not
   * written. A file that must hold one state of the document is written after
   * `draw.waitForWrites()`, with the document read-only while it is written.
   *
   * @param format - `native` for the format of the library, `geojson` for GeoJSON
   * @param options - `featuresPerPart` is the number of features written in one part (1,000
   *   when it is left out). `getFile` gives the content of a file an `Image` names and the
   *   document does not hold, a PNG, JPEG, WebP or GIF, which is then written as the files of
   *   the document are; it is asked for one file at a time, once the one before is written
   *   (`geojson` asks again for each image that names the same file). An
   *   image it gives `undefined` for, and any such image when it is left out, is written with
   *   the ID of its file alone. When it fails, the iterator fails with the same error; when it
   *   gives something else, with a `DrawError` (`invalidInput`, or `unsupportedFormat` for a
   *   `Blob` of another format)
   * @returns An iterator of the parts of the text
   * @throws `DrawError` with the code `invalidInput`, at the call, when the format or the options
   *   have the wrong value. The iterator fails with the code `invalidState` when the instance is
   *   destroyed before the text ends and, with `native`, when a feature it reaches has moved into
   *   a layer or a group created after the writing started, or is in a group that has moved to
   *   another layer since: a load would refuse the text, so the parts given before are not to be
   *   kept. No other change of the document makes it fail
   */
  stringify(
    format: 'native' | 'geojson',
    options?: {
      featuresPerPart?: number;
      /** The content of a file the document does not hold */
      getFile?: (id: string) => Promise<Blob | undefined>;
    },
  ): AsyncIterableIterator<string>;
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
