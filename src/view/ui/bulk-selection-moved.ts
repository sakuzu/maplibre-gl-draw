// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of a selection of many features read with rows of sets of motion (`bulk-selection.ts`),
 * moved by the operations of the sets: the boxes of the rows of each set, as the document holds
 * them, moved as the rows are, with the boxes of the rows that stay. Moved again whenever an
 * operation changes, without the rows read again
 *
 * @internal
 */

import type { TransformOperation } from '../../store/types.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import { operationsTurn, scaledThrough } from '../sketch/drawn-inverse.js';
import { movedThroughAll } from '../sketch/extreme-positions.js';
import { movedCorners, movedFive } from './bulk-frames-motion.js';
import type { ManySelection } from './bulk-selection.js';
import { type Extent, newExtent, type ReadBoxes, widen } from './bulk-selection-held.js';
import { type SideExtremes, sidesHeld } from './bulk-selection-sides.js';
import type { BoundingBoxCoords } from './selection-ui/index.js';

/**
 * The extreme positions of the rows along the sides of the boxes of a set
 *
 * @internal
 */
export interface SetExtremes {
  readonly all: SideExtremes | null;
  readonly areas: SideExtremes | null;
}

/**
 * What the box of the areas of a reading held is made of
 *
 * @internal
 */
export interface MovingRows {
  /** The set of the feature whose box is the box of the areas when it is the only area */
  readonly firstAreaSet: number;
  /** The reference of its row (-1 for none) */
  readonly firstAreaRef: number;
  readonly areaCount: number;
}

/**
 * A reading of a selection with rows of sets of motion, the boxes of the rows of each set moved by
 * the operation of the set: the box of all of them is the box of the corners of those boxes moved
 * and of the boxes of the rows that stay, and so is the box of the areas; the box of the only area
 * of a set is its box with its corners and its center moved. The rows of a set that keep their
 * shape and the others are moved apart, each as the rows are (a scaling moves the first by
 * `sizeFactor`, the others by the factors along the axes), so that the box holds them all. Under
 * operations that do not turn, the box of the others is that of the extreme positions of the rows
 * along its sides moved (`bulk-selection-sides.ts`), as the box written after them is
 *
 * @internal
 */
export function movedSelection(
  read: {
    readonly value: ManySelection;
    readonly extremes: ReadonlyArray<SetExtremes | null>;
  },
  moving: MovingRows,
  boxes: ReadBoxes,
  operations: ReadonlyArray<TransformOperation | null>,
  unders: ReadonlyArray<readonly TransformOperation[] | undefined>,
): ManySelection {
  const { value, extremes } = read;
  const still = boxes.of(0)?.extents();
  const all = still ? { ...still.all } : newExtent();
  const areas = still ? { ...still.areas } : newExtent();
  const widenMoved = (
    into: Extent,
    from: Extent,
    set: number,
    keeps: boolean,
    sides: SideExtremes | null | undefined,
  ): void => {
    const operation = operations[set] ?? null;
    if (!Number.isFinite(from.minX)) return;
    if (!operation) {
      widen(into, from.minX, from.minY, from.maxX, from.maxY);
      return;
    }
    const under = unders[set] ?? [];
    const chain = [...under, operation];
    const points = keeps || operationsTurn(chain) ? null : sidesHeld(sides, from);
    if (points) {
      widenByPoints(into, movedThroughAll(chain, points));
      return;
    }
    const { minX, minY, maxX, maxY } = from;
    const at = movedCorners(operation, minX, minY, maxX, maxY, under, keeps);
    for (let i = 0; i < 8; i += 2) widen(into, at[i], at[i + 1], at[i], at[i + 1]);
  };
  for (let set = 1; set <= MOTION_SETS; set++) {
    const extents = boxes.of(set)?.extents();
    if (!extents) continue;
    for (const [of, keeps] of [
      [extents.shaped, false],
      [extents.kept, true],
    ] as const) {
      widenMoved(all, of.all, set, keeps, extremes[set]?.all);
      widenMoved(areas, of.areas, set, keeps, extremes[set]?.areas);
    }
  }
  let areaBbox = moving.areaCount > 1 ? boxOfExtent(areas) : value.areaBbox;
  const only = moving.areaCount === 1 ? operations[moving.firstAreaSet] : null;
  if (only && value.areaBbox) {
    // Every corner moved (the box of a turned image is turned), and the center (that of a Circle
    // is its position)
    const { topLeft, topRight, bottomRight, bottomLeft, center } = value.areaBbox;
    const points = [topLeft, topRight, bottomRight, bottomLeft, center];
    const keeps = boxes.keepsOf(moving.firstAreaRef);
    const at = movedFive(only, points, unders[moving.firstAreaSet], keeps);
    areaBbox = {
      topLeft: [at[0], at[1]],
      topRight: [at[2], at[3]],
      bottomRight: [at[4], at[5]],
      bottomLeft: [at[6], at[7]],
      center: [at[8], at[9]],
    };
  }
  return {
    ...value,
    bbox:
      oneSetBox(boxes, operations, unders, extremes) ??
      (Number.isFinite(all.minX) ? boxOfExtent(all) : null),
    areaBbox,
  };
}

