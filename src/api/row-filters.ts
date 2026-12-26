// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.rowFilters`: the features of the layers this client shows, by a function per layer,
 * without changing the document
 */

/**
 * Which features of a layer are shown, by the values of their properties. It is asked again only
 * for the features a change creates, moves into the layer or writes one of `propertyKeys` of, so
 * its answer must depend on the values it is given alone.
 */
export interface RowFilter {
  /** The keys of the properties `isShown` reads */
  readonly propertyKeys: readonly string[];
  /**
   * Whether a feature is shown; the values are in the order of `propertyKeys`, `undefined` for a
   * property the feature does not have. It writes nothing and changes nothing of the instance.
   * When it throws for a feature a change wrote, the feature is shown and the error is logged.
   */
  isShown(values: readonly unknown[]): boolean;
}

/**
 * The filters of the layers on this client, one per layer. A feature the filter of its layer hides
 * is treated as one hidden with `draw.hidden`: it is not drawn, clicked, selected or snapped to,
 * and it leaves the selection. The document stays as it is, and the filters work while the instance
 * is read-only. The filter of a layer goes when the layer is deleted.
 */
export interface RowFilterCollection {
  /**
   * Sets the filter of a layer, in place of the one it has. It is asked about every feature of the
   * layer before the call returns; when `isShown` throws, the error is thrown and the filter before
   * stays.
   *
   * @throws `DrawError` with the code `notFound` when there is no such layer, and with
   *   `invalidInput` when the filter is not a {@link RowFilter}
   */
  set(layerId: string, filter: RowFilter): void;
  /** The filter of a layer; undefined when it has none */
  get(layerId: string): RowFilter | undefined;
  /**
   * Whether the filter of its layer hides the feature with this ID; false for an ID that is not a
   * feature of the document
   */
  isHidden(featureId: string): boolean;
  /**
   * The references given (`RowRef` of the `/store` entry) whose features no filter hides, in the
   * order given; the reference of no feature of the document is left out
   */
  listShown(refs: Int32Array): Int32Array;
  /**
   * Takes the filter of a layer away: its features are shown again.
   *
   * @returns False when the layer has no filter
   */
  remove(layerId: string): boolean;
}
