// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The motion of the rows of a set of motion on the GPU: the move, rotation or scaling of a
 * `transform` sketch, computed by the formulas of the built-in computation
 * (`shared/math/enu-transform.ts`) in float32
 *
 * The built-in computation moves the earth-centred coordinates of the positions (at height 0) by
 * one affine map `Y = L X + t` (`affineOf`). An affine map keeps differences,
 * `Y − Y_R = L (X − X_R)`, so the GPU works only with the differences from a reference point R:
 * no large value (an earth-centred coordinate, the distance to the center of the operation) is
 * ever in a float32. This file holds what differs from the built-in computation only: where R is,
 * the values of the uniforms, the GLSL, and the GLSL in JavaScript.
 *
 * R is the place the center K of the camera is moved from: the image of K under the inverse map,
 * brought onto the ellipsoid, then corrected until its image S is on K. When that does not settle
 * (no position moves onto K, as when a scaling shrinks the rows into a patch that K is out of),
 * R is a point given in its place, the center of the box the rows had before they moved. The CPU
 * computes R, S and the values below in float64 when the camera or the operation changes, and the
 * offset of the origin of a chunk from R for every draw; the positions seen near K come from near
 * R, so every value the GPU computes is about as large as the region on the screen.
 *
 * The GPU, for an offset `o` of a position from the origin O of its chunk (degrees):
 *
 * - `q = o + (O − R)`: the longitude and the latitude of the position from R
 * - The difference of its earth-centred coordinates from those of R, in the axes of R turned by
 *   the longitude of R, by the formulas of the differences of the sine and the cosine (which do
 *   not cancel for small differences) and of the radius of curvature in the prime vertical N
 * - The 3 × 3 matrix `Rz(−λ_S) L Rz(λ_R)`: the difference from S, in the axes of S
 * - Back to the longitude and the latitude from S: the longitude exactly, the latitude by three
 *   steps of the fixed point `φ = atan2(z + e² N sin φ, p)` written as differences
 * - Plus `S − K`: the position from K
 *
 * The sine, the cosine and the arctangent of small values are taken from their series, as a GPU's
 * own functions may be off by a float32 step of 1, a large share of a small sine.
 *
 * What the built-in computation does per position is left out: a position that is bit for bit the
 * center of the operation is moved as any other (within a pixel of where it stays), and the height
 * is dropped. The longitude is taken as the write takes it: the whole number of turns nearest the
 * longitude the position had plus the shift of the operation (`to − from` of a translation, 0 for
 * a rotation and a scaling), that is, from S, nearest `q.x + c` with the constant
 * `c = (R − S) + shift` of the motion, made in float64.
 *
 * A set of motion has two motions, in two slots: one for the rows that do not keep their shape,
 * one for those that do (a scaling moves them by `sizeFactor` along the east and the north). A
 * slot whose operation moves nothing holds the motion that moves nothing.
 *
 * `moveOffsetFloat32` computes the same as the GPU in JavaScript, every operation rounded to
 * float32, in the order the GLSL writes it: the tests measure with it how far what is drawn is
 * from what is written.
 */

import { affineOf } from '../../shared/math/enu-transform.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { ROW_STATE_MOTION_MASK } from './row-state.js';

const DEGREE = Math.PI / 180;
const RADIAN = 180 / Math.PI;
/** The semi-major axis of WGS 84, in metres */
const SEMI_MAJOR_AXIS = 6378137;
/** The flattening of WGS 84 */
const FLATTENING = 1 / 298.257223563;
/** The square of the first eccentricity of WGS 84 */
const ECCENTRICITY_SQUARED = FLATTENING * (2 - FLATTENING);
/** The times R is corrected at most so that its image is on K */
const REFERENCE_STEPS = 8;
/**
 * How far the image of R may be from K (degrees of latitude, and of longitude times the cosine of
 * the latitude): farther, R is the point given in its place. R need not move onto K exactly (the
 * GPU adds `S − K`): it is to be near the positions seen near K, and a gap of a kilometre costs
 * less than a hundredth of a pixel at zoom 22
 */
const REFERENCE_GAP = 1e-2;
/** The gap at which the corrections stop: the image of R is on K */
const REFERENCE_SETTLED = 1e-10;
/** The steps of the latitude on the GPU */
const LATITUDE_STEPS = 3;

/**
 * The number of the sets of motion (1 to 7, the three bits of the state of a row)
 *
 * @internal
 */
export const MOTION_SETS = 7;

/**
 * The number of motions the uniforms hold: two per set (any row, a row that keeps its shape)
 *
 * @internal
 */
export const MOTION_SLOTS = 2 * MOTION_SETS;

/**
 * The slot of the motion of a set (1 to 7) for a row that keeps its shape or not
 *
 * @internal
 */
export function motionSlotOf(set: number, keepsShape: boolean): number {
  return 2 * (set - 1) + (keepsShape ? 1 : 0);
}

/**
 * The shift of the sets a dashed or dotted row reads the motion of in `u_motion_sets` (bit `8 + s`
 * for set s): the drawing of the layers reads the motion of a set for its dashed rows while the
 * bound of the slide of their patterns is within half their shortest dash or gap
 * (`row-motion-dash.ts`, `table-motion.ts`). A row that keeps its shape (a Circle) is not counted
 * as one: the pattern of its outline does not slide
 *
 * @internal
 */
export const MOTION_DASHED_SHIFT = 8;

/**
 * The shift of the sets a row that keeps its shape reads the motion of in `u_motion_sets` (bit
 * `16 + s` for set s): the drawing of the layers reads the motion of a set for its Circles while
 * their rings, placed about their centers moved, are drawn within a pixel of the rings the write
 * draws (`row-motion-ring.ts`, `table-motion.ts`)
 *
 * @internal
 */
export const MOTION_SHAPES_SHIFT = 16;

/**
 * A bank of motions in a shader: the head of the names of its uniforms, the name of the function
 * that moves a position by one of them, the number of its slots, and the slot of a set (the GLSL of
 * the set, and of whether the row keeps its shape)
 *
 * @internal
 */
export interface RowMotionBank {
  readonly uniforms: string;
  readonly move: string;
  readonly slots: number;
  slotOf(set: string, keeps: string): string;
}

