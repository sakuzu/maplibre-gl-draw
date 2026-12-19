// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of an aggregate (all of the selection, a set framed in a color) drawn from the target of
 * the aggregates (6.9): what the programs that draw it (the strokes, `renderers/stroke.ts`; the
 * handles, `renderers/point/point-shape.ts`) read, and the uniforms they read it with
 *
 * The box is the union of the extents the gathering pass wrote in the line of the aggregate
 * (`extent-gather.ts`) and of the box of what it did not gather, which the CPU gives (`beside`: the
 * rows no sketch moves, the features framed one at a time). It is level, but for an aggregate whose
 * rows all turn with one set (`tilt`): its corners are then moved by the part after of the stack of
 * that set (`after-motion.ts`). It is widened by the margin of the frame as a frame drawn from the
 * CPU is, and the rotate handle stands off the middle of its top side as `computeRotateHandle` puts
 * it. The CPU knows none of these positions in the frame they are drawn in.
 *
 * As the frames of the rows are (`extent-frames.ts`), the box is worked out from C, the copy of the
 * reference point A nearest the center K of the camera, and projected from K.
 *
 * @internal
 */

import { pixelsToDegreesLng } from '../../shared/math/index.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { MOTION_SETS, ROW_MOTION_SHARED_GLSL } from '../renderers/row-motion.js';
import { mercatorX, mercatorY } from '../terrain/tessellation.js';
import type { BoundingBoxCoords } from '../ui/selection-ui/types.js';
import { AfterMotionValues } from './after-motion.js';
import { EXTENT_AFTER_GLSL, EXTENT_MAP_GLSL, EXTENT_MARGIN_GLSL } from './extent-glsl.js';
import { EXTENT_SIDE } from './extent-targets.js';

/**
 * The texture unit the target of the aggregates is bound on while a box is drawn from it (the unit
 * of the extents of the rows for the frames, whose draws do not run at the same time)
 */
const AGGREGATE_BOX_TEXTURE_UNIT = 3;

/** The number of the rotate handle of a box (0 to 3: its corners, from the top left, clockwise) */
export const ROTATE_HANDLE = 4;

/** The number of a handle put at a place of the box given with it ({@link BoxPlace}) */
export const PLACED_HANDLE = 5;

/**
 * A place of a box: how far along its top side from the left, and how far down its left side from
 * the top (0 to 1), then how far off that place it is (degrees of longitude and of latitude)
 *
 * @internal
 */
export type BoxPlace = readonly [along: number, down: number, east: number, north: number];

/**
 * The place of a position of a box the CPU reads, to put it in the same place of the box drawn:
 * on the box and inside it by how far along its sides it is, off it as far from the nearest place
 * of it (null for a box without an area)
 *
 * @internal
 */
export function boxPlaceOf(
  { topLeft, topRight, bottomLeft }: Pick<BoundingBoxCoords, 'topLeft' | 'topRight' | 'bottomLeft'>,
  [lng, lat]: readonly [number, number],
): BoxPlace | null {
  const [ax, ay] = [topRight[0] - topLeft[0], topRight[1] - topLeft[1]];
  const [dx, dy] = [bottomLeft[0] - topLeft[0], bottomLeft[1] - topLeft[1]];
  const area = ax * dy - ay * dx;
  if (!(Math.abs(area) > 0)) return null;
  const [x, y] = [lng - topLeft[0], lat - topLeft[1]];
  const along = Math.min(1, Math.max(0, (x * dy - y * dx) / area));
  const down = Math.min(1, Math.max(0, (ax * y - ay * x) / area));
  return [along, down, x - along * ax - down * dx, y - along * ay - down * dy];
}

/** A level box, as `[west, south, east, north]` in degrees */
export type SidesBox = readonly [number, number, number, number];

/**
 * The box of an aggregate a sketch moves, as it is drawn in a frame
 *
 * @internal
 */
