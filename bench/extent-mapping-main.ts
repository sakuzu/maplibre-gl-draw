// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The round trip of the mapping of the extents on the GPU of the browser (not headless)
 *
 * The same offsets from A as the test of the GLSL of the extents (`extent-glsl.test.ts`, which runs
 * on SwiftShader): 0.001, 1, 30 and 720 degrees and their negatives, and -1,000 and 1,000 degrees,
 * held clamped at 720. Each is mapped in GLSL (`EXTENT_MAP_GLSL`) and written, as the passes write
 * it, as the depth of a point into one texel of a `DEPTH_COMPONENT32F` target, with one texel more
 * not written. The target is read back with `readExtentsNow`, and each value is mapped back in
 * JavaScript (`extentDegreesOf`): it must be within the step of the mapping
 * (`extentStepDegrees`) of the offset in float32, and the texel not written must read 0.
 *
 * The page runs once when it opens, on a canvas of its own (4 × 4 px, a target of 11 × 1 texels),
 * and deletes every GL object it made before it loses its context. The result is shown and kept in
 * `window.extentMappingResult` (`window.extentMappingReady` settles with it).
 *
 * The internals of the library are imported from its sources: the page is a tool of the
 * development, not a user of the interface. Vite bundles them from the sources, but the types the
 * bench is checked with are the declarations of the library, which leave out what is marked
 * `@internal`; the page reads the modules through the parts of them it uses, written here
 * ({@link ExtentModules}).
 */

import * as glsl from '../src/view/motion-extents/extent-glsl.ts';
import * as readback from '../src/view/motion-extents/extent-readback.ts';
import * as targets from '../src/view/motion-extents/extent-targets.ts';
import { createProgram } from '../src/view/shaders/helpers.ts';

/** What the page uses of the internal modules of the extents */
interface ExtentModules {
  /** The GLSL of the mapping (`extentDepth`) */
  readonly EXTENT_MAP_GLSL: string;
  /** The program that reads a depth texture back, bit for bit */
  readonly ExtentCompactor: new (
    gl: WebGL2RenderingContext,
  ) => { dispose(): void };
  /** Reads depth textures of extents at once, one array per texture */
  readExtentsNow(
    gl: WebGL2RenderingContext,
    targets: readonly { texture: WebGLTexture; width: number; height: number }[],
    compactor: unknown,
  ): Float32Array[];
  /** The greatest offset from A the mapping holds (degrees) */
  readonly EXTENT_LIMIT_DEGREES: number;
  /** The offset from A a depth stands for (degrees) */
  extentDegreesOf(depth: number): number;
  /** The step of the mapping at an offset from A (degrees) */
  extentStepDegrees(degrees: number): number;
}

const {
  EXTENT_MAP_GLSL,
  ExtentCompactor,
  readExtentsNow,
  EXTENT_LIMIT_DEGREES,
  extentDegreesOf,
  extentStepDegrees,
} = { ...glsl, ...readback, ...targets } as unknown as ExtentModules;

/** The offsets from A written (the last two past the limit, held clamped) */
const OFFSETS = [0.001, 1, 30, 720].flatMap((d) => [d, -d]).concat([-1_000, 1_000]);

/** One offset read back */
interface OffsetRead {
  readonly degrees: number;
  /** The offset in float32, clamped at the limit */
  readonly expected: number;
  readonly depth: number;
  readonly back: number;
  readonly error: number;
  readonly step: number;
  readonly ok: boolean;
}

/** What the page found */
interface ExtentMappingResult {
  readonly renderer: string;
  readonly offsets: readonly OffsetRead[];
  /** The value of the texel not written */
  readonly unwritten: number;
  readonly glErrors: readonly number[];
  readonly ok: boolean;
}

declare global {
  interface Window {
    extentMappingReady: Promise<ExtentMappingResult>;
    extentMappingResult?: ExtentMappingResult;
  }
}

const VERTEX = `#version 300 es
${EXTENT_MAP_GLSL}
uniform float u_d[16];
uniform int u_width;
void main() {
    int at = gl_VertexID;
    gl_Position = vec4((float(at) + 0.5) / float(u_width) * 2.0 - 1.0, 0.0,
        2.0 * extentDepth(u_d[at]) - 1.0, 1.0);
    gl_PointSize = 1.0;
}`;

const FRAGMENT = '#version 300 es\nprecision highp float;\nvoid main() {}';

/** The name of the GPU, when the browser tells it */
function rendererOf(gl: WebGL2RenderingContext): string {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

function run(): ExtentMappingResult {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 4;
  const gl = canvas.getContext('webgl2');
  if (!gl) throw new Error('WebGL2 is not available in the browser');
  const width = OFFSETS.length + 1;
  const program = createProgram(gl, VERTEX, FRAGMENT);
  const target = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  const compactor = new ExtentCompactor(gl);
  try {
    gl.bindTexture(gl.TEXTURE_2D, target);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, width, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, target, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('the framebuffer of the depth target is not complete');
    }
    // As the passes write the extents: the greatest depth kept, 0 where nothing was written
    gl.viewport(0, 0, width, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.GREATER);
    gl.depthMask(true);
    gl.clearDepth(0);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);
    gl.uniform1fv(gl.getUniformLocation(program, 'u_d'), OFFSETS);
    gl.uniform1i(gl.getUniformLocation(program, 'u_width'), width);
    gl.drawArrays(gl.POINTS, 0, OFFSETS.length);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const [depths] = readExtentsNow(gl, [{ texture: target, width, height: 1 }], compactor);
    const offsets = OFFSETS.map((degrees, i): OffsetRead => {
      const expected = Math.fround(
        Math.min(Math.max(degrees, -EXTENT_LIMIT_DEGREES), EXTENT_LIMIT_DEGREES),
      );
      const depth = depths[i];
      const back = extentDegreesOf(depth);
      const error = Math.abs(back - expected);
      const step = extentStepDegrees(expected);
      return { degrees, expected, depth, back, error, step, ok: depth > 0 && error <= step };
    });
    const unwritten = depths[OFFSETS.length];
    const glErrors: number[] = [];
    for (let error = gl.getError(); error !== gl.NO_ERROR; error = gl.getError()) {
      glErrors.push(error);
    }
    return {
      renderer: rendererOf(gl),
      offsets,
      unwritten,
      glErrors,
      ok: offsets.every((o) => o.ok) && unwritten === 0 && glErrors.length === 0,
    };
  } finally {
    // Leaves nothing behind on the GPU
    compactor.dispose();
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(target);
    gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/** The result as lines of text */
function describe(result: ExtentMappingResult): string {
  const lines = [
    `${result.ok ? 'OK' : 'FAILED'}: the round trip of the mapping of the extents`,
    `GPU: ${result.renderer}`,
    '',
    'offset (deg) -> back (deg), error / step',
    ...result.offsets.map(
      (o) =>
        `${o.ok ? 'ok  ' : 'BAD '}${o.degrees} -> ${o.back}, ` +
        `${o.error.toExponential(2)} / ${o.step.toExponential(2)}`,
    ),
    '',
    `texel not written: ${result.unwritten}`,
    `GL errors: ${result.glErrors.length === 0 ? 'none' : result.glErrors.join(', ')}`,
  ];
  return lines.join('\n');
}

const status = document.getElementById('status');
window.extentMappingReady = new Promise<ExtentMappingResult>((resolve, reject) => {
  try {
    const result = run();
    window.extentMappingResult = result;
    if (status) status.textContent = describe(result);
    resolve(result);
  } catch (error) {
    if (status) status.textContent = `FAILED: ${String(error)}`;
    reject(error);
  }
});
