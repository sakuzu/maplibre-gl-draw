// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of the rows of a selection of many features moved with the rows of the sets of motion
 *
 * The frames are drawn from the rows as placed (`PlacedRows`): a row of a set of motion with the
 * box the document holds, any other row with the box it is drawn with. The vertex shader of the
 * frames reads the set of the row in the byte of its state. The stack of the operations of a set is
 * split after its last scaling (`stackParts`). The box of a row is the level box of its positions
 * moved by the part before: read from the target of the extents of its group when the edge pass wrote
 * it (`motion-extents/extent-frames.ts`; so is that of a row of no set in a chunk the pass drew), and
 * otherwise (its texels are 0) the level box around the corners of the box of its instance, moved
 * with the formulas the rows are moved by (`renderers/row-motion.ts`). The corners of that box are
 * then moved by the part after when the stack turns (a rotation after the last scaling,
 * `motion-extents/after-motion.ts`): the frame leans as the row turns. The quad is widened by the
 * margin along its sides, in the pixels of the latitude of its center (as `applyMarginToBoundingBox`
 * widens a quad on the map plane). A stack that does not turn is whole in the part before, so that
 * its rows are framed by a level box, widened as a box not moved is: the box written after it is
 * level, where the corners moved lean a little after a long move. A row of one position has its point
 * moved by both parts. A row of no set the pass did not write is framed as before, to the bit.
 *
 * The motions are written once per draw of the frames, when the operation of a set or the center
 * the frames are worked out from changed, and the offset of the origin of a group from the reference
 * point of each motion before each draw of a group. A group holds a second origin for the rows far
 * across the antimeridian: those rows, when moved, are drawn in a second draw of the group with the
 * offset of that origin.
 *
 * The instances of a group are made again only when the shapes of its rows as placed were written
 * (`FrameKeys`), so that a change of the operation of a set alone makes no instance. A row moved by
 * a sketch without a set alone is framed by the box the document holds it in, its corners and its
 * center moved by the operation of that sketch on the CPU (`movedFrameBoxes`): the instances of its
 * group are made again whenever that sketch changes, as its rows are told written then. The boxes
 * moved on the CPU (the frame of all of the features selected, the boxes of the sets framed in a
 * color) move their corners with the built-in computation (`movedCorners`); the frame of all of
 * them under operations that do not turn moves the vertices of the hull of the rows that can be
 * extreme and the simplified outlines of the rows as large as a country
 * (`bulk-selection-hull.ts`). The frame of each row keeps the corners of its box: its
 * instance holds one box, and the positions of every row selected would be read for its hull.
 *
 * A row written whose byte waits for its chunk built again (`table-written-rows.ts`) still names
 * its set, so that the GPU draws it from the shape its chunk holds, moved by the set, while its
 * instance is made from the box it was written with: its instance says so (bit 2 of its kind), and
 * the shader reads no set for it, so that its frame is not moved twice. A row waiting that the rows
 * as placed still moved by a set when it was written (crossed: written by one sketch, moved by the
 * set of another) is drawn from where it was before the write, moved by its set: its instance keeps
 * the box it had before the write (taken from the instances made before, `waitedRows`), without the
 * bit, so that its frame is moved by its set as the row is. The instances of a group are made again
 * when a row of it starts or stops waiting (`framesFresh`). A set the drawing keeps for its rows
 * waiting (`PlacedRows.keptSets`) keeps its motion when its sketch goes, as it does for the rows.
 *
 * @internal
 */

import type { Sketch } from '../../api/sketches.js';
import type { TransformOperation } from '../../shared/types/model.js';
import {
  type DrawnRows,
  ROW_WRITE_GEOMETRY,
  ROW_WRITE_STYLE,
  ROW_WRITE_VALUES,
  type RowGroup,
  type RowGroupHandle,
} from '../../store/built-in/drawn-rows.js';
import type { DrawnRowGroup } from '../layer/table-retained.js';
import type { WaitingOf, WaitingRows } from '../layer/table-written-rows.js';
import { AfterMotionValues } from '../motion-extents/after-motion.js';
import { MOTION_SETS, MotionUniformValues } from '../renderers/row-motion.js';
import { ROW_STATE_MOTION_MASK } from '../renderers/row-state.js';
import { movedFeatures, stackParts } from '../sketch/drawn-inverse.js';
import type { PlacedRows } from '../sketch/drawn-shapes.js';

