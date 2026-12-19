// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes the frames of features drawn one at a time are drawn from, with the sketches: the
 * features with no row in the tables of the drawing (the images, the custom types, those with
 * companions), and every feature of an instance without these tables. The frames of the rows of a
 * table are drawn from the extents the GPU holds, and what the CPU reads of them is read back
 * (`layer/read-aggregates.ts`): their boxes are not worked out here while they move, as that would
 * move every position of each of them.
 *
 * Each box is worked out when it is asked for, once a reading. What a `transform` sketch moves is
 * split after its last scaling (`stackParts`):
 *
 * - When nothing turns after it, the frame of a feature is the box of the feature as it is drawn
 *   (`computeBoundingBox` of its shape with every sketch applied), which is the box it has once
 *   written: level for an area, a line or a point, and leaning by its field of angle for an image.
 *   The shape is the one made to draw the feature, so the work is one reading of its positions
 * - When it turns, the frame is the box of the feature moved up to the last scaling (the box the
 *   document holds, with the patch and the vertices placed of the other sketches, for a stack with
 *   no scaling), its four corners and its center moved by the rest with the built-in computation:
 *   a quad that leans as the feature turns, as the frames of the rows of a table lean. A feature of
 *   one position whose box is made from its fields (an image, turned by its field of angle and sized
 *   by its field of size in the pixels of its latitude; a point of a custom type that gives its box)
 *   is framed by the box of the feature as it is drawn under it too
 *
 * When one sketch, with the same sketches under it, moves several features and turns them, the box
 * of them all is the level box around their boxes moved up to the last scaling, its corners and its
 * center moved by the rest: a quad that holds them all as they turn together. A frame made again
 * from a position and fields is not its box moved (an image moved toward the equator is larger on
 * the ground): it is written back through the rest, moves and rotations, by the opposite of each
 * (`undonePositions`, four points per feature, one computation per operation), so that the box moved
 * by the rest holds it. The box is taken once for the same features under the same operations: the
 * renderer and the drawer of the handles read it in one frame. Else the box of several features is
 * the level box around the corners of their frames.
 *
 * A feature no `transform` sketch moves (none names it, or it is locked) is framed by the box of
 * the feature given, as it is drawn. The box of a feature of a built-in type is read once for the
 * object of the feature (its box does not depend on the camera), and that of a custom type, read
 * from the screen, at each reading.
 *
 * @internal
 */

import type { FieldsResolver } from '../../shared/transform-fields.js';
import type { WorkCounts } from '../../shared/work-counts.js';
import type { Feature, TransformOperation } from '../../store/types.js';
import {
  type BoundingBoxCoords,
  computeBoundingBox,
  type SelectionExtensionRegistry,
} from '../ui/selection-ui/index.js';
import { movedFeatures, type StackParts, stackParts, undonePositions } from './drawn-inverse.js';
import { drawnFeature } from './sketch-kinds.js';
import type { DrawnEdit, Sketches } from './sketches.js';

/**
 * The boxes the frames of some features are drawn from, in one frame
 *
 * @internal
 */
export interface FrameBoxes {
  /** Whether a `transform` sketch moves one of the features the boxes are read for */
  readonly moves: boolean;
  /**
   * The box of a feature a `transform` sketch moves: the box of the feature as it is drawn, or,
   * while it turns after its last scaling, its box up to there with its corners and its center
   * moved by the rest (null for a feature no such sketch moves, and for one not among those read)
   */
  movedOf(id: string): BoundingBoxCoords | null;
  /**
   * Whether a `transform` sketch alone draws a feature otherwise (no patch nor vertices placed of
   * another sketch): its shape drawn is that of the document moved, so that what reads no more of
   * it than its box reads the feature the document holds. No position is moved to tell
   */
  movedAlone(id: string): boolean;
  /**
   * The box of a feature with no operation read for it: of the feature the document holds in the
   * shape the patch and the vertices placed of the other sketches give it, for one a `transform`
   * sketch moves, else of the feature given, as it is drawn
   */
  heldOf(feature: Feature): BoundingBoxCoords | null;
  /** The box the frame of a feature is drawn from: its box moved, else the box of the feature given */
  boxOf(feature: Feature): BoundingBoxCoords | null;
  /**
   * The box of several features: the level box around their boxes moved up to the last scaling, with
   * its corners moved by the rest, when the same sketches move every one of them and turn them after
   * it, else the level box around the corners of their frames (null for none)
   */
  wholeOf(features: readonly Feature[]): BoundingBoxCoords | null;
  /**
   * Whether the box of some features (`wholeOf`) is turned by the sketches that move them: the box
   * of one feature a sketch turns after the last scaling, or of several the same such sketches move.
   * It leans until their write is done, so a resize, which reads a level box, does not start from it
   */
  wholeTurns(features: readonly Feature[]): boolean;
}