export interface AggregateBox {
  /** The target of the aggregates, and the reference point its extents are offsets from */
  readonly texture: WebGLTexture;
  readonly anchor: readonly [number, number];
  /** The line of the aggregate in the target */
  readonly line: number;
  /** The set the box leans with (0: it is level), and the part after of its stack */
  readonly tilt: number;
  readonly after: readonly TransformOperation[];
  /** The point that part falls back to (`SetMotion.fallback`) */
  readonly fallback: readonly [number, number];
  /**
   * The box of what the target does not hold (`[west, south, east, north]` in degrees; null for
   * none), before the part after when the box leans
   */
  readonly beside: SidesBox | null;
}

/**
 * The box of an aggregate as the renderers of the selection UI are given it, next to the box the
 * CPU reads (the newest read back from the GPU, or the one from before the sketch)
 *
 * @internal
 */
export interface MovingBox {
  readonly box: AggregateBox;
  /** The longest segment of a side on the surface, in Mercator units (0 on a flat map) */
  readonly segmentLength: number;
}

/**
 * What is drawn on the GPU of a selection of a few features while a sketch moves rows of it
 *
 * @internal
 */
export interface MovingSelection {
  /** The box of all of them, which the handles sit on */
  readonly whole: MovingBox;
  /** The features whose frames are drawn from their rows (`BulkFramesRenderer.drawListed`) */
  readonly framed: ReadonlySet<string>;
}

/**
 * The GLSL that reads the box of an aggregate (after `OFFSET_MODE_GLSL`)
 *
 * - `aggregateBoxRead()`: reads the four corners of the box with its margin into `g_box` (top left,
 *   top right, bottom right, bottom left; offsets from K in degrees); false for no box
 * - `aggregateBoxAlong(a, b, t)`: the point at `t` from a to b along the straight line of the
 *   Mercator plane between them
 * - `aggregateBoxHandle(handle)`: the position of a handle of the box (`ROTATE_HANDLE`)
 * - `aggregateBoxPlace(place)`: the position of a place of the box (`BoxPlace`)
 * - `aggregateBoxElevation(at)`: the elevation of the ground at a position, in meters, as the
 *   handles and the box drawn from the CPU stand on it (without the lift)
 *
 * @internal
 */
