// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Starts the programs a selection that moves is drawn with, before it moves
 *
 * They are the programs of the edge pass and of the gathering pass, of the frames of the rows, and
 * of the box and the handles read from the extents. None of them draws at rest, so without this
 * all of them would be built in the first frame of a drag (`shaders/program-ahead.ts`).
 */

import { deepFreeze } from '../../shared/utils/deep-freeze.js';
import type { GpuLedger, GpuObjectKind } from '../gpu-ledger.js';
import { GlStateBorrow } from '../layer/gl-state.js';
import type { PointShapeRenderer } from '../renderers/point/point-shape.js';
import { ROWS_INSTANCE_BYTES } from '../renderers/rows/rows-format.js';
import type { StrokeRenderer } from '../renderers/stroke.js';
import type { ShaderData } from '../shaders/helpers.js';
import type { ProgramAhead } from '../shaders/program-ahead.js';
import type { BulkFramesRenderer } from '../ui/bulk-frames.js';
import type { FrameExtentSource } from './extent-frames.js';
import { MOTION_EXTENTS_PART, writeExtentsState } from './extent-targets.js';

/** The renderers the programs are of */
interface MotionRenderers {
  readonly bulkFramesRenderer: BulkFramesRenderer;
  readonly strokeRenderer: StrokeRenderer;
  readonly pointShapeRenderer: PointShapeRenderer;
}

/** How a program is drawn with: what the GPU makes for a draw is made for this */
interface DrawShape {
  /** Whether it draws points (triangles otherwise) */
  readonly points: boolean;
  /** Whether it writes the depth of a target of extents (the colors of the map otherwise) */
  readonly extents: boolean;
  /** The bytes of a vertex or of an instance, and whether its attributes advance by the instance */
  readonly stride: number;
  readonly instanced: boolean;
  /** Its attributes: the location, the number of values, the offset in bytes */
  readonly attributes: ReadonlyArray<readonly [number, number, number]>;
  /** The location of the attribute that is an unsigned integer (none for -1) */
  readonly integer: number;
}

const FRAME_INSTANCE: ReadonlyArray<readonly [number, number, number]> = [
  [0, 4, 0],
  [1, 4, 16],
];
const EDGE: DrawShape = deepFreeze({
  points: true,
  extents: true,
  stride: ROWS_INSTANCE_BYTES,
  instanced: true,
  attributes: [
    [1, 1, 0],
    [2, 3, 4],
    [3, 4, 16],
  ],
  integer: 1,
});
const GATHER: DrawShape = deepFreeze({
  points: true,
  extents: true,
  stride: 32,
  instanced: true,
  attributes: FRAME_INSTANCE,
  integer: -1,
});
const FRAMES: DrawShape = deepFreeze({ ...GATHER, points: false, extents: false });
const BOX: DrawShape = deepFreeze({ ...FRAMES, stride: 0, instanced: false, attributes: [] });
const HANDLE: DrawShape = deepFreeze({ ...BOX, stride: 8, attributes: [[0, 2, 0]] });

/** The bytes of the buffer drawn from: three vertices or one instance of any of them */
const BUFFER_BYTES = 256;

/**
 * Points the samplers of unsigned integers of the program in use at a texture unit: samplers of two
 * types cannot read the same unit in a draw, and a sampler not written reads the unit 0
 */
function pointIntegerSamplers(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  unit: number,
): void {
  const count: number = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const uniform = gl.getActiveUniform(program, i);
    if (uniform?.type !== gl.UNSIGNED_INT_SAMPLER_2D) continue;
    gl.uniform1i(gl.getUniformLocation(program, uniform.name), unit);
  }
}

/**
 * Draws with a program none of whose uniforms was written. It leaves no mark: the color is
 * transparent and the picture is drawn with blending on, and the passes of the extents draw into a
 * target of their own. What it draws from and into is made for the draw and deleted after it
 */
function drawNothing(
  gl: WebGL2RenderingContext,
  ledger: GpuLedger,
  program: WebGLProgram,
  shape: DrawShape,
): void {
  const made = <T extends object>(object: T | null, kind: GpuObjectKind, bytes = 0) => {
    ledger.record(object, MOTION_EXTENTS_PART, kind, bytes);
    return object;
  };
  const borrow = new GlStateBorrow(gl, [0, 1]);
  const integers = made(gl.createTexture(), 'texture', 1);
  const buffer = made(gl.createBuffer(), 'buffer', BUFFER_BYTES);
  const vao = made(gl.createVertexArray(), 'vertex-array');
  const texture = shape.extents ? made(gl.createTexture(), 'texture', 4) : null;
  const framebuffer = shape.extents ? made(gl.createFramebuffer(), 'framebuffer') : null;
  try {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, integers);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8UI, 1, 1);
    // Whatever an extension left there may not be read by the samplers of the program
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (framebuffer) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, 1, 1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.viewport(0, 0, 1, 1);
      writeExtentsState(gl);
    }
    gl.useProgram(program);
    pointIntegerSamplers(gl, program, 1);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, BUFFER_BYTES, gl.STATIC_DRAW);
    for (const [location, size, offset] of shape.attributes) {
      gl.enableVertexAttribArray(location);
      if (location === shape.integer) {
        gl.vertexAttribIPointer(location, size, gl.UNSIGNED_INT, shape.stride, offset);
      } else {
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, shape.stride, offset);
      }
      if (shape.instanced) gl.vertexAttribDivisor(location, 1);
    }
    const mode = shape.points ? gl.POINTS : gl.TRIANGLES;
    if (shape.instanced) gl.drawArraysInstanced(mode, 0, 3, 1);
    else gl.drawArrays(mode, 0, 3);
    pointIntegerSamplers(gl, program, 0);
  } finally {
    borrow.restore();
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    for (const object of [integers, buffer, vao, texture, framebuffer]) ledger.release(object);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
    gl.deleteTexture(integers);
    gl.deleteVertexArray(vao);
    gl.deleteBuffer(buffer);
  }
}

/**
 * Starts the next of the programs not built nor started yet: one at a time, as a program takes time
 * on the side of the GPU too. Called at the end of a frame while something that can be dragged is
 * selected
 *
 * @returns Whether one was started (another frame is to start the next)
 * @internal
 */
export function startMotionProgram(
  gl: WebGL2RenderingContext,
  extents: Pick<FrameExtentSource, 'startAhead' | 'ahead'>,
  renderers: MotionRenderers,
  shaderData: ShaderData,
): boolean {
  const { bulkFramesRenderer: frames, strokeRenderer: strokes } = renderers;
  const { pointShapeRenderer: points } = renderers;
  if (
    extents.startAhead() ||
    frames.startAhead(shaderData) ||
    strokes.startBoxShader() ||
    points.startHandleShader()
  ) {
    return true;
  }
  const { edge, gather } = extents.ahead;
  const settle = (ahead: ProgramAhead, shape: DrawShape): boolean =>
    ahead.settle((program, ledger) => drawNothing(gl, ledger, program, shape));
  return (
    settle(edge, EDGE) ||
    settle(gather, GATHER) ||
    settle(frames.ahead, FRAMES) ||
    settle(strokes.ahead, BOX) ||
    settle(points.ahead, HANDLE)
  );
}