/** No operation under that of a set */
const NO_UNDER: readonly TransformOperation[] = Object.freeze([]);

/**
 * The reader of the rows as placed of a reader of the rows (null for a reader of the rows as drawn,
 * which moves no row by a set)
 *
 * @internal
 */
export function placedOf(reader: DrawnRows): PlacedRows | null {
  return 'motionOf' in reader ? (reader as PlacedRows) : null;
}

/** The starts of the positions of 5 features of one position each (made per call: a move reads it) */
function fiveStarts(): Int32Array {
  return new Int32Array([0, 1, 2, 3, 4, 5]);
}

/** Five features of one position each that keep their shape (made per call: a move reads it) */
function fiveKept(): Uint8Array {
  return new Uint8Array(5).fill(1);
}

/**
 * Five points moved by an operation with the built-in computation, one pair after the other (as
 * those of a feature that keeps its shape when `keeps`: a scaling moves them by `sizeFactor`)
 *
 * @internal
 */
export function movedFive(
  operation: TransformOperation,
  points: readonly (readonly number[])[],
  under: readonly TransformOperation[] = NO_UNDER,
  keeps = false,
): Float64Array {
  return movedThrough(operation, under, new Float64Array(points.flat()), keeps);
}

/** Five points moved by the operations under an operation, in order, then by the operation */
function movedThrough(
  operation: TransformOperation,
  under: readonly TransformOperation[],
  positions: Float64Array,
  keeps: boolean,
): Float64Array {
  let moved = positions;
  for (const each of under) {
    moved = movedFeatures(each, moved, fiveStarts(), keeps ? fiveKept() : null);
  }
  return movedFeatures(operation, moved, fiveStarts(), keeps ? fiveKept() : null);
}

/**
 * The corners and the center of a box moved by an operation with the built-in computation: top
 * left, top right, bottom right, bottom left and the center, one pair after the other (moved by
 * the operations `under` it first, in order, for a set with moves stacked under its operation), as
 * the positions of a feature that keeps its shape when `keeps` (a scaling moves them by
 * `sizeFactor`)
 *
 * @internal
 */
export function movedCorners(
  operation: TransformOperation,
  west: number,
  south: number,
  east: number,
  north: number,
  under: readonly TransformOperation[] = NO_UNDER,
  keeps = false,
): Float64Array {
  const positions = new Float64Array([
    west,
    north,
    east,
    north,
    east,
    south,
    west,
    south,
    (west + east) / 2,
    (south + north) / 2,
  ]);
  return movedThrough(operation, under, positions, keeps);
}

/** The rows of a group moved by one sketch without a set: their corners and centers, one by one */
interface MovedRows {
  readonly rows: number[];
  readonly positions: number[];
  readonly uniform: number[];
}

/** The positions of the corners and the center of a box, as a feature of five positions */
const CORNERS_AND_CENTER = 5;

/**
 * The boxes the frames of the rows of a group moved by a sketch without a set alone are made from
 * (`PlacedRows.movingSketchOf`): the box each row has where the document holds it
 * (`PlacedRows.documentBoxOf`), its corners and its center moved by the operation of the sketch
 * with the built-in computation, the rows of each sketch in one computation (`movedFeatures`; a
 * row that keeps its shape moved so). The box of a frame is the box around the moved corners, and
 * a row of one position is framed at its moved point. Null when no row of the group is moved so
 * (and for a reader of the rows as drawn); otherwise what writes the box of a row to `out`, false
 * for a row not moved so. A crossed row waiting (`waiting`) is framed by the box it had before
 * its write (`WaitedRows.boxOf`). Given `only`, the boxes of those rows alone are made
 *
 * @internal
 */