/** The motions of the sets: a slot for any row of a set, and one for a row that keeps its shape */
const MOTION_BANK: RowMotionBank = Object.freeze({
  uniforms: 'u_motion',
  move: 'rowMotionMove',
  slots: MOTION_SLOTS,
  slotOf: (set: string, keeps: string) => `2 * (${set} - 1) + (${keeps} ? 1 : 0)`,
});

/**
 * The GLSL of a bank of motions: the uniforms of its slots, and the function that moves a position
 * by the motion of a slot (from its offset from the origin of the chunk to its offset from the
 * center the values are written for). The function uses the constants and the functions of
 * {@link ROW_MOTION_GLSL}: a shader with another bank includes that first. The uniforms are those
 * of it, with the head of the names of the bank
 *
 * @internal
 */
export function rowMotionBankGlsl({ uniforms, move, slots }: RowMotionBank): {
  readonly uniforms: string;
  readonly move: string;
} {
  return {
    uniforms: `uniform vec4 ${uniforms}_rows[${slots * 3}];
uniform vec4 ${uniforms}_offsets[${slots}];
uniform vec4 ${uniforms}_from[${slots}];
uniform vec4 ${uniforms}_to[${slots}];
`,
    move: `// A position moved by the motion of slot k: from its offset from the origin of the chunk to its
// offset from the center of the camera
vec2 ${move}(int k, vec2 offset) {
    vec4 offsets = ${uniforms}_offsets[k];
    vec4 atR = ${uniforms}_from[k];
    vec2 q = offset + offsets.xy;
    // The earth-centred difference from R, in the axes of R
    vec2 l = rowSinCos(q.x * MOTION_HALF_DEGREE);
    vec4 d = rowMotionStep(vec4(atR.xyz, MOTION_A / atR.z), q.y * MOTION_DEGREE);
    float dnc = d.w * d.y + d.z * atR.y;
    float dns = d.w * d.x + d.z * atR.x;
    float nc1 = d.w * (atR.y + d.y);
    vec3 e = vec3(dnc - nc1 * 2.0 * (l.x * l.x), nc1 * 2.0 * (l.x * l.y), MOTION_ONE_MINUS_E2 * dns);
    // The difference from S, in the axes of S
    vec4 r0 = ${uniforms}_rows[3 * k];
    vec4 r1 = ${uniforms}_rows[3 * k + 1];
    vec4 r2 = ${uniforms}_rows[3 * k + 2];
    vec3 w = vec3(
        r0.x * e.x + r0.y * e.y + r0.z * e.z,
        r1.x * e.x + r1.y * e.y + r1.z * e.z,
        r2.x * e.x + r2.y * e.y + r2.z * e.z
    );
    // Back to the longitude and the latitude from S
    vec4 atS = ${uniforms}_to[k];
    float capA = r0.w;
    float capB = r1.w;
    float bp = capB + w.x;
    float dLon = rowAngle(w.y, bp);
    float p = sqrt(bp * bp + w.y * w.y);
    float dp = (w.x * (2.0 * capB + w.x) + w.y * w.y) / (p + capB);
    float dT = 0.0;
    float delta = 0.0;
    for (int i = 0; i < ${LATITUDE_STEPS}; i++) {
        float zt = w.z + dT;
        float num = zt * capB - capA * dp;
        float den = capB * (capB + dp) + capA * (capA + zt);
        delta = rowAngle(num, den);
        if (i + 1 < ${LATITUDE_STEPS}) {
            vec4 s = rowMotionStep(atS, delta);
            dT = MOTION_E2 * (s.w * s.x + s.z * atS.x);
        }
    }
    // The longitude a whole number of turns from it nearest the one the write takes it nearest:
    // the longitude the position had plus the shift of the operation, from S (q.x + c). A position
    // moved more than half a turn from S is drawn where the write puts it, not a turn from there
    float lon = dLon * MOTION_RADIAN;
    lon += 360.0 * floor((q.x + atR.w - lon) / 360.0 + 0.5);
    return vec2(lon + offsets.z, delta * MOTION_RADIAN + offsets.w);
}
`,
  };
}

/**
 * The part of the GLSL of the motions every bank uses: the constants, the functions, and
 * `g_origin_shift_on`. A program that moves positions by another bank alone includes it with that
 * bank, in place of {@link ROW_MOTION_GLSL}
 *
 * @internal
 */
export const ROW_MOTION_SHARED_GLSL = `
// 1 while the positions the vertex projects are from the origin of its chunk (u_origin_shift is
// added to them), 0 once they are from the center of the camera (a moved row)
float g_origin_shift_on = 1.0;

const float MOTION_E2 = ${glslNumber(ECCENTRICITY_SQUARED)};
const float MOTION_A = ${glslNumber(SEMI_MAJOR_AXIS)};
const float MOTION_ONE_MINUS_E2 = ${glslNumber(1 - ECCENTRICITY_SQUARED)};
const float MOTION_HALF_DEGREE = ${glslNumber(Math.PI / 360)};
const float MOTION_DEGREE = ${glslNumber(DEGREE)};
const float MOTION_RADIAN = ${glslNumber(RADIAN)};

// The sine and the cosine of an angle, by their series for a small one: the built-in functions of
// a GPU may be off by an error of the order of a float32 step of 1, a large share of the sine of
// the half angles here (a few hundred-thousandths of a radian)
vec2 rowSinCos(float x) {
    if (abs(x) < 0.1) {
        float x2 = x * x;
        return vec2(
            x * (1.0 - x2 / 6.0 * (1.0 - x2 / 20.0 * (1.0 - x2 / 42.0))),
            1.0 - x2 / 2.0 * (1.0 - x2 / 12.0 * (1.0 - x2 / 30.0))
        );
    }
    return vec2(sin(x), cos(x));
}

// The arctangent of a value, by its series for a small one (as rowSinCos)
float rowAtan(float x) {
    if (abs(x) < 0.1) {
        float x2 = x * x;
        return x * (1.0 - x2 * (1.0 / 3.0 - x2 * (0.2 - x2 * (1.0 / 7.0 - x2 / 9.0))));
    }
    return atan(x);
}

// The angle of a direction (y, x) as rowAtan of y / x while x is positive (within a quarter turn),
// else the arctangent of both (a position moved more than a quarter turn from S along the longitude
// or the latitude, which y / x would take to the opposite side)
float rowAngle(float y, float x) {
    return x > 0.0 ? rowAtan(y / x) : atan(y, x);
}

// The change of sin φ, of cos φ and of N, and N after it, when the latitude moves by delta (rad)
// from the one of base (its sine, its cosine, w and N)
vec4 rowMotionStep(vec4 base, float delta) {
    vec2 h = rowSinCos(delta * 0.5);
    float ds = 2.0 * (base.y * h.y - base.x * h.x) * h.x;
    float dc = -2.0 * (base.x * h.y + base.y * h.x) * h.x;
    float s1 = base.x + ds;
    float w1 = sqrt(1.0 - MOTION_E2 * (s1 * s1));
    float dw = -MOTION_E2 * ds * (base.x + s1) / (base.z + w1);
    float dn = -MOTION_A * dw / (base.z * w1);
    return vec4(ds, dc, dn, base.w + dn);
}

`;

