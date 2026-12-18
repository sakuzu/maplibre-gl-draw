// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Reading the extents of the rows moved back from the GPU
 *
 * A depth texture cannot be read with `readPixels`, so its texels are first drawn into an RGBA8
 * target (the compacting pass, `ExtentCompactor`): each float32 into one RGBA8 texel, bit for bit,
 * its lowest byte in the red. Its pixels are then read as the float32 they hold.
 *
 * `readExtentsNow` reads targets at once, for the tests that run on a real WebGL2: it compacts each
 * target into an RGBA8 target of its own, reads it with `readPixels` (no pixel pack buffer, no
 * fence), and deletes it. The drawing does not read the extents this way.
 */

import { GpuLedger, giveStorage, textureBytes } from '../gpu-ledger.js';
import { setDepthTestEnabled } from '../layer/depth-state.js';
import { GlStateBorrow } from '../layer/gl-state.js';
import { createProgram } from '../shaders/helpers.js';
import { MOTION_EXTENTS_PART } from './extent-targets.js';

/**
 * The compacting pass draws one triangle over its target, with no vertex array: the corners come
 * from the number of the vertex
 */
const COMPACT_VERTEX_SOURCE = `#version 300 es
void main() {
    vec2 corner = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0);
    gl_Position = vec4(corner, 0.0, 1.0);
}`;

/** Each texel of the depth texture into the texel at the same place, its bits as four bytes */
const COMPACT_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_extents;
out vec4 fragColor;
void main() {
    uint bits = floatBitsToUint(texelFetch(u_extents, ivec2(gl_FragCoord.xy), 0).r);
    uvec4 bytes = uvec4(bits, bits >> 8u, bits >> 16u, bits >> 24u) & 255u;
    fragColor = vec4(bytes) / 255.0;
}`;

/**
 * A depth texture of extents to read
 *
 * @internal
 */
export interface ExtentTargetView {
  readonly texture: WebGLTexture;
  readonly width: number;
  readonly height: number;
}

/**
 * The program of the compacting pass: it draws the texels of a depth texture, bit for bit, into
 * an RGBA8 target of the same size
 *
 * @internal
 */
export class ExtentCompactor {
  private program: WebGLProgram | null = null;
  private sourceLoc: WebGLUniformLocation | null = null;

  /**
   * @param ledger Where the program, and the targets `readExtentsNow` makes, are recorded
   */
  constructor(
    private readonly gl: WebGL2RenderingContext,
    readonly ledger: GpuLedger = new GpuLedger(),
  ) {}

  /** Builds the program once (false when it cannot be built) */
  ensureProgram(): boolean {
    if (this.program) return true;
    try {
      this.program = createProgram(this.gl, COMPACT_VERTEX_SOURCE, COMPACT_FRAGMENT_SOURCE);
    } catch {
      return false;
    }
    this.ledger.record(this.program, MOTION_EXTENTS_PART, 'program');
    this.sourceLoc = this.gl.getUniformLocation(this.program, 'u_extents');
    return true;
  }

  /**
   * Draws the texels of a depth texture into the RGBA8 target of the draw framebuffer, from its
   * origin. The program must be built; the viewport, the masks and the capabilities are the
   * caller's, and the source is bound to texture unit 0
   */
  compact(source: WebGLTexture): void {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, source);
    gl.uniform1i(this.sourceLoc, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Deletes the program */
  dispose(): void {
    if (!this.program) return;
    this.ledger.release(this.program);
    this.gl.deleteProgram(this.program);
    this.program = null;
    this.sourceLoc = null;
  }
}

/**
 * Reads depth textures of extents at once: the value of each texel, line by line from the line 0,
 * one array per texture. For the tests on a real WebGL2 only
 *
 * Each texture is compacted into an RGBA8 target of its size, recorded in the ledger of the
 * compactor while it is held and deleted before the next. The GL state is given back as it was.
 *
 * @throws when the program of the compacting pass cannot be built
 * @internal
 */
export function readExtentsNow(
  gl: WebGL2RenderingContext,
  targets: readonly ExtentTargetView[],
  compactor: ExtentCompactor,
): Float32Array[] {
  if (!compactor.ensureProgram()) {
    throw new Error('The compacting pass of the extents did not build');
  }
  const borrowed = new GlStateBorrow(gl, [0]);
  try {
    return targets.map((target) => readOne(gl, target, compactor));
  } finally {
    borrowed.restore();
  }
}

/** Compacts one texture into an RGBA8 target of its own, reads it, and deletes the target */
function readOne(
  gl: WebGL2RenderingContext,
  target: ExtentTargetView,
  compactor: ExtentCompactor,
): Float32Array {
  const { width, height } = target;
  const ledger = compactor.ledger;
  const texture = gl.createTexture();
  ledger.record(texture, MOTION_EXTENTS_PART, 'texture');
  const framebuffer = gl.createFramebuffer();
  ledger.record(framebuffer, MOTION_EXTENTS_PART, 'framebuffer');
  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (texture) {
      giveStorage(gl, ledger, texture, () =>
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height),
      );
    }
    ledger.record(texture, MOTION_EXTENTS_PART, 'texture', textureBytes(width, height, 4));
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.viewport(0, 0, width, height);
    setDepthTestEnabled(gl, false);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.STENCIL_TEST);
    gl.colorMask(true, true, true, true);
    compactor.compact(target.texture);
    const bytes = new Uint8Array(width * height * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    const view = new DataView(bytes.buffer);
    const values = new Float32Array(width * height);
    for (let i = 0; i < values.length; i++) values[i] = view.getFloat32(i * 4, true);
    return values;
  } finally {
    ledger.release(framebuffer);
    gl.deleteFramebuffer(framebuffer);
    ledger.release(texture);
    gl.deleteTexture(texture);
  }
}
