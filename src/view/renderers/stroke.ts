// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * StrokeRenderer
 *
 * A renderer that draws lines with thickness using triangle strips.
 * It uses the same HHAA scheme as SDFLineRenderer.
 * Normals are computed in screen space to achieve a uniform line width: the vertices before and after
 * a vertex are projected each at its own elevation, so that a line keeps its width on a slope.
 *
 * Its program has a second form, made when it is first drawn with: the box of an aggregate a sketch
 * moves (all of the selection, a set framed in a color), and the line to its rotate handle, read by
 * the vertex shader from the target of the aggregates (`drawBox`,
 * `motion-extents/aggregate-box.ts`). It strokes the path as the first form strokes one given.
 */

import type { Map as MapLibreMap, ProjectionData } from 'maplibre-gl';
import { getDashPattern, getMetersPerPixel, RENDERING_DEFAULTS } from '../../shared/math/index.js';
import type { StrokeStyle } from '../../shared/types/style.js';
import type { PixelRatioInput } from '../../shared/utils/pixel-ratio.js';
import { resolveContentPixelRatio, resolvePixelRatio } from '../../shared/utils/pixel-ratio.js';
import { getSurfaceTessellationStep } from '../globe-subdivision.js';
import { GpuLedger } from '../gpu-ledger.js';
import {
  AGGREGATE_BOX_GLSL,
  AGGREGATE_BOX_PATH_GLSL,
  type AggregateBox,
  AggregateBoxUniforms,
  type BoxPath,
} from '../motion-extents/aggregate-box.js';
import type { OffsetUniforms, ShaderData } from '../shaders/helpers.js';
import {
  calculateLngLatOffset,
  createProgram,
  getProjectionTransitionUniform,
  OFFSET_MODE_GLSL,
} from '../shaders/helpers.js';
import { ProgramAhead } from '../shaders/program-ahead.js';
import { ProjectionUniformManager } from '../shaders/projection.js';
import { anchorElevationMeters } from '../terrain/anchor.js';
import { TerrainContext } from '../terrain/context.js';
import { densifyPath } from '../terrain/tessellation.js';
import { screenPixelDistance } from './line/line-geometry.js';
import type { WidthUnit } from './line/line-types.js';
import { ROW_HIDDEN_POSITION_GLSL } from './row-state.js';

/** Sentinel meaning that there is no per-vertex elevation (the same convention as the shader) */
const NO_ELEVATION = -1.0e6;

/** The part this renderer records what it holds on the GPU under */
const STROKES_PART = 'strokes';

/**
 * The upper limit on subdivision points that may be inserted when draping the
 * outline of the selection UI onto the terrain
 *
 * A selection box has only 4 edges, but selecting a wide feature makes one edge
 * hundreds of kilometers long. The step is the node spacing of the terrain mesh,
 * so without an upper limit the number of points diverges.
 */
const UI_DENSIFY_MAX_POINTS = 4096;

/** The most segments a side of the box of an aggregate is cut into (as many points as a path) */
const MAX_BOX_SEGMENTS = UI_DENSIFY_MAX_POINTS / 4;

// The style types are defined in shared/ so that the configuration in shared/config can use them
export type { Color, LineStyle, StrokeStyle } from '../../shared/types/style.js';

export type { WidthUnit };

/**
 * The stroke options
 */
export interface StrokeOptions {
  widthUnit: WidthUnit;
  closed: boolean; // Whether the path is closed
  /**
   * Whether to look up the ground elevation on the CPU for each point of the path
   * and place the point on it
   *
   * The lines of the selection UI (the selection box and the connecting lines) set
   * this. The elevation then comes from the same function as the handles, so the
   * drawn line and the position that can be grabbed match structurally.
   */
  followTerrain?: boolean;
  /**
   * The elevation (in meters) to place the path on. When omitted, the ground
   * elevation is looked up from the DEM
   *
   * A "single plate enclosing the feature", such as a selection box, twists in
   * space if a different height is picked up for each vertex, and in a tilted
   * view it appears far away from the feature. Placing it on a single height
   * keeps it a flat plate.
   */
  elevationMeters?: number;
}

/** A WGS84 coordinate */
interface LngLatCoord {
  lng: number;
  lat: number;
}