export function movedFrameBoxes(
  reader: DrawnRows,
  group: RowGroup,
  waiting?: WaitedRows,
  only?: readonly number[],
): ((row: number, out: Float64Array) => boolean) | null {
  const placed = placedOf(reader);
  if (!placed) return null;
  const bySketch = new Map<Sketch, MovedRows>();
  const box = new Float64Array(4);
  let count = 0;
  const n = only ? only.length : group.data.length;
  for (let i = 0; i < n; i++) {
    const row = only ? only[i] : i;
    const sketch = placed.movingSketchOf(group, row);
    if (sketch?.edit.kind !== 'transform' || !placed.documentBoxOf(group, row, box)) continue;
    let moved = bySketch.get(sketch);
    if (!moved) {
      moved = { rows: [], positions: [], uniform: [] };
      bySketch.set(sketch, moved);
    }
    const [west, south, east, north] = box;
    moved.rows.push(row);
    moved.positions.push(west, north, east, north, east, south, west, south);
    moved.positions.push((west + east) / 2, (south + north) / 2);
    moved.uniform.push(placed.keepsShapeOf(group, row) ? 1 : 0);
    count++;
  }
  const before = waiting?.boxOf ?? null;
  if (count === 0) return before;
  const at = new Map<number, number>();
  const boxes = new Float64Array(count * 4);
  let next = 0;
  for (const [sketch, { rows, positions, uniform }] of bySketch) {
    if (sketch.edit.kind !== 'transform') continue;
    const starts = new Int32Array(rows.length + 1);
    for (let i = 0; i <= rows.length; i++) starts[i] = i * CORNERS_AND_CENTER;
    const out = movedFeatures(
      sketch.edit.operation,
      Float64Array.from(positions),
      starts,
      Uint8Array.from(uniform),
    );
    for (let i = 0; i < rows.length; i++) {
      const p = i * CORNERS_AND_CENTER * 2;
      const point = positions[p] === positions[p + 2] && positions[p + 1] === positions[p + 5];
      const b = next * 4;
      boxes[b] = boxes[b + 1] = Number.POSITIVE_INFINITY;
      boxes[b + 2] = boxes[b + 3] = Number.NEGATIVE_INFINITY;
      // A row of one position: its point moved (the center); a box: around its corners moved
      for (let k = point ? 4 : 0; k < (point ? 5 : 4); k++) {
        const x = out[p + k * 2];
        const y = out[p + k * 2 + 1];
        boxes[b] = Math.min(boxes[b], x);
        boxes[b + 1] = Math.min(boxes[b + 1], y);
        boxes[b + 2] = Math.max(boxes[b + 2], x);
        boxes[b + 3] = Math.max(boxes[b + 3], y);
      }
      at.set(rows[i], next++);
    }
  }
  return (row, target) => {
    if (before?.(row, target)) return true;
    const i = at.get(row);
    if (i === undefined) return false;
    target.set(boxes.subarray(i * 4, i * 4 + 4));
    return true;
  };
}

/** The instances of a group made before, as they were uploaded */
export interface FramesBefore {
  readonly data: Float32Array;
  readonly origin: readonly [number, number];
  /** The second origin, of the rows more than 180 degrees of longitude away from the first */
  readonly second: readonly [number, number];
}

/**
 * The rows of a group whose bytes wait, as the instances of the frames are made from them
 *
 * @internal
 */
export interface WaitedRows {
  /** Whether the frame of a row is drawn where it was written, its set not read (bit 2) */
  has(row: number): boolean;
  /**
   * Writes the box a crossed row is framed by to `out`: the box it had before it was written
   * (false when it is not crossed, or the instances before did not frame it). None when no row
   * of the group is framed so
   */
  readonly boxOf?: (row: number, out: Float64Array) => boolean;
}

/** The floats of an instance of a frame */
const INSTANCE_FLOATS = 8;

/**
 * How the instances of a group frame its rows waiting (none for no row waiting): a row whose set no
 * longer moves it as placed is framed where it was written, its set not read; a crossed row by the
 * box its instance had in the instances made before (`before`), its set read, which is where its
 * chunk still draws it before the write. Those instances were made before it was written, or
 * since, while it waited, from that box. The work is that of the instances before, when a row of
 * the group is crossed
 *
 * @internal
 */
