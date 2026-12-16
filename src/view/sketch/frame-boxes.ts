// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes the frames of a selection of a few features are drawn from, with the sketches
 *
 * A feature a `transform` sketch moves is framed by the box of the feature as the document holds
 * it (`computeBoundingBox`: the box of its positions, the box of a circle, the box a custom type
 * gives), its four corners and its center moved by the operation of that sketch with the built-in
 * computation, those of the earlier sketches being written stacked under it first, and as the
 * positions of a feature that keeps its shape for one that does (`movedFeatures`): a quad that
 * leans as the feature turns, as the frames of the rows of a selection of many features lean in
 * their program (`ui/bulk-frames-motion.ts`). The box under the move is that of the feature with
 * the patch and the vertices placed of the other sketches applied, as it is drawn before the
 * move. The work of a move is the five points of each feature, whatever the number of its
 * positions: the box of a feature of a built-in type is read once for the object of the feature
 * (its box does not depend on the camera), and that of a custom type, read from the screen, at
 * each reading. Every feature of one sketch, with the same sketches under it, is moved in one
 * computation.
 *
 * A feature of one position whose box is made from its fields (an image, turned by its field of
 * angle and sized by its field of size in the pixels of its latitude; a point of a custom type that
 * gives its box) is framed by the box of the feature moved as the write moves it: its position and
 * its fields (the angle turned, the size times `sizeFactor`), its box made again from them, as it
 * is drawn and once written. So is a circle, whose box is made from its position and its radius,
 * under operations that do not turn it (under a rotation its frame leans as the others do). That
 * is one position per feature too.
 *
 * When none of those operations turns (moves and scalings alone, `operationsTurn`, read once for
 * the operations of a sketch, not for each feature), the frame of an area, a line or a point is
 * the level box around its extreme positions moved (`extreme-positions.ts`: its westmost,
 * eastmost, southmost and northmost positions, read once for the object of the feature, eight at
 * most): the box written after it is level, where the corners of its box moved lean and bend a
 * little on the globe, and swing outward from a shape with no position at the corners of its box
 * (a diamond, a triangle). A feature whose box a custom type gives, level, is framed by the level
 * box around the corners of that box moved. The box of several features is then the level box
 * around their frames, as the box written after them is that of the boxes written (a feature that
 * keeps its shape is scaled by `sizeFactor`, not by the factors along the axes, so it does not lie
 * where the box of all of them moved would put it). When one of them turns, the box of several
 * features the same sketches move is the box of their boxes under the move, its corners and its
 * center moved as theirs are: a quad that leans as they turn, which holds them all as they turn
 * together. Under operations with a scaling it is the level box around their frames moved up to the
 * last scaling, each as its feature is (one that keeps its shape by `sizeFactor`, `scaledThrough`;
 * by its extreme positions when no operation up to there turns), moved by the rest; when the
 * scaling is the last, the level box around their frames, which lean by a rotation under it. A
 * frame made again from its position and its fields is not its box moved (an image moved toward
 * the equator is larger on the ground): it is written back through the rest, moves and rotations,
 * by the opposite of each (`undonePositions`, four points per feature, one computation per
 * operation), so that the box moved by the rest holds it. The box is taken once for the same features under the same
 * operations: the renderer and the drawer of the handles read it in one frame.
 *
 * A feature no `transform` sketch moves (none names it, or it is locked) is framed by the box of
 * the feature given, as it is drawn; the box of several features not all moved by the same
 * sketches is the box of the corners of their frames.
 *
 * @internal
 */

import type { FieldsResolver } from '../../shared/transform-fields.js';
import { coordinatesOf } from '../../shared/utils/coordinates.js';
import type { WorkCounts } from '../../shared/work-counts.js';
import type { Feature, TransformOperation } from '../../store/types.js';
import {
  type BoundingBoxCoords,
  computeBoundingBox,
  isLevelBox,
  type SelectionExtensionRegistry,
} from '../ui/selection-ui/index.js';
import { movedFeatures, operationsTurn, scaledThrough, undonePositions } from './drawn-inverse.js';
import { extremePositions } from './extreme-positions.js';
import { drawnFeature } from './sketch-kinds.js';
import type { Sketches } from './sketches.js';

/**
 * The boxes the frames of some features are drawn from, in one frame
 *
 * @internal
 */
