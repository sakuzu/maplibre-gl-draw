// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Where a box of the screen comes from, before the move of a sketch: the box written back by the
 * inverse of the built-in computation, so that the features a move draws in a box are found in
 * the spatial index of the document where they are held (`drawn-hits.ts`)
 *
 * The built-in computation (`shared/math/enu-transform.ts`) moves positions in the earth-centred
 * coordinates and the east, north and up frame of a point, not as a shift of longitudes and
 * latitudes, so its inverse is not one of its operations. The inverse of a position starts from
 * the opposite operation (a move from `to` back to `from`, a rotation by the opposite angle about
 * the same center, a scaling by the inverse factors about the same center), and is then corrected
 * by the computation itself until it lands where it is asked for: the position is moved, and so
 * are the positions a small step east and a small step north of it, and the difference between
 * where it lands and where it is asked for, taken back by how those steps moved, is added to it.
 * The difference is taken back so, and not as it is, so that the correction does not grow with the
 * factors of a scaling or the angle of a rotation; and not by the opposite operation, which is too
 * far from the inverse far from the center of a scaling by a large factor for the corrections to
 * come nearer (a scaling by ten about a center a thousand kilometers away). Each correction takes
 * the error down by some hundred thousand times, so two or three bring it to the floating point.
 * The corrections go on until the position moved lands within `RESIDUAL_DEGREES` of the one asked
 * for, up to `MOST_CORRECTIONS`. What is left then, taken back to where the document holds the
 * features (divided by the smaller factor of a scaling and by the cosine of the latitude), widens
 * the ring. A box whose outline does not come so near by then, or whose positions are not finite
 * (an operation of no inverse, a scaling by zero), has no region: every feature the sketch names
 * is a candidate, as near a pole.
 *
 * A box is written back by its outline: points along its four sides, each written back, and the
 * ring they make (`InverseRegion`). The ring is followed across the ±180 degree meridian (each
 * longitude the nearest to the one before), and its box is split there as a box of the selection
 * is (`shared/utils/box-rects.ts`). Between two points the outline written back may bend away from
 * the straight line: the most it bends between the points of a ring twice as coarse is measured,
 * and is the margin the ring is widened by, with a small constant for the floating point. A box
 * whose outline, written back, goes round a pole or comes beyond 85 degrees of latitude has no
 * region (null): what reads it takes every feature the sketch names then.
 *
 * @internal
 */

import { applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { boxRects } from '../../shared/utils/box-rects.js';
import type { BoundingBox } from '../../store/types.js';

/** The latitude beyond which a box written back has no region */
const POLE_LATITUDE = 85;
/** The number of steps of each side of a box, in the ring written back */
const SIDE_STEPS = 16;
/** The most times a position written back is corrected */
const MOST_CORRECTIONS = 16;
/** The step east and north by which the computation is read about a position, in degrees */
const STEP_DEGREES = 1e-6;
/**
 * How near a position written back, moved, lands to the one asked for when the corrections stop,
 * in degrees (about a micrometer)
 */
const RESIDUAL_DEGREES = 1e-11;
/**
 * The margin of a ring for the floating point, in degrees: far above what is left of a position
 * written back once corrected (`RESIDUAL_DEGREES`), far below a pixel at any zoom the map shows
 */
const MARGIN_DEGREES = 1e-9;

/**
 * A box of the screen written back by the inverse of a move: the ring of its outline, the margin
 * the ring is widened by, and the boxes of the spatial index that hold the ring and its margin
 *
 * @internal
 */
export interface InverseRegion {
  /** The longitudes and the latitudes of the ring, one pair after the other, in order */
  readonly ring: Float64Array;
  /** How far the ring is widened, in degrees */
  readonly margin: number;
  /** The box of the ring and its margin, in the longitudes the ring is followed in */
  readonly box: BoundingBox;
  /** The parts of that box within [-180, 180], and the box itself when it goes beyond */
  readonly rects: readonly BoundingBox[];
}

/** The opposite of an operation: the start of its inverse */
function oppositeOf(operation: TransformOperation): TransformOperation {
  switch (operation.kind) {
    case 'translate':
      return { kind: 'translate', from: operation.to, to: operation.from };
    case 'rotate':
      return {
        kind: 'rotate',
        center: operation.center,
        counterclockwiseDegrees: -operation.counterclockwiseDegrees,
      };
    case 'scale':
      return {
        kind: 'scale',
        center: operation.center,
        eastFactor: 1 / operation.eastFactor,
        northFactor: 1 / operation.northFactor,
        sizeFactor: 1 / operation.sizeFactor,
      };
  }
}

/**
 * The positions of some features moved by an operation with the built-in computation, all in one
 * computation
 *
 * @param positions - Longitudes and latitudes, one pair after the other
 * @param starts - Where the positions of each feature start, in positions, and where the last ends
 * @param uniform - Which features keep their shape (a scaling moves them by `sizeFactor`), one
 *   entry per feature, 1 for one that does; null for none
 * @internal
 */
export function movedFeatures(
  operation: TransformOperation,
  positions: Float64Array,
  starts: Int32Array,
  uniform: Uint8Array | null,
): Float64Array {
  const output = new Float64Array(positions.length);
  applyBuiltInTransform(
    operation,
    {
      operationId: 0,
      featureCount: starts.length - 1,
      coordinates: positions,
      valuesPerPosition: 2,
      positionStarts: starts,
      rotationDegrees: null,
      bearingDegrees: null,
      size: null,
      isScaledUniformly: uniform,
    },
    { coordinates: output, rotationDegrees: null, bearingDegrees: null, size: null },
  );
  return output;
}

/**
 * Whether operations applied one after the other turn what they move: whether one of them is a
 * rotation. Under moves and scalings alone the frame of an area or a line is the level box around
 * the vertices of its hull that can be extreme, or around the simplified outline of a large shape,
 * moved (`simplified-outline.ts`), as the box written after them is level; the corners of its box
 * moved by the built-in computation lean and bend a little on the globe, and swing outward from a
 * shape with no position at those corners
 *
 * @internal
 */
export function operationsTurn(operations: Iterable<TransformOperation>): boolean {
  for (const operation of operations) if (operation.kind === 'rotate') return true;
  return false;
}

/**
 * The number of operations, applied one after the other, up to their last scaling and with it (0
 * for none). A scaling moves a feature that keeps its shape by `sizeFactor` and the others by the
 * factors along the axes, so a box moved through it does not hold them all; the box of several
 * features turned with a scaling is taken around their frames moved up to there (a level box, so
 * that it holds every frame), and moved by the rest. Under operations that end with a scaling, the
 * box is level, though the frames lean by a rotation under it
 *
 * @internal
 */
export function scaledThrough(operations: readonly TransformOperation[]): number {
  for (let i = operations.length - 1; i >= 0; i--) {
    if (operations[i].kind === 'scale') return i + 1;
  }
  return 0;
}

/**
 * The operations of a stack, applied one after the other, split after their last scaling: the
 * part before (up to the last scaling, with it) and the part after (moves and rotations only)
 *
 * @internal
 */
export interface StackParts {
  /** The operations the extents of the rows are taken through (the whole stack unless it turns) */
  readonly before: readonly TransformOperation[];
  /** The operations that move the box of those extents (none unless the stack turns) */
  readonly after: readonly TransformOperation[];
  /** Whether the part after the last scaling has a rotation */
  readonly turns: boolean;
}

/**
 * Splits a stack of operations after its last scaling (`scaledThrough`). A stack whose part after
 * the last scaling does not turn takes that part into the part before as well: the part before is
 * the whole stack, and the box of the positions moved by it is level. A stack that turns there
 * keeps it apart: the box of the positions moved up to the last scaling is turned by it
 *
 * @internal
 */
export function stackParts(operations: readonly TransformOperation[]): StackParts {
  const through = scaledThrough(operations);
  const after = operations.slice(through);
  if (!operationsTurn(after)) return { before: operations, after: [], turns: false };
  return { before: operations.slice(0, through), after, turns: true };
}

/**
 * Positions moved by an operation with the built-in computation, as the positions of one feature
 *
 * @param positions - Longitudes and latitudes, one pair after the other
 * @param uniform - Whether the feature keeps its shape (a scaling moves it by `sizeFactor`)
 * @internal
 */
export function movedPositions(
  operation: TransformOperation,
  positions: Float64Array,
  uniform: boolean,
): Float64Array {
  return movedFeatures(
    operation,
    positions,
    Int32Array.of(0, positions.length / 2),
    uniform ? Uint8Array.of(1) : null,
  );
}

/** A difference of longitudes within [-180, 180] */
function lngDifference(a: number, b: number): number {
  const d = a - b;
  return d - 360 * Math.round(d / 360);
}

/** Positions written back by the inverse of an operation, and how far from them they land */
interface Inverse {
  /** The positions written back, longitudes and latitudes one pair after the other */
  readonly positions: Float64Array;
  /**
   * How far the farthest of them, moved by the operation, lands from the position it was asked
   * for, in degrees (the larger of the longitude and the latitude)
   */
  readonly residual: number;
  /**
   * Whether every one of them lands within `RESIDUAL_DEGREES` of the position it was asked for,
   * all finite (false when the corrections stopped at `MOST_CORRECTIONS`, or a position is not
   * finite)
   */
  readonly converged: boolean;
}

/**
 * The positions an operation moves to the positions given (its inverse), corrected until they land
 * within `RESIDUAL_DEGREES` of them, at most `MOST_CORRECTIONS` times (see the module)
 */
function inverseOf(
  operation: TransformOperation,
  positions: Float64Array,
  uniform: boolean,
): Inverse {
  const back = movedPositions(oppositeOf(operation), positions, uniform);
  const count = back.length / 2;
  // Each position, and the position a step east and a step north of it, moved in one computation
  const probes = new Float64Array(back.length * 3);
  let residual = Number.POSITIVE_INFINITY;
  for (let pass = 0; ; pass++) {
    for (let k = 0; k < count; k++) {
      const x = back[k * 2];
      const y = back[k * 2 + 1];
      // The step north is taken south near the north pole, so that it stays on the earth
      const north = y + STEP_DEGREES > 90 ? -STEP_DEGREES : STEP_DEGREES;
      probes.set([x, y, x + STEP_DEGREES, y, x, y + north], k * 6);
    }
    const moved = movedPositions(operation, probes, uniform);
    residual = 0;
    for (let k = 0; k < count; k++) {
      const dx = Math.abs(lngDifference(moved[k * 6], positions[k * 2]));
      const dy = Math.abs(moved[k * 6 + 1] - positions[k * 2 + 1]);
      // A position not finite makes it NaN, which never lands (`converged`)
      residual = Math.max(residual, dx, dy);
    }
    if (!(residual > RESIDUAL_DEGREES) || pass === MOST_CORRECTIONS) break;
    for (let k = 0; k < count; k++) {
      const at = k * 6;
      const north = probes[at + 5] - probes[at + 1];
      // How the computation moves a position a step east and a step north of it, per degree
      const xx = lngDifference(moved[at + 2], moved[at]) / STEP_DEGREES;
      const yx = (moved[at + 3] - moved[at + 1]) / STEP_DEGREES;
      const xy = lngDifference(moved[at + 4], moved[at]) / north;
      const yy = (moved[at + 5] - moved[at + 1]) / north;
      const ex = lngDifference(positions[k * 2], moved[at]);
      const ey = positions[k * 2 + 1] - moved[at + 1];
      const det = xx * yy - xy * yx;
      // The difference taken back by those steps (as it is where they tell nothing)
      let sx = ex;
      let sy = ey;
      if (Number.isFinite(det) && Math.abs(det) > 1e-12) {
        sx = (yy * ex - xy * ey) / det;
        sy = (xx * ey - yx * ex) / det;
      }
      back[k * 2] += sx;
      back[k * 2 + 1] = Math.max(-90, Math.min(90, back[k * 2 + 1] + sy));
    }
  }
  return { positions: back, residual, converged: residual <= RESIDUAL_DEGREES };
}

/**
 * The positions an operation moves to the positions given (its inverse), corrected by the
 * computation until they land within `RESIDUAL_DEGREES` of them (see the module)
 *
 * @internal
 */
export function inversePositions(
  operation: TransformOperation,
  positions: Float64Array,
  uniform: boolean,
): Float64Array {
  return inverseOf(operation, positions, uniform).positions;
}

/**
 * The positions a move or a rotation moves to the positions given, as the positions of a feature
 * that does not keep its shape, by its opposite operation alone, without the corrections of
 * `inversePositions`: one computation, no step read about each position. The opposite turns the
 * earth-centred positions back by the transpose of the matrix that turned them, so what is left is
 * only the height dropped at height 0 between the two, which grows with the size of the positions,
 * not with the length of the operation: below 1e-11 degrees for a rotation of 20 degrees over a
 * third of a degree, 3e-8 for 90 degrees over 3 degrees, and, about where a move of 25 degrees
 * north goes to, 3e-7 over 10 degrees and 1e-9 over 1 degree, far below the bend of the straight
 * sides of a box moved by them.
 * A scaling, which the opposite does not take back so, is written back by `inversePositions`
 *
 * @param positions - Longitudes and latitudes, one pair after the other
 * @internal
 */
export function undonePositions(
  operation: TransformOperation,
  positions: Float64Array,
): Float64Array {
  if (operation.kind === 'scale') return inversePositions(operation, positions, false);
  return movedPositions(oppositeOf(operation), positions, false);
}

/**
 * How far a position written back may be from the inverse, in degrees, when it lands `residual`
 * degrees from the one asked for: what is left taken back by the smaller factor of a scaling (one
 * for a factor above one, and for another move), and from the degrees of longitude of where it was
 * asked for to those of a latitude up to `latitude`
 */
function residualMargin(
  operation: TransformOperation,
  uniform: boolean,
  residual: number,
  latitude: number,
): number {
  let factor = 1;
  if (operation.kind === 'scale') {
    const { eastFactor, northFactor, sizeFactor } = operation;
    factor = uniform ? sizeFactor : Math.min(eastFactor, northFactor);
  }
  return (
    residual / Math.min(1, factor) / Math.cos((Math.min(latitude, POLE_LATITUDE) * Math.PI) / 180)
  );
}

/** The outline of a box: `SIDE_STEPS` points along each side, counterclockwise from its corner */
function outlineOf(box: BoundingBox): Float64Array {
  const ring = new Float64Array(SIDE_STEPS * 8);
  const corners = [
    [box.minX, box.minY],
    [box.maxX, box.minY],
    [box.maxX, box.maxY],
    [box.minX, box.maxY],
  ];
  let at = 0;
  for (let side = 0; side < 4; side++) {
    const [x0, y0] = corners[side];
    const [x1, y1] = corners[(side + 1) % 4];
    for (let step = 0; step < SIDE_STEPS; step++) {
      const t = step / SIDE_STEPS;
      ring[at++] = x0 + (x1 - x0) * t;
      ring[at++] = y0 + (y1 - y0) * t;
    }
  }
  return ring;
}

/** The distance of a point from the middle of two others, in degrees (longitudes as they are) */
function bendOf(ring: Float64Array, before: number, at: number, after: number): number {
  const midX = (ring[before * 2] + ring[after * 2]) / 2;
  const midY = (ring[before * 2 + 1] + ring[after * 2 + 1]) / 2;
  return Math.hypot(ring[at * 2] - midX, ring[at * 2 + 1] - midY);
}

/**
 * A box of the screen written back by the inverse of an operation (see the module); null when the
 * box or its outline written back comes beyond `POLE_LATITUDE`, when the outline goes round a pole,
 * and when its inverse does not land where it is asked for (`MOST_CORRECTIONS`, or not finite)
 *
 * @param uniform - Whether it is written back for the features that keep their shape
 * @internal
 */
export function inverseRegion(
  operation: TransformOperation,
  box: BoundingBox,
  uniform: boolean,
): InverseRegion | null {
  if (Math.max(Math.abs(box.minY), Math.abs(box.maxY)) > POLE_LATITUDE) return null;
  const inverse = inverseOf(operation, outlineOf(box), uniform);
  if (!inverse.converged) return null;
  const ring = inverse.positions;
  const count = ring.length / 2;
  // Followed across the ±180 degree meridian: each longitude the nearest to the one before
  for (let i = 1; i < count; i++) {
    ring[i * 2] = ring[(i - 1) * 2] + lngDifference(ring[i * 2], ring[(i - 1) * 2]);
  }
  // Back to the first point: a ring that goes round a pole comes back a turn away
  if (Math.abs(ring[(count - 1) * 2] + lngDifference(ring[0], ring[(count - 1) * 2]) - ring[0]) > 1)
    return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let bend = 0;
  for (let i = 0; i < count; i++) {
    const x = ring[i * 2];
    const y = ring[i * 2 + 1];
    if (Math.abs(y) > POLE_LATITUDE) return null;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    // How far the outline bends between the points of a ring twice as coarse
    if (i % 2 === 1) bend = Math.max(bend, bendOf(ring, i - 1, i, (i + 1) % count));
  }
  const latitude = Math.max(Math.abs(minY), Math.abs(maxY));
  const margin =
    bend + MARGIN_DEGREES + residualMargin(operation, uniform, inverse.residual, latitude);
  const grown: BoundingBox = {
    minX: minX - margin,
    minY: minY - margin,
    maxX: maxX + margin,
    maxY: maxY + margin,
  };
  const rects = boxRects([grown.minX, grown.minY], [grown.maxX, grown.maxY]);
  return { ring, margin, box: grown, rects };
}

/** Whether a point is inside a ring (the even-odd rule) */
function inside(ring: Float64Array, x: number, y: number): boolean {
  let within = false;
  const count = ring.length / 2;
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const xi = ring[i * 2];
    const yi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const yj = ring[j * 2 + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}

/** Whether a segment meets a box (the box closed) */
function segmentMeets(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  // Clipped to the box along the segment (Liang and Barsky)
  let low = 0;
  let high = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const sides: [number, number][] = [
    [-dx, x0 - minX],
    [dx, maxX - x0],
    [-dy, y0 - minY],
    [dy, maxY - y0],
  ];
  for (const [p, q] of sides) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) low = Math.max(low, t);
    else high = Math.min(high, t);
    if (low > high) return false;
  }
  return true;
}