export function waitedRows(
  waiting: WaitingRows | undefined,
  before: FramesBefore | undefined,
): WaitedRows | undefined {
  if (!waiting) return undefined;
  const boxes = new Map<number, [number, number, number, number]>();
  const data = before && waiting.crossed.size > 0 ? before.data : null;
  for (let at = 0; data && at < data.length; at += INSTANCE_FLOATS) {
    const row = data[at + 4];
    if (!waiting.crossed.has(row)) continue;
    const from =
      data[at + 7] % 4 >= 2 ? (before as FramesBefore).second : (before as FramesBefore).origin;
    boxes.set(row, [
      from[0] + data[at],
      from[1] + data[at + 1],
      from[0] + data[at + 2],
      from[1] + data[at + 3],
    ]);
  }
  const boxOf = (row: number, out: Float64Array): boolean => {
    const box = boxes.get(row);
    if (box) out.set(box);
    return box !== undefined;
  };
  return {
    has: (row) => waiting.has(row) && !waiting.crossed.has(row),
    ...(boxes.size > 0 && { boxOf }),
  };
}

/** What a group of frames is made again for: its key, and the writes of styles and attributes */
export interface FrameKey {
  readonly key: string;
  readonly styles: number;
  readonly values: number;
}

/**
 * What the instances of a group were made from: its key, the writes of styles and of attributes
 * (null: made from none), and its rows whose bytes waited (`table-written-rows.ts`) with the count
 * of their changes
 *
 * @internal
 */
export interface FramesMade {
  readonly revision: string;
  readonly styleWrites: number | null;
  readonly valueWrites: number | null;
  readonly waiting: WaitingRows | undefined;
  readonly waits: number;
}

/**
 * Whether the instances of a group are still those of its key and of its rows waiting: a row that
 * starts or stops waiting makes them again, for the frame of a row waiting is not moved by its set
 *
 * @internal
 */
export function framesFresh(made: FramesMade, key: FrameKey, entry: WaitingOf): boolean {
  return (
    made.revision === key.key &&
    (made.styleWrites === null || made.styleWrites === key.styles) &&
    (made.valueWrites === null || made.valueWrites === key.values) &&
    made.waiting === entry.waiting &&
    made.waits === (entry.waiting?.changes ?? 0)
  );
}

/**
 * The keys the instances of the frames of the groups are made from: the revision of each row group
 *
 * With the rows as placed, the key of a group changes with the rows that left the delta for it,
 * with a part that came, and with the classification of the rows; the rows told written (by the
 * rows as placed, the rows a sketch without a set moves included) are logged per group
 * (`FrameKeys.take`), and their instances written again in place, up to `ROWS_LOGGED` rows (more
 * change the key); the writes of styles and of attributes are counted per group apart. Only the
 * groups whose instances are made are counted (`made`, until `forget`): a group made later is made
 * whole, so that nothing is kept of the groups never framed or let go of. The
 * instances of a group are then kept when another group changes, and none is made again when the
 * operation of a set alone changes (no row is told then). A row that comes into the delta is hidden in its group by
 * its state, and the groups of a next version and the parts of a delta are groups of their own,
 * whose instances are made for them: so the frames after a part of a write make again the groups
 * the part wrote and those it put in, not every group. Without them, the key is the revision of the
 * rows, and the writes are those of the whole reader.
 *
 * @internal
 */
/** The most rows of a group logged as written between two frames that draw it */
const ROWS_LOGGED = 1_024;
const NO_ROWS: readonly number[] = [];

export class FrameKeys {
  /**
   * @param rowsLogged - The most rows of a group logged as written between two frames that draw it
   *   (`ROWS_LOGGED`; fewer for the tests)
   */
  constructor(private readonly rowsLogged = ROWS_LOGGED) {}

  private placed: PlacedRows | null = null;
  /** The groups whose instances are made: the writes of the others are not counted */
  private readonly framed = new Set<RowGroupHandle>();
  private stop: Array<() => void> = [];
  /** Advances whenever another reader is followed (the counts start again) */
  private epoch = 0;
  /**
   * The writes that make the instances of each group again whole (the rows that left the delta, a
   * part that came, more rows written than are logged), and those of the styles and of the
   * attributes of its rows
   */
  private readonly writes = new Map<RowGroupHandle, [number, number, number]>();
  /** The rows of each group told written since its instances were made (up to `ROWS_LOGGED`) */
  private readonly logged = new Map<RowGroupHandle, number[]>();

