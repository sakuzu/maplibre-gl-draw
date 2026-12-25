// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The system of the coordinates of the tables, from the spatial indexing a Store is given
 */

import type { CoordinateSystem } from '@sakuzu/kasane';
import type { RowSpatialIndexing } from './types.js';

/**
 * The spatial indexing of a Store as the tables take it (`coordinateSystem` of `@sakuzu/kasane`)
 *
 * @internal
 */
export function coordinateSystemOf(indexing: RowSpatialIndexing): CoordinateSystem {
  return {
    writeBBox: (coords, stride, from, to, out, at) =>
      indexing.writeRowBBox(coords, stride, from, to, out, at),
    ...(indexing.getSortKey && {
      getSortKey: (x: number, y: number) => indexing.getSortKey?.(x, y) as number,
    }),
  };
}
