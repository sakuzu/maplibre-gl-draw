// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The targets the extents of the rows moved by a sketch are written into, and the mapping of their
 * values
 *
 * An extent is the westmost, eastmost, southmost or northmost value of the positions a row is drawn
 * at, in degrees. It is held in a depth texture (`DEPTH_COMPONENT32F`), as the offset d from a
 * reference point A (the center of the camera when the extents were written), mapped into [0, 1]:
 *
 *   f(d) = 0.5 + 0.5 * asinh(d / ε) / asinh(1080 / ε), ε = 1e-7 degrees
 *
 * f increases with d, so the largest value written is the largest offset, and a depth test that
 * keeps the greater value keeps the extent. The west and the south are written as -d, so that the
 * four sides are each the largest. d is clamped to ±720 degrees before it is mapped, so a value
 * written is no less than f(-720) (about 0.009): a texel left at 0 was not written.
 *
 * The step of the mapping D degrees from A is about 8e-6 × D degrees (the step of float32 near
 * 0.5 and the error the GLSL `log` and `exp` are allowed, `extentStepDegrees`). The GLSL of the
 * mapping is in `extent-glsl.ts`; it is the same as here but for the precision.
 *
 * A target of the extents of the rows of a row group holds the side s of the row r at the texel
 * (s × 128 + r mod 128, ⌊r / 128⌋): the lines of the texture of the state of the rows, with the
 * four sides side by side (`EXTENT_SIDE`).
 */

import { ROW_STATE_WIDTH } from '../renderers/row-state.js';

/**
 * The part of the ledger of the GPU the targets of the extents of the rows moved are recorded in
 * (with what they need while a sketch moves rows: it grows with the rows)
 *
 * @internal
 */
export const MOTION_EXTENTS_PART = 'motionExtents';

/**
 * The rows of a line of a target of the extents of the rows, for each side: the rows of a line of
 * the texture of the state of the rows
 *
 * @internal
 */
export const EXTENT_ROWS_PER_LINE = ROW_STATE_WIDTH;

/**
 * The sides of the extents, by their place in a line of a target (the west and the south are held
 * negated)
 *
 * @internal
 */
export const EXTENT_SIDE = { west: 0, east: 1, south: 2, north: 3 } as const;

/** ε of the mapping, in degrees */
const EXTENT_EPSILON_DEGREES = 1e-7;

/**
 * 1 / ε, exact in float32 (the GLSL multiplies and divides by it)
 *
 * @internal
 */
export const EXTENT_INVERSE_EPSILON = 1e7;

/**
 * The largest offset from A that is mapped, in degrees: an offset past it is clamped to it
 *
 * @internal
 */
export const EXTENT_LIMIT_DEGREES = 720;

/** The offset whose mapping is 1, in degrees */
const EXTENT_SPAN_DEGREES = 1080;

/**
 * asinh(1080 / ε), as the float32 the GLSL holds it in: the JavaScript divides by the same number
 *
 * @internal
 */
export const EXTENT_SCALE = Math.fround(Math.asinh(EXTENT_SPAN_DEGREES * EXTENT_INVERSE_EPSILON));

/**
 * The step of the mapping, as a part of the distance from A (6e-8, the step of float32 near 0.5,
 * through the slope of the mapping, with the error of `log` and `exp` in GLSL)
 */
const EXTENT_STEP_RATIO = 8e-6;

/**
 * The value an offset from A is held as (d clamped to ±720 degrees, then mapped into [0, 1])
 *
 * @param degrees The offset from A, in degrees (the west and the south give it negated)
 * @internal
 */
export function extentDepthOf(degrees: number): number {
  const d = Math.min(Math.max(degrees, -EXTENT_LIMIT_DEGREES), EXTENT_LIMIT_DEGREES);
  return 0.5 + (0.5 * Math.asinh(d * EXTENT_INVERSE_EPSILON)) / EXTENT_SCALE;
}

/**
 * The offset from A a value held stands for, in degrees: the inverse of `extentDepthOf` (in
 * float64)
 *
 * @internal
 */
export function extentDegreesOf(depth: number): number {
  return Math.sinh((2 * depth - 1) * EXTENT_SCALE) / EXTENT_INVERSE_EPSILON;
}

/**
 * The step of the mapping at an offset from A: what a value held gives back is within it, about
 * 8e-6 × the distance from A (and never less than 8e-6 × ε, near A)
 *
 * @internal
 */
export function extentStepDegrees(degrees: number): number {
  return EXTENT_STEP_RATIO * Math.hypot(degrees, EXTENT_EPSILON_DEGREES);
}