export interface FrameBoxes {
  /**
   * The box of a feature a `transform` sketch moves: the box the document holds it in, its corners
   * and its center moved by the operation (null for a feature no such sketch moves, and for one
   * not among those read)
   */
  movedOf(id: string): BoundingBoxCoords | null;
  /**
   * Whether a `transform` sketch alone draws a feature otherwise (no patch nor vertices placed of
   * another sketch): its shape drawn is that of the document moved, so that what reads no more of
   * it than its box reads the feature the document holds
   */
  movedAlone(id: string): boolean;
  /** The box the frame of a feature is drawn from: its box moved, else the box of the feature given */
  boxOf(feature: Feature): BoundingBoxCoords | null;
  /**
   * The box of several features: their boxes under the move with the corners moved (up to the last
   * scaling, the level box around them moved one by one), when the same sketches move every one of
   * them and turn them, else the box of the corners of their frames
   * (null for none)
   */
  wholeOf(features: readonly Feature[]): BoundingBoxCoords | null;
  /**
   * Whether the box of some features (`wholeOf`) is turned by the sketches that move them: the box
   * of one feature a sketch that turns moves, or of several the same such sketches move, but for a
   * scaling last, which leaves it level. It leans until their write is done, so a resize, which
   * reads a level box, does not start from it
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
}

/** The operations a feature is moved by, in the order they apply (the top one last) */
type Chain = readonly TransformOperation[];

/**
 * A feature moved: its box under the move, the operations and whether one of them turns, its box
 * moved, and whether alone
 */
interface Moved {
  readonly under: BoundingBoxCoords;
  readonly chain: Chain;
  readonly turns: boolean;
  readonly box: BoundingBoxCoords;
  readonly alone: boolean;
  /** Whether its box is made again from its position and its fields moved (`boxFromFields`) */
  readonly rebuilt: boolean;
  /** Its extreme positions under the move (null for a box not made from its positions) */
  readonly extremes: Float64Array | null;
  /** Whether it keeps its shape (a scaling moves it by `sizeFactor`) */
  readonly uniform: boolean;
}

/** No box read */
const NONE: FrameBoxes = Object.freeze({
  movedOf: () => null,
  movedAlone: () => false,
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

/** Moves the five points of each box by the operations, in order, with the built-in computation */
function moveBoxes(chain: Chain, boxes: readonly BoundingBoxCoords[], uniform: Uint8Array | null) {
  if (boxes.length === 0) return [];
  let points: Float64Array = new Float64Array(boxes.length * 10);
  const starts = new Int32Array(boxes.length + 1);
  boxes.forEach((box, i) => {
    pointsOf(box, points, i * 10);
    starts[i + 1] = (i + 1) * 5;
  });
  for (const operation of chain) points = movedFeatures(operation, points, starts, uniform);
  return boxes.map((_, i) => boxAt(points, i * 10));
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

/** The level box around positions (`count` of them from `at`), its center in its middle */
function levelAround(points: Float64Array, at: number, count: number): BoundingBoxCoords {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = at; i < at + count * 2; i += 2) {
    minX = Math.min(minX, points[i]);
    minY = Math.min(minY, points[i + 1]);
    maxX = Math.max(maxX, points[i]);
    maxY = Math.max(maxY, points[i + 1]);
  }
  return {
    topLeft: [minX, maxY],
    topRight: [maxX, maxY],
    bottomRight: [maxX, minY],
    bottomLeft: [minX, minY],
    center: [(minX + maxX) / 2, (minY + maxY) / 2],
  };
}

/** What the frame of a feature is moved from: its box under the move, its extreme positions */
interface Framed {
  readonly under: BoundingBoxCoords;
  readonly extremes: Float64Array | null;
  readonly uniform: boolean;
}

/**
 * The frames of features moved by operations, all in one computation per operation: under
 * operations that turn (`turns`), the corners and the center of each box moved, a quad; else the
 * level box around the extreme positions of each moved, or, for a box not made from positions,
 * around its corners moved when it is level (a quad when it is not)
 */
function framesMoved(chain: Chain, framed: readonly Framed[], turns: boolean): BoundingBoxCoords[] {
  if (framed.length === 0) return [];
  const starts = new Int32Array(framed.length + 1);
  framed.forEach((each, i) => {
    const count = !turns && each.extremes ? each.extremes.length / 2 : 5;
    starts[i + 1] = starts[i] + count;
  });
  let points: Float64Array = new Float64Array(starts[framed.length] * 2);
  framed.forEach((each, i) => {
    if (!turns && each.extremes) points.set(each.extremes, starts[i] * 2);
    else pointsOf(each.under, points, starts[i] * 2);
  });
  const uniform = Uint8Array.from(framed, (each) => (each.uniform ? 1 : 0));
  const keeps = uniform.includes(1) ? uniform : null;
  for (const operation of chain) points = movedFeatures(operation, points, starts, keeps);
  return framed.map((each, i) => {
    const at = starts[i] * 2;
    if (turns || (!each.extremes && !isLevelBox(each.under))) return boxAt(points, at);
    return levelAround(points, at, each.extremes ? starts[i + 1] - starts[i] : 4);
  });
}

/** Whether two chains are the same operations */
function sameChain(a: Chain, b: Chain): boolean {
  return a.length === b.length && a.every((operation, i) => operation === b[i]);
}

/**
 * Whether the box of a feature is made from one position and its fields, so that it is made again
 * from the feature moved: an image, a point of a type with a field of angle, or of a custom type
 * that gives its box; and, under operations that do not turn (`turns` false), a point of a type
 * with a field of size (a circle), whose box is level
 */
function boxFromFields(
  feature: Feature,
  fieldsOf: FieldsResolver,
  extensions: SelectionExtensionRegistry | undefined,
  turns: boolean,
): boolean {
  if (feature.geometry?.type !== 'Point') return false;
  if (extensions?.getBoundingBoxCalculator(feature.type)) return true;
  const fields = fieldsOf(feature.type, feature.id);
  return fields.rotation !== undefined || (!turns && fields.size !== undefined);
}

/** The box of the corners of some boxes (null for none) */
function cornersBox(boxes: Iterable<BoundingBoxCoords | null>): BoundingBoxCoords | null {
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

/**
 * The box of several features the same sketches move and turn (`first` the move of the first of
 * them, `members` the moves of each): under a scaling last, the level box around their frames, as
 * they are drawn; else, up to the last scaling, the level box around the frames, each moved as its
 * feature is (one that keeps its shape by `sizeFactor`; by its extreme positions when none of those
 * operations turns), and around the frames made again from their position and their fields
 * written back through the rest; then that box moved by the rest
 */
function turnedWhole(members: readonly Moved[], first: Moved): BoundingBoxCoords | null {
  const cut = scaledThrough(first.chain);
  if (cut === first.chain.length) return cornersBox(members.map((each) => each.box));
  const rest = first.chain.slice(cut);
  const scaledBy = first.chain.slice(0, cut);
  const scaled = cornersBox([
    ...framesMoved(
      scaledBy,
      members.filter((each) => !each.rebuilt),
      operationsTurn(scaledBy),
    ),
    ...writtenBack(
      rest,
      members.filter((each) => each.rebuilt).map((each) => each.box),
    ),
  ]);
  if (!scaled) return null;
  return moveBoxes(rest, [scaled], null)[0];
}

/**
 * Makes the reading of the boxes of the frames of an instance: given features (as the document
 * holds them, or as they are drawn) and the registrations of the selection UI, the boxes their
 * frames are drawn from in this frame
 *
 * @internal
 */
export function createFrameBoxes(deps: FrameBoxesDeps): FrameBoxesReader['frameBoxes'] {
  const { sketches, fieldsOf, isFeatureLocked, featureOf } = deps;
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
   * The extreme positions of the features whose box is that of their positions, by the object of
   * the feature (null for one whose box is not)
   */
  const extremes = new WeakMap<Feature, Float64Array | null>();

  /**
   * The extreme positions of a feature whose box is that of its positions (null for an image, a
   * circle and a type that gives its box): read once for the object of a feature the document holds
   */
  const extremesOf = (
    feature: Feature,
    extensions: SelectionExtensionRegistry | undefined,
  ): Float64Array | null => {
    if (feature.type === 'Image' || feature.type === 'Circle') return null;
    if (extensions?.getBoundingBoxCalculator(feature.type)) return null;
    let found = extremes.get(feature);
    if (found === undefined) {
      found = feature.geometry ? extremePositions(coordinatesOf(feature)) : null;
      extremes.set(feature, found);
    }
    return found;
  };

  return (features, extensions) => {
    if (features.length === 0) return NONE;
    const boxOf = (feature: Feature) => boxOfFeature(feature, extensions);
    const moved = new Map<string, Moved>();
    // The features to move, by the operations that move them (the top one, then those under it)
    const groups = new Map<
      TransformOperation,
      {
        chain: Chain;
        turns: boolean;
        features: Feature[];
        framed: Framed[];
        alone: boolean[];
        rebuilt: (BoundingBoxCoords | null)[];
      }[]
    >();
    if (!sketches.empty) {
      for (const given of features) {
        const edit = sketches.drawnEditOf(given.id);
        if (!edit?.transform) continue;
        const feature = featureOf(given.id);
        if (!feature || isFeatureLocked(feature)) continue;
        // The box under the move: of the feature with the other kinds applied, as drawn before it
        const below =
          edit.update || edit.places
            ? drawnFeature(
                feature,
                { update: edit.update, places: edit.places },
                fieldsOf,
                deps.counts,
              )
            : feature;
        const under = below === feature ? boxOf(feature) : computeBoundingBox(below, extensions);
        if (!under) continue;
        const chain = [...(edit.under ?? []), edit.transform];
        const list = groups.get(edit.transform) ?? [];
        if (list.length === 0) groups.set(edit.transform, list);
        let group = list.find((each) => sameChain(each.chain, chain));
        if (!group) {
          // Whether the operations turn, once for the operations, not for each feature
          group = {
            chain,
            turns: operationsTurn(chain),
            features: [],
            framed: [],
            alone: [],
            rebuilt: [],
          };
          list.push(group);
        }
        group.features.push(feature);
        group.framed.push({
          under,
          extremes: extremesOf(below, extensions),
          uniform: fieldsOf(feature.type, feature.id).uniform === true,
        });
        group.alone.push(below === feature);
        // The box of a feature made from one position and its fields: made again from it moved
        group.rebuilt.push(
          boxFromFields(feature, fieldsOf, extensions, group.turns)
            ? computeBoundingBox(drawnFeature(feature, edit, fieldsOf, deps.counts), extensions)
            : null,
        );
      }
    }
    for (const list of groups.values()) {
      for (const { chain, turns, features: members, framed, alone, rebuilt } of list) {
        // The frames moved, but for the frames made again from the features moved
        const kept = members.flatMap((_, i) => (rebuilt[i] ? [] : [i]));
        const movedKept = framesMoved(
          chain,
          kept.map((i) => framed[i]),
          turns,
        );
        const at: BoundingBoxCoords[] = [];
        kept.forEach((i, k) => {
          at[i] = movedKept[k];
        });
        members.forEach((feature, i) => {
          moved.set(feature.id, {
            ...framed[i],
            chain,
            turns,
            box: rebuilt[i] ?? at[i],
            alone: alone[i],
            rebuilt: rebuilt[i] !== null,
          });
        });
      }
    }
    /**
     * The move of the first of several features, when the same sketches move every one of them and
     * turn them (null otherwise)
     */
    const turnedTogether = (list: readonly Feature[]): Moved | null => {
      const first = moved.get(list[0].id);
      if (!first?.turns) return null;
      for (const feature of list) {
        const each = moved.get(feature.id);
        if (each === undefined || !sameChain(each.chain, first.chain)) return null;
      }
      return first;
    };
    /**
     * The last box of several features turned together, with the features (the objects, in order)
     * and the operations it was taken for: the renderer and the drawer of the handles read it for
     * the same features in one frame. The boxes it is taken from are read once, above, so it holds
     * for the same features under the same operations; other features or operations take another
     */
    let lastWhole: {
      readonly list: readonly Feature[];
      readonly chain: Chain;
      readonly box: BoundingBoxCoords | null;
    } | null = null;
    const sameList = (a: readonly Feature[], b: readonly Feature[]) =>
      a.length === b.length && a.every((feature, i) => feature === b[i]);
    return {
      movedOf: (id) => moved.get(id)?.box ?? null,
      movedAlone: (id) => moved.get(id)?.alone === true,
      boxOf: (feature) => moved.get(feature.id)?.box ?? boxOf(feature),
      wholeOf: (list) => {
        if (list.length === 0) return null;
        if (list.length === 1) return moved.get(list[0].id)?.box ?? boxOf(list[0]);
        const first = turnedTogether(list);
        if (!first)
          return cornersBox(list.map((feature) => moved.get(feature.id)?.box ?? boxOf(feature)));
        if (
          lastWhole &&
          sameChain(lastWhole.chain, first.chain) &&
          sameList(lastWhole.list, list)
        ) {
          return lastWhole.box;
        }
        const members = list.map((feature) => moved.get(feature.id) as Moved);
        const box = turnedWhole(members, first);
        lastWhole = { list: [...list], chain: first.chain, box };
        return box;
      },
      wholeTurns: (list) => {
        if (list.length === 1) return moved.get(list[0].id)?.turns === true;
        if (list.length < 2) return false;
        // A scaling last leaves the box of several features level, as the box of many features
        const first = turnedTogether(list);
        return first !== null && scaledThrough(first.chain) < first.chain.length;
      },
    };
  };
}