/**
 * Reads the boxes of the frames of some features in a frame
 *
 * @internal
 */
export interface FrameBoxesReader {
  /**
   * The boxes the frames of some features (as the document holds them, or as they are drawn) are
   * drawn from in a frame, with the registrations of the selection UI (for the custom types)
   */
  frameBoxes(features: readonly Feature[], extensions?: SelectionExtensionRegistry): FrameBoxes;
}

/**
 * What the boxes are read with: those of the shapes as they are drawn
 *
 * @internal
 */
export interface FrameBoxesDeps {
  readonly sketches: Pick<Sketches, 'empty' | 'drawnEditOf'>;
  readonly fieldsOf: FieldsResolver;
  readonly isFeatureLocked: (feature: Feature) => boolean;
  /** A feature as the document holds it (undefined for none) */
  readonly featureOf: (id: string) => Feature | undefined;
  readonly counts?: WorkCounts;
  /**
   * A feature of the document as it is drawn, kept for the frame (`DrawnShapes.over`); made for each
   * reading when omitted
   */
  readonly over?: (feature: Feature) => Feature;
}

/** The operations a feature is moved by, in the order they apply (the top one last) */
type Chain = readonly TransformOperation[];

/** The operations of some features, and what they are split in after the last scaling */
interface Stack extends StackParts {
  readonly chain: Chain;
}

/** A feature a `transform` sketch moves, its boxes worked out when they are asked for */
interface Moved {
  readonly stack: Stack;
  /** Whether no other kind of sketch draws it otherwise */
  readonly alone: boolean;
  /**
   * Whether its box is that of the feature as it is drawn under operations that turn it too (made
   * from its position and its fields, `boxFromFields`)
   */
  readonly rebuilt: boolean;
  /** The box its frame is drawn from */
  box(): BoundingBoxCoords | null;
  /** Its box with no operation, in the shape the other sketches give it (`FrameBoxes.heldOf`) */
  held(): BoundingBoxCoords | null;
  /** Its box under the operations up to the last scaling, with it */
  before(): BoundingBoxCoords | null;
}

/** No box read */
const NONE: FrameBoxes = Object.freeze({
  moves: false,
  movedOf: () => null,
  movedAlone: () => false,
  heldOf: () => null,
  boxOf: () => null,
  wholeOf: () => null,
  wholeTurns: () => false,
});

/** The five points of a box, longitude and latitude one after the other */
function pointsOf(box: BoundingBoxCoords, out: Float64Array, at: number): void {
  const points = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft, box.center];
  for (let i = 0; i < 5; i++) {
    out[at + i * 2] = points[i][0];
    out[at + i * 2 + 1] = points[i][1];
  }
}

/** The box of five points from `at` */
function boxAt(points: Float64Array, at: number): BoundingBoxCoords {
  const point = (i: number): [number, number] => [points[at + i * 2], points[at + i * 2 + 1]];
  return {
    topLeft: point(0),
    topRight: point(1),
    bottomRight: point(2),
    bottomLeft: point(3),
    center: point(4),
  };
}

/** The corners and the center of a box moved by operations, in order, with the built-in computation */
function moveBox(chain: Chain, box: BoundingBoxCoords): BoundingBoxCoords {
  let points: Float64Array = new Float64Array(10);
  pointsOf(box, points, 0);
  const starts = Int32Array.of(0, 5);
  for (const operation of chain) points = movedFeatures(operation, points, starts, null);
  return boxAt(points, 0);
}

/**
 * The corners of some boxes written back through operations after the last scaling, moves and
 * rotations (the positions the operations move to them, by the opposite of each, `undonePositions`),
 * as the positions of features that do not keep their shape, as the box of several features is
 * moved by them: four points per box, all in one computation per operation
 */
