// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The functions of the vertex stage of the program of the rows (`rows-shader.ts`) that cut a
 * dashed segment into its dashes: the length of a segment as the lines dashed on the CPU measure
 * it, and the dashes of the segments next to it whose round ends reach over its corners. In the
 * variant of the program that cuts the dashes only (`ROWS_DASHED`)
 *
 * @internal
 */

import { DEFAULT_TILE_SIZE } from '../../../shared/math/index.js';

/** A float literal of GLSL */
function glslFloat(value: number): string {
  const text = String(value);
  return /[.eE]/.test(text) ? text : `${text}.0`;
}

/**
 * A distance no fragment is near (device px): the end of a dash that has none
 *
 * @internal
 */
export const FAR = 1e6;

/**
 * The GLSL of the functions of the dashes of the vertex stage, after the projection,
 * `g_origin_shift_on` (`row-motion.ts`) and `g_origin_shift` (`rows-turns.ts`)
 *
 * @internal
 */
export const ROWS_DASH_VERTEX_GLSL = `#ifdef ROWS_DASHED
// The length of a segment as the lines dashed on the CPU measure it, in CSS px at zoom 0
float dashLength0(vec2 a, vec2 b) {
    vec2 base = g_origin_shift * g_origin_shift_on + u_center_lnglat;
    float latitude = (a.y + b.y) * 0.5 + base.y;
    float cosLatitude = max(cos(latitude * PI / 180.0), 1e-6);
    float perDegree = ${glslFloat(DEFAULT_TILE_SIZE)} / 360.0;
    return length(vec2((b.x - a.x) * perDegree, (b.y - a.y) * perDegree / cosLatitude));
}

// The device px from the corner along a segment next to a dashed one of a position on the line
// (CSS px), the segment from \`base\` on the line \`lengthCss\` long and \`px\` long on the screen,
// through the perspective of its ends (\`cornerAt\`: 1 when the corner is its end, 0 its start)
float neighborPx(float base, float lengthCss, float wFrom, float wTo, float cornerAt, float px, float c) {
    float g = (c - base) / lengthCss;
    float den = (1.0 - g) * wFrom + g * wTo;
    float u = den > 0.0 ? g * wTo / den : g;
    return (u - cornerAt) * px;
}

// The dash of the segment from \`from\` to \`to\` (on screen, \`lengthCss\` long on the line) next to
// a dashed segment going along \`dir\` whose round end is at the corner they share (at \`corner\` on
// the line, CSS px), as \`v_dash_prev\` and \`v_dash_next\` hold it. A dash that goes on over the
// corner is drawn on both sides of it up to the miter, so nothing of it reaches over; one cut at
// the corner or near it has a round end that does. \`before\`: the segment is the one before the
// corner (its last dash), else the one after it (its first dash)
// \`wFrom\` and \`wTo\` are the w of the clip positions of the ends of that segment: a position on it
// is put on the screen through their perspective, where its dash ends are drawn
vec4 dashNeighbor(vec2 from, vec2 to, float wFrom, float wTo, float lengthCss, vec2 dir, float corner, vec2 pattern, bool before) {
    vec4 none = before ? vec4(1.0, 0.0, -2.0 * ${glslFloat(FAR)}, -${glslFloat(FAR)})
        : vec4(1.0, 0.0, ${glslFloat(FAR)}, 2.0 * ${glslFloat(FAR)});
    vec2 along = to - from;
    float px = length(along);
    if (px <= 0.0) return none;
    vec2 other = along / px;
    float dash = pattern.x;
    float period = pattern.x + pattern.y;
    float m = mod(corner, period);
    if (m > 0.0 && m < dash) return none;
    vec2 turn = vec2(dot(dir, other), dot(dir, vec2(-other.y, other.x)));
    // The device px from the corner on the screen of a position on the line (CSS px)
    float base = before ? corner - lengthCss : corner;
    float cornerAt = before ? 1.0 : 0.0;
    if (before) {
        // The last dash that ends at the corner or before it, on the segment
        float end = m >= dash ? corner - m + dash : corner - pattern.y;
        float first = corner - lengthCss;
        if (end <= first) return none;
        return vec4(turn, neighborPx(base, lengthCss, wFrom, wTo, cornerAt, px, max(end - dash, first)), neighborPx(base, lengthCss, wFrom, wTo, cornerAt, px, end));
    }
    // The first dash that starts at the corner or after it, on the segment
    float start = m > 0.0 ? corner - m + period : corner;
    float last = corner + lengthCss;
    if (start >= last) return none;
    return vec4(turn, neighborPx(base, lengthCss, wFrom, wTo, cornerAt, px, start), neighborPx(base, lengthCss, wFrom, wTo, cornerAt, px, min(start + dash, last)));
}
#endif
`;
