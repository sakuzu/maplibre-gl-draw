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
import { type FrameShape, hullFrames, isOutline, type Outline } from '../sketch/convex-hull.js';
import { operationsTurn, scaledThrough } from '../sketch/drawn-inverse.js';
import { MOST_OUTLINE_POSITIONS, withinPositions } from '../sketch/simplified-outline.js';
import { movedCorners, movedFive } from './bulk-frames-motion.js';
import type { ManySelection } from './bulk-selection.js';
import { type Extent, newExtent, type ReadBoxes, widen } from './bulk-selection-held.js';
import { hullHeld, type SetHull, type SetHulls } from './bulk-selection-hull.js';
import type { BoundingBoxCoords } from './selection-ui/index.js';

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
  /**
   * The hull of the positions of the only area, or their simplified outline for a large one, when
   * its box is that of its positions and it does not keep its shape (null otherwise)
   */
  readonly areaHull: FrameShape | null;
}

/**
 * A reading of a selection with rows of sets of motion, the boxes of the rows of each set moved by
 * the operation of the set: the box of all of them is the box of the corners of those boxes moved
 * and of the boxes of the rows that stay, and so is the box of the areas; the box of the only area
 * of a set is its box with its corners and its center moved. The rows of a set that keep their
 * shape and the others are moved apart, each as the rows are (a scaling moves the first by
 * `sizeFactor`, the others by the factors along the axes), so that the box holds them all. Under
 * operations that do not turn, the box of the others is the level box around the vertices of their
 * hull that can be extreme, moved, or around the simplified outline of a set as wide as a large
 * shape, all moved (`bulk-selection-hull.ts`), as the box written after them is; and so is the box
 * of the only area, around the vertices of the hull of its positions or around its simplified
 * outline
 *
 * @internal
 */
export function movedSelection(
  read: {
    readonly value: ManySelection;
    readonly hulls: ReadonlyArray<SetHulls | null>;
  },
  moving: MovingRows,
  boxes: ReadBoxes,
  operations: ReadonlyArray<TransformOperation | null>,
  unders: ReadonlyArray<readonly TransformOperation[] | undefined>,
): ManySelection {
  const { value, hulls } = read;
  // The positions of the simplified outlines moved, by the top operation that moves them
  const outlined = new Map<TransformOperation, number>();
  const fitted = fittedOutlines(hulls, moving, operations);
  // The frames of the shapes each set moved, by the set: a large row is in the sets of all the rows
  // and of the areas, and is the only area, and is moved once
  const framed = Array.from({ length: MOTION_SETS + 1 }, () => new Map<FrameShape, number[]>());
  const still = boxes.of(0)?.extents();
  const all = still ? { ...still.all } : newExtent();
  const areas = still ? { ...still.areas } : newExtent();
  const widenMoved = (
    into: Extent,
    from: Extent,
    set: number,
    keeps: boolean,
    hull: SetHull | null | undefined,
  ): void => {
    const operation = operations[set] ?? null;
    if (!Number.isFinite(from.minX)) return;
    if (!operation) {
      widen(into, from.minX, from.minY, from.maxX, from.maxY);
      return;
    }
    const under = unders[set] ?? [];
    const chain = [...under, operation];
    const held = keeps || operationsTurn(chain) ? null : hullHeld(hull, from, slotsOf(boxes, set));
    if (held) {
      widenByHull(into, chain, held, { fitted, outlined, top: operation, framed: framed[set] });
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
      widenMoved(all, of.all, set, keeps, hulls[set]?.all);
      widenMoved(areas, of.areas, set, keeps, hulls[set]?.areas);
    }
  }
  let areaBbox = moving.areaCount > 1 ? boxOfExtent(areas) : value.areaBbox;
  const only = moving.areaCount === 1 ? operations[moving.firstAreaSet] : null;
  const onlyChain = only ? [...(unders[moving.firstAreaSet] ?? []), only] : [];
  if (only && moving.areaHull && !operationsTurn(onlyChain)) {
    // Under operations that do not turn, the level box around the vertices of its hull that can
    // be extreme, or around its simplified outline, moved, as the box written after it is
    const extent = newExtent();
    widenByHull(extent, onlyChain, [moving.areaHull], {
      fitted,
      outlined,
      top: only,
      framed: framed[moving.firstAreaSet],
    });
    areaBbox = boxOfExtent(extent);
  } else if (only && value.areaBbox) {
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
      oneSetBox(boxes, operations, unders, hulls, fitted, outlined) ??
      (Number.isFinite(all.minX) ? boxOfExtent(all) : null),
    areaBbox,
    outlined,
  };
}

/**
 * The simplified outlines of the sets and of the only area, each in place of the one it is
 * simplified again to so that those of each sketch are within the positions it moves at most
 * (`withinPositions`), counted once for a row in the sets of all the rows and of the areas
 */
