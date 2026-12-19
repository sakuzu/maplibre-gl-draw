// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The GLSL of the extents of the rows moved: the mapping of an offset from A into the value of a
 * depth target and back, and the reading of the extents of a row from its target
 *
 * The mapping is the one of `extent-targets.ts`. GLSL ES 3.00 does not fix the precision of the
 * built-in `asinh` and `sinh`, and log(x + sqrt(x² + 1)) loses its digits for a large negative x,
 * so they are written here: sign(x) × log(|x| + sqrt(x² + 1)), and x − x³ / 6 for |x| below 1e-3;
 * (exp(y) − exp(−y)) / 2, and y + y³ / 6 for |y| below 1e-3. The shaders that read the extents
 * work in offsets from A (degrees), as the extents are held.
 *
 * A row whose texels were not written (they are 0: a value written is never 0), and a row written
 * as the far mark (1, above every value mapped), is a row without extents, told by
 * `extentRowRead`; its box is then made elsewhere (from the box of its instance).
 *
 * The box of a row of a set whose stack of operations turns is that of its positions moved by the
 * part of the stack up to its last scaling: its corners and its center are moved by the part after
 * (`extentAfter`, with the values of `after-motion.ts`).
 */

import { rowMotionBankGlsl } from '../renderers/row-motion.js';
import { AFTER_MOTION_BANK } from './after-motion.js';
import {
  EXTENT_FAR_DEGREES,
  EXTENT_FAR_DEPTH,
  EXTENT_INVERSE_EPSILON,
  EXTENT_LIMIT_DEGREES,
  EXTENT_ROWS_PER_LINE,
  EXTENT_SCALE,
  EXTENT_SIDE,
} from './extent-targets.js';

/** A number as a GLSL float literal */
function glslFloat(value: number): string {
  const text = String(value);
  return /[.eE]/.test(text) ? text : `${text}.0`;
}

/**
 * The mapping of an offset from A into the value of a depth target (`extentDepth`) and back
 * (`extentDegrees`), with the asinh and the sinh they use
 *
 * @internal
 */
export const EXTENT_MAP_GLSL = `
const float EXTENT_INVERSE_EPSILON = ${glslFloat(EXTENT_INVERSE_EPSILON)};
const float EXTENT_LIMIT = ${glslFloat(EXTENT_LIMIT_DEGREES)};
const float EXTENT_SCALE = ${glslFloat(EXTENT_SCALE)};
// The far mark, and how far from A along the longitude a position is written as it (degrees)
const float EXTENT_FAR_DEPTH = ${glslFloat(EXTENT_FAR_DEPTH)};
const float EXTENT_FAR_DEGREES = ${glslFloat(EXTENT_FAR_DEGREES)};

// asinh, by its series near 0, and from |x| elsewhere (a large negative x keeps its digits)
float extentAsinh(float x) {
    float a = abs(x);
    if (a < 1e-3) return x - x * x * x / 6.0;
    return sign(x) * log(a + sqrt(a * a + 1.0));
}

// sinh, by its series near 0
float extentSinh(float y) {
    if (abs(y) < 1e-3) return y + y * y * y / 6.0;
    return (exp(y) - exp(-y)) * 0.5;
}

// The value an offset from A (degrees) is held as: clamped to the limit, then mapped into [0, 1]
float extentDepth(float degrees) {
    float d = clamp(degrees, -EXTENT_LIMIT, EXTENT_LIMIT);
    return 0.5 + 0.5 * extentAsinh(d * EXTENT_INVERSE_EPSILON) / EXTENT_SCALE;
}

// The offset from A (degrees) a value held stands for
float extentDegrees(float depth) {
    return extentSinh((2.0 * depth - 1.0) * EXTENT_SCALE) / EXTENT_INVERSE_EPSILON;
}
`;

