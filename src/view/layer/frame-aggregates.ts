// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the foreground of a frame draws from the target of the aggregates while a sketch moves rows
 * (6.8, 6.9): the box of all of the selection with its handles, the boxes of the sets framed in a
 * color, and the frames of the rows of a selection of a few features
 *
 * The target holds the rows with an instance (`motion-extents/extent-gather.ts`). What it does not
 * hold is told here as a box (`AggregateBox.beside`): the rows no sketch moves of a few features and
 * of a set, and the features framed one at a time, by the boxes their frames are drawn from
 * (`FrameBoxes`). Past {@link MOST_BESIDE} of those of many features or of a set, their boxes are not
 * made in each frame: the corners of the box of all of the aggregate where the document holds it,
 * moved, stand for them ({@link estimatedPoints}).
 *
 * Everything is null while the pass gathered nothing (no sketch moves a row of the aggregate, none of
 * its rows has an instance, the GPU lets no target be made): the caller draws the box the CPU reads
 * then (`read-aggregates.ts`).
 *
 * @internal
 */

import type { TransformOperation } from '../../shared/types/model.js';
import type { DrawnRows } from '../../store/built-in/drawn-rows.js';
import type { Feature } from '../../store/types.js';
import type { HighlightSet } from '../highlight-sets.js';
import type {
  AggregateBox,
  MovingBox,
  MovingSelection,
  SidesBox,
} from '../motion-extents/aggregate-box.js';
import type { ExtentGather, MadeInstances, RowsByGroup } from '../motion-extents/extent-gather.js';
import type { ExtentMotions } from '../motion-extents/extent-motions.js';
import { AGGREGATE_LINE } from '../motion-extents/extent-targets.js';
import type { FewInstances, GatherSource } from '../motion-extents/gather-source.js';
import { undonePositions } from '../sketch/drawn-inverse.js';
import type { FrameBoxes } from '../sketch/frame-boxes.js';
import { movedCorners } from '../ui/bulk-frames-motion.js';
import type { SetSides } from '../ui/bulk-selection.js';
import { type BoundingBoxCoords, hasZeroArea } from '../ui/selection-ui/index.js';
import type { SetBox } from '../ui/set-boxes.js';

/** The most features framed one at a time whose boxes are made for an aggregate in a frame */
const MOST_BESIDE = 1024;

/**
 * The aggregates as the gathering pass wrote them for the frame
 *
 * @internal
 */
export interface FrameAggregates {
  readonly gathers: Pick<GatherSource, 'selection' | 'sets'>;
  readonly gather: Pick<ExtentGather, 'held' | 'anchor'>;
  readonly motions: Pick<ExtentMotions, 'partsOf' | 'placed'>;
  /** The instances of the rows of a few features selected, as they are drawn (`fewNow`) */
  few(): FewInstances | null;
}

/** How the boxes of the features framed one at a time are read */
export interface AggregateFeatures {
  /** A feature drawn by its ID (undefined for none) */
  featureOf(id: string): Feature | undefined;
  frameBoxes(features: readonly Feature[]): FrameBoxes;
  /** Whether the frame of a point of a type is read from its feature (an outline or an extent) */
  framesFromFeature(type: string): boolean;
}

/**
 * What a selection of a few features is drawn with while a sketch moves rows of it
 *
 * @internal
 */
export interface FewMoving extends MovingSelection {
  /** The instances whose frames the GPU draws (null: every frame is drawn from its feature) */
  readonly instances: FewInstances | null;
  /**
   * Whether the GPU frames their rows of one position too. Not on the terrain: the marker of a point
   * stands at the elevation the CPU reads for it, and the program of the frames reads the ground
   * from the atlas, some pixels off on a steep slope. Its frame is drawn from its feature there, at
   * the elevation of its marker
   */
  readonly points: boolean;
}

/**
 * The level box around some points, longitude and latitude one after the other (null for none)
 *
 * @internal
 */
export function sidesOf(points: ArrayLike<number>): SidesBox | null {
  const out: [number, number, number, number] = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (let i = 0; i + 1 < points.length; i += 2) {
    out[0] = Math.min(out[0], points[i]);
    out[1] = Math.min(out[1], points[i + 1]);
    out[2] = Math.max(out[2], points[i]);
    out[3] = Math.max(out[3], points[i + 1]);
  }
  return out[0] <= out[2] ? out : null;
}

/**
 * Adds the corners of a box to points, longitude and latitude one after the other
 *
 * @internal
 */
export function addCorners(box: BoundingBoxCoords | null, points: number[]): void {
  if (!box) return;
  for (const [x, y] of [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft]) {
    points.push(x, y);
  }
}