const MOTION_BANK_GLSL = Object.freeze(rowMotionBankGlsl(MOTION_BANK));

/**
 * The GLSL of the motions: `rowMotionOffset(state, offset)` moves the offset of a position of a
 * row from the origin of its chunk by the motion of the set of the row, when the bit of the set
 * is in `u_motion_sets` (it gives the offset as it is otherwise). A moved position is from the
 * center of the camera: it sets `g_origin_shift_on` to 0, so that the projection of
 * {@link ROW_MOTION_PROJECT_GLSL} takes it from there without adding the shift of the origin
 * (`g_origin_shift`, which may be as large as the move, and would cost its float32 step), and
 * every position the vertex projects after it must be moved the same way (they are all of one
 * row).
 * `rowMotionState(row)` reads the state of the row of the vertex once, into `g_motion_state`, for
 * the positions read after it. `rowMotionCircle(center)` gives the center of the Circle of the row
 * (an offset from the origin of its chunk), for a row that has one. `rowMotionReads(dashed)` then
 * takes the set off that state when the drawing does not read the motion of the set for a row like
 * it (a row that keeps its shape, a dashed or dotted row that does not: the drawing packs such a row
 * as it is drawn), and reads what is the same for every
 * position of the row: the factor of the lengths along it (`g_motion_length`: the dashes of a
 * dashed or dotted row are cut from the lengths of its line before each segment as the chunk holds
 * them, which a uniform scaling multiplies), and for a Circle its center moved. A position of a
 * Circle moved is then its center moved plus its offset from its center, not turned, times
 * `sizeFactor` along both and, along the east, the ratio of the cosines of the latitudes of the
 * center before and after the move (the Mercator scales of the two latitudes): the write draws the
 * ring again from the north about the center it moves, with the radius times `sizeFactor`. Include
 * it after `OFFSET_MODE_GLSL`, `ROW_STATE_GLSL` and `ROW_STATE_MOTION_GLSL`.
 *
 * The uniforms, slot k of set s being `2 (s − 1)`, plus 1 for a row that keeps its shape:
 *
 * - `u_motion_sets`: bit s, the drawing reads the motion of set s; bit `8 + s`
 *   ({@link MOTION_DASHED_SHIFT}), a dashed or dotted row that does not keep its shape reads it
 *   too; bit `16 + s` ({@link MOTION_SHAPES_SHIFT}), a row that keeps its shape reads it too
 * - `u_motion_rows[3k + i]`: the row i of the matrix, and in w the values A and B of S
 *   (`(N_S + h_S) sin φ_S`, `(N_S + h_S) cos φ_S`) in the first two, and the factor of the lengths
 *   along a row in the third (`lengthFactorOf`)
 * - `u_motion_offsets[k]`: `O − R` and `S − K` (degrees)
 * - `u_motion_from[k]`: the sine and the cosine of the latitude and `w` of R (its N is `a / w`),
 *   and in w the constant c the longitude moved is taken nearest from (`MotionFrame.turnsFrom`)
 * - `u_motion_to[k]`: the sine and the cosine of the latitude, `w` and N of S
 *
 * @internal
 */
export const ROW_MOTION_GLSL = `
uniform int u_motion_sets;
${MOTION_BANK_GLSL.uniforms}${ROW_MOTION_SHARED_GLSL}${MOTION_BANK_GLSL.move}
// The state of the row of the vertex, as rowMotionState read it last
uint g_motion_state = 0u;

// Reads the state of a row (readRowState) as the state of the row of the vertex, and gives it
uint rowMotionState(int row) {
    g_motion_state = readRowState(row);
    return g_motion_state;
}

// The center of the Circle of the row of the vertex, an offset from the origin of its chunk
// (rowMotionCircle), and whether the row has one
vec2 g_motion_center = vec2(0.0);
bool g_motion_circle = false;
// A Circle moved (rowMotionReads): its center moved, from the center of the camera, and the
// factors of the offsets of its positions from its center (0 while the row is not one)
vec2 g_motion_ring_center = vec2(0.0);
vec2 g_motion_ring = vec2(0.0);
// The factor of the lengths along the row of the vertex moved (the lengths of a dashed line before
// its segments)
float g_motion_length = 1.0;

// Gives the center of the Circle of the row of the vertex
void rowMotionCircle(vec2 center) {
    g_motion_center = center;
    g_motion_circle = true;
}

// Takes the set off the state of the row of the vertex when the drawing does not read the motion
// of its set for a row like it (a row that keeps its shape, a dashed or dotted row that does not),
// and reads the factor of the lengths along the row and the center of its Circle moved
void rowMotionReads(bool dashed) {
    int motionSet = rowStateMotion(g_motion_state);
    if (motionSet == 0 || ((u_motion_sets >> motionSet) & 1) == 0) return;
    bool keeps = rowStateKeepsShape(g_motion_state);
    int also = keeps ? ${MOTION_SHAPES_SHIFT} : (dashed ? ${MOTION_DASHED_SHIFT} : -1);
    if (also >= 0 && ((u_motion_sets >> (also + motionSet)) & 1) == 0) {
        g_motion_state = g_motion_state & ~${ROW_STATE_MOTION_MASK}u;
        return;
    }
    int k = ${MOTION_BANK.slotOf('motionSet', 'keeps')};
    g_motion_length = u_motion_rows[3 * k + 2].w;
    if (!keeps || !g_motion_circle) return;
    vec2 moved = rowMotionMove(k, g_motion_center);
    // The cosines of the latitudes of the center before (from R) and after (from S) the move
    vec4 atR = u_motion_from[k];
    vec4 atS = u_motion_to[k];
    vec2 before = rowSinCos((g_motion_center.y + u_motion_offsets[k].y) * MOTION_DEGREE);
    vec2 after = rowSinCos((moved.y - u_motion_offsets[k].w) * MOTION_DEGREE);
    float ratio = (atR.y * before.y - atR.x * before.x) / (atS.y * after.y - atS.x * after.x);
    g_motion_ring_center = moved;
    g_motion_ring = g_motion_length * vec2(ratio, 1.0);
    g_motion_length *= ratio;
}

// The offset of a position of a row from the origin of its chunk, moved by the motion of the set
// of the row when the drawing reads it (as it is otherwise); a moved one is from the center of
// the camera, and the projection takes it from there (g_origin_shift_on). A position of a Circle
// moved is placed about its center moved
vec2 rowMotionOffset(uint state, vec2 offset) {
    int motionSet = rowStateMotion(state);
    if (motionSet == 0 || ((u_motion_sets >> motionSet) & 1) == 0) return offset;
    int slot = ${MOTION_BANK.slotOf('motionSet', 'rowStateKeepsShape(state)')};
    g_origin_shift_on = 0.0;
    if (g_motion_ring.y > 0.0) return g_motion_ring_center + (offset - g_motion_center) * g_motion_ring;
    return rowMotionMove(slot, offset);
}
`;