function writtenBack(chain: Chain, boxes: readonly BoundingBoxCoords[]): BoundingBoxCoords[] {
  if (boxes.length === 0) return [];
  let points: Float64Array = new Float64Array(boxes.length * 8);
  boxes.forEach((box, k) => {
    const corners = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft];
    for (let i = 0; i < 4; i++) {
      points[k * 8 + i * 2] = corners[i][0];
      points[k * 8 + i * 2 + 1] = corners[i][1];
    }
  });
  for (let i = chain.length - 1; i >= 0; i--) points = undonePositions(chain[i], points);
  return boxes.map((_, k) => {
    const point = (i: number): [number, number] => [
      points[k * 8 + i * 2],
      points[k * 8 + i * 2 + 1],
    ];
    return {
      topLeft: point(0),
      topRight: point(1),
      bottomRight: point(2),
      bottomLeft: point(3),
      center: point(0),
    };
  });
}

/** Whether two chains are the same operations */
function sameChain(a: Chain, b: Chain): boolean {
  return a.length === b.length && a.every((operation, i) => operation === b[i]);
}

/**
 * Whether the box of a feature is made from one position and its fields, so that it is made again
 * from the feature as it is drawn when operations turn it: an image, a point of a type with a field
 * of angle, or of a custom type that gives its box
 */
function boxFromFields(
  feature: Feature,
  fieldsOf: FieldsResolver,
  extensions: SelectionExtensionRegistry | undefined,
): boolean {
  if (feature.geometry?.type !== 'Point') return false;
  if (extensions?.getBoundingBoxCalculator(feature.type)) return true;
  return fieldsOf(feature.type, feature.id).rotation !== undefined;
}

/**
 * The box of the corners of some boxes (null for none)
 *
 * @internal
 */
export function cornersBox(boxes: Iterable<BoundingBoxCoords | null>): BoundingBoxCoords | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const box of boxes) {
    if (!box) continue;
    for (const [x, y] of [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft]) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return {
    topLeft: [minX, maxY],
    topRight: [maxX, maxY],
    bottomRight: [maxX, minY],
    bottomLeft: [minX, minY],
    center: [(minX + maxX) / 2, (minY + maxY) / 2],
  };
}

/** A value worked out the first time it is asked for */
function once<T>(make: () => T): () => T {
  let made: { readonly value: T } | null = null;
  return () => {
    made ??= { value: make() };
    return made.value;
  };
}

/**
 * The box of several features the same sketches move, and turn after the last scaling of them
 * (`stack`): the level box around their boxes moved up to there, and around the frames made again
 * from their position and their fields written back through the rest; then that box moved by the
 * rest
 */
function turnedWhole(members: readonly Moved[], { after }: Stack): BoundingBoxCoords | null {
  const rebuilt: BoundingBoxCoords[] = [];
  const before: (BoundingBoxCoords | null)[] = [];
  for (const each of members) {
    if (!each.rebuilt) before.push(each.before());
    else {
      const box = each.box();
      if (box) rebuilt.push(box);
    }
  }
  const held = cornersBox([...before, ...writtenBack(after, rebuilt)]);
  return held && moveBox(after, held);
}

/**
 * Makes the readings of the frames of an instance: given features (as the document holds them, or
 * as they are drawn) and the registrations of the selection UI, the boxes their frames are drawn
 * from in this frame
 *
 * @internal
 */