  /** The key of the instances of a group */
  of(
    rows: {
      readonly reader: DrawnRows;
      readonly revision: string;
      readonly classification?: string;
    },
    entry: Pick<DrawnRowGroup, 'group' | 'generation'>,
  ): FrameKey {
    const placed = placedOf(rows.reader);
    if (!placed || rows.classification === undefined) {
      const { styleWrites, valueWrites } = rows.reader;
      return {
        key: `${rows.revision}|${entry.generation}`,
        styles: styleWrites,
        values: valueWrites,
      };
    }
    this.follow(placed);
    const counts = this.writes.get(entry.group.handle);
    return {
      key: `${rows.classification}|${entry.generation}|${this.epoch}|${counts?.[0] ?? 0}`,
      styles: counts?.[1] ?? 0,
      values: counts?.[2] ?? 0,
    };
  }

  /**
   * Counts a write of the rows of a group: a row given is logged (its instance is written again in
   * place), none makes the instances again whole
   */
  private count(group: RowGroupHandle, what: number, row = -1): void {
    if (!this.framed.has(group)) return;
    let counts = this.writes.get(group);
    if (!counts) {
      counts = [0, 0, 0];
      this.writes.set(group, counts);
    }
    if ((what & ROW_WRITE_STYLE) !== 0) counts[1]++;
    if ((what & ROW_WRITE_VALUES) !== 0) counts[2]++;
    if ((what & (ROW_WRITE_GEOMETRY | ROW_WRITE_STYLE | ROW_WRITE_VALUES)) === 0) return;
    let rows = this.logged.get(group);
    if (row < 0 || (rows && rows.length >= this.rowsLogged)) {
      counts[0]++;
      this.logged.delete(group);
      return;
    }
    if (!rows) {
      rows = [];
      this.logged.set(group, rows);
    }
    rows.push(row);
  }

  /**
   * Takes the rows of a group told written since it was last taken (none without the rows as
   * placed): their instances are to be written again, or the group's made again
   */
  take(group: RowGroupHandle): readonly number[] {
    const rows = this.logged.get(group);
    if (!rows) return NO_ROWS;
    this.logged.delete(group);
    return rows;
  }

  /** Notes that the instances of a group are made: its writes are counted from now */
  made(group: RowGroupHandle): void {
    this.framed.add(group);
  }

  /** Forgets a group whose instances are let go of: its writes are counted no more */
  forget(group: RowGroupHandle): void {
    this.framed.delete(group);
    this.writes.delete(group);
    this.logged.delete(group);
  }

  /** The groups whose writes are counted, or rows logged, counted for the tests */
  get groupsKept(): number {
    return new Set([...this.writes.keys(), ...this.logged.keys()]).size;
  }

  /** Stops following the rows */
  release(): void {
    for (const stop of this.stop.splice(0)) stop();
    this.placed = null;
    this.writes.clear();
    this.logged.clear();
    this.framed.clear();
  }

  private follow(placed: PlacedRows): void {
    if (placed === this.placed) return;
    this.release();
    this.placed = placed;
    this.epoch++;
    this.stop.push(
      placed.onRowsWritten((_layerId, writes) => {
        for (const { group, row, what } of writes) this.count(group, what, row);
      }),
      // A row that came into the delta is hidden in its group by its state, and a part that came
      // in is a group of its own: the groups of the rows that left the delta are made again
      placed.onDeltaChanged((_layerId, { leaving, markedParts }) => {
        for (const ref of leaving) {
          const group = placed.placeOf(ref)?.group.handle;
          if (group !== undefined) this.count(group, ROW_WRITE_GEOMETRY);
        }
        for (const part of markedParts) this.count(part, ROW_WRITE_GEOMETRY);
      }),
    );
  }
}

/**
 * The GLSL that reads the motion of the row of an instance (`bulk-frames-instances.ts`), for a
 * vertex shader drawn with `FrameMotion`, after `ROW_STATE_MOTION_GLSL` and `ROW_MOTION_GLSL`
 *
 * - `frameMotionState(state, kind)`: the state of a row, its set left out for a row whose byte
 *   waits (bit 2 of its kind): its instance holds the box it was written with, where its set draws
 *   the row from the shape its chunk still holds
 * - `frameMotionDrawn(state, second)`: whether a row is drawn in the draw of the group
 *   (`u_motion_pass` 0: every row but those moved from the second origin; 1: only those)
 *
 * @internal
 */