/**
 * The GLSL that projects the positions of a row from its offsets, moved or not:
 * `rowMotionProject`, `rowMotionShade` and `rowMotionEmitShade` are
 * `project_position_to_clipspace_from_offset` and `shade_mercator_offset` of `OFFSET_MODE_GLSL`
 * and `emitShadeOffset` of `TERRAIN_SHADE_VERTEX_GLSL`, with the shift of the origin of the turn of
 * the instance (`g_origin_shift` of `ROWS_TURNS_VERTEX_GLSL`) in place of `u_origin_shift`,
 * multiplied by `g_origin_shift_on` of {@link ROW_MOTION_GLSL}. Multiplying by 1 changes no bit, so
 * an unmoved row projects as with those; they are copied here instead of changed there because the
 * programs of the other drawings include those as they are. `rowMotionFromOrigin` gives a moved
 * offset from the origin of the chunk again, for `terrain_occlusion_opacity` of
 * `TERRAIN_OCCLUSION_GLSL`.
 * Include it after `OFFSET_MODE_GLSL`, `TERRAIN_SHADE_VERTEX_GLSL`, {@link ROW_MOTION_GLSL} and
 * `ROWS_TURNS_VERTEX_GLSL` (`rows/rows-turns.ts`).
 *
 * @internal
 */
export const ROW_MOTION_PROJECT_GLSL = `
vec4 rowMotionProject(vec2 offset, mat4 viewProjectionMatrix) {
    vec2 shifted = offset + g_origin_shift * g_origin_shift_on;
    if (u_projection_transition > 0.0) {
        vec2 lngLat = shifted + u_center_lnglat;
        vec2 mercator = lngLatToMercator(lngLat);
        return projectTileWithElevation(mercator, terrain_elevation_at(mercator));
    }
    if (u_use_offset_mode > 0.5) {
        return project_offset_to_clipspace(shifted, viewProjectionMatrix);
    }
    vec2 lngLat = shifted + u_center_lnglat;
    vec2 mercator = lngLatToMercator(lngLat);
    return projectTileWithElevation(mercator, terrain_elevation_at(mercator));
}

vec2 rowMotionShade(vec2 offset) {
    vec2 shifted = offset + g_origin_shift * g_origin_shift_on;
    if (u_projection_transition > 0.0 || u_use_offset_mode <= 0.5) {
        return lngLatToMercator(shifted + u_center_lnglat) - u_center_mercator;
    }
    return project_offset(vec3(shifted, 0.0)).xy;
}

void rowMotionEmitShade(vec2 offset) {
    v_shade_offset = rowMotionShade(offset);
}

// The offset from the origin of the chunk again, for the GLSL that adds the shift of the origin
// itself (terrain_occlusion_opacity), which is the shift of the turn 0: a moved one loses the float32
// step of the shift there, far below what its sample of the elevation tells apart; an unmoved one is
// given as it is, but for a part whose turn has another shift
vec2 rowMotionFromOrigin(vec2 offset) {
    return offset + (g_origin_shift - u_origin_shift) * g_origin_shift_on - u_origin_shift * (1.0 - g_origin_shift_on);
}
`;

/** A number as a GLSL float literal */
function glslNumber(value: number): string {
  const text = String(value);
  return /[.eE]/.test(text) ? text : `${text}.0`;
}

// === float64: the values of the uniforms ===

/**
 * The factor of the lengths along a row an operation moves (the lengths of a dashed line before its
 * segments, by which its pattern is cut): the factor of a scaling along both the east and the
 * north, and for a row that keeps its shape `sizeFactor`; 1 for any other operation, a move and a
 * rotation keeping the lengths. A scaling of other factors along the east and the north changes the
 * lengths by the direction of each segment: it is given 1, and the pattern slides
 *
 * @internal
 */
export function lengthFactorOf(operation: TransformOperation | null, keepsShape: boolean): number {
  if (operation?.kind !== 'scale') return 1;
  if (keepsShape) return operation.sizeFactor;
  return operation.eastFactor === operation.northFactor ? operation.eastFactor : 1;
}

/** No operation */
const NO_OPERATIONS: readonly TransformOperation[] = Object.freeze([]);

/**
 * The affine map of operations applied one after the other, each map over the one before
 * (`L = L2 L1`, `t = L2 t1 + t2`); null when none moves a position. Each operation of the built-in
 * computation drops the height of the positions it moves; the map composed drops it once, at the
 * end, which moves a position by less than the height the first map gives it
 */
function composedAffineOf(
  operations: readonly TransformOperation[],
  uniform: boolean,
): { readonly L: Float64Array; readonly t: Float64Array } | null {
  let L: Float64Array | null = null;
  let t: Float64Array | null = null;
  for (const operation of operations) {
    const next = affineOf(operation, uniform);
    if (!next) continue;
    if (!L || !t) {
      L = next.L;
      t = next.t;
      continue;
    }
    const composed = new Float64Array(9);
    const moved = new Float64Array(3);
    for (let i = 0; i < 3; i++) {
      for (let k = 0; k < 3; k++) {
        const a = next.L[i * 3 + k] as number;
        for (let j = 0; j < 3; j++) composed[i * 3 + j] += a * (L[k * 3 + j] as number);
        moved[i] += a * (t[k] as number);
      }
      moved[i] += next.t[i] as number;
    }
    L = composed;
    t = moved;
  }
  return L && t ? { L, t } : null;
}