/** Vertex data (based on WGS84 coordinates) */
interface StrokeVertex {
  // The current vertex (WGS84)
  lng: number;
  lat: number;
  // The previous vertex (itself when this is the start point)
  prevLng: number;
  prevLat: number;
  // The next vertex (itself when this is the end point)
  nextLng: number;
  nextLat: number;
  // The side (+1: left, -1: right)
  side: number;
  // The cumulative distance (for dashes, CSS px)
  distance: number;
  // The elevations of the vertex, of the previous one and of the next one (meters)
  elevation: number;
  prevElevation: number;
  nextElevation: number;
}

// The structure of the vertex data: lng, lat, prevLng, prevLat, nextLng, nextLat, side, distance, and
// the elevations of the vertex, of the previous one and of the next one
const FLOATS_PER_VERTEX = 11;
const STRIDE = FLOATS_PER_VERTEX * 4; // 44 bytes

/**
 * The cumulative distance of every vertex of a path, in CSS px at `zoom` (for dashes)
 *
 * The fragment shader compares it with the dash pattern, which is also in CSS px, so a dash
 * keeps its length on screen at any zoom and latitude (the same rule as the SDF line
 * renderer: the distance is measured on the 512 px Web Mercator world).
 *
 * @internal
 */
export function strokeDashDistances(
  coords: ReadonlyArray<readonly [number, number]>,
  zoom: number,
): number[] {
  const distances: number[] = [];
  let cumulative = 0;
  for (let i = 0; i < coords.length; i++) {
    if (i > 0) cumulative += screenPixelDistance(coords[i - 1], coords[i], zoom);
    distances.push(cumulative);
  }
  return distances;
}

/** The GLSL of the points of a path given: the vertex attributes */
const PATH_VERTEX_GLSL = `// Vertex attributes
// The current vertex (relative coordinates: dLng, dLat - the offset from the center)
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_prev;     // The previous vertex (relative coordinates: dLng, dLat)
layout(location = 2) in vec2 a_next;     // The next vertex (relative coordinates: dLng, dLat)
layout(location = 3) in float a_side;    // +1 (left side) or -1 (right side)
layout(location = 4) in float a_distance;
// The elevations (in meters) to place this vertex, the previous one and the next one on. Below the
// sentinel, the ground elevation is used
layout(location = 5) in vec3 a_elevations_m;
`;

/** The GLSL of the points of the box of an aggregate, in place of the attributes */
const BOX_VERTEX_GLSL = `${AGGREGATE_BOX_GLSL}${AGGREGATE_BOX_PATH_GLSL}
vec2 a_pos = vec2(0.0);
vec2 a_prev = vec2(0.0);
vec2 a_next = vec2(0.0);
float a_side = 1.0;
float a_distance = 0.0;
vec3 a_elevations_m = vec3(${NO_ELEVATION.toFixed(1)});
`;

/**
 * The GLSL that reads the point of a vertex of the box at the start of `main`: two vertices a point,
 * as the points of a path given (the vertices past the last point stay on it), standing on the
 * ground as the handles do
 */
const BOX_VERTEX_MAIN_GLSL = `    v_dist = 0.0;
    v_width = 0.0;
    v_distance = 0.0;
    if (!boxPathRead()) {
        gl_Position = ${ROW_HIDDEN_POSITION_GLSL};
        return;
    }
    bool closed = u_box_path.x == 0;
    int last = g_path_sides * g_path_segments;
    int i = min(gl_VertexID >> 1, last);
    a_side = (gl_VertexID & 1) == 0 ? 1.0 : -1.0;
    a_pos = boxPathPoint(i);
    a_prev = boxPathPoint(i > 0 ? i - 1 : (closed ? last - 1 : 0));
    a_next = boxPathPoint(i < last ? i + 1 : (closed ? 1 : last));
    a_distance = boxPathDistance(i);
    if (u_terrain_on > 0.5) {
        a_elevations_m = vec3(
            aggregateBoxElevation(a_pos),
            aggregateBoxElevation(a_prev),
            aggregateBoxElevation(a_next));
    }
`;