function fittedOutlines(
  hulls: ReadonlyArray<SetHulls | null>,
  moving: MovingRows,
  operations: ReadonlyArray<TransformOperation | null>,
): Map<FrameShape, FrameShape> {
  const bySketch = new Map<TransformOperation, Set<Outline>>();
  const take = (operation: TransformOperation | null, shapes: readonly FrameShape[]): void => {
    if (!operation) return;
    let list = bySketch.get(operation);
    for (const shape of shapes) {
      if (!isOutline(shape)) continue;
      if (!list) {
        list = new Set();
        bySketch.set(operation, list);
      }
      list.add(shape);
    }
  };
  for (let set = 1; set <= MOTION_SETS; set++) {
    take(operations[set] ?? null, hulls[set]?.all?.shapes ?? []);
    take(operations[set] ?? null, hulls[set]?.areas?.shapes ?? []);
  }
  if (moving.areaCount === 1 && moving.areaHull) {
    take(operations[moving.firstAreaSet] ?? null, [moving.areaHull]);
  }
  const fitted = new Map<FrameShape, FrameShape>();
  for (const list of bySketch.values()) {
    const shapes = [...list];
    const within = withinPositions(shapes, MOST_OUTLINE_POSITIONS);
    shapes.forEach((shape, i) => {
      fitted.set(shape, within[i]);
    });
  }
  return fitted;
}

/** What the frames of shapes are moved with, for one sketch */
interface Framing {
  /** The outlines simplified again in place of those read (`fittedOutlines`) */
  readonly fitted: ReadonlyMap<FrameShape, FrameShape>;
  /** The positions of the outlines moved, by the top operation of the sketch, counted into */
  readonly outlined: Map<TransformOperation, number>;
  readonly top: TransformOperation;
  /** The frames of the shapes moved already by the same operations, by the shape read */
  readonly framed: Map<FrameShape, number[]>;
}

/**
 * Widens an extent by the frames of hulls and simplified outlines moved by operations that do not
 * turn (each outline as `fitted` gives it, a shape moved already by them not moved again),
 * counting the positions of the outlines moved for the top operation of the sketch
 */
function widenByHull(
  into: Extent,
  chain: readonly TransformOperation[],
  held: readonly FrameShape[],
  { fitted, outlined, top, framed }: Framing,
): void {
  const fresh = held.filter((shape) => !framed.has(shape));
  if (fresh.length > 0) {
    const shapes = fresh.map((shape) => fitted.get(shape) ?? shape);
    let positions = 0;
    for (const shape of shapes) if (isOutline(shape)) positions += shape.count;
    if (positions > 0) outlined.set(top, (outlined.get(top) ?? 0) + positions);
    const boxes = hullFrames(chain, shapes, null);
    fresh.forEach((shape, i) => {
      framed.set(shape, [boxes[4 * i], boxes[4 * i + 1], boxes[4 * i + 2], boxes[4 * i + 3]]);
    });
  }
  for (const shape of held) {
    const box = framed.get(shape) as number[];
    widen(into, box[0], box[1], box[2], box[3]);
  }
}

/** The slots of the boxes of a set (0 for none) */
function slotsOf(boxes: ReadBoxes, set: number): number {
  return boxes.of(set)?.slots ?? 0;
}

/**
 * The box of every row read when one set moves all of them and turns them: the box they were read
 * in, its corners and its center moved by the operation of the set (a quad that leans as they
 * turn, as their frames do). Under operations with a scaling, the box moved by the rest is the
 * level box around the rows moved up to the last scaling, those that keep their shape and the
 * others apart (`scaledThrough`; the others by the vertices of their hull that can be extreme or
 * the simplified outline of a large set when no operation up to there turns), as their frames
 * are; null when rows of no set or of several sets were read, and when the operations of the set
 * do not turn (moves and scalings alone, `operationsTurn`), where the box of all of them is the
 * level box around their hull moved (`widenMoved`), as the box written after them is (read once
 * for each change of the operations: the reading moved is kept while they stay)
 */
function oneSetBox(
  boxes: ReadBoxes,
  operations: ReadonlyArray<TransformOperation | null>,
  unders: ReadonlyArray<readonly TransformOperation[] | undefined>,
  hulls: ReadonlyArray<SetHulls | null>,
  fitted: ReadonlyMap<FrameShape, FrameShape>,
  outlined: Map<TransformOperation, number>,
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
    const held = operationsTurn(scaledBy)
      ? null
      : hullHeld(hulls[only]?.all, extents.shaped.all, slotsOf(boxes, only));
    for (const [of, keeps] of [
      [extents.shaped.all, false],
      [extents.kept.all, true],
    ] as const) {
      if (!Number.isFinite(of.minX)) continue;
      if (held && !keeps) {
        widenByHull(extent, scaledBy, held, {
          fitted,
          outlined,
          top: operation,
          framed: new Map(),
        });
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