/**
 * The factor of the lengths along a row moved by operations applied one after the other
 * (`lengthFactorOf` of each)
 *
 * @internal
 */
export function chainLengthFactorOf(
  operation: TransformOperation | null,
  under: readonly TransformOperation[],
  keepsShape: boolean,
): number {
  let factor = lengthFactorOf(operation, keepsShape);
  for (const each of under) factor *= lengthFactorOf(each, keepsShape);
  return factor;
}

/** The earth-centred coordinates of a longitude and a latitude at height 0 */
function earthCentred(lon: number, lat: number): [number, number, number] {
  const l = lon * DEGREE;
  const p = lat * DEGREE;
  const s = Math.sin(p);
  const c = Math.cos(p);
  const n = SEMI_MAJOR_AXIS / Math.sqrt(1 - ECCENTRICITY_SQUARED * s * s);
  return [n * c * Math.cos(l), n * c * Math.sin(l), n * (1 - ECCENTRICITY_SQUARED) * s];
}

/** The longitude, the latitude and the height of earth-centred coordinates */
function geodetic(x: number, y: number, z: number): [number, number, number] {
  const p = Math.hypot(x, y);
  const lon = Math.atan2(y, x) * RADIAN;
  let lat = Math.atan2(z, p * (1 - ECCENTRICITY_SQUARED));
  for (let k = 0; k < 8; k++) {
    const s = Math.sin(lat);
    const n = SEMI_MAJOR_AXIS / Math.sqrt(1 - ECCENTRICITY_SQUARED * s * s);
    lat = Math.atan2(z + ECCENTRICITY_SQUARED * n * s, p);
  }
  const s = Math.sin(lat);
  const c = Math.cos(lat);
  const n = SEMI_MAJOR_AXIS / Math.sqrt(1 - ECCENTRICITY_SQUARED * s * s);
  const h = Math.abs(c) > 0.5 ? p / c - n : z / s - n * (1 - ECCENTRICITY_SQUARED);
  return [lon, lat * RADIAN, h];
}

/** A longitude difference within [-180, 180) */
function wrapped(delta: number): number {
  return delta - 360 * Math.floor((delta + 180) / 360);
}

/** The inverse of a 3 × 3 matrix given row first */
function inverse3(m: Float64Array): number[] {
  const [a, b, c, d, e, f, g, h, i] = m as unknown as number[];
  const ai = e * i - f * h;
  const bi = -(d * i - f * g);
  const ci = d * h - e * g;
  const det = a * ai + b * bi + c * ci;
  return [
    ai / det,
    -(b * i - c * h) / det,
    (b * f - c * e) / det,
    bi / det,
    (a * i - c * g) / det,
    -(a * f - c * d) / det,
    ci / det,
    -(a * h - b * g) / det,
    (a * e - b * d) / det,
  ];
}

/** The image of earth-centred coordinates under an affine map */
function applyAffine(L: Float64Array, t: Float64Array, x: readonly number[]): number[] {
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    out[i] =
      (L[i * 3] as number) * (x[0] as number) +
      (L[i * 3 + 1] as number) * (x[1] as number) +
      (L[i * 3 + 2] as number) * (x[2] as number) +
      (t[i] as number);
  }
  return out;
}

/**
 * The values of a motion for a center of the camera, which do not depend on the chunk drawn
 *
 * @internal
 */
export interface MotionFrame {
  /**
   * R: where the center of the camera is moved from (its longitude a whole number of turns from S
   * nearest it)
   */
  readonly fromLon: number;
  readonly fromLat: number;
  /** S minus the center of the camera (degrees) */
  readonly toOffsetLon: number;
  readonly toOffsetLat: number;
  /** The matrix, row first */
  readonly matrix: readonly number[];
  /** The sine and the cosine of the latitude and w of R */
  readonly from: readonly [number, number, number];
  /** The sine and the cosine of the latitude, w and N of S */
  readonly to: readonly [number, number, number, number];
  /**
   * c: the longitude from S a moved one is taken nearest, minus the one of the position from R,
   * `(R − S) + shift`, the shift being the longitude the operations add (`to − from` of each
   * translation, 0 for a rotation and a scaling): the write takes the moved longitude nearest the
   * one the position had plus the shift of its operation, and an operation over moves stacked
   * under it nearest the one each before it wrote plus its own. The sum of the shifts follows the
   * steps of a stack while what each step moves a position away from the one before it plus its
   * own shift adds up to less than half a turn: a stack with a large rotation can part from it by a
   * turn for rows that pass near a pole (accepted, as a limit of a re-grab over a write)
   */
  readonly turnsFrom: number;
  /** A and B of S */
  readonly capA: number;
  readonly capB: number;
}

/**
 * The longitude an operation, and those applied before it, add to the one of a position, before the
 * position moved is taken on the turn nearest to it (`MotionFrame.turnsFrom`)
 *
 * @internal
 */
export function lngShiftOf(
  operation: TransformOperation,
  under: readonly TransformOperation[] = NO_OPERATIONS,
): number {
  const own = operation.kind === 'translate' ? operation.to[0] - operation.from[0] : 0;
  return under.reduce((shift, each) => shift + lngShiftOf(each), 0) + own;
}

/**
 * The values of the motion of an operation for a center of the camera (null when the operation
 * moves no position: the rows are drawn where they are)
 *
 * @param uniform Whether it is the motion of the rows that keep their shape
 * @param center K, the center the projection takes the offsets from
 * @param fallback R when the image of no position settles on K: the center of the box the rows
 *   had before they moved
 * @param under The operations applied before it, in order (moves stacked under it): the motion is
 *   the map of all of them composed
 * @internal
 */
export function motionFrameOf(
  operation: TransformOperation,
  uniform: boolean,
  center: readonly [number, number],
  fallback: readonly [number, number],
  under: readonly TransformOperation[] = NO_OPERATIONS,
): MotionFrame | null {
  const affine =
    under.length === 0
      ? affineOf(operation, uniform)
      : composedAffineOf([...under, operation], uniform);
  if (!affine) return null;
  const reference = referenceOf(affine.L, affine.t, center) ?? fallback;
  return motionFrameAt(affine.L, affine.t, center, reference, lngShiftOf(operation, under));
}

