// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of a selection of many features read with rows of sets of motion
 * (`bulk-selection.ts`), as the rows a reading held follows are: the box of every row read, the
 * rows of the sets where the document holds them, and the boxes of the rows of each set, which what
 * stands in for a box not worked out on the GPU is moved from (`SetSides`)
 *
 * @internal
 */

import { MOTION_SETS } from '../renderers/row-motion.js';
import type { HeldSides, ManySelection, SetSides } from './bulk-selection.js';
import {
  type Extent,
  newExtent,
  type ReadBoxes,
  type SetExtents,
  widen,
} from './bulk-selection-held.js';
import type { BoundingBoxCoords } from './selection-ui/index.js';

/**
 * A reading of a selection with its boxes as the rows it follows are: where the document holds the
 * rows of the sets of motion, where they are drawn the others
 *
 * @param areaCount The number of its rows with an area (the box of the only one is that of its
 *   feature)
 * @internal
 */
export function heldSelection(
  value: ManySelection,
  areaCount: number,
  boxes: ReadBoxes,
): ManySelection {
  const all: SetSides[] = [];
  const areas: SetSides[] = [];
  const whole: SetExtents = { all: newExtent(), areas: newExtent() };
  const take = (list: SetSides[], into: Extent, from: Extent, set: number, keeps: boolean) => {
    const { minX, minY, maxX, maxY } = from;
    if (!Number.isFinite(minX)) return;
    list.push({ set, keeps, sides: [minX, minY, maxX, maxY] });
    widen(into, minX, minY, maxX, maxY);
  };
  for (let set = 0; set <= MOTION_SETS; set++) {
    const extents = boxes.of(set)?.extents();
    if (!extents) continue;
    for (const [of, keeps] of [
      [extents.shaped, false],
      [extents.kept, true],
    ] as const) {
      take(all, whole.all, of.all, set, keeps);
      take(areas, whole.areas, of.areas, set, keeps);
    }
  }
  const held: HeldSides = { all, areas };
  return {
    ...value,
    bbox: all.length > 0 ? boxOfExtent(whole.all) : null,
    areaBbox: areaCount > 1 ? boxOfExtent(whole.areas) : value.areaBbox,
    held,
  };
}

/**
 * The box of an extent
 *
 * @internal
 */
export function boxOfExtent({ minX, minY, maxX, maxY }: Extent): BoundingBoxCoords {
  return {
    topLeft: [minX, maxY],
    topRight: [maxX, maxY],
    bottomRight: [maxX, minY],
    bottomLeft: [minX, minY],
    center: [(minX + maxX) / 2, (minY + maxY) / 2],
  };
}