export const FRAME_MOTION_ROW_GLSL = `
uniform int u_motion_pass;

uint frameMotionState(uint state, float kind) {
    return kind > 3.5 ? state & ~${ROW_STATE_MOTION_MASK}u : state;
}

bool frameMotionDrawn(uint state, bool second) {
    int motionSet = rowStateMotion(state);
    bool moved = second && motionSet != 0 && ((u_motion_sets >> motionSet) & 1) != 0;
    return u_motion_pass == 1 ? moved : !moved;
}
`;

/**
 * The GLSL that moves the frames of the rows of the sets of motion, for the vertex shader of the
 * frames: included after its globals (`g_corners`, `g_origin_lat`, `g_shift`), after
 * `ROW_STATE_MOTION_GLSL` and `ROW_MOTION_GLSL`
 *
 * - `frameMotionState` and `frameMotionDrawn` ({@link FRAME_MOTION_ROW_GLSL})
 * - `frameMotionAt(state, at)`: the point of a row of one position, moved by the parts before and
 *   after of the stack of its set (from the center of the camera then, `g_shift` set to 0)
 * - `frameMotionCorners(state, bounds, row, written)`: the corners of the frame of a row with an
 *   extent, with the margin, into `g_corners`: those of the level box of the extents the edge pass
 *   wrote for it (`frameExtentBox`, `motion-extents/extent-frames.ts`, included before; not read for
 *   a row framed where it was written, `written`), else of the level box around the corners of its
 *   box moved by the part before of the stack of its set; then moved by the part after
 *   (`extentAfter`) for a set that turns
 *
 * @internal
 */
export const FRAME_MOTION_GLSL = `${FRAME_MOTION_ROW_GLSL}
vec2 frameMotionAt(uint state, vec2 at) {
    vec2 moved = rowMotionOffset(state, at);
    if (g_origin_shift_on > 0.5) return moved;
    g_shift = vec2(0.0);
    return extentAfter(rowStateMotion(state), moved) + u_extent_shift.xy;
}

void frameMotionCorners(uint state, vec4 bounds, int row, bool written) {
    int motionSet = rowStateMotion(state);
    vec2 c0 = rowMotionOffset(state, bounds.xw);
    vec4 box;
    // The extents the edge pass wrote: the level box of the positions the row is drawn at, or of
    // those moved by the part before for a set that turns
    if (written || !frameExtentBox(motionSet, row, box)) {
        if (g_origin_shift_on > 0.5) {
            // Not moved: the box widened by the margin on the map plane, in the pixels of the
            // latitude of its center
            float latitude = g_origin_lat + (bounds.y + bounds.w) * 0.5;
            vec2 margin = vec2(u_deg_per_px, u_deg_per_px * cos(radians(latitude))) * u_margin;
            g_corners[0] = vec2(bounds.x - margin.x, bounds.w + margin.y);
            g_corners[1] = vec2(bounds.z + margin.x, bounds.w + margin.y);
            g_corners[2] = vec2(bounds.z + margin.x, bounds.y - margin.y);
            g_corners[3] = vec2(bounds.x - margin.x, bounds.y - margin.y);
            return;
        }
        // None: the level box around the corners of the box of the instance moved by the part before
        vec2 c1 = rowMotionOffset(state, bounds.zw);
        vec2 c2 = rowMotionOffset(state, bounds.zy);
        vec2 c3 = rowMotionOffset(state, bounds.xy);
        box = vec4(min(min(c0, c1), min(c2, c3)), max(max(c0, c1), max(c2, c3)));
    }
    // The corners from the center of the camera, moved by the part after for a set that turns, and
    // the quad widened along its sides by the margin, in the pixels of the latitude of its center
    c0 = extentAfter(motionSet, box.xw) + u_extent_shift.xy;
    vec2 c1 = extentAfter(motionSet, box.zw) + u_extent_shift.xy;
    vec2 c2 = extentAfter(motionSet, box.zy) + u_extent_shift.xy;
    vec2 c3 = extentAfter(motionSet, box.xy) + u_extent_shift.xy;
    g_shift = vec2(0.0);
    g_origin_lat = u_center_lnglat.y;
    float latitude = g_origin_lat + (c0.y + c1.y + c2.y + c3.y) * 0.25;
    vec2 perPx = vec2(u_deg_per_px, u_deg_per_px * cos(radians(latitude)));
    vec2 q0 = c0 / perPx;
    vec2 q1 = c1 / perPx;
    vec2 q2 = c2 / perPx;
    vec2 q3 = c3 / perPx;
    vec2 right = q1 - q0;
    if (length(right) == 0.0) right = q2 - q3;
    vec2 down = q3 - q0;
    if (length(down) == 0.0) down = q2 - q1;
    bool hasRight = length(right) > 0.0;
    bool hasDown = length(down) > 0.0;
    right = hasRight ? normalize(right) : vec2(1.0, 0.0);
    down = hasDown ? normalize(down) : vec2(0.0, -1.0);
    if (!hasRight && hasDown) right = vec2(-down.y, down.x);
    if (hasRight && !hasDown) down = vec2(right.y, -right.x);
    g_corners[0] = (q0 + (-right - down) * u_margin) * perPx;
    g_corners[1] = (q1 + (right - down) * u_margin) * perPx;
    g_corners[2] = (q2 + (right + down) * u_margin) * perPx;
    g_corners[3] = (q3 + (-right + down) * u_margin) * perPx;
}
`;

