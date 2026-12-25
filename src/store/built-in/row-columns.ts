// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The columns the rows of the features are held in, in the tables and in the pages built for
 * them (`createRowPageBuilder`), and the dimensions of the positions of a row. A pure module, so
 * that a Worker that builds pages runs it as well.
 *
 * @internal
 */

import type { RowDimensions, TableColumns } from '@sakuzu/kasane';
import type { PositionAxes } from '../../shared/types/model.js';
import { valuesOfAxes } from '../../shared/utils/position-axes.js';

/**
 * The columns of the rows of the features
 *
 * @internal
 */
export const ROW_COLUMNS: TableColumns = Object.freeze({
  type: 'value',
  geometry: 'shape',
  // What the values of the positions past the longitude and the latitude are (`PositionAxes`): few
  // different ones, kept in the dictionary of each page; none in a page whose rows have none
  axes: 'value',
  style: Object.freeze({ type: 'value', dictionary: 'tables' }),
  properties: 'struct',
  hidden: 'flag',
  locked: 'flag',
  // A key per row, of as many values as there are rows: kept in the dictionary of each page
  sourceKey: 'value',
});

/**
 * The dimensions of the positions of a row, by its axes: the tables ask once per axes. A row of a
 * measure and no height is `xyzm`, its heights NaN, so that a value has the same place in every
 * position (the third is a height, the fourth a measure)
 *
 * One function for the tables and every builder of pages: the tables keep what it gave
 *
 * @internal
 */
export const ROW_DIMENSIONS: RowDimensions = Object.freeze({
  column: 'axes',
  getDimensions: (axes: unknown) => {
    switch (valuesOfAxes(axes as PositionAxes | undefined)) {
      case 2:
        return 'xy';
      case 3:
        return 'xyz';
      case 4:
        return 'xyzm';
    }
  },
});
