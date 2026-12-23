// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The turns of the parts of the rows in their drawing (`RowsRenderer`)
 *
 * A part of a row is packed a whole number of turns from its stored longitudes (the turn `k` in
 * the tag of its instances, `rows-format.ts`), and a chunk is drawn a whole number of turns from
 * its origin (the turn `t` of a draw, in `RowsPass.origin`):
 *
 * - On a flat map that shows less than the whole world, the chunk is drawn where it is packed, once
 *   for each turn in view. Across the antimeridian the frame is drawn in two passes: both project
 *   the rows from the camera of the stored copy (`RowsPass.baseCamera`), so a vertex is at the same
 *   place in both, and each drops the fragments on the other side of the antimeridian
 * - On a frame drawn once (the whole world, the globe), the turn of each part is taken back: the
 *   shift of the origin of an instance is the one of its turn
 *
 * The shaders take both from the uniforms here, which every draw writes: a draw without a pass
 * gives every turn the shift of the origin of the chunk, and drops nothing.
 */

import type { ProjectionData } from 'maplibre-gl';
import type { OffsetUniforms } from '../../shaders/helpers.js';
import type { TerrainRenderState } from '../../terrain/context.js';
import type { ViewRange } from '../../viewport.js';
import { ROWS_TURN_MASK, ROWS_TURN_SHIFT } from './rows-format.js';

/**
 * The camera of the stored copy of the world, which every pass of a frame projects the rows from
 *
 * @internal
 */
export interface RowsBaseCamera {
  readonly projectionData: ProjectionData;
  readonly offsetUniforms: OffsetUniforms;
  /** The terrain, its atlas placed from the center of this camera */
  readonly terrainState: TerrainRenderState;
}

/**
 * Where a draw of a chunk puts its turns, and the part of the view it keeps
 *
 * One object is written again for every draw, so its fields are not readonly.
 *
 * @internal
 */
export interface RowsPass {
  /** The origin of the chunk moved by the turn of the draw (O + 360 t), and its latitude */
  origin: [number, number];
  /** How the frame draws the world: `once` takes the turns of the parts back */
  mode: ViewRange['mode'];
  /** The longitude of `origin` from the antimeridian in view (0 when nothing is dropped) */
  b: number;
  /** The longitude of the center of the base camera from it (0 when nothing is dropped) */
  kMinusB: number;
  /** The side of the antimeridian kept: -1 west of it, 1 from it to the east, 0 everything */
  side: -1 | 0 | 1;
  baseCamera: RowsBaseCamera;
}

/** The turns a tag holds: from -4 to 3 */
const TURNS = 8;
const FIRST_TURN = -4;

/**
 * The floats of the shifts of the origin of every turn (`u_origin_shifts`)
 *
 * @internal
 */
export const ORIGIN_SHIFT_FLOATS = TURNS * 2;

/**
 * Writes the shift of the origin from the center of the camera for each turn a part may be packed
 * on, from the turn -4 to 3 (computed in float64, rounded once to float32)
 *
 * @param out Takes the shifts, 2 floats each
 * @param origin The origin the draw takes the chunk from
 * @param center The center the projection takes the offsets from
 * @param mode `once` takes the turn of the part back; the shifts are all the same otherwise
 * @internal
 */
export function writeOriginShifts(
  out: Float32Array,
  origin: readonly [number, number],
  center: readonly [number, number],
  mode: ViewRange['mode'],
): void {
  for (let i = 0; i < TURNS; i++) {
    const back = mode === 'once' ? 360 * (FIRST_TURN + i) : 0;
    out[i * 2] = origin[0] - back - center[0];
    out[i * 2 + 1] = origin[1] - center[1];
  }
}

/**
 * The GLSL of the turns in the vertex stage. It is included after `ROW_MOTION_GLSL` (it reads
 * `g_origin_shift_on`) and before what projects the positions (`ROW_MOTION_PROJECT_GLSL` and the
 * GLSL of the dashes, which read `g_origin_shift`)
 *
 * @internal
 */
export const ROWS_TURNS_VERTEX_GLSL = `
// The shift of the origin of the chunk for each turn a part may be packed on (-4 to 3), two a vector
uniform vec4 u_origin_shifts[${TURNS / 2}];
// What a draw does with the turns. x and y: the longitude of the origin of the chunk, and the one
// of the center of the camera, from the antimeridian in view; z: 1 when the turns are taken back
uniform vec4 u_turn_pass;

// The turn the part of the instance is packed on, and the shift of the origin for it
int g_turn = 0;
vec2 g_origin_shift = vec2(0.0);

// Takes the turn of the instance from its tag
void rowsTurn(uint tag) {
    int turn = int((tag >> ${ROWS_TURN_SHIFT}u) & ${ROWS_TURN_MASK}u);
    g_turn = turn >= ${TURNS / 2} ? turn - ${TURNS} : turn;
    int at = g_turn + ${-FIRST_TURN};
    vec4 two = u_origin_shifts[at >> 1];
    g_origin_shift = (at & 1) == 0 ? two.xy : two.zw;
}

// A position as rowMotionOffset gives it. A moved one is from the center of the camera and takes no
// shift of the origin, so its turn is taken back here when the draw takes the turns back
vec2 rowsTurnedBack(vec2 at) {
    return vec2(at.x - 360.0 * float(g_turn) * u_turn_pass.z * (1.0 - g_origin_shift_on), at.y);
}

// The longitude from the antimeridian in view of a position given as it is projected. Not a mix: a
// GPU may compute one off by a step at its ends, and put a row on the line west of it
float rowsFromLine(float x) {
    return x + (g_origin_shift_on > 0.5 ? u_turn_pass.x : u_turn_pass.y);
}
`;

/**
 * The GLSL of the turns in the fragment stage
 *
 * @internal
 */
export const ROWS_TURNS_FRAGMENT_GLSL = `
// The side of the antimeridian the draw keeps: negative west of it, positive from it to the east,
// 0 everything
uniform float u_turn_side;

// Whether another pass draws the fragment, from its longitude from the antimeridian in view
bool rowsOtherSide(float fromLine) {
    return (u_turn_side < 0.0 && fromLine >= 0.0) || (u_turn_side > 0.0 && fromLine < 0.0);
}
`;
