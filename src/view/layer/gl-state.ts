// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The GL state of a slot
 *
 * maplibre resets the GL state between the slots, so every slot establishes the state its frame
 * assumes when it starts and hands the defaults of maplibre back when it ends. Every switch of
 * the blending, the depth test, the depth function, the depth mask and the polygon offset made
 * by the layer itself (outside the renderers) is here:
 *
 * - `applySegmentGlState` / `restoreSegmentGlState`: the start and the end of a slot
 * - `applySegmentDepthState`: the depth state of the layer rendering, set at the start of a
 *   slot and again after the drape
 * - `applyDrapeGlState`: the analytic drape (premultiplied alpha, LEQUAL, no offset)
 * - `enterSymbolGlState`: the foreground, the selection UI and the overlays (always in front)
 *
 * The record of the depth test (depth-state.ts) is updated by every switch, and the blend state
 * of the frame (blend.ts) is re-established through `restoreBlendState`.
 *
 * A pass that draws into a target of its own (the DEM atlas, the passes of the extents of the
 * rows moved) takes the GL state it changes and gives it back as it was (`GlStateBorrow`):
 * maplibre only drops its record of the state (`setDirty`) after the pass before the main one and
 * after the drawing of a slot, and does not set the state again.
 */

import type { TerrainContext, TerrainRenderState } from '../terrain/context.js';
import type { QuadDrapeFrame } from '../terrain/drape/quad.js';
import type { DrapeLight } from '../terrain/drape/renderer.js';
import { TERRAIN_DEPTH_BIAS } from '../terrain/metrics.js';
import {
  getTerrainCoarsening,
  setQuadDrapeFrame,
  setTerrainShadeLight,
  TERRAIN_ATLAS_TEXTURE_UNIT,
} from '../terrain/state.js';
import { setDepthTestEnabled, syncDepthTestEnabled } from './depth-state.js';

/** The parts of the frame that decide the GL state of a slot */
export interface SegmentGlFrame {
  readonly terrainState: TerrainRenderState;
  readonly drapeLight: DrapeLight;
  readonly wideFallback: boolean;
  readonly quadDrapeFrame: QuadDrapeFrame | null;
  readonly restoreBlendState: () => void;
}

/** Establishes the GL state this frame assumes, at the start of the drawing of a slot */
export function applySegmentGlState(
  gl: WebGL2RenderingContext,
  terrainContext: TerrainContext,
  f: SegmentGlFrame,
): void {
  // Sync the record of the depth test with the actual state of this frame (the foundation that
  // keeps the symbol rendering from asking gl.isEnabled every time; depth-state.ts)
  syncDepthTestEnabled(gl);
  // Deliver the same light as the analytic drape to the polygon fills of the vertex
  // displacement path, so that the look of a fill does not jump when the paths swap
  // (terrain/shade.ts). Without terrain it is null and there is no shading
  setTerrainShadeLight(terrainContext, f.terrainState.active ? f.drapeLight : null);
  if (f.terrainState.active && f.terrainState.atlasTexture) {
    // The DEM atlas is left bound to a dedicated texture unit (every renderer uses unit 0 for
    // its coordinate texture)
    gl.activeTexture(gl.TEXTURE0 + TERRAIN_ATLAS_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, f.terrainState.atlasTexture);
    gl.activeTexture(gl.TEXTURE0);
  }
  f.restoreBlendState();

  applySegmentDepthState(gl, terrainContext, f);
  if (f.quadDrapeFrame) {
    // The layer rendering keeps the depth test after a quad, whether or not the drape was used
    f.quadDrapeFrame.keepDepthTest = true;
    setQuadDrapeFrame(terrainContext, f.quadDrapeFrame);
  }
}

/**
 * Establishes the depth state of the layer rendering of a slot
 *
 * `applySegmentGlState` sets it at the start of a slot, and the drape of the segment, which
 * changes the depth function and the offset, hands it back with this before the layers are
 * drawn. The layers are therefore drawn in one depth state whether or not the drape was used.
 * What the drape cannot paint (the geometry being drawn, the features of extensions, the datasets
 * not handed over to it) is drawn after it by the vertex displacement path and must be hidden by the terrain in the same
 * way. Symbols switch the depth test off themselves (`drawBillboardsWithoutDepth`).
 */