/**
 * The values of the motion that moves nothing, for a center of the camera (the rows that keep
 * their shape under a scaling that moves only the others)
 *
 * @internal
 */
export function stillMotionFrame(center: readonly [number, number]): MotionFrame {
  return motionFrameAt(
    Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1),
    Float64Array.of(0, 0, 0),
    center,
    center,
  );
}

/**
 * R, the place K is moved from: the image of K under the inverse map, brought onto the ellipsoid
 * and corrected until its image is on K; null when it does not settle there
 *
 * Each correction moves R by what its image is off K. Near a pole the corrections of the longitude
 * may grow instead of shrinking, and a scaling may converge slowly: the R whose image is nearest
 * K is kept. It does not settle when that R is not finite or its image is farther from K than
 * `REFERENCE_GAP` (no position moves onto K: a scaling shrinks the rows into a patch K is out of).
 *
 * @internal
 */
export function referenceOf(
  L: Float64Array,
  t: Float64Array,
  center: readonly [number, number],
): [number, number] | null {
  const [kLon, kLat] = center;
  const inv = inverse3(L);
  const xk = earthCentred(kLon, kLat);
  const d = [xk[0] - (t[0] as number), xk[1] - (t[1] as number), xk[2] - (t[2] as number)];
  const pre = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    pre[i] =
      (inv[i * 3] as number) * (d[0] as number) +
      (inv[i * 3 + 1] as number) * (d[1] as number) +
      (inv[i * 3 + 2] as number) * (d[2] as number);
  }
  let [rLon, rLat] = geodetic(pre[0] as number, pre[1] as number, pre[2] as number);
  let best: [number, number] | null = null;
  let bestGap = Number.POSITIVE_INFINITY;
  const cosK = Math.cos(kLat * DEGREE);
  // Its image is off K by the height dropped: R is moved until its image is on K
  for (let k = 0; k <= REFERENCE_STEPS; k++) {
    const y = applyAffine(L, t, earthCentred(rLon, rLat));
    const [lon, sLat] = geodetic(y[0] as number, y[1] as number, y[2] as number);
    const dLon = wrapped(kLon - lon);
    const dLat = kLat - sLat;
    const gap = Math.max(Math.abs(dLat), Math.abs(dLon) * cosK);
    if (gap < bestGap && Number.isFinite(rLon) && Number.isFinite(rLat)) {
      best = [rLon, rLat];
      bestGap = gap;
    }
    if (!(gap > REFERENCE_SETTLED)) break;
    rLon += dLon;
    rLat = Math.max(-90, Math.min(90, rLat + dLat));
  }
  return bestGap <= REFERENCE_GAP ? best : null;
}

/**
 * The values of the motion of an affine map of the earth-centred coordinates (`affineOf`) for a
 * center of the camera, from a reference point R
 *
 * @param shift The longitude the operations of the map add to the one of a position, as the write
 *   takes the moved one nearest (`MotionFrame.turnsFrom`)
 * @internal
 */
export function motionFrameAt(
  L: Float64Array,
  t: Float64Array,
  center: readonly [number, number],
  reference: readonly [number, number],
  shift = 0,
): MotionFrame {
  const [kLon, kLat] = center;
  const rLat = reference[1];
  const y = applyAffine(L, t, earthCentred(reference[0], rLat));
  let [sLon, sLat, sH] = geodetic(y[0] as number, y[1] as number, y[2] as number);
  sLon = kLon + wrapped(sLon - kLon);
  // The longitudes of the positions are taken from R as they are (`writeOrigin`): R is the one of
  // its copies nearest S, the center of the camera being of any copy. Which copy changes c by the
  // same turns as the longitudes from R, so the longitude moved is taken nearest the same one
  const rLon = reference[0] + 360 * Math.round((sLon - reference[0]) / 360);
  const sinR = Math.sin(rLat * DEGREE);
  const cosR = Math.cos(rLat * DEGREE);
  const sinS = Math.sin(sLat * DEGREE);
  const cosS = Math.cos(sLat * DEGREE);
  const wR = Math.sqrt(1 - ECCENTRICITY_SQUARED * sinR * sinR);
  const wS = Math.sqrt(1 - ECCENTRICITY_SQUARED * sinS * sinS);
  const nS = SEMI_MAJOR_AXIS / wS;
  // Rz(−λ_S) L Rz(λ_R)
  const cr = Math.cos(rLon * DEGREE);
  const sr = Math.sin(rLon * DEGREE);
  const cs = Math.cos(sLon * DEGREE);
  const ss = Math.sin(sLon * DEGREE);
  const lr: number[] = [];
  for (let i = 0; i < 3; i++) {
    const l0 = L[i * 3] as number;
    const l1 = L[i * 3 + 1] as number;
    const l2 = L[i * 3 + 2] as number;
    lr.push(l0 * cr + l1 * sr, -l0 * sr + l1 * cr, l2);
  }
  const matrix: number[] = [];
  for (let j = 0; j < 3; j++) {
    matrix.push(cs * (lr[j] as number) + ss * (lr[3 + j] as number));
  }
  for (let j = 0; j < 3; j++) {
    matrix.push(-ss * (lr[j] as number) + cs * (lr[3 + j] as number));
  }
  for (let j = 0; j < 3; j++) matrix.push(lr[6 + j] as number);
  return {
    fromLon: rLon,
    fromLat: rLat,
    toOffsetLon: sLon - kLon,
    toOffsetLat: sLat - kLat,
    matrix,
    from: [sinR, cosR, wR],
    to: [sinS, cosS, wS, nS],
    capA: (nS + sH) * sinS,
    capB: (nS + sH) * cosS,
    turnsFrom: rLon - sLon + shift,
  };
}

/**
 * The values of the uniforms of a bank of motions (`rowMotionBankGlsl`), four numbers a vector
 *
 * @internal
 */
export interface MotionBankValues {
  readonly rows: Float32Array;
  readonly offsets: Float32Array;
  readonly from: Float32Array;
  readonly to: Float32Array;
}