/**
 * The reading of the extents of a row from the target of the extents of its row group, and the
 * corners of a box of extents (after `EXTENT_MAP_GLSL`)
 *
 * A box is (west, south, east, north), offsets from A in degrees.
 *
 * @internal
 */
export const EXTENT_READ_GLSL = `
// The value of a side of a row in a target of the extents of the rows (0: not written)
float extentTexel(highp sampler2D target, int row, int side) {
    ivec2 texel = ivec2(
        side * ${EXTENT_ROWS_PER_LINE} + row % ${EXTENT_ROWS_PER_LINE},
        row / ${EXTENT_ROWS_PER_LINE});
    return texelFetch(target, texel, 0).r;
}

// Reads the extents of a row into box; false for a row without extents (its texels are 0, or the
// far mark), whose box is left as it was
bool extentRowRead(highp sampler2D target, int row, inout vec4 box) {
    float west = extentTexel(target, row, ${EXTENT_SIDE.west});
    if (west == 0.0 || west >= EXTENT_FAR_DEPTH) return false;
    box = vec4(
        -extentDegrees(west),
        -extentDegrees(extentTexel(target, row, ${EXTENT_SIDE.south})),
        extentDegrees(extentTexel(target, row, ${EXTENT_SIDE.east})),
        extentDegrees(extentTexel(target, row, ${EXTENT_SIDE.north})));
    return true;
}

// A corner of a box: 0 the southwest, 1 the southeast, 2 the northeast, 3 the northwest
vec2 extentCorner(vec4 box, int corner) {
    return vec2(corner == 1 || corner == 2 ? box.z : box.x, corner >= 2 ? box.w : box.y);
}

// The center of a box
vec2 extentCenter(vec4 box) {
    return 0.5 * (box.xy + box.zw);
}
`;

const AFTER_BANK_GLSL = Object.freeze(rowMotionBankGlsl(AFTER_MOTION_BANK));

/**
 * The part after the last scaling of the stacks that turn (after `ROW_MOTION_GLSL`):
 * `extentAfter(motionSet, at)` moves a position moved by the part before, an offset from the
 * reference point, by the part after of its set, and gives it as it is for a set that does not turn
 * and for no set
 *
 * @internal
 */
export const EXTENT_AFTER_GLSL = `
// The sets whose stack turns (bit s for set s), and the motions of their parts after
uniform int u_motion_turns;
${AFTER_BANK_GLSL.uniforms}
${AFTER_BANK_GLSL.move}
bool extentTurns(int motionSet) {
    return motionSet != 0 && ((u_motion_turns >> motionSet) & 1) != 0;
}

vec2 extentAfter(int motionSet, vec2 at) {
    return extentTurns(motionSet) ? ${AFTER_MOTION_BANK.move}(${AFTER_MOTION_BANK.slotOf('motionSet', 'false')}, at) : at;
}
`;

/**
 * The margin of a frame: `extentMargin(corners, latitude, degPerPx, margin)` widens a quad (top
 * left, top right, bottom right, bottom left; offsets in degrees) by a margin in CSS px along its
 * sides, in the pixels of a latitude, as `applyMarginToBoundingBox` widens one on the map plane.
 * `degPerPx` is the degrees of longitude of a CSS px
 *
 * @internal
 */
export const EXTENT_MARGIN_GLSL = `
void extentMargin(inout vec2 corners[4], float latitude, float degPerPx, float margin) {
    vec2 perPx = vec2(degPerPx, degPerPx * cos(radians(latitude)));
    vec2 q0 = corners[0] / perPx;
    vec2 q1 = corners[1] / perPx;
    vec2 q2 = corners[2] / perPx;
    vec2 q3 = corners[3] / perPx;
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
    corners[0] = (q0 + (-right - down) * margin) * perPx;
    corners[1] = (q1 + (right - down) * margin) * perPx;
    corners[2] = (q2 + (right + down) * margin) * perPx;
    corners[3] = (q3 + (-right + down) * margin) * perPx;
}
`;
