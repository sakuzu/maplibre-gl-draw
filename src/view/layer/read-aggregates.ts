// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the aggregates as the CPU reads them while a sketch moves rows of them (6.10): all of
 * the selection, its features with an area, or a set framed in a color. The handles are hit on them,
 * a drag and the arrow keys start from them, and `draw.highlights.getBBox` gives them.
 *
 * Such a box is the one the foreground draws (`frame-aggregates.ts`) from the same parts: the line of
 * the target, here the values read back (`motion-extents/extent-readback.ts`), and the boxes of what
 * the line does not hold (the rows no sketch moves, the features framed one at a time). The line and
 * the set the aggregate leans with are those of the run of the gathering pass the values are from;
 * the rows no sketch moves are too, or those of the last frame since in which that pass had no
 * reason to run (`ExtentReadback.stands`). An aggregate that leans is moved by the part after of its
 * stack as it is now, so that a rotation alone does not wait for the GPU.
 *
 * Where there is no such box, what there is in its place is told ({@link NoReadBox}). Nothing is
 * worked out on the CPU for a row with an instance: until the first values come, the box is the one
 * from before the sketch.
 *
 * @internal
 */

import type { TransformOperation } from '../../shared/types/model.js';
import type { Feature } from '../../store/types.js';
import type { HighlightSet } from '../highlight-sets.js';
import type { SidesBox } from '../motion-extents/aggregate-box.js';
import { type RowsByGroup, sameValues } from '../motion-extents/extent-gather.js';
import type { ExtentMotions } from '../motion-extents/extent-motions.js';
import type { GatheredFrame, ReadExtents } from '../motion-extents/extent-readback.js';
import { AGGREGATE_LINE } from '../motion-extents/extent-targets.js';
import type { GatherSource, Movers } from '../motion-extents/gather-source.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import type { DrawnShapes } from '../sketch/drawn-shapes.js';
import { cornersBox, type FrameBoxes } from '../sketch/frame-boxes.js';
import { movedCorners } from '../ui/bulk-frames-motion.js';
import type { ManySelection, SetSides } from '../ui/bulk-selection.js';
import { type BoundingBoxCoords, hasZeroArea } from '../ui/selection-ui/index.js';
import type { SetBox } from '../ui/set-boxes.js';
import {
  type AggregateFeatures,
  addCorners,
  addSides,
  estimatedPoints,
  type FewMoving,
  featuresOf,
  sidesOf,
  undoneBy,
} from './frame-aggregates.js';

/**
 * An aggregate whose box is asked for: all of the selection, the features of it with an area, or a
 * set framed in a color
 *
 * @internal
 */
export type AggregateAsked = keyof typeof AGGREGATE_LINE | HighlightSet;

/**
 * The box of an aggregate as it is read
 *
 * @internal
 */
export interface ReadBox {
  /** The level box around it, `[west, south, east, north]` in degrees, without a margin */
  readonly box: SidesBox;
  /**
   * The corners of the quad it is when it leans (top left, top right, bottom right, bottom left, one
   * pair after the other; null for the box itself)
   */
  readonly corners: Float64Array | null;
  /** The middle of the box, moved with it when it leans */
  readonly center: readonly [number, number];
}

/**
 * Why there is no box to read of an aggregate, by what is read in its place
 *
 * - `held`: the box with its rows where the document holds them. Nothing came yet for the aggregate
 *   as it is now (the box from before the sketch), or no sketch moves a row of it (the box at rest)
 * - `features`: the boxes of its features framed one at a time (a selection of a few features none of
 *   which has an instance)
 * - `whole`: the box of all of the selection (none of its features has an area)
 *
 * @internal
 */
export type NoReadBox = 'held' | 'features' | 'whole';

/**
 * What the box of an aggregate is read from
 *
 * @internal
 */
export interface ReadAggregates {
  /** The values that came last (null for none) */
  readonly read: ReadExtents | null;
  /** The aggregates as the pass gathered them last (null without the pass) */
  readonly gathers: Pick<GatherSource, 'selection' | 'sets'> | null;
  readonly motions: Pick<ExtentMotions, 'partsOf' | 'placed'>;
  readonly drawn: Pick<DrawnShapes, 'drawsElsewhereRow'>;
  /** The selection as it is now */
  readonly selection: { readonly type: unknown; readonly ids: unknown };
  readonly features: AggregateFeatures;
}

/** What an aggregate was gathered with */
interface AskedLine {
  readonly line: number;
  readonly tilt: number;
  /** The corners of the box of its rows no sketch moved, one pair after the other */
  readonly still: readonly number[];
  readonly without: RowsByGroup;
  readonly few: boolean;
  readonly gathered: boolean;
  readonly none: boolean;
  readonly movers: Movers;
}

/**
 * The box of an aggregate from the values read back last, with the boxes of what they do not hold,
 * or what is read in its place
 *
 * @param held The boxes of its rows where the document holds them: those that stand, moved, for the
 *   features framed one at a time when they are too many to be read (`estimatedPoints`)
 * @internal
 */