/**
 * Writes the values of a motion into a slot of a bank that do not depend on the origin the offsets
 * are taken from
 *
 * @param length The factor of the lengths along a row moved by it (`lengthFactorOf`)
 * @internal
 */
export function writeMotionSlot(
  values: MotionBankValues,
  slot: number,
  frame: MotionFrame,
  length = 1,
): void {
  const m = frame.matrix;
  const { rows, offsets, from, to } = values;
  for (let i = 0; i < 3; i++) {
    const at = (slot * 3 + i) * 4;
    rows[at] = m[i * 3] as number;
    rows[at + 1] = m[i * 3 + 1] as number;
    rows[at + 2] = m[i * 3 + 2] as number;
    rows[at + 3] = i === 0 ? frame.capA : i === 1 ? frame.capB : length;
  }
  const at = slot * 4;
  offsets[at + 2] = frame.toOffsetLon;
  offsets[at + 3] = frame.toOffsetLat;
  from.set(frame.from, at);
  from[at + 3] = frame.turnsFrom;
  to.set(frame.to, at);
}

/**
 * Writes the offset of the origin the offsets are taken from from the R of a motion into its slot
 * (computed in float64, rounded once to float32)
 *
 * @internal
 */
export function writeMotionOrigin(
  values: MotionBankValues,
  slot: number,
  frame: MotionFrame,
  origin: readonly [number, number],
): void {
  // As far as it is, not a whole number of turns nearer: the chunk is drawn moved where it is
  // drawn unmoved (its origin taken from the center of the camera as it is, `u_origin_shift`)
  values.offsets[slot * 4] = origin[0] - frame.fromLon;
  values.offsets[slot * 4 + 1] = origin[1] - frame.fromLat;
}

/**
 * The values of the uniforms of the motions
 *
 * The values of a motion that do not depend on the chunk (5 of the 6 vec4 of a slot) are written
 * when the camera or the operation changes (`writeSet`, `writeFrame`); the offset of the origin of
 * the chunk from R (`O − R`, the first two numbers of `offsets`) is written for every draw from
 * the frames kept in float64 (`writeOrigin`), and rounded once.
 *
 * @internal
 */
export class MotionUniformValues implements MotionBankValues {
  readonly rows = new Float32Array(MOTION_SLOTS * 12);
  readonly offsets = new Float32Array(MOTION_SLOTS * 4);
  readonly from = new Float32Array(MOTION_SLOTS * 4);
  readonly to = new Float32Array(MOTION_SLOTS * 4);
  /** Bit s: set s has a motion (its slots hold it) */
  moving = 0;
  /**
   * Advances whenever the values that do not depend on the chunk change (what writes them to a
   * program writes them again)
   */
  revision = 0;
  /** The motion of each slot (null for none) */
  private readonly frames: Array<MotionFrame | null> = new Array(MOTION_SLOTS).fill(null);

  /**
   * Writes the motions of a set for a center of the camera (or takes them away, for no operation
   * or one that moves no position)
   *
   * @param set 1 to 7
   * @param fallback R when the image of no position settles on K (`motionFrameOf`)
   * @param under The operations applied before it, in order (moves stacked under it)
   * @returns Whether the set has a motion
   */
  writeSet(
    set: number,
    operation: TransformOperation | null,
    center: readonly [number, number],
    fallback: readonly [number, number],
    under: readonly TransformOperation[] = NO_OPERATIONS,
  ): boolean {
    const slot = motionSlotOf(set, false);
    const frame = operation ? motionFrameOf(operation, false, center, fallback, under) : null;
    // A row that keeps its shape is scaled by sizeFactor, the others by their factors: either may
    // move while the other does not
    const scales = operation?.kind === 'scale' || under.some((each) => each.kind === 'scale');
    const uniform =
      operation && scales ? motionFrameOf(operation, true, center, fallback, under) : frame;
    if (!frame && !uniform) {
      this.frames[slot] = null;
      this.frames[slot + 1] = null;
      this.moving &= ~(1 << set);
      this.revision++;
      return false;
    }
    const still = stillMotionFrame(center);
    this.writeFrame(slot, frame ?? still, chainLengthFactorOf(operation, under, false));
    this.writeFrame(slot + 1, uniform ?? still, chainLengthFactorOf(operation, under, true));
    this.moving |= 1 << set;
    return true;
  }

  /**
   * Writes motions that move nothing for a set: its positions come out as their offsets from the
   * center, where they are
   */
  writeStill(set: number, center: readonly [number, number]): void {
    const still = stillMotionFrame(center);
    this.writeFrame(motionSlotOf(set, false), still);
    this.writeFrame(motionSlotOf(set, true), still);
    this.moving |= 1 << set;
  }

  /**
   * Writes the values of a motion into a slot that do not depend on the chunk drawn
   *
   * @param length The factor of the lengths along a row moved by it (`lengthFactorOf`)
   */
  writeFrame(slot: number, frame: MotionFrame, length = 1): void {
    this.frames[slot] = frame;
    this.revision++;
    writeMotionSlot(this, slot, frame, length);
  }

  /**
   * Writes the offset of the origin the offsets of a chunk are taken from from R, for every slot
   * with a motion (computed in float64, rounded once to float32)
   */
  writeOrigin(origin: readonly [number, number]): void {
    for (let slot = 0; slot < MOTION_SLOTS; slot++) {
      const frame = this.frames[slot];
      if (frame) writeMotionOrigin(this, slot, frame, origin);
    }
  }
}

// === float32: the GLSL in JavaScript ===

const f = Math.fround;
const F_E2 = f(ECCENTRICITY_SQUARED);
const F_A = f(SEMI_MAJOR_AXIS);
const F_ONE_MINUS_E2 = f(1 - ECCENTRICITY_SQUARED);
const F_HALF_DEGREE = f(Math.PI / 360);
const F_DEGREE = f(DEGREE);
const F_RADIAN = f(RADIAN);
const F_THIRD = f(1 / 3);
const F_FIFTH = f(0.2);
const F_SEVENTH = f(1 / 7);

/** `rowSinCos` in float32 (the built-in functions taken as correctly rounded) */
function sinCos32(x: number): [number, number] {
  if (Math.abs(x) < 0.1) {
    const x2 = f(x * x);
    const s = f(x * f(1 - f(f(x2 / 6) * f(1 - f(f(x2 / 20) * f(1 - f(x2 / 42)))))));
    const c = f(1 - f(f(x2 / 2) * f(1 - f(f(x2 / 12) * f(1 - f(x2 / 30))))));
    return [s, c];
  }
  return [f(Math.sin(x)), f(Math.cos(x))];
}