export function createFrameReading(deps: FrameBoxesDeps): FrameBoxesReader {
  const { sketches, fieldsOf, isFeatureLocked, featureOf, counts } = deps;
  /** The boxes of the features of the built-in types, by the object of the feature */
  const boxes = new WeakMap<Feature, BoundingBoxCoords | null>();

  /** The box of a feature: read once for the object of a feature of a built-in type */
  const boxOfFeature = (
    feature: Feature,
    extensions: SelectionExtensionRegistry | undefined,
  ): BoundingBoxCoords | null => {
    if (extensions?.getBoundingBoxCalculator(feature.type)) {
      return computeBoundingBox(feature, extensions);
    }
    let box = boxes.get(feature);
    if (box === undefined) {
      box = computeBoundingBox(feature, extensions);
      boxes.set(feature, box);
    }
    return box;
  };

  /**
   * A feature a sketch moves by the operations of a stack, with what its boxes are read from (no
   * position is read before a box is asked for)
   */
  const movedBy = (
    feature: Feature,
    edit: DrawnEdit,
    stack: Stack,
    extensions: SelectionExtensionRegistry | undefined,
  ): Moved => {
    const { update, places } = edit;
    const rebuilt = stack.turns && boxFromFields(feature, fieldsOf, extensions);
    const drawn = once(() =>
      boxOfFeature(
        deps.over ? deps.over(feature) : drawnFeature(feature, edit, fieldsOf, counts),
        extensions,
      ),
    );
    const held = once(() => {
      if (!update && !places) return boxOfFeature(feature, extensions);
      const patched = drawnFeature(feature, { update, places }, fieldsOf, counts);
      return computeBoundingBox(patched, extensions);
    });
    const before = once(() => {
      const { before: chain } = stack;
      const transform = chain.at(-1);
      if (!transform) return held();
      const upTo = { update, places, transform, under: chain.slice(0, -1) };
      return computeBoundingBox(drawnFeature(feature, upTo, fieldsOf, counts), extensions);
    });
    const turned = once(() => {
      const box = before();
      return box && moveBox(stack.after, box);
    });
    return {
      stack,
      alone: !update && !places,
      rebuilt,
      box: stack.turns && !rebuilt ? turned : drawn,
      held,
      before,
    };
  };

  const frameBoxes: FrameBoxesReader['frameBoxes'] = (features, extensions) => {
    if (features.length === 0) return NONE;
    const boxOf = (feature: Feature) => boxOfFeature(feature, extensions);
    const moved = new Map<string, Moved>();
    // The stacks of the features, by their top operation: split once for the operations, not for
    // each feature
    const stacks = new Map<TransformOperation, Stack[]>();
    const stackOf = (transform: TransformOperation, under: Chain): Stack => {
      const chain = [...under, transform];
      const list = stacks.get(transform) ?? [];
      let stack = list.find((each) => sameChain(each.chain, chain));
      if (!stack) {
        stack = { chain, ...stackParts(chain) };
        stacks.set(transform, [...list, stack]);
      }
      return stack;
    };
    if (!sketches.empty) {
      for (const { id } of features) {
        const edit = sketches.drawnEditOf(id);
        if (!edit?.transform) continue;
        const feature = featureOf(id);
        if (!feature || isFeatureLocked(feature)) continue;
        const stack = stackOf(edit.transform, edit.under ?? []);
        moved.set(id, movedBy(feature, edit, stack, extensions));
      }
    }
    const frameOf = (feature: Feature): BoundingBoxCoords | null => {
      const move = moved.get(feature.id);
      return move ? move.box() : boxOf(feature);
    };
    /**
     * The stack that moves every one of several features, when it turns them after its last scaling
     * (null otherwise)
     */
    const turnedTogether = (list: readonly Feature[]): Stack | null => {
      const stack = moved.get(list[0].id)?.stack;
      if (!stack?.turns) return null;
      return list.every((feature) => moved.get(feature.id)?.stack === stack) ? stack : null;
    };
    /**
     * The last box of several features turned together, with the features (the objects, in order)
     * it was taken for: the renderer and the drawer of the handles read it for the same features in
     * one frame
     */
    let lastWhole: {
      readonly list: readonly Feature[];
      readonly box: BoundingBoxCoords | null;
    } | null = null;
    const sameList = (a: readonly Feature[], b: readonly Feature[]) =>
      a.length === b.length && a.every((feature, i) => feature === b[i]);
    return {
      moves: moved.size > 0,
      movedOf: (id) => moved.get(id)?.box() ?? null,
      movedAlone: (id) => moved.get(id)?.alone === true,
      heldOf: (feature) => moved.get(feature.id)?.held() ?? boxOf(feature),
      boxOf: frameOf,
      wholeOf: (list) => {
        if (list.length === 0) return null;
        if (list.length === 1) return frameOf(list[0]);
        const stack = turnedTogether(list);
        if (!stack) return cornersBox(list.map(frameOf));
        if (lastWhole && sameList(lastWhole.list, list)) return lastWhole.box;
        const members = list.map((feature) => moved.get(feature.id) as Moved);
        const box = turnedWhole(members, stack);
        lastWhole = { list: [...list], box };
        return box;
      },
      wholeTurns: (list) => {
        if (list.length === 0) return false;
        if (list.length === 1) return moved.get(list[0].id)?.stack.turns === true;
        return turnedTogether(list) !== null;
      },
    };
  };

  return { frameBoxes };
}