export function readAggregateBox(
  aggregates: ReadAggregates,
  asked: AggregateAsked,
  held: () => readonly SetSides[],
): ReadBox | NoReadBox {
  const { read, gathers, motions, features, selection } = aggregates;
  const { placed } = motions;
  const now = placed && gathers && lineOf(gathers, asked, selection);
  if (!now || !stillMoved(now.movers, aggregates)) return 'held';
  if (now.none && now.few) return 'features';
  // None of its rows has an instance: there is no line of it, its box is that of its features
  const of = now.none ? now : read && lineOf(read.frame, asked, selection);
  if (!of || !(of.none || of.gathered)) return 'held';
  const beside = [...of.still];
  const listed = featuresOf(placed, of.without, features);
  if (listed) addFrames(listed, features, asked === 'areas', beside);
  const after =
    of.tilt === 0 ? [] : partAfter(of.tilt, of.none ? undefined : read?.frame.parts, motions);
  const points = Array.from(undoneBy(after, beside));
  if (!listed) points.push(...estimatedPoints(held(), of.tilt, motions));
  const line = of.none ? null : read?.boxAt(of.line);
  if (line) points.push(...line);
  const sides = sidesOf(points);
  if (!sides) return asked === 'areas' ? 'whole' : 'held';
  const last = after.at(-1);
  if (!last) return levelReadBox(sides);
  const moved = movedCorners(last, ...sides, after.slice(0, -1));
  const corners = moved.slice(0, 8);
  return { box: sidesOf(corners) ?? sides, corners, center: [moved[8], moved[9]] };
}

/**
 * Whether a sketch still moves a row of an aggregate, by what moved its rows as it was gathered:
 * when none does any more, its box is the one at rest at once, though other sketches go on
 */
function stillMoved({ sets, loose }: Movers, { motions, drawn }: ReadAggregates): boolean {
  for (let set = 1; set <= MOTION_SETS; set++) {
    if (((sets >> set) & 1) !== 0 && motions.placed?.setMotionOf(set)) return true;
  }
  return loose.some((ref) => drawn.drawsElsewhereRow(ref));
}

/** Adds the corners of the frames of some features (with `areas`, of those with an area alone) */
function addFrames(
  listed: readonly Feature[],
  features: AggregateFeatures,
  areas: boolean,
  points: number[],
): void {
  if (listed.length === 0) return;
  const frames = features.frameBoxes(listed);
  for (const feature of listed) {
    const box = frames.boxOf(feature);
    if (box && !(areas && hasZeroArea(box))) addCorners(box, points);
  }
}

/** What an aggregate was gathered with (null for one not gathered, or of another selection) */
function lineOf(
  { selection, sets }: Pick<GatheredFrame, 'selection' | 'sets'>,
  asked: AggregateAsked,
  now: ReadAggregates['selection'],
): AskedLine | null {
  const still: number[] = [];
  if (typeof asked !== 'string') {
    const set = sets.find((each) => each.set === asked);
    if (!set) return null;
    addSides(set.others, still);
    return { ...set, still, few: false };
  }
  if (selection?.type !== now.type || selection?.ids !== now.ids || !selection) return null;
  const { few, tilts } = selection;
  const areas = asked === 'areas';
  if (few) addCorners(areas ? few.stillAreas : few.still, still);
  const line = AGGREGATE_LINE[asked];
  return { ...selection, line, tilt: tilts[areas ? 1 : 0], still, few: few !== null };
}

/**
 * The part after of the stack of a set an aggregate leans with: that of now, while the part before
 * is the one the values were gathered through; else that they were gathered with
 */
function partAfter(
  set: number,
  parts: GatheredFrame['parts'] | undefined,
  motions: ReadAggregates['motions'],
): readonly TransformOperation[] {
  const gathered = parts?.[set];
  const now = motions.partsOf(set);
  if (!gathered) return now?.after ?? [];
  return now && sameValues(now.before, gathered.before) && now.turns ? now.after : gathered.after;
}

/** A level box as one read */
function levelReadBox(box: SidesBox): ReadBox {
  const [west, south, east, north] = box;
  return { box, corners: null, center: [(west + east) / 2, (south + north) / 2] };
}

/** A box read as the selection UI takes it */
function coordsOf({ box, corners, center }: ReadBox): BoundingBoxCoords {
  const [west, south, east, north] = box;
  const at = corners ?? [west, north, east, north, east, south, west, south];
  return {
    topLeft: [at[0], at[1]],
    topRight: [at[2], at[3]],
    bottomRight: [at[4], at[5]],
    bottomLeft: [at[6], at[7]],
    center: [center[0], center[1]],
  };
}

/**
 * The box of rows where the document held them as they were read, once the write of a sketch that
 * moves some of them began: the rows written since stand where it drew them, so those of its set are
 * taken there (null before: they are where they were read)
 */
