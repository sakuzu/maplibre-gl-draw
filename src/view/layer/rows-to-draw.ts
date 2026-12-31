// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the drawing reads of the rows it packs, whatever holds them (`RowsToDraw`)
 *
 * The packing of the rows into chunks (`table-collect.ts`) and their classification
 * (`table-partition.ts`) read a row by its group and its number there: its type, its geometry, its
 * box, its attributes, the number of its style and the id of its feature. They read it through this
 * interface only, so they do not know where the rows are held. The rows of a Store are read through
 * `rowsToDrawOf`, from the reader of the drawing (`DrawnRows`), which returns the holder of a
 * geometry its tables make. A reader may instead fill the same holder each time (`geometryOf`), so
 * what it returns is read before the next call.
 *
 * @internal
 */

import type { FeatureStyle } from '../../shared/types/model.js';
import { type DrawnRows, type RowGroup, rowValue } from '../../store/built-in/drawn-rows.js';
import type { LayerPictures } from './layer-pictures.js';

/**
 * The geometries of one type a row is read from: its coordinates, and the offsets of each level of
 * its parts (none for a point)
 *
 * @internal
 */
export interface DrawnGeometryReader {
  /** The type of the geometries, as GeoJSON names it */
  readonly type: string;
  /** The number of offset arrays */
  readonly depth: number;
  readonly coords: Float64Array;
  /** The number of values per coordinate */
  readonly stride: number;
  readonly offsets: readonly Int32Array[];
  /** The first coordinate of the run of a geometry */
  vertexStart(at: number): number;
  /** The first two values of coordinate `v` */
  position(v: number): number[];
  /** The coordinates of a geometry, nested as its type nests them */
  coordinatesOf(at: number): unknown;
}

/**
 * The geometry of a row as it is drawn: the reader it is read from and its place there (read before
 * the next row is: the holder may be used again)
 *
 * @internal
 */
export interface DrawnGeometry {
  readonly reader: DrawnGeometryReader;
  readonly at: number;
}

/**
 * The rows as they are packed and classified
 *
 * @typeParam G What a row is numbered in: a row group of a Store, or a run of rows of a dataset
 * @internal
 */
export interface RowsToDraw<G extends object> {
  /** The number of rows of a group */
  lengthOf(group: G): number;
  /** The type of the feature of a row */
  typeOf(group: G, row: number): string;
  /** Whether a row has a geometry */
  hasGeometry(group: G, row: number): boolean;
  /** The geometry of a row as it is drawn (undefined for a row without one) */
  geometryOf(group: G, row: number): DrawnGeometry | undefined;
  /**
   * The box of the positions of a row as it is drawn, written to `out` as
   * `[minX, minY, maxX, maxY]` (false for a row without one)
   */
  boxOf(group: G, row: number, out: Float64Array): boolean;
  /**
   * The number an attribute of a row holds as it is drawn (undefined for none, or for a value that
   * is not a number): the one a sketch gives it, where one does
   */
  numberOf(group: G, row: number, key: string): number | undefined;
  /** The value an attribute of a row holds, as it is held (undefined for none) */
  attributeOf(group: G, row: number, key: string): unknown;
  /** The number of the style of a row (-1 for a row of no style) */
  styleNumberOf(group: G, row: number): number;
  /** The style of a number (undefined for a number of no style) */
  styleOf(number: number): Readonly<FeatureStyle> | undefined;
  /** The times a number of style was given to another style (what is kept of it is read again) */
  styleEpochOf(number: number): number;
  /**
   * The number of the picture a point is drawn with (from 1), whose place its drawing finds in a
   * table (`rows-pictures.ts`); 0 for a row without one
   */
  pictureNumberOf(group: G, row: number): number;
  /** The id of the feature of a row (undefined for none) */
  featureIdOf(group: G, row: number): string | undefined;
  /**
   * The zoom the widths of the rows without a created zoom of their own are measured at: that of
   * the layer they are drawn in (undefined for none, and for a dataset)
   */
  readonly layerZoom?: number | undefined;
}

/**
 * The rows of a Store as they are packed and classified
 *
 * @param rows The reader of the rows, asked at each read (the reader of the rows as drawn answers
 *   for the sketches applied then)
 * @param pictures The pictures of the points of the layer the rows are drawn in (none when omitted)
 * @param layerZoom Gives the zoom the widths of the layer are measured at (none when omitted)
 * @internal
 */
export function rowsToDrawOf(
  rows: DrawnRows,
  pictures?: LayerPictures,
  layerZoom?: () => number | undefined,
): RowsToDraw<RowGroup> {
  return {
    get layerZoom() {
      return layerZoom?.();
    },
    lengthOf: (group) => group.data.length,
    typeOf: (group, row) => rows.typeOf(group, row),
    hasGeometry: (group, row) => rows.hasGeometry(group, row),
    geometryOf: (group, row) => rows.geometryOf(group, row),
    boxOf: (group, row, out) => rows.boxOf(group, row, out),
    numberOf: (group, row, key) => rows.numberOf(group, row, key),
    attributeOf: (group, row, key) => rowValue(group, row, key),
    styleNumberOf: (group, row) => rows.styleNumberOf(group, row),
    styleOf: (number) => rows.styleOf(number),
    styleEpochOf: (number) => rows.styleEpochOf(number),
    pictureNumberOf: (group, row) => {
      if (!pictures?.on || rows.typeOf(group, row) !== 'Point') return 0;
      const { property } = pictures;
      return pictures.numberOf(
        rows.styleOf(rows.styleNumberOf(group, row)),
        // The value the document holds, as the style rule of the layer reads it
        property === undefined ? undefined : rowValue(group, row, property),
      );
    },
    featureIdOf: (group, row) => rows.idOf(rows.refOf(group, row)),
  };
}