/** A form of the program: its projection and the locations of its uniforms */
interface StrokeProgram {
  readonly program: WebGLProgram;
  readonly projection: ProjectionUniformManager;
  readonly color: WebGLUniformLocation | null;
  readonly dashArray: WebGLUniformLocation | null;
  readonly dashEnabled: WebGLUniformLocation | null;
  readonly width: WebGLUniformLocation | null;
  readonly viewport: WebGLUniformLocation | null;
  readonly miterLimit: WebGLUniformLocation | null;
  readonly explicitElevation: WebGLUniformLocation | null;
}

/** The form of the program that draws the box of an aggregate */
interface BoxProgram extends StrokeProgram {
  readonly box: AggregateBoxUniforms;
  readonly path: WebGLUniformLocation | null;
  readonly plane: WebGLUniformLocation | null;
}

/**
 * StrokeRenderer
 */
export class StrokeRenderer {
  private map: MapLibreMap;
  private gl: WebGL2RenderingContext;
  /** The injected rendering ratio (when not injected, it is read from window each time) */
  private pixelRatio: PixelRatioInput | undefined;
  /** The terrain state of the draw instance this renderer belongs to */
  private readonly terrain: TerrainContext;
  private program: StrokeProgram | null = null;
  private variantName = '';
  /** The form that draws the box of an aggregate (null until it is first drawn with) */
  private boxProgram: BoxProgram | null = null;
  /** Whether that form did not build for the variant (it is not tried again) */
  private boxBroken = false;
  /**
   * That form, started before it is first drawn with
   *
   * @internal
   */
  readonly ahead: ProgramAhead;
  private shaderData: ShaderData | null = null;

  // Holds the uniforms for offset mode
  private offsetUniforms: OffsetUniforms | null = null;

  // The VAO and vertex buffer reused across draws (the attributes are set up only once,
  // at construction)
  private vao: WebGLVertexArrayObject | null = null;
  private vertexBuffer: WebGLBuffer | null = null;
  /** Where what this renderer holds on the GPU is recorded */
  private readonly ledger: GpuLedger;

  constructor(
    map: MapLibreMap,
    gl: WebGL2RenderingContext,
    pixelRatio?: PixelRatioInput,
    terrain: TerrainContext = new TerrainContext(),
    ledger: GpuLedger = new GpuLedger(),
  ) {
    this.map = map;
    this.gl = gl;
    this.pixelRatio = pixelRatio;
    this.terrain = terrain;
    this.ledger = ledger;
    this.ahead = new ProgramAhead(gl, ledger, STROKES_PART);
    this.vertexBuffer = gl.createBuffer();
    ledger.record(this.vertexBuffer, STROKES_PART, 'buffer');
    this.vao = gl.createVertexArray();
    ledger.record(this.vao, STROKES_PART, 'vertex-array');
    this.setupVAO();
  }