/** The locations of the uniforms of the motions in the program of the frames */
interface MotionLocations {
  readonly sets: WebGLUniformLocation | null;
  readonly rows: WebGLUniformLocation | null;
  readonly offsets: WebGLUniformLocation | null;
  readonly from: WebGLUniformLocation | null;
  readonly to: WebGLUniformLocation | null;
  readonly pass: WebGLUniformLocation | null;
  readonly turns: WebGLUniformLocation | null;
  readonly afterRows: WebGLUniformLocation | null;
  readonly afterOffsets: WebGLUniformLocation | null;
  readonly afterFrom: WebGLUniformLocation | null;
  readonly afterTo: WebGLUniformLocation | null;
}

/**
 * The motions of the sets as the program of the frames reads them: written from the operations of
 * the sets of the rows as placed, for the center the frames are worked out from
 * (`FrameExtents.begin`). The stack of a set (its operation over those stacked under it) is split
 * (`stackParts`): the part before moves the corners of the box of a row without extents, and the
 * part after, for a stack that turns, the corners of the box of every row of the set. A set that
 * turns and has nothing before has motions that move nothing in their place, so that its corners
 * come out from the center too
 *
 * @internal
 */
export class FrameMotion {
  private readonly values = new MotionUniformValues();
  private readonly after = new AfterMotionValues();
  /** The operation the values of each set were written for */
  private readonly operations: Array<TransformOperation | null> = new Array(MOTION_SETS + 1).fill(
    null,
  );
  /** The point the values of each set fall back to (`SetMotion.fallback`) */
  private readonly fallbacks: Array<readonly [number, number]> = new Array(MOTION_SETS + 1).fill([
    0, 0,
  ]);
  /** The operations each set was written for under its operation (moves stacked under it) */
  private readonly unders: Array<readonly TransformOperation[]> = new Array(MOTION_SETS + 1).fill(
    NO_UNDER,
  );
  private center: readonly [number, number] | null = null;
  private locations: MotionLocations | null = null;
  /** The revisions of the values last written to the program (NaN: none) */
  private written = Number.NaN;
  private afterWritten = Number.NaN;
  /** The sets the program reads the motion of in the draws of this frame (bit s for set s) */
  private sets = 0;

  /** Looks up the uniforms of a program made */
  locate(gl: WebGL2RenderingContext, program: WebGLProgram): void {
    const at = (name: string) => gl.getUniformLocation(program, name);
    this.locations = {
      sets: at('u_motion_sets'),
      rows: at('u_motion_rows'),
      offsets: at('u_motion_offsets'),
      from: at('u_motion_from'),
      to: at('u_motion_to'),
      pass: at('u_motion_pass'),
      turns: at('u_motion_turns'),
      afterRows: at('u_after_rows'),
      afterOffsets: at('u_after_offsets'),
      afterFrom: at('u_after_from'),
      afterTo: at('u_after_to'),
    };
    this.written = this.afterWritten = Number.NaN;
  }

