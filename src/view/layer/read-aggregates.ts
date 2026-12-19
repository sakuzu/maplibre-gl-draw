// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of an aggregate as the CPU reads it while a sketch moves rows of it (6.10): all of the
 * selection, its features with an area, or a set framed in a color
 *
 * It is the box the foreground draws (`frame-aggregates.ts`) from the same parts: the line of the
 * target, here the values read back (`motion-extents/extent-readback.ts`), and the boxes of what the
 * line does not hold (the rows no sketch moves, the features framed one at a time). The line, the
 * rows no sketch moves and the set the aggregate leans with are those of the run of the gathering
 * pass the values are from. An aggregate that leans is moved by the part after of its stack as it is
 * now, so that a rotation alone does not wait for the GPU.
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
import { MOTION_SETS } from '../renderers/row-motion.js';
import type { PlacedRows } from '../sketch/drawn-shapes.js';
import { movedCorners } from '../ui/bulk-frames-motion.js';
import { type BoundingBoxCoords, hasZeroArea } from '../ui/selection-ui/index.js';
import {
  type AggregateFeatures,
  addCorners,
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
 * The box of an aggregate read back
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
}

/**
 * What the box of an aggregate is read from
 *
 * @internal
 */
export interface ReadAggregates {
  /** The values that came last (null for none) */
  readonly read: ReadExtents | null;
  readonly motions: Pick<ExtentMotions, 'partsOf' | 'placed'>;
  /** The selection as it is now */
  readonly selection: { readonly type: unknown; readonly ids: unknown };
  readonly features: AggregateFeatures;
}

/** What the line of an aggregate was gathered with */
interface AskedLine {
  readonly line: number;
  readonly tilt: number;
  /** The box of its rows no sketch moved, as corners, one pair after the other */
  readonly still: readonly number[];
  readonly without: RowsByGroup;
}

/**
 * The box of an aggregate from the values read back last, with the boxes of what they do not hold
 *
 * Null when there is none to read: nothing came yet for the aggregate as it is now (the sketch or
 * the selection is new), no sketch moves a row of it, or, for the features with an area, none has
 * one. What reads it takes the box the document holds then.
 *
 * @param estimate The box of the aggregate the CPU estimates, which stands for the features framed
 *   one at a time when they are too many to be read (`featuresOf`)
 * @internal
 */
export function readAggregateBox(
  aggregates: ReadAggregates,
  asked: AggregateAsked,
  estimate: () => SidesBox | null,
): ReadBox | null {
  const { read, motions, features } = aggregates;
  const { placed } = motions;
  if (!read || !placed || !anyMoves(placed)) return null;
  const of = lineOf(read.frame, asked, aggregates.selection);
  if (!of) return null;
  const areas = asked === 'areas';
  const beside = [...of.still];
  const listed = featuresOf(placed, of.without, features);
  if (listed) addFrames(listed, features, areas, beside);
  else addSides(estimate(), beside);
  const after = of.tilt === 0 ? [] : partAfter(of.tilt, read.frame, motions);
  const points = Array.from(undoneBy(after, beside));
  const line = read.boxAt(of.line);
  if (line) points.push(...line);
  const sides = sidesOf(points);
  const last = after.at(-1);
  if (!sides || !last) return sides && { box: sides, corners: null };
  const corners = movedCorners(last, ...sides, after.slice(0, -1)).slice(0, 8);
  const around = sidesOf(corners);
  return around && { box: around, corners };
}

/** Adds the corners of a level box to points, longitude and latitude one after the other */
function addSides(box: readonly number[] | null, points: number[]): void {
  if (!box) return;
  const [west, south, east, north] = box;
  points.push(west, north, east, north, east, south, west, south);
}

/**
 * The level box around the corners of a box (null for none)
 *
 * @internal
 */
export function levelSidesOf(box: BoundingBoxCoords | null): SidesBox | null {
  const points: number[] = [];
  addCorners(box, points);
  return sidesOf(points);
}

/** Whether a sketch moves rows now */
function anyMoves(placed: PlacedRows): boolean {
  for (let set = 1; set <= MOTION_SETS; set++) if (placed.setMotionOf(set)) return true;
  return placed.rowsWithoutSet().length > 0;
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

/** What the line of an aggregate was gathered with (null for one the values are not of) */
function lineOf(
  { selection, sets }: GatheredFrame,
  asked: AggregateAsked,
  now: ReadAggregates['selection'],
): AskedLine | null {
  if (typeof asked !== 'string') {
    const set = sets.find((each) => each.set === asked);
    if (!set?.gathered) return null;
    const { line, tilt, others, without } = set;
    const still: number[] = [];
    addSides(others, still);
    return { line, tilt, still, without };
  }
  if (!selection?.gathered || selection.type !== now.type || selection.ids !== now.ids) return null;
  const { few, tilts, without } = selection;
  const areas = asked === 'areas';
  const still: number[] = [];
  if (few) addCorners(areas ? few.stillAreas : few.still, still);
  return { line: AGGREGATE_LINE[asked], tilt: tilts[areas ? 1 : 0], still, without };
}

/**
 * The part after of the stack of a set an aggregate leans with: that of now, while the part before
 * is the one the values were gathered through; else that they were gathered with
 */
function partAfter(
  set: number,
  { parts }: GatheredFrame,
  motions: ReadAggregates['motions'],
): readonly TransformOperation[] {
  const gathered = parts[set];
  const now = motions.partsOf(set);
  if (!gathered) return now?.after ?? [];
  return now && sameValues(now.before, gathered.before) && now.turns ? now.after : gathered.after;
}