function writtenSides(held: readonly SetSides[], { motions }: ReadAggregates): SidesBox | null {
  const { placed } = motions;
  const writes = ({ set }: SetSides) => set > 0 && placed?.setMotionOf(set)?.written === true;
  if (!held.some(writes)) return null;
  return sidesOf(held.flatMap((each) => estimatedPoints([each], 0, writes(each) ? motions : null)));
}

/**
 * A selection of many features with its boxes as they are drawn now: those read while a sketch moves
 * rows of it, else those it was read with
 *
 * @internal
 */
export function manySelectionNow(aggregates: ReadAggregates, many: ManySelection): ManySelection {
  const { held, bbox, areaBbox } = many;
  const nowOf = (asked: 'selection' | 'areas', box: BoundingBoxCoords | null) => {
    const list = held?.[asked === 'areas' ? 'areas' : 'all'] ?? [];
    const read = readAggregateBox(aggregates, asked, () => (list.length > 0 ? list : sidesAs(box)));
    if (typeof read !== 'string') return coordsOf(read);
    if (read === 'whole') return null;
    const written = writtenSides(list, aggregates);
    return written ? coordsOf(levelReadBox(written)) : box;
  };
  const all = nowOf('selection', bbox);
  const areas = nowOf('areas', areaBbox);
  return all === bbox && areas === areaBbox ? many : { ...many, bbox: all, areaBbox: areas };
}

/** A box as the one of rows no set of motion moves */
function sidesAs(box: BoundingBoxCoords | null): SetSides[] {
  const points: number[] = [];
  addCorners(box, points);
  const sides = sidesOf(points);
  return sides ? [{ set: 0, keeps: false, sides }] : [];
}

/**
 * A set framed in a color with its box as it is drawn now, and the corners of it when it leans: those
 * read while a sketch moves rows of it, else the box it was read with
 *
 * @internal
 */
export function setBoxNow(
  aggregates: ReadAggregates | null,
  of: SetBox,
): { readonly box: SidesBox; readonly corners: Float64Array | null } {
  const read = aggregates && readAggregateBox(aggregates, of.set, () => of.held);
  if (read && typeof read !== 'string') return read;
  return { box: (aggregates && writtenSides(of.held, aggregates)) ?? of.box, corners: null };
}

/**
 * The boxes of the frames of a selection of a few features as they are drawn now, read for all of
 * them at once: the box of all of them (or of those of them with an area) as it is read. The box of
 * one of them is that of its shape before the operations (`FrameBoxes.heldOf`), which tells whether
 * it has an area
 *
 * While no `transform` sketch moves one of them, there is nothing to wait for from the GPU: their
 * boxes are those of the shapes drawn, with the geometries and the vertices other sketches give them,
 * as their frames are drawn. Until the first values of a move come, the box is the one from before
 * it, in those shapes too
 *
 * @param features The features selected
 * @param frames The boxes of their frames worked out one at a time: read for the features framed
 *   from themselves alone
 * @param moving What they are drawn with in a frame while a sketch moves rows of them: the boxes of
 *   those not framed from their rows are then those their frames are drawn from
 * @internal
 */
export function fewFrames(
  aggregates: ReadAggregates,
  features: readonly Feature[],
  frames: FrameBoxes,
  moving: FewMoving | null = null,
): FrameBoxes {
  if (!frames.moves) return frames;
  const all = readAggregateBox(aggregates, 'selection', () => []);
  if (all === 'features') return frames;
  const boxesOf = (list: readonly Feature[]) => list.map((feature) => frames.heldOf(feature));
  /** The box of the features without the operations: that of the only one, as it leans */
  const heldWhole = (list: readonly Feature[]) =>
    list.length === 1 ? frames.heldOf(list[0]) : cornersBox(boxesOf(list));
  const read = (list: readonly Feature[]) =>
    list.length === features.length ? all : readAggregateBox(aggregates, 'areas', () => []);
  const wholeOf = (list: readonly Feature[]): BoundingBoxCoords | null => {
    const whole = read(list);
    return typeof whole === 'string' ? heldWhole(list) : coordsOf(whole);
  };
  return {
    moves: frames.moves,
    movedOf: frames.movedOf,
    movedAlone: frames.movedAlone,
    heldOf: frames.heldOf,
    boxOf: (feature) => {
      const held = frames.heldOf(feature);
      if (!moving || moving.framed.has(feature.id)) return held;
      // The frame of the only one with an area is the box of all of them
      if (features.length === 1 && held && !hasZeroArea(held)) return wholeOf(features);
      return frames.boxOf(feature);
    },
    wholeOf,
    wholeTurns: (list) => {
      if (moving) return moving.whole.box.after.length > 0;
      const whole = read(list);
      return typeof whole !== 'string' && whole.corners !== null;
    },
  };
}