/**
 * Adds the corners of a level box to points, longitude and latitude one after the other
 *
 * @internal
 */
export function addSides(sides: ArrayLike<number> | null, points: number[]): void {
  if (!sides) return;
  const [west, south, east, north] = [sides[0], sides[1], sides[2], sides[3]];
  points.push(west, north, east, north, east, south, west, south);
}

/**
 * The corners of the boxes of rows where the document holds them, moved by the operations of the set
 * that moves each, longitude and latitude one after the other: an estimate of where the rows are
 * drawn, the sides between the corners not followed. Those of the set an aggregate leans with
 * (`tilt`; 0 for none) are moved by the part before of its stack alone, as its line is. Without
 * motions, they are those of the boxes
 *
 * @internal
 */
export function estimatedPoints(
  held: readonly SetSides[],
  tilt: number,
  motions: Pick<ExtentMotions, 'partsOf'> | null,
): number[] {
  const points: number[] = [];
  for (const { set, keeps, sides } of held) {
    const parts = set === 0 ? null : motions?.partsOf(set);
    const operations = parts ? [...parts.before, ...(set === tilt ? [] : parts.after)] : [];
    const last = operations.pop();
    if (last) points.push(...movedCorners(last, ...sides, operations, keeps).subarray(0, 8));
    else addSides(sides, points);
  }
  return points;
}

/**
 * Points written back through the part after of the stack of a set (as they are for none): what that
 * part moves to them
 *
 * @internal
 */
export function undoneBy(
  after: readonly TransformOperation[],
  positions: readonly number[],
): Float64Array {
  let points: Float64Array = Float64Array.from(positions);
  for (let i = after.length - 1; i >= 0 && points.length > 0; i--) {
    points = undonePositions(after[i], points);
  }
  return points;
}

/**
 * The box of an aggregate as it is drawn: its line of the target with the set it leans with, and
 * the quads the target does not hold (their corners, in degrees), written back through the part
 * after of that set when it leans, which moves the box whole
 *
 * @param estimated The points that stand for features not read, moved as the line is
 */
function boxOfLine(
  { gather, motions }: FrameAggregates,
  line: number,
  tilt: number,
  beside: readonly number[],
  estimated: readonly number[] = [],
): AggregateBox | null {
  const { held, anchor } = gather;
  const parts = tilt === 0 ? null : motions.partsOf(tilt);
  if (!held || !anchor || (tilt !== 0 && !parts)) return null;
  const after = parts?.after ?? [];
  return {
    texture: held.texture,
    anchor,
    line,
    tilt,
    after,
    fallback: parts?.fallback ?? [0, 0],
    beside: sidesOf([...undoneBy(after, beside), ...estimated]),
  };
}

/**
 * The features of rows, by their groups (null for more than {@link MOST_BESIDE} rows), but for those
 * of the IDs of `read`, which are not read again
 *
 * @internal
 */
export function featuresOf(
  reader: DrawnRows,
  rows: RowsByGroup,
  features: AggregateFeatures,
  read?: ReadonlySet<string>,
): Feature[] | null {
  const out: Feature[] = [];
  let count = 0;
  for (const [group, list] of rows) {
    count += list.length;
    if (count > MOST_BESIDE) return null;
    for (const row of list) {
      const id = reader.idOf(reader.refOf(group, row));
      const feature = id === undefined || read?.has(id) ? undefined : features.featureOf(id);
      if (feature) out.push(feature);
    }
  }
  return out;
}

/**
 * What a selection of a few features is drawn with while a sketch moves rows of it (null for none
 * moved, or nothing gathered): the target holds its rows moved, the others stand beside it by the
 * boxes their frames are drawn from
 *
 * @param features The features selected, as the selection UI is given them
 * @param frames The boxes of their frames
 * @param points Whether their rows of one position are framed on the GPU (`FewMoving.points`)
 * @internal
 */
