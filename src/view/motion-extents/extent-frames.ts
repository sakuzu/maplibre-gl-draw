// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of the rows of a selection of many features drawn around the extents of the rows
 * (6.7, 6.9): the program of the frames (`ui/bulk-frames.ts`) reads the target of the extents of
 * the row group it draws (`extent-pass.ts`) for a row the edge pass wrote (a row of a set it wrote,
 * or of no set), and frames the row by the box of those extents: level for a row of a set whose
 * stack does not turn, and moved by the part after of its stack for one that does
 * (`after-motion.ts`). A row whose texels are 0 (a row without extents: no chunk drawn, a row the
 * pass does not write, a group without a target) takes the box of its instance, its corners moved
 * by the part before of its stack.
 *
 * The extents are offsets from A, the center of the camera when the pass ran. The frames are worked
 * out from C, the copy of A, by whole turns, nearest the center K of the camera of the draw, so that
 * the rows of the copy of the world drawn are near it, and the program adds C − K, made on the CPU
 * in float64, before it projects them. The target of a group is bound on a texture unit of its own before the draw of
 * the group, and nothing (no texture) for a group without one, so that the sampler never reads a
 * texture of another kind left on the unit.
 *
 * @internal
 */

import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import type { ProgramAhead } from '../shaders/program-ahead.js';
import { EXTENT_AFTER_GLSL, EXTENT_MAP_GLSL, EXTENT_READ_GLSL } from './extent-glsl.js';

/**
 * The texture unit the target of the extents of a group is bound on for the frames (the state of
 * the rows takes 1, the colors of the sets 2, the DEM atlas 6)
 *
 * @internal
 */
export const EXTENT_FRAMES_TEXTURE_UNIT = 3;

/**
 * What the frames read of the extents of the rows (`RowExtents`)
 *
 * @internal
 */
export interface FrameExtentSource {
  /** A, the center of the camera the extents were written about (null: none are written) */
  readonly anchor: readonly [number, number] | null;
  /** The sets whose rows the edge pass wrote when it ran last (bit s for set s) */
  readonly extentSets: number;
  /** The target of the extents of the rows of a group (null: none, its rows have no extents) */
  extentTextureOf(group: RowGroup): WebGLTexture | null;
  /**
   * Is told, once a frame, the west and the east of the newest box the frames hold around the rows
   * moved (null for none): the extents are written about the copy of the world nearest its middle
   * (on the copy of the center of the camera, for a box wider than 180 degrees)
   */
  noteMovedSpan(span: readonly [number, number] | null): void;
  /** Starts the next program of its passes not built nor started (false when there is none) */
  startAhead(): boolean;
  /** Those started and not drawn with yet */
  readonly ahead: { readonly edge: ProgramAhead; readonly gather: ProgramAhead };
}

/**
 * The GLSL of the frames that reads the extents of a row (after `ROW_MOTION_GLSL`):
 * `frameExtentBox(motionSet, row, box)` writes the box of a row the edge pass wrote (west, south,
 * east, north), offsets from C, and gives false for a row of a set it did not write and a row
 * without extents; `extentAfter` (`EXTENT_AFTER_GLSL`) moves an offset from C by the part after of
 * the stack of a set that turns; `u_extent_shift.xy` is C − K
 *
 * @internal
 */
export const EXTENT_FRAME_GLSL = `${EXTENT_MAP_GLSL}${EXTENT_READ_GLSL}${EXTENT_AFTER_GLSL}
// The target of the extents of the rows of the group, the sets whose rows the edge pass wrote
// (bit s for set s, bit 0 for the rows of no set), and C - K, then the turns from C to A (degrees)
uniform highp sampler2D u_extent_rows;
uniform int u_extent_sets;
uniform vec3 u_extent_shift;

bool frameExtentBox(int motionSet, int row, out vec4 box) {
    box = vec4(0.0);
    if (((u_extent_sets >> motionSet) & 1) == 0) return false;
    if (!extentRowRead(u_extent_rows, row, box)) return false;
    box.xz += u_extent_shift.z;
    return true;
}
`;

/** The locations of the uniforms of the extents in the program of the frames */
interface ExtentLocations {
  readonly rows: WebGLUniformLocation | null;
  readonly sets: WebGLUniformLocation | null;
  readonly shift: WebGLUniformLocation | null;
}

/**
 * The extents of the rows as the program of the frames reads them: the uniforms of a draw of the
 * frames and the target of each group bound before its draw
 *
 * @internal
 */
export class FrameExtents {
  private locations: ExtentLocations | null = null;
  /** The extents read by the draws of the frames under way (null: none read) */
  private source: FrameExtentSource | null = null;
  /** The texture bound on the unit for the draws under way (null: none) */
  private bound: WebGLTexture | null = null;

  /** Looks up the uniforms of a program made */
  locate(gl: WebGL2RenderingContext, program: WebGLProgram): void {
    this.locations = {
      rows: gl.getUniformLocation(program, 'u_extent_rows'),
      sets: gl.getUniformLocation(program, 'u_extent_sets'),
      shift: gl.getUniformLocation(program, 'u_extent_shift'),
    };
  }

  /** Forgets the program (it went) */
  release(): void {
    this.locations = null;
    this.source = null;
    this.bound = null;
  }

  /**
   * Writes the uniforms of the draws of the frames to come (the program in use), for the center K
   * of the camera of the draws, and leaves no texture on the unit
   *
   * @returns C, the center the frames are worked out from: the copy of A nearest K along the
   *   longitude, or K while no extents are written
   */
  begin(
    gl: WebGL2RenderingContext,
    source: FrameExtentSource | null | undefined,
    center: readonly [number, number] | null,
  ): readonly [number, number] {
    const view = center ?? [0, 0];
    const anchor = center ? (source?.anchor ?? null) : null;
    const turn = anchor ? 360 * Math.round((view[0] - anchor[0]) / 360) : 0;
    const about = anchor ? ([anchor[0] + turn, anchor[1]] as const) : view;
    const loc = this.locations;
    if (!loc) return about;
    this.source = anchor ? (source as FrameExtentSource) : null;
    if (loc.rows) gl.uniform1i(loc.rows, EXTENT_FRAMES_TEXTURE_UNIT);
    if (loc.sets) gl.uniform1i(loc.sets, this.source ? this.source.extentSets | 1 : 0);
    if (loc.shift) gl.uniform3f(loc.shift, about[0] - view[0], about[1] - view[1], -turn);
    this.bound = null;
    this.put(gl, null);
    return about;
  }

  /** Binds the target of the extents of a group on the unit before its draw (none for none) */
  bind(gl: WebGL2RenderingContext, group: RowGroup): void {
    if (!this.locations) return;
    const texture = this.source?.extentTextureOf(group) ?? null;
    if (texture === this.bound) return;
    this.bound = texture;
    this.put(gl, texture);
  }

  /** Ends the draws of the frames: the target is not left bound on the unit */
  end(gl: WebGL2RenderingContext): void {
    if (this.bound) this.put(gl, null);
    this.bound = null;
    this.source = null;
  }

  /** Binds a texture (or none) on the unit; the unit 0 is active again afterwards */
  private put(gl: WebGL2RenderingContext, texture: WebGLTexture | null): void {
    gl.activeTexture(gl.TEXTURE0 + EXTENT_FRAMES_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.activeTexture(gl.TEXTURE0);
  }
}
