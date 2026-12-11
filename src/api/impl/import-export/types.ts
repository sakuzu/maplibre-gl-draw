// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Types internal to the Import/Export module
 */

import type { LayerRowOptions } from '../../../store/built-in/types.js';
import type { InstanceDocument } from '../../../store/document-access.js';
import type { DocumentFeature, FileData, Layer, Metadata } from '../../../store/types.js';
import type { SkippedFeature } from '../../model.js';

/** Why a feature read was not written: its layer was deleted after the load started writing */
export const LAYER_DELETED = 'layer deleted before write';

/**
 * Why a feature read was not written: a change with `reset` of another operation ended the load
 * after it started writing
 */
export const DOCUMENT_REPLACED = 'document replaced before write';

/** A layer a replacement writes again after it clears the document, with its values per position */
export interface KeptLayer {
  readonly layer: Layer;
  readonly options: LayerRowOptions;
}

/**
 * What a replacement keeps of the document it replaces, read before the clear and written again
 * after it, with the same IDs and values
 */
export interface KeptState {
  readonly layers: readonly KeptLayer[];
  /** The stacking order, the entries that are not layers included; none to write when absent */
  readonly layerOrder?: readonly string[];
  /** The metadata; none to write when absent */
  readonly metadata?: Metadata;
  readonly files: readonly FileData[];
}

/** What one item of a load wrote, from which its `LoadResult` is made */
export interface LoadTally {
  /** The features it wrote */
  changedCount: number;
  /** The IDs of the features it wrote, in the order of the input */
  readonly featureIds: string[];
  /** The features read that it did not write, with the reason, in no order */
  readonly skipped: SkippedFeature[];
  /** The layer created from `LoadOptions.layer`, once written */
  layerId?: string;
  /** The group created from `LoadOptions.group`, once written */
  groupId?: string;
}

/** The writes of a load: what the Store refused, after which nothing more is written */
export interface LoadWrites {
  /**
   * Notes a write: false when the Store refused it (or the document is read-only), the load then
   * writing nothing more
   *
   * @returns The value given
   */
  note(applied: boolean): boolean;
  /** Whether a write was refused */
  readonly refused: boolean;
}

/**
 * A load whose source is read, checked and decoded, written as items of one bulk edit: its head,
 * then its files, its groups and its features, in that order, each a number of items from 0. A
 * write writes against the document as it is then (others may write between two parts). Nothing
 * that can fail is left to the writes but the collision of an ID a GeoJSON load cannot resolve.
 */
export interface PreparedLoad {
  /** The format that was detected */
  readonly format: 'native' | 'geojson' | 'image';
  /** Whether the load replaces the document */
  readonly replace: boolean;
  /** What it wrote so far */
  readonly tally: LoadTally;
  /**
   * The IDs a document of the library brings: of its layers, and of its groups and features
   * (which an ID of a layer or a group a later item of the operation creates may not take)
   */
  readonly brings?: {
    readonly layerIds: readonly string[];
    /** The layers in the stacking order the head writes after the `default-layer` it keeps */
    readonly layerOrder: readonly string[];
    /**
     * A feature with positions that names the `default-layer` of the document, kept by the
     * replacement; undefined when there is none, or when the data has a `default-layer`
     */
    readonly onKeptLayer: string | undefined;
    hasItem(id: string): boolean;
  };
  /**
   * What a replacement keeps of the document, read before the clear: the `default-layer` a
   * document of the library does not have, or the layers, the stacking order, the metadata and
   * the files a GeoJSON or an image keeps. It clears nothing
   */
  keeps(document: InstanceDocument): KeptState;
  /**
   * Writes the head of the load, in the first part of the operation: the layers, the stacking
   * order and the metadata of a document of the library; the layer the features go into, decided
   * once, for a GeoJSON and an image. It clears nothing
   *
   * @param currentLayerId - The current layer the check of the load decided for this item, which
   *   a feature goes into when it has no layer of its own there; the current layer of the
   *   instance when left out
   */
  head(document: InstanceDocument, writes: LoadWrites, currentLayerId?: string): void;
  /**
   * The layer every feature of the load goes into, once the head is written (where the group of
   * `LoadOptions.group` is created); undefined when the features name their layers
   */
  targetLayerId(): string | undefined;
  /**
   * The layers the features of a GeoJSON or an image would go into, decided as the head decides
   * them, before it is written: from whether a layer will be there then, and the current layer
   * then (the empty string when it is not known). Only the features with positions count. None
   * for a document of the library, whose features name the layers it brings
   */
  targetsAt?(isThere: (id: string) => boolean, current: string): readonly string[];
  readonly fileCount: number;
  /** Writes the files from `from`, `count` of them; the files written */
  writeFiles(document: InstanceDocument, writes: LoadWrites, from: number, count: number): number;
  readonly groupCount: number;
  /** Writes the groups from `from`, `count` of them; the groups written */
  writeGroups(document: InstanceDocument, writes: LoadWrites, from: number, count: number): number;
  readonly featureCount: number;
  /**
   * Writes the features from `from`, `count` of them, adding the IDs it wrote and the features it
   * left out to the tally
   *
   * @returns The features it went through: fewer than `count` only when it met an error it does
   *   not throw (`failure`)
   */
  writeFeatures(
    document: InstanceDocument,
    writes: LoadWrites,
    from: number,
    count: number,
  ): number;
  /** The index in the input of the feature `i` of the load (the `index` of `SkippedFeature`) */
  indexOf(i: number): number;
  /** The error the writes met, which stops the load (a collision of IDs not resolved) */
  failure(): { readonly error: unknown } | undefined;
  /** Called in the last part of the operation, stopped or not, once its items are written */
  end(document: InstanceDocument, stopped: boolean): void;
}

/**
 * GeoJSON import result (internal use).
 *
 * For a feature that contains image data, fileData is returned alongside it.
 */
export interface ConvertedFeatureResult {
  /** The feature, of the geometry `null` for a feature without one */
  feature: DocumentFeature;
  fileData?: FileData;
  /**
   * The ID the input gives the feature, on the first feature made from it (the parts of a
   * flattened Multi and of a GeometryCollection come from one feature of the input)
   */
  sourceId?: string;
  /** The ID of the file the input names for the embedded image, when it names one */
  sourceFileId?: string;
}

/**
 * Options for GeoJSON import
 */
export interface GeoJSONImportOptions {
  /**
   * Whether to expand Multi* geometries into features with a single geometry
   *
   * The default is false, which keeps MultiPoint / MultiLineString / MultiPolygon
   * as Multi features as they are (so properties are not duplicated).
   * Setting it to true expands them as before, assigning a new ID to each part.
   */
  flattenMulti?: boolean;
  /**
   * The layer every feature goes into, over the layer a feature names itself with
   * `maplibre-gl-draw:layerId`. A group of another layer is then dropped from the feature
   */
  layerId?: string;
  /**
   * Whether the load replaces the document: it keeps the layers, the stacking order, the metadata
   * and the files, and the features and the groups of the document are gone
   */
  replace?: boolean;
  /**
   * The group every feature goes into, created by the load (`LoadOptions.group`): every feature
   * then goes into one layer (the one of `layerId`, else the current one) and leaves the group it
   * names
   */
  groupId?: string;
  /** IDs the features must not take, such as those of a layer and a group the load creates */
  reservedIds?: ReadonlySet<string>;
}