export function fewMoving(
  aggregates: FrameAggregates | null | undefined,
  features: readonly Feature[],
  frames: FrameBoxes,
  reads: AggregateFeatures,
  segmentLength: number,
  points = true,
): FewMoving | null {
  const selection = aggregates?.gathers.selection;
  const reader = aggregates?.motions.placed;
  if (!aggregates || !reader || !selection?.few || !selection.gathered) return null;
  if (!aggregates.gather.held || features.length === 0) return null;
  const few = aggregates.few();
  if (!few) return null;
  const listed = idsOf(few.made, reader);
  const beside: number[] = [];
  for (const feature of features) {
    if (!listed.has(feature.id)) addCorners(frames.boxOf(feature), beside);
  }
  const box = boxOfLine(aggregates, AGGREGATE_LINE.selection, selection.tilts[0], beside);
  if (!box) return null;
  const whole: MovingBox = { box, segmentLength };
  // One feature with an area has the box of all of it for its frame; the frame of a point read from
  // its feature is not drawn from its row
  const [first] = features;
  const alone = features.length === 1 ? frames.heldOf(first) : null;
  if (
    (features.length === 1 && !(alone && hasZeroArea(alone))) ||
    features.some((feature) => reads.framesFromFeature(feature.type))
  ) {
    return { whole, framed: new Set(), instances: null, points };
  }
  const drawn = new Set<unknown>();
  for (const { group, texture } of few.groups.groups) if (texture) drawn.add(group);
  return { whole, framed: idsOf(few.made, reader, drawn, points), instances: few, points };
}

/** The IDs of the rows of instances (of the groups given; without `points`, not those of one position) */
function idsOf(
  { parts }: MadeInstances,
  reader: DrawnRows,
  groups?: ReadonlySet<unknown>,
  points = true,
): Set<string> {
  const ids = new Set<string>();
  for (const [group, { built }] of parts) {
    if (groups && !groups.has(group)) continue;
    const { data, count } = built;
    const floats = data.length / Math.max(1, count);
    for (let i = 0; i < count; i++) {
      // Bit 0 of the kind: a row of one position (`FLOATS_PER_ROW`)
      if (!points && (data[i * floats + 7] & 1) !== 0) continue;
      const id = reader.idOf(reader.refOf(group, data[i * floats + 4]));
      if (id !== undefined) ids.add(id);
    }
  }
  return ids;
}

/**
 * The box of all of a selection of many features while a sketch moves rows of it (null for none
 * moved, or nothing gathered)
 *
 * @param framed The features framed from their features in the frame, and the boxes of their frames
 * @param held The boxes of its rows where the document holds them, by what moves them
 * @internal
 */
export function manyMoving(
  aggregates: FrameAggregates | null | undefined,
  framed: readonly Feature[],
  frames: FrameBoxes,
  held: readonly SetSides[],
  reads: AggregateFeatures,
  segmentLength: number,
): MovingBox | null {
  const selection = aggregates?.gathers.selection;
  const reader = aggregates?.motions.placed;
  if (!aggregates || !reader || !selection || selection.few || !selection.gathered) return null;
  if (!aggregates.gather.held) return null;
  const beside: number[] = [];
  // Those not drawn in the frame (off the screen) are in the box too
  const unseen =
    framed.length > MOST_BESIDE
      ? null
      : featuresOf(reader, selection.without, reads, new Set(framed.map(({ id }) => id)));
  const tilt = selection.tilts[0];
  const estimated = unseen === null ? estimatedPoints(held, tilt, aggregates.motions) : [];
  if (unseen !== null) {
    for (const feature of framed) addCorners(frames.boxOf(feature), beside);
    const boxes = unseen.length > 0 ? reads.frameBoxes(unseen) : null;
    for (const feature of unseen) addCorners(boxes?.boxOf(feature) ?? null, beside);
  }
  const box = boxOfLine(aggregates, AGGREGATE_LINE.selection, tilt, beside, estimated);
  return box && { box, segmentLength };
}

/**
 * The boxes of the sets framed in a color with rows a sketch moves, of those drawn in the frame
 * (empty for nothing gathered)
 *
 * @param drawn The sets a box is drawn around, with the boxes of their rows as they were read
 * @internal
 */
export function setsMoving(
  aggregates: FrameAggregates | null | undefined,
  drawn: readonly SetBox[],
  reads: AggregateFeatures,
  segmentLength: number,
): ReadonlyMap<HighlightSet, MovingBox> {
  const out = new Map<HighlightSet, MovingBox>();
  const reader = aggregates?.motions.placed;
  if (!aggregates?.gather.held || !reader) return out;
  for (const { set, line, tilt, others, gathered, without } of aggregates.gathers.sets) {
    const setBox = drawn.find((each) => each.set === set);
    if (!gathered || !setBox) continue;
    const beside: number[] = [];
    if (others) beside.push(others[0], others[1], others[2], others[3]);
    const features = featuresOf(reader, without, reads);
    const estimated =
      features === null ? estimatedPoints(setBox.held, tilt, aggregates.motions) : [];
    if (features && features.length > 0) {
      const boxes = reads.frameBoxes(features);
      for (const feature of features) addCorners(boxes.boxOf(feature), beside);
    }
    const box = boxOfLine(aggregates, line, tilt, beside, estimated);
    if (box) out.set(set, { box, segmentLength });
  }
  return out;
}