/** Widens an extent by positions, longitude and latitude one after the other */
function widenByPoints(into: Extent, points: Float64Array): void {
  for (let i = 0; i < points.length; i += 2) {
    widen(into, points[i], points[i + 1], points[i], points[i + 1]);
  }
}

/**
 * The box of every row read when one set moves all of them and turns them: the box they were read
 * in, its corners and its center moved by the operation of the set (a quad that leans as they
 * turn, as their frames do). Under operations with a scaling, the box moved by the rest is the
 * level box around the rows moved up to the last scaling, those that keep their shape and the
 * others apart (`scaledThrough`; the others by the extreme positions of the rows along the sides of
 * their box when no operation up to there turns), as their frames are; null when rows of no set or
 * of several sets were read, and when the
 * operations of the set do not turn (moves and scalings alone, `operationsTurn`), where the box of
 * all of them is the level box around the corners moved, as the box written after them is (read
 * once for each change of the operations: the reading moved is kept while they stay)
 */
function oneSetBox(
  boxes: ReadBoxes,
  operations: ReadonlyArray<TransformOperation | null>,
  unders: ReadonlyArray<readonly TransformOperation[] | undefined>,
  extremes: ReadonlyArray<SetExtremes | null>,
): BoundingBoxCoords | null {
  if (Number.isFinite(boxes.of(0)?.extents().all.minX ?? Number.NaN)) return null;
  let only = 0;
  for (let set = 1; set <= MOTION_SETS; set++) {
    if (!Number.isFinite(boxes.of(set)?.extents().all.minX ?? Number.NaN)) continue;
    if (only !== 0) return null;
    only = set;
  }
  const operation = operations[only];
  const extents = boxes.of(only)?.extents();
  if (!operation || !extents) return null;
  const chain = [...(unders[only] ?? []), operation];
  if (!operationsTurn(chain)) return null;
  const cut = scaledThrough(chain);
  let extent: Extent = extents.all;
  if (cut > 0) {
    // Up to the last scaling, the level box around the rows that keep their shape moved by
    // `sizeFactor` and the others moved by the factors along the axes; then that box moved by the
    // rest
    extent = newExtent();
    const scaledBy = chain.slice(0, cut);
    const points = operationsTurn(scaledBy)
      ? null
      : sidesHeld(extremes[only]?.all, extents.shaped.all);
    for (const [of, keeps] of [
      [extents.shaped.all, false],
      [extents.kept.all, true],
    ] as const) {
      if (!Number.isFinite(of.minX)) continue;
      if (points && !keeps) {
        widenByPoints(extent, movedThroughAll(scaledBy, points));
        continue;
      }
      const at = movedCorners(
        chain[cut - 1],
        of.minX,
        of.minY,
        of.maxX,
        of.maxY,
        chain.slice(0, cut - 1),
        keeps,
      );
      for (let i = 0; i < 8; i += 2) widen(extent, at[i], at[i + 1], at[i], at[i + 1]);
    }
    if (cut === chain.length) return boxOfExtent(extent);
  }
  const at = movedCorners(
    chain[chain.length - 1],
    extent.minX,
    extent.minY,
    extent.maxX,
    extent.maxY,
    chain.slice(cut, -1),
  );
  return {
    topLeft: [at[0], at[1]],
    topRight: [at[2], at[3]],
    bottomRight: [at[4], at[5]],
    bottomLeft: [at[6], at[7]],
    center: [at[8], at[9]],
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