/** `rowAtan` in float32 */
function atan32(x: number): number {
  if (Math.abs(x) < 0.1) {
    const x2 = f(x * x);
    const t4 = f(F_SEVENTH - f(x2 / 9));
    const t3 = f(F_FIFTH - f(x2 * t4));
    const t2 = f(F_THIRD - f(x2 * t3));
    return f(x * f(1 - f(x2 * t2)));
  }
  return f(Math.atan(x));
}

/** `rowAngle` in float32 */
function angle32(y: number, x: number): number {
  return x > 0 ? atan32(f(y / x)) : f(Math.atan2(y, x));
}

/** `rowMotionStep` in float32, from the sine and the cosine of the latitude, w and N */
function step32(
  s: number,
  c: number,
  w: number,
  n: number,
  delta: number,
): [number, number, number, number] {
  const [hs, hc] = sinCos32(f(delta * 0.5));
  const ds = f(f(2 * f(f(c * hc) - f(s * hs))) * hs);
  const dc = f(f(-2 * f(f(s * hc) + f(c * hs))) * hs);
  const s1 = f(s + ds);
  const w1 = f(Math.sqrt(f(1 - f(F_E2 * f(s1 * s1)))));
  const dw = f(f(f(-F_E2 * ds) * f(s + s1)) / f(w + w1));
  const dn = f(f(-F_A * dw) / f(w * w1));
  return [ds, dc, dn, f(n + dn)];
}

/**
 * A position moved by the motion of a slot, as the GPU moves it (`rowMotionMove`), every operation
 * rounded to float32: from its offset from the origin of the chunk to its offset from the center
 * of the camera, in degrees
 *
 * @param offset The offset of the position from the origin, as the chunk holds it (float32)
 * @internal
 */
export function moveOffsetFloat32(
  values: MotionBankValues,
  slot: number,
  offset: readonly [number, number],
): [number, number] {
  const at = slot * 4;
  const o = values.offsets;
  const from = values.from;
  const to = values.to;
  const rows = values.rows;
  const qx = f(offset[0] + (o[at] as number));
  const qy = f(offset[1] + (o[at + 1] as number));
  const [ls, lc] = sinCos32(f(qx * F_HALF_DEGREE));
  const fs = from[at] as number;
  const fc = from[at + 1] as number;
  const fw = from[at + 2] as number;
  const [ds, dc, dn, n1] = step32(fs, fc, fw, f(F_A / fw), f(qy * F_DEGREE));
  const dnc = f(f(n1 * dc) + f(dn * fc));
  const dns = f(f(n1 * ds) + f(dn * fs));
  const nc1 = f(n1 * f(fc + dc));
  const e = [
    f(dnc - f(f(nc1 * 2) * f(ls * ls))),
    f(f(nc1 * 2) * f(ls * lc)),
    f(F_ONE_MINUS_E2 * dns),
  ];
  const w = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const r = (slot * 3 + i) * 4;
    w[i] = f(
      f(f((rows[r] as number) * (e[0] as number)) + f((rows[r + 1] as number) * (e[1] as number))) +
        f((rows[r + 2] as number) * (e[2] as number)),
    );
  }
  const capA = rows[slot * 12 + 3] as number;
  const capB = rows[slot * 12 + 7] as number;
  const [wx, wy, wz] = w as [number, number, number];
  const bp = f(capB + wx);
  const dLon = angle32(wy, bp);
  const p = f(Math.sqrt(f(f(bp * bp) + f(wy * wy))));
  const dp = f(f(f(wx * f(f(2 * capB) + wx)) + f(wy * wy)) / f(p + capB));
  let dT = 0;
  let delta = 0;
  for (let i = 0; i < LATITUDE_STEPS; i++) {
    const zt = f(wz + dT);
    const num = f(f(zt * capB) - f(capA * dp));
    const den = f(f(capB * f(capB + dp)) + f(capA * f(capA + zt)));
    delta = angle32(num, den);
    if (i + 1 < LATITUDE_STEPS) {
      const [sds, , sdn, sn1] = step32(
        to[at] as number,
        to[at + 1] as number,
        to[at + 2] as number,
        to[at + 3] as number,
        delta,
      );
      dT = f(F_E2 * f(f(sn1 * sds) + f(sdn * (to[at] as number))));
    }
  }
  const lon = f(dLon * F_RADIAN);
  const turnsFrom = from[at + 3] as number;
  const turned = f(lon + 360 * Math.floor(f(f(f(f(qx + turnsFrom) - lon) / 360) + 0.5)));
  return [f(turned + (o[at + 2] as number)), f(f(delta * F_RADIAN) + (o[at + 3] as number))];
}

/**
 * A position of the ring of a Circle moved by the motion of a slot, as the GPU places it about the
 * center moved (`rowMotionReads`, `rowMotionOffset`), every operation rounded to float32: from its
 * offset from the origin of the chunk to its offset from the center of the camera, in degrees
 *
 * @param center The offset of the center of the Circle from the origin, as the chunk holds it
 * @param offset The offset of the position from the origin, as the chunk holds it
 * @internal
 */
export function moveRingFloat32(
  values: MotionUniformValues,
  slot: number,
  center: readonly [number, number],
  offset: readonly [number, number],
): [number, number] {
  const at = slot * 4;
  const o = values.offsets;
  const from = values.from;
  const to = values.to;
  const moved = moveOffsetFloat32(values, slot, center);
  const [sinB, cosB] = sinCos32(f(f(center[1] + (o[at + 1] as number)) * F_DEGREE));
  const [sinA, cosA] = sinCos32(f(f(moved[1] - (o[at + 3] as number)) * F_DEGREE));
  const before = f(f((from[at + 1] as number) * cosB) - f((from[at] as number) * sinB));
  const after = f(f((to[at + 1] as number) * cosA) - f((to[at] as number) * sinA));
  const length = values.rows[(slot * 3 + 2) * 4 + 3] as number;
  const east = f(length * f(before / after));
  return [
    f(moved[0] + f(f(offset[0] - center[0]) * east)),
    f(moved[1] + f(f(offset[1] - center[1]) * length)),
  ];
}