/**
 * Whether a box, in the longitudes of a ring, meets the ring and what it holds, widened by its
 * margin and by `extra` degrees more
 */
function meetsAt(region: InverseRegion, box: Float64Array, shift: number, extra: number): boolean {
  const { ring } = region;
  const margin = region.margin + extra;
  const minX = box[0] + shift - margin;
  const minY = box[1] - margin;
  const maxX = box[2] + shift + margin;
  const maxY = box[3] + margin;
  if (maxX < region.box.minX - extra || minX > region.box.maxX + extra) return false;
  if (maxY < region.box.minY - extra || minY > region.box.maxY + extra) return false;
  if (inside(ring, minX, minY)) return true;
  const count = ring.length / 2;
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const x0 = ring[j * 2];
    const y0 = ring[j * 2 + 1];
    const x1 = ring[i * 2];
    const y1 = ring[i * 2 + 1];
    if (segmentMeets(x0, y0, x1, y1, minX, minY, maxX, maxY)) return true;
  }
  return false;
}

/**
 * Whether a box of the spatial index, `[minX, minY, maxX, maxY]`, meets a region: the ring widened
 * by its margin, or what it holds, the box taken a turn east or west too
 *
 * @param extra - How much more the ring is widened, in degrees (the bend of the long edges of the
 *   features of a size, `drawn-bend.ts`)
 * @internal
 */
export function regionMeets(region: InverseRegion, box: Float64Array, extra = 0): boolean {
  return (
    meetsAt(region, box, 0, extra) ||
    meetsAt(region, box, 360, extra) ||
    meetsAt(region, box, -360, extra)
  );
}