export const AGGREGATE_BOX_GLSL = `${ROW_MOTION_SHARED_GLSL}${EXTENT_MAP_GLSL}${EXTENT_AFTER_GLSL}${EXTENT_MARGIN_GLSL}
uniform highp sampler2D u_box_extents;
// The line of the aggregate in the target, and the set it leans with
uniform ivec2 u_box_line;
// The box of what the target does not hold, offsets from C (west, south, east, north; none when its
// west is past its east)
uniform vec4 u_box_beside;
// C - K, then the turns from C to A (degrees)
uniform vec3 u_box_shift;
// The degrees of longitude of a CSS px, the margin (CSS px), and how far the rotate handle stands
// off the top side (degrees of latitude)
uniform vec3 u_box_sizes;

vec2 g_box[4];

float aggregateBoxSide(int side) {
    return texelFetch(u_box_extents, ivec2(side, u_box_line.x), 0).r;
}

bool aggregateBoxRead() {
    vec4 box = u_box_beside;
    float west = aggregateBoxSide(${EXTENT_SIDE.west});
    if (west > 0.0) {
        vec4 held = vec4(
            -extentDegrees(west),
            -extentDegrees(aggregateBoxSide(${EXTENT_SIDE.south})),
            extentDegrees(aggregateBoxSide(${EXTENT_SIDE.east})),
            extentDegrees(aggregateBoxSide(${EXTENT_SIDE.north})));
        held.xz += u_box_shift.z;
        box = box.x > box.z ? held : vec4(min(box.xy, held.xy), max(box.zw, held.zw));
    }
    if (box.x > box.z) return false;
    g_box[0] = extentAfter(u_box_line.y, box.xw) + u_box_shift.xy;
    g_box[1] = extentAfter(u_box_line.y, box.zw) + u_box_shift.xy;
    g_box[2] = extentAfter(u_box_line.y, box.zy) + u_box_shift.xy;
    g_box[3] = extentAfter(u_box_line.y, box.xy) + u_box_shift.xy;
    float latitude = u_center_lnglat.y + (g_box[0].y + g_box[1].y + g_box[2].y + g_box[3].y) * 0.25;
    extentMargin(g_box, latitude, u_box_sizes.x, u_box_sizes.y);
    return true;
}

// The Mercator y of a latitude (rad), and the latitude back
float aggregateBoxPlane(float latitude) {
    return extentAsinh(tan(latitude));
}

vec2 aggregateBoxAlong(vec2 a, vec2 b, float t) {
    if (t <= 0.0) return a;
    if (t >= 1.0) return b;
    vec2 at = mix(a, b, t);
    float rise = radians(b.y - a.y);
    if (rise == 0.0 || a.x == b.x) return at;
    if (abs(rise) < 0.009) {
        // By its series, which keeps the digits of a short side
        float middle = radians(u_center_lnglat.y + (a.y + b.y) * 0.5);
        at.y += degrees(tan(middle) * rise * rise * t * (1.0 - t) * 0.5);
        return at;
    }
    float y = mix(
        aggregateBoxPlane(radians(a.y + u_center_lnglat.y)),
        aggregateBoxPlane(radians(b.y + u_center_lnglat.y)), t);
    at.y = degrees(atan(extentSinh(y))) - u_center_lnglat.y;
    return at;
}

vec2 aggregateBoxHandle(int handle) {
    if (handle < ${ROTATE_HANDLE}) return g_box[handle];
    vec2 top = aggregateBoxAlong(g_box[0], g_box[1], 0.5);
    // Square to the top side where a degree of longitude is as long as one of latitude
    float shrink = cos(radians(top.y + u_center_lnglat.y));
    vec2 side = (g_box[1] - g_box[0]) * vec2(shrink, 1.0);
    float size = length(side);
    vec2 away = size > 0.0 ? vec2(-side.y / shrink, side.x) / size : vec2(0.0, 1.0);
    vec2 at = top + away * u_box_sizes.z;
    if (abs(at.y + u_center_lnglat.y) > 89.9) {
        at.y = sign(at.y + u_center_lnglat.y) * 89.9 - u_center_lnglat.y;
    }
    return at;
}

vec2 aggregateBoxPlace(vec4 place) {
    vec2 top = mix(g_box[0], g_box[1], place.x);
    vec2 bottom = mix(g_box[3], g_box[2], place.x);
    return mix(top, bottom, place.y) + place.zw;
}

float aggregateBoxElevation(vec2 at) {
    return u_terrain_on > 0.5 ? dem_elevation_meters(shade_mercator_offset(at)) : 0.0;
}
`;

/**
 * The GLSL of the path a box is stroked along (after `AGGREGATE_BOX_GLSL`): the box, closed, or the
 * line from the middle of its top side to the rotate handle. `boxPathRead()` reads it (false for no
 * box), `boxPathPoint(i)` gives its point `i` and `boxPathDistance(i)` the distance to it, in CSS px
 * of the map plane as the dashes measure them. On the terrain and on the globe its sides are cut
 * into segments no longer than those of the surface.
 *
 * @internal
 */