  /**
   * Set up the vertex attributes on the VAO
   *
   * The structure of the vertex data: lng, lat, prevLng, prevLat, nextLng, nextLat, side, distance,
   * and three elevations (11 floats = 44 bytes)
   */
  private setupVAO(): void {
    const gl = this.gl;

    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);

    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, STRIDE, 0); // a_pos
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE, 8); // a_prev
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, STRIDE, 16); // a_next
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, STRIDE, 24); // a_side
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, STRIDE, 28); // a_distance
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 3, gl.FLOAT, false, STRIDE, 32); // a_elevations_m

    gl.bindVertexArray(null);
  }

  /**
   * Make sure the shader exists (recreating it when necessary)
   */
  ensureShader(shaderData: ShaderData): void {
    if (this.variantName === shaderData.variantName) return;
    this.releasePrograms();
    this.program = this.createShaderProgram(shaderData);
    this.variantName = shaderData.variantName;
    this.shaderData = shaderData;
  }

  /**
   * Starts to build the form of the program that draws the box of an aggregate, before it is
   * drawn with (false when there is nothing to start)
   *
   * @internal
   */
  startBoxShader(): boolean {
    const { shaderData } = this;
    if (!shaderData || this.boxProgram || this.boxBroken) return false;
    return this.ahead.start(shaderData.variantName, () => this.sourcesOf(shaderData, true));
  }

  /**
   * Make sure the form of the program that draws the box of an aggregate exists
   *
   * @returns Whether the box can be drawn with it
   * @internal
   */
  ensureBoxShader(): boolean {
    if (this.boxProgram) return true;
    const gl = this.gl;
    const shaderData = this.shaderData;
    if (!shaderData || this.boxBroken) return false;
    try {
      const form = this.createShaderProgram(shaderData, true);
      this.boxProgram = {
        ...form,
        box: new AggregateBoxUniforms(gl, form.program),
        path: gl.getUniformLocation(form.program, 'u_box_path'),
        plane: gl.getUniformLocation(form.program, 'u_box_plane'),
      };
    } catch (error) {
      this.boxBroken = true;
      console.warn('The box of a selection that moves is drawn where the CPU reads it:', error);
    }
    return this.boxProgram !== null;
  }

  /** Delete both forms of the program */
  private releasePrograms(): void {
    this.ahead.drop();
    for (const form of [this.program, this.boxProgram]) {
      if (!form) continue;
      this.ledger.release(form.program);
      this.gl.deleteProgram(form.program);
    }
    this.program = null;
    this.boxProgram = null;
    this.boxBroken = false;
  }

  /**
   * Set the uniforms for offset mode
   */
  setOffsetUniforms(uniforms: OffsetUniforms): void {
    this.offsetUniforms = uniforms;
  }

  /**
   * The sources of the shader program (offset mode)
   *
   * The same HHAA scheme as SDFLineRenderer:
   * 1. Project the current, previous and next vertices into clip space
   * 2. Compute the direction vectors in screen space and derive the normals
   * 3. Miter computation
   * 4. Apply the offset in screen space
   * 5. Antialiasing in the fragment shader
   *
   * @param box Whether the path is the box of an aggregate: its points are read from the target of
   *   the aggregates in place of the attributes
   */
  private sourcesOf(
    { vertexShaderPrelude: prelude, define }: ShaderData,
    box: boolean,
  ): { vertex: string; fragment: string } {
    const projTransitionUniform = getProjectionTransitionUniform(prelude);
    const vertexSource = `#version 300 es
${prelude}
${define}
${projTransitionUniform}${OFFSET_MODE_GLSL}

${box ? BOX_VERTEX_GLSL : PATH_VERTEX_GLSL}
uniform float u_width;        // The line width (in pixels)
uniform vec2 u_viewport;      // The viewport size
uniform float u_miter_limit;  // The miter limit
// The explicit elevation (in meters). When negative, the ground elevation is looked up from the DEM
uniform float u_explicit_elevation_m;

out float v_dist;       // The signed distance from the line center (in pixels)
out float v_width;      // Half of the line width (in pixels)
out float v_distance;   // The cumulative distance (for dashes)

// Project relative coordinates into clip space in offset mode (using the offset already
// computed on the CPU side)
vec4 projectOffset(vec2 offset) {
    return project_position_to_clipspace_from_offset(offset, u_projection_matrix);
}

// Convert clip space coordinates into screen space (pixels)
vec2 clipToScreen(vec4 clip) {
    // Convert to NDC (perspective division) and then to screen coordinates
    vec2 ndc = clip.xy / clip.w;
    return (ndc * 0.5 + 0.5) * u_viewport;
}

// Convert a screen space offset into a clip space offset
vec2 screenToClipOffset(vec2 screenOffset, float w) {
    return screenOffset * 2.0 / u_viewport * w;
}

void main() {
${box ? BOX_VERTEX_MAIN_GLSL : ''}    // When an explicit elevation is given, place the vertex at that height rather
    // than using the DEM. A "single plate enclosing the feature", such as a selection
    // box, twists in space if a different height is picked up for each vertex
    // (view/ui/selection-ui-drawer.ts)
    bool each = a_elevations_m.x > -1.0e5;
    if (each) {
        // The per-vertex elevation (the value the CPU obtained from the ground). It is the
        // same value as in hit testing, so the drawn line and the position that can be
        // grabbed match structurally
        g_anchor_elevation_m = a_elevations_m.x;
        g_anchor_elevation_on = 1.0;
    } else if (u_explicit_elevation_m > -1.0e5) {
        g_anchor_elevation_m = u_explicit_elevation_m;
        g_anchor_elevation_on = 1.0;
    }

    // Offset mode: project the current, previous and next vertices into clip space
    // (using the relative coordinates already computed on the CPU side)
    vec4 currentClip = projectOffset(a_pos);
    // Each on its own ground: at the elevation of this vertex, the direction of the line would be
    // that of a level one, and the line would get thinner on a slope
    if (each) g_anchor_elevation_m = a_elevations_m.y;
    vec4 prevClip = projectOffset(a_prev);
    if (each) g_anchor_elevation_m = a_elevations_m.z;
    vec4 nextClip = projectOffset(a_next);

    // Convert into screen space
    vec2 currentScreen = clipToScreen(currentClip);
    vec2 prevScreen = clipToScreen(prevClip);
    vec2 nextScreen = clipToScreen(nextClip);

    // Determine whether the previous and next vertices are the same (start/end point)
    bool hasPrev = distance(a_pos, a_prev) > 0.0000001;
    bool hasNext = distance(a_pos, a_next) > 0.0000001;

    vec2 normal;
    float miterScale = 1.0;

    if (!hasPrev && hasNext) {
        // Start point: only the normal of the next segment
        vec2 dir = normalize(nextScreen - currentScreen);
        normal = vec2(-dir.y, dir.x);
    } else if (hasPrev && !hasNext) {
        // End point: only the normal of the previous segment
        vec2 dir = normalize(currentScreen - prevScreen);
        normal = vec2(-dir.y, dir.x);
    } else if (hasPrev && hasNext) {
        // Intermediate point: miter join
        vec2 dir1 = normalize(currentScreen - prevScreen);
        vec2 dir2 = normalize(nextScreen - currentScreen);

        vec2 normal1 = vec2(-dir1.y, dir1.x);
        vec2 normal2 = vec2(-dir2.y, dir2.x);

        // The miter normal (the average of the two normals, normalized)
        vec2 avgNormal = normal1 + normal2;
        float avgLen = length(avgNormal);

        if (avgLen > 0.001) {
            normal = avgNormal / avgLen;
            float cosHalf = dot(normal, normal1);
            if (cosHalf > 0.001) {
                miterScale = 1.0 / cosHalf;
                // Bevel once the miter limit is exceeded
                if (miterScale > u_miter_limit) {
                    miterScale = 1.0;
                    normal = normal1;
                }
            }
        } else {
            // A 180 degree turn back
            normal = normal1;
        }
    } else {
        // A single point (fallback)
        normal = vec2(0.0, 1.0);
    }

    // HHAA: expand by w+1 so that partially covered pixels are included as well
    float halfWidth = u_width / 2.0;
    float expandedHalfWidth = halfWidth + 1.0;

    // The offset in screen space
    vec2 screenOffset = normal * a_side * expandedHalfWidth * miterScale;

    // Convert into an offset in clip space
    vec2 clipOffset = screenToClipOffset(screenOffset, currentClip.w);

    // The final position
    gl_Position = currentClip + vec4(clipOffset, 0.0, 0.0);

    // The values passed to the fragment shader
    v_dist = a_side * expandedHalfWidth;  // The signed distance (in pixels)
    v_width = halfWidth;                   // Half of the line width (in pixels)
    v_distance = a_distance;
}`;

    const fragmentSource = `#version 300 es
precision highp float;

uniform vec4 u_color;
uniform vec4 u_dashArray; // [dashLength, gapLength, patternLength, 0]
uniform float u_dashEnabled;

in float v_dist;       // The signed distance from the line center (in pixels)
in float v_width;      // Half of the line width (in pixels)
in float v_distance;   // The cumulative distance

out vec4 fragColor;

// HHAA: compute the intersection of the pixel and the half plane
float pixelLine(float x) {
    return clamp(x + 0.5, 0.0, 1.0);
}

void main() {
    // The dash pattern
    if (u_dashEnabled > 0.5) {
        float patternLength = u_dashArray.z;
        if (patternLength > 0.0) {
            float pos = mod(v_distance, patternLength);
            if (pos > u_dashArray.x) {
                discard;
            }
        }
    }

    // HHAA: compute the coverage as the difference of two half planes
    float d = v_dist;
    float w = v_width;

    float left = pixelLine(d - w);
    float right = pixelLine(d + w);
    float coverage = right - left;

    fragColor = u_color * coverage;
}`;

    return { vertex: vertexSource, fragment: fragmentSource };
  }

  /**
   * Create the shader program from its sources (`sourcesOf`)
   */
  private createShaderProgram(shaderData: ShaderData, box = false): StrokeProgram {
    const gl = this.gl;
    const { vertex, fragment } = this.sourcesOf(shaderData, box);
    const started = box ? this.ahead.take(vertex, fragment) : null;
    const program = started ?? createProgram(gl, vertex, fragment);
    this.ledger.record(program, STROKES_PART, 'program');
    const projection = new ProjectionUniformManager(gl, { surface: true });
    projection.useTerrainState(this.terrain).getLocations(program);
    const at = (name: string) => gl.getUniformLocation(program, name);
    return {
      program,
      projection,
      color: at('u_color'),
      dashArray: at('u_dashArray'),
      dashEnabled: at('u_dashEnabled'),
      width: at('u_width'),
      viewport: at('u_viewport'),
      miterLimit: at('u_miter_limit'),
      explicitElevation: at('u_explicit_elevation_m'),
    };
  }

  /**
   * Use a form of the program and set the uniforms of a stroke: the projection, the viewport, the
   * line width (device px), the color and the dashes
   */
  private useForm(
    form: StrokeProgram,
    style: StrokeStyle,
    widthPixels: number,
    zoom: number,
    projectionData: ProjectionData,
    elevationMeters?: number,
  ): void {
    const gl = this.gl;
    gl.useProgram(form.program);
    form.projection.setUniforms(projectionData, zoom, this.offsetUniforms);
    if (form.viewport) {
      gl.uniform2f(form.viewport, gl.drawingBufferWidth, gl.drawingBufferHeight);
    }
    if (form.width) gl.uniform1f(form.width, widthPixels);
    if (form.miterLimit) gl.uniform1f(form.miterLimit, RENDERING_DEFAULTS.MITER_LIMIT);
    if (form.explicitElevation) {
      // The sentinel meaning that there is no explicit elevation. A depth that cannot exist is used
      gl.uniform1f(form.explicitElevation, elevationMeters ?? NO_ELEVATION);
    }
    const color = [style.color[0], style.color[1], style.color[2], style.color[3] * style.opacity];
    if (form.color) gl.uniform4fv(form.color, color);
    const dashPattern = style.dashArray ?? getDashPattern(style.lineStyle);
    const isDashed = style.lineStyle !== 'solid' && dashPattern.length >= 2;
    if (form.dashEnabled) gl.uniform1f(form.dashEnabled, isDashed ? 1.0 : 0.0);
    if (isDashed && form.dashArray) {
      const [dashLength, gapLength] = dashPattern;
      gl.uniform4fv(form.dashArray, [dashLength, gapLength, dashLength + gapLength, 0]);
    }
  }

  /**
   * Draw the box of an aggregate a sketch moves, or the line to its rotate handle, read from the
   * target of the aggregates: stroked as `draw` strokes the path of a box that follows the ground,
   * its width in CSS px
   *
   * @returns Whether it is drawn (false when that form of the program cannot be made: the box is
   *   then drawn from the CPU)
   * @internal
   */
  drawBox(
    box: AggregateBox,
    { path, sizes, segmentLength, longest }: BoxPath,
    style: StrokeStyle,
    zoom: number,
    projectionData?: ProjectionData,
  ): boolean {
    if (!projectionData || !this.ensureBoxShader()) return false;
    const gl = this.gl;
    const form = this.boxProgram as BoxProgram;
    this.useForm(
      form,
      style,
      this.getWidthInPixels(style.width, 'pixels', zoom, 0),
      zoom,
      projectionData,
    );
    form.box.begin(box, sizes, this.offsetUniforms?.centerLngLat ?? [0, 0]);
    const stem = path === 'stem';
    const needed = segmentLength > 0 ? Math.ceil((2 * longest) / segmentLength) : 1;
    const segments = Math.max(1, Math.min(MAX_BOX_SEGMENTS, needed));
    if (form.path) gl.uniform2i(form.path, stem ? 1 : 0, segments);
    if (form.plane) gl.uniform2f(form.plane, segmentLength, 512 * 2 ** zoom);
    // Its points come from the number of the vertex: no attribute of the vertex array is read
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 2 * ((stem ? 1 : 4) * segments + 1));
    gl.bindVertexArray(null);
    form.box.end();
    return true;
  }

  /**
   * Convert the width into pixels
   * When widthUnit is meters, it is converted into pixels based on the zoom level and the latitude
   * On high-DPI displays it is converted into physical pixels, taking devicePixelRatio into account
   */
  private getWidthInPixels(
    width: number,
    widthUnit: WidthUnit,
    zoom: number,
    centerLat: number,
  ): number {
    if (widthUnit === 'pixels') {
      // Convert CSS pixels into physical pixels (fixed in screen pixels, so renderScale
      // is included)
      return width * resolvePixelRatio(this.pixelRatio);
    }

    // Meter units: convert into pixels
    const tileSize =
      (this.map as unknown as { transform?: { tileSize?: number } }).transform?.tileSize ?? 512;
    const metersPerPixel = getMetersPerPixel(centerLat, zoom, tileSize);
    // Meter units are converted into physical pixels as well. But a ground dimension
    // already scales with the camera zoom (metersPerPixel moves with the zoom), so
    // renderScale is not multiplied in (see "the two ratios" in
    // shared/utils/pixel-ratio.ts).
    return (width / metersPerPixel) * resolveContentPixelRatio(this.pixelRatio);
  }

  /**
   * Generate the vertex data of a line (triangle strip)
   * Each vertex carries the information of the previous and next vertices
   */
  private generateVertices(
    lngLatCoords: LngLatCoord[],
    closed: boolean,
    distances: number[],
    elevations: readonly number[] | null,
  ): StrokeVertex[] {
    if (lngLatCoords.length < 2) return [];

    const vertices: StrokeVertex[] = [];

    const n = lngLatCoords.length;

    for (let i = 0; i < n; i++) {
      const before = i > 0 ? i - 1 : closed ? n - 2 : i;
      const after = i < n - 1 ? i + 1 : closed ? 1 : i;
      const current = lngLatCoords[i];
      const prev = lngLatCoords[before];
      const next = lngLatCoords[after];
      const elevation = elevations?.[i] ?? NO_ELEVATION;
      const prevElevation = elevations?.[before] ?? NO_ELEVATION;
      const nextElevation = elevations?.[after] ?? NO_ELEVATION;

      // The cumulative distance (for the dash pattern, CSS px)
      const cumulativeDistance = distances[i];

      // The vertex on the left side (side = +1)
      vertices.push({
        lng: current.lng,
        lat: current.lat,
        prevLng: prev.lng,
        prevLat: prev.lat,
        nextLng: next.lng,
        nextLat: next.lat,
        side: 1,
        distance: cumulativeDistance,
        elevation,
        prevElevation,
        nextElevation,
      });

      // The vertex on the right side (side = -1)
      vertices.push({
        lng: current.lng,
        lat: current.lat,
        prevLng: prev.lng,
        prevLat: prev.lat,
        nextLng: next.lng,
        nextLat: next.lat,
        side: -1,
        distance: cumulativeDistance,
        elevation,
        prevElevation,
        nextElevation,
      });
    }

    return vertices;
  }

  /**
   * Draw a line
   */
  draw(
    coords: Array<[number, number]>,
    style: StrokeStyle,
    options: StrokeOptions,
    zoom: number,
    projectionData?: ProjectionData,
  ): void {
    if (!this.program || coords.length < 2 || !projectionData) return;

    const gl = this.gl;

    // On terrain a long edge sinks into valleys, so subdivision points are inserted
    // on a grid. The outlines of the selection box and the handles pass through here
    // too, so they sit at the same elevation as the feature itself. On the globe the same
    // points keep an edge on the path the features are drawn along instead of a chord through
    // the sphere (globe-subdivision.ts).
    // On a flat map without terrain, null is returned and the coordinates are used as they are.
    //
    // This is the one place where the step is not limited to the tessellation region
    // (the intersection of the DEM atlas and the view). If it were, an edge leaving the
    // region would become "a single straight line whose elevation was only sampled at its
    // two ends", and in a tilted view the box would cut diagonally through the terrain and
    // look like a box stretching to a completely different place. This renderer draws only
    // the outlines of selection boxes and handles, which have few edges, so the cost is
    // bounded by an upper limit on the number of points rather than by a region.
    const terrainStep = getSurfaceTessellationStep(this.terrain, 'line');
    const path = terrainStep
      ? densifyPath(coords, {
          ...terrainStep,
          region: null,
          maxPoints: Math.min(terrainStep.maxPoints, UI_DENSIFY_MAX_POINTS),
        })
      : coords;

    // Convert the WGS84 coordinates into the LngLatCoord form (the Mercator conversion
    // is done in the shader)
    const lngLatCoords: LngLatCoord[] = path.map(([lng, lat]) => ({ lng, lat }));

    // Compute the center latitude (for the pixel conversion in the case of meter units)
    const centerLat = coords.reduce((sum, [, lat]) => sum + lat, 0) / coords.length;

    // Convert the line width into pixels
    const widthPixels = this.getWidthInPixels(style.width, options.widthUnit, zoom, centerLat);

    // When following the ground is requested, look up the elevation on the CPU for each
    // point of the path. It comes from the same function as hit testing (anchor
    // projection), so the drawn line and the position that can be grabbed match
    // structurally. Placing it on a single height (elevationMeters) makes only the
    // rendering shift in a tilted view, so it can no longer be grabbed
    const elevations = options.followTerrain
      ? path.map(([lng, lat]) => anchorElevationMeters(this.terrain, lng, lat))
      : null;

    const vertices = this.generateVertices(
      lngLatCoords,
      options.closed,
      strokeDashDistances(path, zoom),
      elevations,
    );
    if (vertices.length < 4) return;

    // Compute the relative coordinates on the CPU side (offset mode)
    const centerLngLat: [number, number] = this.offsetUniforms?.centerLngLat ?? [0, 0];

    const vertexData = new Float32Array(vertices.length * FLOATS_PER_VERTEX);
    for (let i = 0; i < vertices.length; i++) {
      const base = i * FLOATS_PER_VERTEX;
      // Compute the coordinates relative to the center coordinate (computed at 64-bit
      // precision and then stored as Float32)
      const posOffset = calculateLngLatOffset([vertices[i].lng, vertices[i].lat], centerLngLat);
      const prevOffset = calculateLngLatOffset(
        [vertices[i].prevLng, vertices[i].prevLat],
        centerLngLat,
      );
      const nextOffset = calculateLngLatOffset(
        [vertices[i].nextLng, vertices[i].nextLat],
        centerLngLat,
      );
      vertexData[base + 0] = posOffset[0];
      vertexData[base + 1] = posOffset[1];
      vertexData[base + 2] = prevOffset[0];
      vertexData[base + 3] = prevOffset[1];
      vertexData[base + 4] = nextOffset[0];
      vertexData[base + 5] = nextOffset[1];
      vertexData[base + 6] = vertices[i].side;
      vertexData[base + 7] = vertices[i].distance;
      vertexData[base + 8] = vertices[i].elevation;
      vertexData[base + 9] = vertices[i].prevElevation;
      vertexData[base + 10] = vertices[i].nextElevation;
    }

    // Transfer the vertex data (the VAO and the vertex buffer are reused)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertexData, gl.DYNAMIC_DRAW);
    this.ledger.record(this.vertexBuffer, STROKES_PART, 'buffer', vertexData.byteLength);
    gl.bindVertexArray(this.vao);

    this.useForm(this.program, style, widthPixels, zoom, projectionData, options.elevationMeters);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, vertices.length);

    gl.bindVertexArray(null);
  }

  /**
   * Draw a closed path (such as the outer ring of a polygon)
   */
  drawClosed(
    coords: Array<[number, number]>,
    style: StrokeStyle,
    options: Omit<StrokeOptions, 'closed'>,
    zoom: number,
    projectionData?: ProjectionData,
  ): void {
    if (coords.length < 3) return;

    // When the first and last points are the same, remove the duplicate
    let closedCoords = coords;
    const first = coords[0];
    const last = coords[coords.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) {
      closedCoords = coords.slice(0, -1);
    }

    // Draw it as a closed path
    const loopCoords = [...closedCoords, closedCoords[0]];

    this.draw(loopCoords, style, { ...options, closed: true }, zoom, projectionData);
  }

  /**
   * Dispose of the resources
   */
  dispose(): void {
    this.releasePrograms();
    if (this.vao) {
      this.ledger.release(this.vao);
      this.gl.deleteVertexArray(this.vao);
      this.vao = null;
    }
    if (this.vertexBuffer) {
      this.ledger.release(this.vertexBuffer);
      this.gl.deleteBuffer(this.vertexBuffer);
      this.vertexBuffer = null;
    }
  }
}