  /** Forgets the program (it went) */
  release(): void {
    this.locations = null;
    this.written = this.afterWritten = Number.NaN;
  }

  /** Writes the two parts of the stack of a set (none for no operation) for a center */
  private writeParts(
    set: number,
    stack: readonly TransformOperation[],
    center: readonly [number, number],
    fallback: readonly [number, number],
  ): void {
    const { before, after } = stackParts(stack);
    const turns = this.after.writeSet(set, after, center, fallback);
    const last = before.at(-1) ?? null;
    const moves = this.values.writeSet(set, last, center, fallback, before.slice(0, -1));
    if (turns && !moves) this.values.writeStill(set, center);
  }

  /**
   * Writes the motions of the sets of the rows of a reader for the center the frames of the draws to
   * come are worked out from (the program in use): every set that moves its rows is read, and a set the
   * drawing keeps for its rows waiting keeps the motion it had when its sketch goes (the rows are
   * drawn with it until they land)
   */
  begin(gl: WebGL2RenderingContext, reader: DrawnRows, center: readonly [number, number]): void {
    const placed = placedOf(reader);
    const moved = center[0] !== this.center?.[0] || center[1] !== this.center?.[1];
    this.center = center;
    const kept = placed?.keptSets() ?? 0;
    for (let set = 1; set <= MOTION_SETS; set++) {
      const motion = placed?.setMotionOf(set) ?? null;
      const keep = motion === null && ((kept >> set) & 1) !== 0;
      const operation = keep ? this.operations[set] : (motion?.operation ?? null);
      const fallback = keep ? this.fallbacks[set] : (motion?.fallback ?? center);
      const under = keep ? this.unders[set] : (motion?.under ?? NO_UNDER);
      if (
        operation !== this.operations[set] ||
        under !== this.unders[set] ||
        (operation && moved)
      ) {
        this.writeParts(set, operation ? [...under, operation] : NO_UNDER, center, fallback);
        this.operations[set] = operation;
        this.fallbacks[set] = fallback;
        this.unders[set] = under;
      }
    }
    this.sets = placed ? this.values.moving : 0;
    const loc = this.locations;
    if (!loc) return;
    if (loc.sets) gl.uniform1i(loc.sets, this.sets);
    if (loc.pass) gl.uniform1i(loc.pass, 0);
    if (loc.turns) gl.uniform1i(loc.turns, this.after.turns);
    if (this.after.turns !== 0 && this.afterWritten !== this.after.revision) {
      if (loc.afterRows) gl.uniform4fv(loc.afterRows, this.after.rows);
      if (loc.afterOffsets) gl.uniform4fv(loc.afterOffsets, this.after.offsets);
      if (loc.afterFrom) gl.uniform4fv(loc.afterFrom, this.after.from);
      if (loc.afterTo) gl.uniform4fv(loc.afterTo, this.after.to);
      this.afterWritten = this.after.revision;
    }
    if (this.sets === 0 || this.written === this.values.revision) return;
    if (loc.rows) gl.uniform4fv(loc.rows, this.values.rows);
    if (loc.from) gl.uniform4fv(loc.from, this.values.from);
    if (loc.to) gl.uniform4fv(loc.to, this.values.to);
    this.written = this.values.revision;
  }

  /**
   * Draws the frames of a group (`draw`): with the offset of its origin from the reference points
   * of the motions, and once more for the rows moved from its second origin when it has one
   */
  drawGroup(
    gl: WebGL2RenderingContext,
    origin: readonly [number, number],
    second: readonly [number, number],
    draw: () => void,
  ): void {
    const loc = this.locations;
    if (this.sets === 0 || !loc) {
      draw();
      return;
    }
    this.values.writeOrigin(origin);
    if (loc.offsets) gl.uniform4fv(loc.offsets, this.values.offsets);
    draw();
    if (second === origin) return;
    this.values.writeOrigin(second);
    if (loc.offsets) gl.uniform4fv(loc.offsets, this.values.offsets);
    if (loc.pass) gl.uniform1i(loc.pass, 1);
    draw();
    if (loc.pass) gl.uniform1i(loc.pass, 0);
  }
}