export function applySegmentDepthState(
  gl: WebGL2RenderingContext,
  terrainContext: TerrainContext,
  f: Pick<SegmentGlFrame, 'terrainState' | 'wideFallback'>,
): void {
  // Depth (used only when there is terrain)
  //
  // MapLibre hands control to a '3d' CustomLayer with the depth test enabled, LEQUAL, and
  // writing allowed. The depth of the terrain mesh is written into the framebuffer of the
  // screen, so enabling the test correctly hides the features behind a mountain. Writing,
  // however, is turned off: the stacking order of core (the layer order, the selection UI in
  // front) was built on a draw order without depth, and letting our own drawings order each
  // other by depth would break it. gl.depthRange is not rewritten (MapLibre sets a narrowed
  // range shared with the terrain mesh). The depth function is set to the LEQUAL MapLibre
  // hands over, so that it is the same after the drape.
  if (f.terrainState.active && !f.wideFallback) {
    setDepthTestEnabled(gl, true);
    gl.depthMask(false);
    gl.depthFunc(gl.LEQUAL);
    // The depth bias is applied in proportion to the slope. The disagreement between the
    // terrain mesh and our own polygons is largest on a slope, so a constant lift cannot cover
    // it. The factor of polygonOffset is proportional to "the screen-space gradient of the
    // depth", which fits the shape of this problem.
    //
    // The amount is made proportional to "the coarseness of the step". A coarsely subdivided
    // polygon becomes a chord between the nodes, and on a hilltop the chord sinks below the
    // terrain. Measured, the sinking was at most 1.2 m for a step of 7.8 m, 3.7 m for 15.6 m
    // and 5.2 m for 31 m (the hills of northern Kawasaki). The coarser the step, the deeper it
    // sinks, so the bias grows by the same amount.
    const bias = TERRAIN_DEPTH_BIAS * getTerrainCoarsening(terrainContext);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(-bias, -bias);
  } else {
    setDepthTestEnabled(gl, false);
  }
}

/** Restores the GL state to the defaults of maplibre at the end of the drawing of a slot */
export function restoreSegmentGlState(gl: WebGL2RenderingContext, f: SegmentGlFrame): void {
  if (f.terrainState.active && !f.wideFallback) {
    gl.depthMask(true);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(0, 0);
  }
  // The depth function goes back to the default of maplibre (the slot drew with LEQUAL)
  gl.depthFunc(gl.LESS);
  setDepthTestEnabled(gl, true);
}

/**
 * Establishes the GL state of the analytic drape
 *
 * Composite with premultiplied alpha (the coverage is evaluated once per pixel, so an overlap
 * is never painted twice).
 *
 * What the drape draws is the ground itself. It coincides with the terrain surface of maplibre
 * at the same height, so on pixels of equal depth the winner wavers and the edges get eaten away
 * (pronounced on a shallow slope; confirmed in the field). The depth function is set to LEQUAL so
 * that equality wins, and the slope-proportional bias (which exists to fill the sinking of the
 * chords of the CPU subdivision) is not applied: the surfaces of the drape are not chords, so it
 * is not needed. The occlusion is carried by the depth test itself, so it must not be turned off.
 *
 * The depth bias (polygonOffset) is not used. The factor is proportional to the screen-space
 * gradient of the depth, so it acts too strongly on a shallow slope, and its unit depends on the
 * resolution of the depth buffer. The drape lifts its vertices ever so slightly to win instead
 * (DRAPE_LIFT_RATIO in drape/renderer.ts).
 */
export function applyDrapeGlState(gl: WebGL2RenderingContext): void {
  applyDrapeBlendState(gl);
  setDepthTestEnabled(gl, true);
  gl.depthFunc(gl.LEQUAL);
  gl.disable(gl.POLYGON_OFFSET_FILL);
}

/**
 * Goes back to the drape after an image was interleaved (the blending and the depth test; the
 * depth function and the offset were left as the drape set them)
 */
export function resumeDrapeGlState(gl: WebGL2RenderingContext): void {
  applyDrapeBlendState(gl);
  setDepthTestEnabled(gl, true);
}

/**
 * Establishes the GL state of the symbols and the UI (no depth test)
 *
 * From here on it is not "something painted onto the ground" but the symbols and the UI.
 * Points, handles and selection boxes are billboards, so with the depth in effect they disappear
 * entirely as soon as they sink a little into the ground. Measured, enabling the terrain made
 * every point invisible. Symbols are always drawn in front.
 */
export function enterSymbolGlState(gl: WebGL2RenderingContext): void {
  setDepthTestEnabled(gl, false);
}

/** Premultiplied alpha compositing of the drape */
function applyDrapeBlendState(gl: WebGL2RenderingContext): void {
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
}

/**
 * The i-th value of a state read: a list read by its index, and anything else as it is (a GL that
 * answers every query with one number, as the counting one of the tests does, is given that number
 * back)
 */
function nth<T>(value: unknown, i: number): T {
  if (value !== null && typeof value === 'object' && 'length' in value) {
    return (value as ArrayLike<T>)[i];
  }
  return value as T;
}

/**
 * Points attributes of a vertex array kept between draws at no buffer, once it was drawn: a buffer
 * an attribute names stays on the GPU after it is deleted, until the vertex array goes or the
 * attribute is pointed elsewhere. Leaves no vertex array and no `ARRAY_BUFFER` bound
 *
 * @internal
 */
