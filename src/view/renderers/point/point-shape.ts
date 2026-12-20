// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * PointShapeRenderer
 *
 * A renderer that draws a point as a shape of a fixed size in screen pixels.
 * The Mercator-to-clip-space conversion is done on the GPU (using MapLibre's projectTile)
 *
 * Its program has a second form, made when it is first drawn with: a handle of the box of an
 * aggregate a sketch moves, whose position the vertex shader reads from the target of the
 * aggregates (`drawHandle`, `motion-extents/aggregate-box.ts`).
 */

import type { Map as MapLibreMap, ProjectionData } from 'maplibre-gl';
import { RENDERING_DEFAULTS } from '../../../shared/math/index.js';
import type { PointShape, PointStyle } from '../../../shared/types/style.js';
import type { PixelRatioInput } from '../../../shared/utils/pixel-ratio.js';
import { resolvePixelRatio } from '../../../shared/utils/pixel-ratio.js';
import { BufferCache } from '../../cache/buffer.js';
import { GpuLedger } from '../../gpu-ledger.js';
import {
  AGGREGATE_BOX_GLSL,
  type AggregateBox,
  type AggregateBoxSizes,
  AggregateBoxUniforms,
  type BoxPlace,
  PLACED_HANDLE,
} from '../../motion-extents/aggregate-box.js';
import type { OffsetUniforms, ShaderData } from '../../shaders/helpers.js';
import {
  calculateLngLatOffset,
  createProgram,
  getProjectionTransitionUniform,
  OFFSET_MODE_GLSL,
} from '../../shaders/helpers.js';
import { ProgramAhead } from '../../shaders/program-ahead.js';
import { ProjectionUniformManager } from '../../shaders/projection.js';
import { anchorElevationMeters } from '../../terrain/anchor.js';
import { TerrainContext } from '../../terrain/context.js';
import { ROW_HIDDEN_POSITION_GLSL } from '../row-state.js';
import { drawBillboardsWithoutDepth } from './billboard-depth.js';
import { samplePointShapeRings } from './point-sdf.js';

// The style types are defined in shared/ so that the configuration in shared/config can use them
export type { Color, PointShape, PointStyle } from '../../../shared/types/style.js';

/** Vertex data */
interface ShapeVertex {
  x: number;
  y: number;
}

// Number of segments that approximate a circle
const CIRCLE_SEGMENTS = RENDERING_DEFAULTS.CIRCLE_SEGMENTS;

/** The part this renderer records what it holds on the GPU under */
const POINT_SHAPES_PART = 'pointShapes';

/**
 * Generates the vertices of a normalized circle (for TRIANGLE_FAN)
 * A shape centered at (0,0) with radius 1
 */
function generateNormalizedCircleVertices(segments: number): ShapeVertex[] {
  const vertices: ShapeVertex[] = [];

  // Center point
  vertices.push({ x: 0, y: 0 });

  // Points on the outer edge
  for (let i = 0; i <= segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    vertices.push({
      x: Math.cos(angle),
      y: Math.sin(angle),
    });
  }

  return vertices;
}

/**
 * Generates the stroke vertices of a normalized circle (for TRIANGLE_STRIP)
 * Uses an inner radius and an outer radius
 */
function generateNormalizedCircleStrokeVertices(
  innerRadius: number,
  outerRadius: number,
  segments: number,
): ShapeVertex[] {
  const vertices: ShapeVertex[] = [];

  for (let i = 0; i <= segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    // Outside
    vertices.push({
      x: cos * outerRadius,
      y: sin * outerRadius,
    });

    // Inside
    vertices.push({
      x: cos * innerRadius,
      y: sin * innerRadius,
    });
  }

  return vertices;
}

/**
 * Generates the vertices of a normalized square (for TRIANGLE_FAN)
 */
function generateNormalizedSquareVertices(): ShapeVertex[] {
  return [
    { x: 0, y: 0 }, // center
    { x: -1, y: -1 }, // top-left
    { x: 1, y: -1 }, // top-right
    { x: 1, y: 1 }, // bottom-right
    { x: -1, y: 1 }, // bottom-left
    { x: -1, y: -1 }, // top-left (closing)
  ];
}

/**
 * Generates the stroke vertices of a normalized square
 */
function generateNormalizedSquareStrokeVertices(
  innerRadius: number,
  outerRadius: number,
): ShapeVertex[] {
  const vertices: ShapeVertex[] = [];

  const corners = [
    { x: -1, y: -1 }, // top-left
    { x: 1, y: -1 }, // top-right
    { x: 1, y: 1 }, // bottom-right
    { x: -1, y: 1 }, // bottom-left
  ];

  for (let i = 0; i <= 4; i++) {
    const corner = corners[i % 4];
    vertices.push({ x: corner.x * outerRadius, y: corner.y * outerRadius });
    vertices.push({ x: corner.x * innerRadius, y: corner.y * innerRadius });
  }

  return vertices;
}

/**
 * Generates the fill vertices of a shape normalized to the radius 1 (for TRIANGLE_FAN)
 *
 * The circle and the square fill the radius. The triangle and the star are inscribed in the
 * outer edge (`outerRatio`) and fill the inside of the stroke band, the same boundaries the
 * instanced renderer draws with its distance function. `'icon'` is drawn as a circle.
 */
function generateFillVertices(shape: PointShape, outerRatio: number): ShapeVertex[] {
  switch (shape) {
    case 'square':
      return generateNormalizedSquareVertices();
    case 'triangle':
    case 'star': {
      const { inner } = samplePointShapeRings(shape, outerRatio, outerRatio - 1);
      const ring = inner.map(([x, y]) => ({ x, y }));
      return [{ x: 0, y: 0 }, ...ring, ring[0]];
    }
    default:
      return generateNormalizedCircleVertices(CIRCLE_SEGMENTS);
  }
}

/**
 * Generates the stroke vertices of a shape normalized to the radius 1 (for TRIANGLE_STRIP)
 *
 * The stroke is the band between the radius and the outer edge (`outerRatio`); for the triangle
 * and the star, the band of the stroke width inside the outer edge.
 */
function generateStrokeVertices(shape: PointShape, outerRatio: number): ShapeVertex[] {
  switch (shape) {
    case 'square':
      return generateNormalizedSquareStrokeVertices(1, outerRatio);
    case 'triangle':
    case 'star': {
      const rings = samplePointShapeRings(shape, outerRatio, outerRatio - 1);
      const vertices: ShapeVertex[] = [];
      for (let i = 0; i <= rings.outer.length; i++) {
        const j = i % rings.outer.length;
        vertices.push({ x: rings.outer[j][0], y: rings.outer[j][1] });
        vertices.push({ x: rings.inner[j][0], y: rings.inner[j][1] });
      }
      return vertices;
    }
    default:
      return generateNormalizedCircleStrokeVertices(1, outerRatio, CIRCLE_SEGMENTS);
  }
}

/** The GLSL of the position of a point given: from the center of the camera, with its elevation */
const POINT_POSITION_GLSL = `uniform vec2 u_point_offset;
uniform vec2 u_size_clip;
// Ground elevation of the anchor (meters). It comes from the same source as hit testing (CPU)
uniform float u_anchor_elevation_m;`;

/** The GLSL of the position of a handle of the box of an aggregate, in place of those uniforms */
const HANDLE_POSITION_GLSL = `${AGGREGATE_BOX_GLSL}
uniform vec2 u_size_clip;
uniform int u_box_handle;
uniform vec4 u_box_place;
vec2 u_point_offset = vec2(0.0);
float u_anchor_elevation_m = 0.0;`;

/** The GLSL that reads that position at the start of `main` */
const HANDLE_POSITION_MAIN_GLSL = `    if (!aggregateBoxRead()) {
        gl_Position = ${ROW_HIDDEN_POSITION_GLSL};
        return;
    }
    u_point_offset = u_box_handle == ${PLACED_HANDLE}
        ? aggregateBoxPlace(u_box_place)
        : aggregateBoxHandle(u_box_handle);
    u_anchor_elevation_m = aggregateBoxElevation(u_point_offset);
`;

/** A form of the program: its projection and the locations of its uniforms */
interface ShapeProgram {
  readonly program: WebGLProgram;
  readonly projection: ProjectionUniformManager;
  readonly color: WebGLUniformLocation | null;
  readonly pointOffset: WebGLUniformLocation | null;
  /** The ground elevation of the anchor (meters) */
  readonly anchorElevation: WebGLUniformLocation | null;
  readonly sizeClip: WebGLUniformLocation | null;
}

/** The form of the program that draws a handle of the box of an aggregate */
interface HandleProgram extends ShapeProgram {
  readonly box: AggregateBoxUniforms;
  readonly handle: WebGLUniformLocation | null;
  readonly place: WebGLUniformLocation | null;
}

/** Packs vertices into an interleaved Float32Array (x, y) */
function toVertexData(vertices: ShapeVertex[]): Float32Array {
  const data = new Float32Array(vertices.length * 2);
  for (let i = 0; i < vertices.length; i++) {
    data[i * 2] = vertices[i].x;
    data[i * 2 + 1] = vertices[i].y;
  }
  return data;
}

/**
 * The point renderer core uses for point markers (circles, squares, triangles and stars; the
 * shape `'icon'` is drawn as a circle), shared with custom feature renderers.
 *
 * Draws a billboard of a size in CSS px at a `[lng, lat]` position in degrees, converting to
 * clip space on the GPU. Call `ensureShader`, `setOffsetUniforms` and `setProjectionData`
 * before drawing.
 */
export class PointShapeRenderer {
  private gl: WebGL2RenderingContext;
  private program: ShapeProgram | null = null;
  /** The form that draws the handles of the box of an aggregate (null until it is first drawn with) */
  private handleProgram: HandleProgram | null = null;
  /** Whether that form did not build for the variant (it is not tried again) */
  private handleBroken = false;
  /**
   * That form, started before it is first drawn with
   *
   * @internal
   */
  readonly ahead: ProgramAhead;
  private shaderData: ShaderData | null = null;
  private variantName = '';
  private bufferCache: BufferCache;

  // ProjectionData
  private projectionData: ProjectionData | null = null;

  // Stores the uniforms for the offset mode
  private offsetUniforms: OffsetUniforms | null = null;

  /** Injected device pixel ratio (when not injected, it is read from window each time) */
  private pixelRatio: PixelRatioInput | undefined;
  /** The terrain state of the draw instance this renderer belongs to */
  private readonly terrain: TerrainContext;
  /** Where what this renderer holds on the GPU is recorded */
  private readonly ledger: GpuLedger;

  constructor(
    _map: MapLibreMap,
    gl: WebGL2RenderingContext,
    pixelRatio?: PixelRatioInput,
    terrain: TerrainContext = new TerrainContext(),
    ledger: GpuLedger = new GpuLedger(),
  ) {
    this.gl = gl;
    this.pixelRatio = pixelRatio;
    this.terrain = terrain;
    this.ledger = ledger;
    this.ahead = new ProgramAhead(gl, ledger, POINT_SHAPES_PART);
    this.bufferCache = new BufferCache(gl, { ledger, part: POINT_SHAPES_PART });
  }

  /**
   * Ensures the shader exists (recreating it when necessary)
   */
  ensureShader(shaderData: ShaderData): void {
    if (this.variantName === shaderData.variantName) return;
    this.releasePrograms();
    this.program = this.createShaderProgram(shaderData);
    this.variantName = shaderData.variantName;
    this.shaderData = shaderData;
  }

  /**
   * Starts to build the form of the program that draws the handles of the box of an aggregate,
   * before it is drawn with (false when there is nothing to start)
   *
   * @internal
   */
  startHandleShader(): boolean {
    const { shaderData } = this;
    if (!shaderData || this.handleProgram || this.handleBroken) return false;
    return this.ahead.start(shaderData.variantName, () => this.sourcesOf(shaderData, true));
  }

  /**
   * Ensures the form of the program that draws the handles of the box of an aggregate exists
   *
   * @returns Whether a handle can be drawn with it
   * @internal
   */
  ensureHandleShader(): boolean {
    if (this.handleProgram) return true;
    const gl = this.gl;
    const shaderData = this.shaderData;
    if (!shaderData || this.handleBroken) return false;
    try {
      const form = this.createShaderProgram(shaderData, true);
      this.handleProgram = {
        ...form,
        box: new AggregateBoxUniforms(gl, form.program),
        handle: gl.getUniformLocation(form.program, 'u_box_handle'),
        place: gl.getUniformLocation(form.program, 'u_box_place'),
      };
    } catch (error) {
      this.handleBroken = true;
      console.warn('The handles of a selection that moves are drawn where the CPU reads:', error);
    }
    return this.handleProgram !== null;
  }

  /** Deletes both forms of the program */
  private releasePrograms(): void {
    this.ahead.drop();
    for (const form of [this.program, this.handleProgram]) {
      if (!form) continue;
      this.ledger.release(form.program);
      this.gl.deleteProgram(form.program);
    }
    this.program = null;
    this.handleProgram = null;
    this.handleBroken = false;
  }

  /**
   * Sets the uniforms for the offset mode
   */
  setOffsetUniforms(uniforms: OffsetUniforms): void {
    this.offsetUniforms = uniforms;
  }

  /**
   * The sources of the shader program (offset mode)
   *
   * @param handle Whether the point is a handle of the box of an aggregate: its position is read
   *   from the target of the aggregates in place of the uniform
   */
  private sourcesOf(
    { vertexShaderPrelude: prelude, define }: ShaderData,
    handle: boolean,
  ): { vertex: string; fragment: string } {
    const projTransitionUniform = getProjectionTransitionUniform(prelude);
    // Vertex shader:
    // - a_offset: the normalized offset (a vertex of the shape)
    // - u_point_offset: the relative coordinates of the point (the offset from the center,
    //   computed with 64-bit precision on the CPU side)
    // - u_size_clip: the size in clip space
    const vertexSource = `#version 300 es
${prelude}
${define}
${projTransitionUniform}${OFFSET_MODE_GLSL}
in vec2 a_offset;
${handle ? HANDLE_POSITION_GLSL : POINT_POSITION_GLSL}
void main() {
${handle ? HANDLE_POSITION_MAIN_GLSL : ''}    // The elevation is not sampled from the DEM atlas; the value passed by the CPU is used as is
    // (two sources make the drawn position and the hit area disagree)
    g_anchor_elevation_m = u_anchor_elevation_m;
    g_anchor_elevation_on = 1.0;

    // Offset mode: uses the relative coordinates computed with 64-bit precision on the CPU side
    vec4 centerClip = project_position_to_clipspace_from_offset(u_point_offset, u_projection_matrix);

    // Convert to NDC coordinates and then apply the offset
    vec3 centerNDC = centerClip.xyz / centerClip.w;

    // Scale the offset by the size in clip space (applied in NDC space)
    vec2 offsetNDC = a_offset * u_size_clip;

    // Center + offset (in NDC space, w=1)
    gl_Position = vec4(centerNDC.xy + offsetNDC, centerNDC.z, 1.0);
}`;

    const fragmentSource = `#version 300 es
precision highp float;
uniform vec4 u_color;
out vec4 fragColor;
void main() {
    fragColor = u_color;
}`;

    return { vertex: vertexSource, fragment: fragmentSource };
  }

  /**
   * Creates the shader program from its sources (`sourcesOf`)
   */
  private createShaderProgram(shaderData: ShaderData, handle = false): ShapeProgram {
    const gl = this.gl;
    const { vertex, fragment } = this.sourcesOf(shaderData, handle);
    const started = handle ? this.ahead.take(vertex, fragment) : null;
    const program = started ?? createProgram(gl, vertex, fragment);
    this.ledger.record(program, POINT_SHAPES_PART, 'program');
    const projection = new ProjectionUniformManager(gl).useTerrainState(this.terrain);
    projection.getLocations(program);
    const at = (name: string) => gl.getUniformLocation(program, name);
    return {
      program,
      projection,
      color: at('u_color'),
      pointOffset: at('u_point_offset'),
      anchorElevation: at('u_anchor_elevation_m'),
      sizeClip: at('u_size_clip'),
    };
  }

  /**
   * Converts a size in pixels to a size in clip space
   *
   * CSS pixels are converted to device pixels first, and then to clip space. The viewport covers
   * the drawing buffer (in device pixels), so the pixel ratio has to be taken into account.
   */
  private pixelsToClipSize(pixels: number): { x: number; y: number } {
    // Convert CSS pixels to device pixels
    const dpr = resolvePixelRatio(this.pixelRatio);
    const physicalPixels = pixels * dpr;
    // Convert device pixels to clip space (the drawing buffer is what the viewport covers)
    return {
      x: (physicalPixels / this.gl.drawingBufferWidth) * 2,
      y: (physicalPixels / this.gl.drawingBufferHeight) * 2,
    };
  }

  /**
   * Sets the ProjectionData
   */
  setProjectionData(projectionData: ProjectionData): void {
    this.projectionData = projectionData;
  }

  /**
   * Draws a point
   * @param coord The coordinates [lng, lat]
   * @param style The point style
   * @param zoom The current zoom level
   * @param featureId The feature ID (optional)
   */
  draw(
    coord: [number, number],
    style: PointStyle,
    zoom: number,
    featureId?: string,
    /**
     * The elevation to place it at (meters). When omitted, the ground elevation is used
     *
     * The four corners of the selection box and the rotation handle are placed at the same
     * single height as the box. Picking up the ground height for each of them makes them look as
     * if they float above or sink below the box (billboard).
     */
    elevationMeters?: number,
  ): void {
    if (!this.program || !this.projectionData) return;

    const gl = this.gl;
    const [lng, lat] = coord;

    gl.useProgram(this.program.program);

    // Set the projection uniforms (supporting the offset mode and the globe mode)
    this.program.projection.setUniforms(this.projectionData, zoom, this.offsetUniforms);

    // Compute the relative coordinates on the CPU side (offset mode: 64-bit precision)
    const centerLngLat: [number, number] = this.offsetUniforms?.centerLngLat ?? [0, 0];
    const pointOffset = calculateLngLatOffset([lng, lat], centerLngLat);

    // Set the relative coordinates
    if (this.program.pointOffset) {
      gl.uniform2f(this.program.pointOffset, pointOffset[0], pointOffset[1]);
    }

    // Ground elevation of the anchor. It is taken from the same function that hit testing
    // (createCoordinateTransform) goes through, so the drawn position and the hit area match
    // structurally. When terrain is disabled it returns 0, giving the same result as before
    // terrain was introduced.
    if (this.program.anchorElevation) {
      gl.uniform1f(
        this.program.anchorElevation,
        elevationMeters ?? anchorElevationMeters(this.terrain, lng, lat),
      );
    }

    this.drawShape(this.program, style, featureId);
  }

  /**
   * Draws a handle of the box of an aggregate a sketch moves, its position read from the target of
   * the aggregates: 0 to 3 the corners of the box with its margin (from the top left, clockwise),
   * `ROTATE_HANDLE` the rotate handle, or a place of the box (`boxPlaceOf`). It is drawn as `draw`
   * draws the handle at that position
   *
   * @returns Whether it is drawn (false when that form of the program cannot be made: the handle is
   *   then drawn from the CPU)
   * @internal
   */
  drawHandle(
    box: AggregateBox,
    handle: number | BoxPlace,
    sizes: AggregateBoxSizes,
    style: PointStyle,
    zoom: number,
  ): boolean {
    if (!this.projectionData || !this.ensureHandleShader()) return false;
    const gl = this.gl;
    const form = this.handleProgram as HandleProgram;
    gl.useProgram(form.program);
    form.projection.setUniforms(this.projectionData, zoom, this.offsetUniforms);
    form.box.begin(box, sizes, this.offsetUniforms?.centerLngLat ?? [0, 0]);
    const place = typeof handle === 'number' ? null : handle;
    if (form.handle) gl.uniform1i(form.handle, place ? PLACED_HANDLE : (handle as number));
    if (form.place && place) gl.uniform4f(form.place, ...place);
    this.drawShape(form, style);
    form.box.end();
    return true;
  }

  /** Draws the fill and the stroke of a shape with the form of the program in use */
  private drawShape(form: ShapeProgram, style: PointStyle, featureId?: string): void {
    // Convert the size to clip space
    const radiusClip = this.pixelsToClipSize(style.size / 2);
    // Ratio of the outer edge (radius + stroke width) to the radius. The vertices are normalized
    // to the radius, and the outer edge is the circumradius of the shape
    const radiusPx = style.size / 2;
    const outerRatio = radiusPx > 0 ? (radiusPx + Math.max(0, style.strokeWidth)) / radiusPx : 1;

    // Billboards are drawn without the depth test (see the note in billboard-depth.ts). A
    // hand-drawn Point can arrive here through a FeatureTypeRenderer, so wrapping only the
    // instanced side would leave the points of this path as half circles.
    drawBillboardsWithoutDepth(this.gl, () => {
      // Draw the fill
      if (style.fillOpacity > 0) {
        this.drawFill(form, radiusClip.x, radiusClip.y, outerRatio, style, featureId);
      }

      // Draw the stroke
      if (style.strokeOpacity > 0 && style.strokeWidth > 0) {
        this.drawStroke(form, radiusClip.x, radiusClip.y, outerRatio, style, featureId);
      }
    });
  }

  /**
   * Draws the fill
   * The shape geometry is normalized, so it can be cached by shape type (and, for the triangle
   * and the star, whose fill is the inside of the stroke band, by the outer ratio)
   */
  private drawFill(
    form: ShapeProgram,
    radiusX: number,
    radiusY: number,
    outerRatio: number,
    style: PointStyle,
    featureId?: string,
  ): void {
    const gl = this.gl;

    // Set the size
    if (form.sizeClip) {
      gl.uniform2f(form.sizeClip, radiusX, radiusY);
    }

    // Set the color
    const color = [
      style.fillColor[0],
      style.fillColor[1],
      style.fillColor[2],
      style.fillColor[3] * style.fillOpacity,
    ];
    if (form.color) {
      gl.uniform4fv(form.color, color);
    }

    const insetShape = style.shape === 'triangle' || style.shape === 'star';
    const outerRatioKey = Math.round(outerRatio * 100);
    // Cache key: the shape type only (the shape is normalized, so it does not depend on the
    // position or the size), plus the outer ratio for the shapes whose fill depends on it
    const geometryHash = insetShape ? `${style.shape}:${outerRatioKey}` : style.shape;
    const cacheKey = featureId ? `point:fill:${geometryHash}` : null;

    this.drawShapeGeometry(
      cacheKey,
      geometryHash,
      gl.TRIANGLE_FAN,
      (ratio) => generateFillVertices(style.shape, ratio),
      featureId ? outerRatioKey / 100 : outerRatio,
    );
  }

  /**
   * Draws the stroke
   * The stroke geometry depends on outerRatio, so it is cached by shape type + outerRatio
   */
  private drawStroke(
    form: ShapeProgram,
    radiusX: number,
    radiusY: number,
    outerRatio: number,
    style: PointStyle,
    featureId?: string,
  ): void {
    const gl = this.gl;

    // Set the size (uses the same radius as the fill)
    if (form.sizeClip) {
      gl.uniform2f(form.sizeClip, radiusX, radiusY);
    }

    // Set the color
    const color = [
      style.strokeColor[0],
      style.strokeColor[1],
      style.strokeColor[2],
      style.strokeColor[3] * style.strokeOpacity,
    ];
    if (form.color) {
      gl.uniform4fv(form.color, color);
    }

    // Cache key: the shape type + outerRatio (rounded to two decimal places)
    const outerRatioKey = Math.round(outerRatio * 100);
    const geometryHash = `${style.shape}:${outerRatioKey}`;
    const cacheKey = featureId ? `point:stroke:${geometryHash}` : null;

    this.drawShapeGeometry(
      cacheKey,
      geometryHash,
      gl.TRIANGLE_STRIP,
      (ratio) => generateStrokeVertices(style.shape, ratio),
      featureId ? outerRatioKey / 100 : outerRatio,
    );
  }

  /**
   * Draws normalized shape vertices, through the buffer cache when a cache key is given and with
   * a transient buffer otherwise
   */
  private drawShapeGeometry(
    cacheKey: string | null,
    geometryHash: string,
    drawMode: number,
    build: (outerRatio: number) => ShapeVertex[],
    outerRatio: number,
  ): void {
    const gl = this.gl;

    if (cacheKey) {
      const geometry = this.bufferCache.getOrCreate(cacheKey, geometryHash, () => {
        const vertices = build(outerRatio);
        return {
          vertices: toVertexData(vertices),
          vertexCount: vertices.length,
          drawMode,
          stride: 8,
          attributes: [{ index: 0, size: 2, offset: 0 }],
        };
      });
      if (!geometry) return;

      gl.bindVertexArray(geometry.vao);
      gl.drawArrays(geometry.drawMode, 0, geometry.vertexCount);
      gl.bindVertexArray(null);
      return;
    }

    // No cache (a transient draw), within the ceiling of the part with what the cache holds
    const vertices = build(outerRatio);
    const data = toVertexData(vertices);
    if (!this.bufferCache.makeRoom(data.byteLength)) return;
    const ledger = this.ledger;
    const vao = gl.createVertexArray();
    ledger.record(vao, POINT_SHAPES_PART, 'vertex-array');
    gl.bindVertexArray(vao);

    const buffer = gl.createBuffer();
    ledger.record(buffer, POINT_SHAPES_PART, 'buffer');
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    ledger.record(buffer, POINT_SHAPES_PART, 'buffer', data.byteLength);

    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.drawArrays(drawMode, 0, vertices.length);

    gl.bindVertexArray(null);
    ledger.release(buffer);
    ledger.release(vao);
    gl.deleteBuffer(buffer);
    gl.deleteVertexArray(vao);
  }

  /**
   * Disposes of the resources
   *
   * @internal
   */
  dispose(): void {
    this.releasePrograms();
    this.bufferCache.dispose();
  }
}