export const AGGREGATE_BOX_PATH_GLSL = `
// 0 for the box, 1 for the line to the rotate handle; the most segments of a side
uniform ivec2 u_box_path;
// The longest segment of the surface (Mercator; 0 on a flat map), and the CSS px of the world
uniform vec2 u_box_plane;

// The corners of the path (the last one again the first, for the box), and its segments
vec2 g_path[5];
int g_path_sides = 0;
int g_path_segments = 1;

// The CSS px between two positions on the map plane: the difference of their Mercator y is
// 2 atanh(sin(d / 2) / cos(m)), d apart about the latitude m
float boxPlaneDistance(vec2 a, vec2 b) {
    float middle = radians(u_center_lnglat.y + (a.y + b.y) * 0.5);
    float x = rowSinCos(radians(b.y - a.y) * 0.5).x / max(cos(middle), 1e-6);
    float rise = abs(x) < 0.01 ? 2.0 * x * (1.0 + x * x / 3.0) : log((1.0 + x) / (1.0 - x));
    return length(vec2((b.x - a.x) / 360.0, rise / (2.0 * PI))) * u_box_plane.y;
}

bool boxPathRead() {
    if (!aggregateBoxRead()) return false;
    if (u_box_path.x == 1) {
        g_path_sides = 1;
        g_path[0] = aggregateBoxAlong(g_box[0], g_box[1], 0.5);
        g_path[1] = aggregateBoxHandle(${ROTATE_HANDLE});
    } else {
        g_path_sides = 4;
        for (int i = 0; i < 5; i++) g_path[i] = g_box[i % 4];
    }
    if (u_box_plane.x > 0.0) {
        float longest = 0.0;
        for (int i = 0; i < g_path_sides; i++) {
            longest = max(longest, boxPlaneDistance(g_path[i], g_path[i + 1]));
        }
        float segments = ceil(longest / u_box_plane.y / u_box_plane.x);
        g_path_segments = int(clamp(segments, 1.0, float(u_box_path.y)));
    }
    return true;
}

vec2 boxPathPoint(int i) {
    int side = min(i / g_path_segments, g_path_sides - 1);
    float t = float(i - side * g_path_segments) / float(g_path_segments);
    return aggregateBoxAlong(g_path[side], g_path[side + 1], t);
}

float boxPathDistance(int i) {
    float along = 0.0;
    for (int side = 0; side < g_path_sides; side++) {
        float part = clamp(float(i) / float(g_path_segments) - float(side), 0.0, 1.0);
        if (part > 0.0) along += part * boxPlaneDistance(g_path[side], g_path[side + 1]);
    }
    return along;
}
`;

/** The sizes a box is drawn with in a frame */
export interface AggregateBoxSizes {
  /** The degrees of longitude of a CSS px at the zoom of the frame */
  readonly degreesPerPx: number;
  /** The margin of the box (CSS px) */
  readonly margin: number;
  /** How far the rotate handle stands off the top side (degrees of latitude) */
  readonly handleDegrees: number;
}

/**
 * The path drawn of the box of an aggregate, and the surface it lies on
 *
 * @internal
 */
export interface BoxPath {
  /** The box, or the line from the middle of its top side to the rotate handle */
  readonly path: 'box' | 'stem';
  readonly sizes: AggregateBoxSizes;
  /** The longest segment of a side, in Mercator units (0 on a flat map) */
  readonly segmentLength: number;
  /**
   * The length of its longest side as the CPU reads it, in Mercator units: the segments drawn
   * hold a side twice as long, a longer one is cut into longer segments
   */
  readonly longest: number;
}

/**
 * The sizes a box is drawn with
 *
 * @param margin The margin of the box (CSS px)
 * @param handleDistance How far the rotate handle stands off its top side (CSS px at the equator of
 *   a world 256 px wide at zoom 0, as `computeRotateHandle` takes it)
 * @internal
 */
export function boxSizesOf(zoom: number, margin: number, handleDistance = 0): AggregateBoxSizes {
  return {
    degreesPerPx: pixelsToDegreesLng(1, 0, zoom),
    margin,
    handleDegrees: handleDistance / ((256 * 2 ** zoom) / 360),
  };
}