export function releaseAttributes(
  gl: WebGL2RenderingContext,
  vao: WebGLVertexArrayObject | null,
  locations: readonly number[],
): void {
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  for (const location of locations) gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
}

/**
 * The GL state a pass that draws into a target of its own takes, and gives back as it was
 *
 * Taken: the read and the draw framebuffers, the viewport, the depth test, its mask, its function,
 * its clear value and its range (maplibre narrows the range of a layer of its own before the render
 * of a custom layer), the color mask, the blending, the scissor test, the culling, the stencil
 * test, the program, the vertex array, the active texture unit and the textures bound to the units
 * the pass binds. The depth test is switched back through `setDepthTestEnabled`, so that its record
 * agrees (depth-state.ts). The pixel pack buffer is always unbound when it is given back: maplibre
 * keeps no record of it, and a buffer left bound there would take the pixels of the next
 * `readPixels` of maplibre.
 *
 * Every value is read by its index, never destructured, so that a GL that answers every query with
 * one number gives it back as it was given.
 *
 * @internal
 */
export class GlStateBorrow {
  private readonly readFramebuffer: WebGLFramebuffer | null;
  private readonly drawFramebuffer: WebGLFramebuffer | null;
  private readonly viewport: unknown;
  private readonly depthTest: boolean;
  private readonly depthMask: boolean;
  private readonly depthFunc: number;
  private readonly clearDepth: number;
  private readonly depthRange: unknown;
  private readonly colorMask: unknown;
  private readonly blend: boolean;
  private readonly scissor: boolean;
  private readonly cull: boolean;
  private readonly stencil: boolean;
  private readonly program: WebGLProgram | null;
  private readonly vertexArray: WebGLVertexArrayObject | null;
  private readonly activeTexture: number;
  private readonly textures: Array<WebGLTexture | null>;

  /**
   * Takes the state
   *
   * @param units The texture units the pass binds a texture to (by their number from `TEXTURE0`)
   */
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly units: readonly number[],
  ) {
    this.readFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    this.drawFramebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    this.viewport = gl.getParameter(gl.VIEWPORT);
    this.depthTest = Boolean(gl.getParameter(gl.DEPTH_TEST));
    this.depthMask = Boolean(gl.getParameter(gl.DEPTH_WRITEMASK));
    this.depthFunc = gl.getParameter(gl.DEPTH_FUNC);
    this.clearDepth = gl.getParameter(gl.DEPTH_CLEAR_VALUE);
    this.depthRange = gl.getParameter(gl.DEPTH_RANGE);
    this.colorMask = gl.getParameter(gl.COLOR_WRITEMASK);
    this.blend = Boolean(gl.getParameter(gl.BLEND));
    this.scissor = Boolean(gl.getParameter(gl.SCISSOR_TEST));
    this.cull = Boolean(gl.getParameter(gl.CULL_FACE));
    this.stencil = Boolean(gl.getParameter(gl.STENCIL_TEST));
    this.program = gl.getParameter(gl.CURRENT_PROGRAM);
    this.vertexArray = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    this.activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
    this.textures = units.map((unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      return gl.getParameter(gl.TEXTURE_BINDING_2D);
    });
    if (units.length > 0) gl.activeTexture(this.activeTexture);
  }

  /** Gives the state back as it was taken, and unbinds the pixel pack buffer */
  restore(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.readFramebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.drawFramebuffer);
    const viewport = this.viewport;
    gl.viewport(nth(viewport, 0), nth(viewport, 1), nth(viewport, 2), nth(viewport, 3));
    setDepthTestEnabled(gl, this.depthTest);
    gl.depthMask(this.depthMask);
    gl.depthFunc(this.depthFunc);
    gl.clearDepth(this.clearDepth);
    const range = this.depthRange;
    gl.depthRange(nth(range, 0), nth(range, 1));
    const mask = this.colorMask;
    gl.colorMask(nth(mask, 0), nth(mask, 1), nth(mask, 2), nth(mask, 3));
    switchCapability(gl, gl.BLEND, this.blend);
    switchCapability(gl, gl.SCISSOR_TEST, this.scissor);
    switchCapability(gl, gl.CULL_FACE, this.cull);
    switchCapability(gl, gl.STENCIL_TEST, this.stencil);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vertexArray);
    this.units.forEach((unit, i) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, this.textures[i]);
    });
    gl.activeTexture(this.activeTexture);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }
}

/** Switches a capability of GL on or off */
function switchCapability(gl: WebGL2RenderingContext, capability: number, on: boolean): void {
  if (on) gl.enable(capability);
  else gl.disable(capability);
}