/** The length of the longest side of a box the CPU reads, with its margin, in Mercator units */
export function longestSideOf(box: BoundingBoxCoords, sizes: AggregateBoxSizes): number {
  const corners = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft].map(
    ([lng, lat]) => [mercatorX(lng), mercatorY(lat)] as const,
  );
  const [a, b, c, d] = corners;
  const side = (p: readonly [number, number], q: readonly [number, number]) =>
    Math.hypot(q[0] - p[0], q[1] - p[1]);
  return (
    Math.max(side(a, b), side(b, c), side(c, d), side(d, a)) +
    (2 * sizes.margin * sizes.degreesPerPx) / 360
  );
}

/** The locations of the uniforms of a box */
interface BoxLocations {
  readonly extents: WebGLUniformLocation | null;
  readonly line: WebGLUniformLocation | null;
  readonly beside: WebGLUniformLocation | null;
  readonly shift: WebGLUniformLocation | null;
  readonly sizes: WebGLUniformLocation | null;
  readonly turns: WebGLUniformLocation | null;
  readonly rows: WebGLUniformLocation | null;
  readonly offsets: WebGLUniformLocation | null;
  readonly from: WebGLUniformLocation | null;
  readonly to: WebGLUniformLocation | null;
}

/**
 * The uniforms of the box of an aggregate in one program
 *
 * @internal
 */
export class AggregateBoxUniforms {
  private readonly after = new AfterMotionValues();
  private readonly locations: BoxLocations;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    program: WebGLProgram,
  ) {
    const at = (name: string) => gl.getUniformLocation(program, name);
    this.locations = {
      extents: at('u_box_extents'),
      line: at('u_box_line'),
      beside: at('u_box_beside'),
      shift: at('u_box_shift'),
      sizes: at('u_box_sizes'),
      turns: at('u_motion_turns'),
      rows: at('u_after_rows'),
      offsets: at('u_after_offsets'),
      from: at('u_after_from'),
      to: at('u_after_to'),
    };
  }

  /**
   * Writes the uniforms of a box for the center K of the camera of a draw (the program in use), and
   * leaves the target of the aggregates bound on its unit until `end`
   */
  begin(box: AggregateBox, sizes: AggregateBoxSizes, center: readonly [number, number]): void {
    const { gl, after } = this;
    const l = this.locations;
    const { anchor, beside, tilt } = box;
    const turn = 360 * Math.round((center[0] - anchor[0]) / 360);
    const about = [anchor[0] + turn, anchor[1]] as const;
    if (l.extents) gl.uniform1i(l.extents, AGGREGATE_BOX_TEXTURE_UNIT);
    if (l.line) gl.uniform2i(l.line, box.line, tilt);
    if (l.beside) {
      const [west, south, east, north] = beside ?? [about[0] + 1, about[1], about[0], about[1]];
      gl.uniform4f(l.beside, west - about[0], south - about[1], east - about[0], north - about[1]);
    }
    if (l.shift) gl.uniform3f(l.shift, about[0] - center[0], about[1] - center[1], -turn);
    if (l.sizes) gl.uniform3f(l.sizes, sizes.degreesPerPx, sizes.margin, sizes.handleDegrees);
    for (let set = 1; set <= MOTION_SETS; set++) {
      const stack = set === tilt ? box.after : [];
      if (stack.length > 0 || ((after.turns >> set) & 1) !== 0) {
        after.writeSet(set, stack, about, box.fallback);
      }
    }
    if (l.turns) gl.uniform1i(l.turns, after.turns);
    if (after.turns !== 0) {
      if (l.rows) gl.uniform4fv(l.rows, after.rows);
      if (l.offsets) gl.uniform4fv(l.offsets, after.offsets);
      if (l.from) gl.uniform4fv(l.from, after.from);
      if (l.to) gl.uniform4fv(l.to, after.to);
    }
    this.put(box.texture);
  }

  /** Takes the target off its unit */
  end(): void {
    this.put(null);
  }

  /** Binds a texture (or none) on the unit; the unit 0 is active again afterwards */
  private put(texture: WebGLTexture | null): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + AGGREGATE_BOX_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.activeTexture(gl.TEXTURE0);
  }
}
