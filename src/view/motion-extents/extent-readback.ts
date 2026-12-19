// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Reading the extents of the rows moved back from the GPU
 *
 * A depth texture cannot be read with `readPixels`, so its texels are first drawn into an RGBA8
 * target (the compacting pass, `ExtentCompactor`): each float32 into one RGBA8 texel, bit for bit,
 * its lowest byte in the red. Its pixels are then read as the float32 they hold.
 *
 * The CPU reads the target of the aggregates alone (`ExtentReadback`), and never waits for the GPU:
 * the target is packed in the frame that gathered it, its pixels are copied into a pixel pack buffer
 * behind a fence, and the buffer is read in the first of the next frames the fence is found passed
 * in (`GlExtentReadback`). One reading is under way at a time. What was gathered meanwhile is read
 * next, from the packing on: the target of the aggregates holds it already.
 *
 * `readExtentsNow` reads targets at once, for the tests that run on a real WebGL2: it compacts each
 * target into an RGBA8 target of its own, reads it with `readPixels` (no pixel pack buffer, no
 * fence), and deletes it. The drawing does not read the extents this way.
 */

import { GpuLedger, giveStorage, textureBytes } from '../gpu-ledger.js';
import { setDepthTestEnabled } from '../layer/depth-state.js';
import { GlStateBorrow } from '../layer/gl-state.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import { createProgram } from '../shaders/helpers.js';
import type { GatherAggregate, GatherPlan } from './extent-gather.js';
import type { ExtentSetParts } from './extent-motions.js';
import {
  AGGREGATE_TARGET_LINES,
  AGGREGATE_TARGET_WIDTH,
  EXTENT_SIDE,
  type ExtentPassCounts,
  extentDegreesOf,
  extentMissing,
  MOTION_AGGREGATES_PART,
  MOTION_EXTENTS_PART,
} from './extent-targets.js';
import type { GatheredSelection, GatheredSet, GatherSource } from './gather-source.js';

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
  const { ledger } = compactor;
  const packed = makePacked(gl, ledger, MOTION_EXTENTS_PART, width, height);
  if (!packed) throw new Error('No target to read the extents from could be made');
  try {
    packInto(gl, packed, target.texture, compactor);
    const bytes = new Uint8Array(width * height * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    const view = new DataView(bytes.buffer);
    const values = new Float32Array(width * height);
    for (let i = 0; i < values.length; i++) values[i] = view.getFloat32(i * 4, true);
    return values;
  } finally {
    dropPacked(gl, ledger, packed);
  }
}

/** An RGBA8 target the texels of a depth texture of extents are packed into */
interface PackedTarget extends ExtentTargetView {
  readonly framebuffer: WebGLFramebuffer;
}

/**
 * Makes an RGBA8 target, recorded in the ledger under a part (null when GL makes none). Its texture
 * is bound to the unit 0 and its framebuffer left bound: it is made under the GL state taken by the
 * caller (`GlStateBorrow`)
 */
function makePacked(
  gl: WebGL2RenderingContext,
  ledger: GpuLedger,
  part: string,
  width: number,
  height: number,
): PackedTarget | null {
  const texture = gl.createTexture();
  if (!texture) return null;
  ledger.record(texture, part, 'texture');
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  giveStorage(gl, ledger, texture, () =>
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height),
  );
  ledger.record(texture, part, 'texture', textureBytes(width, height, 4));
  const framebuffer = gl.createFramebuffer();
  if (!framebuffer) {
    ledger.release(texture);
    gl.deleteTexture(texture);
    return null;
  }
  ledger.record(framebuffer, part, 'framebuffer');
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  return { texture, framebuffer, width, height };
}

/** Deletes an RGBA8 target and takes it out of the ledger */
function dropPacked(gl: WebGL2RenderingContext, ledger: GpuLedger, packed: PackedTarget): void {
  ledger.release(packed.framebuffer);
  gl.deleteFramebuffer(packed.framebuffer);
  ledger.release(packed.texture);
  gl.deleteTexture(packed.texture);
}

/**
 * Packs a depth texture into an RGBA8 target of its size, whose framebuffer is left bound (the
 * program must be built, and the GL state taken)
 */
function packInto(
  gl: WebGL2RenderingContext,
  packed: PackedTarget,
  source: WebGLTexture,
  compactor: ExtentCompactor,
): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, packed.framebuffer);
  gl.viewport(0, 0, packed.width, packed.height);
  setDepthTestEnabled(gl, false);
  gl.disable(gl.BLEND);
  gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.STENCIL_TEST);
  gl.colorMask(true, true, true, true);
  compactor.compact(source);
}

/**
 * The aggregates as a run of the gathering pass wrote them: all a box read back of them is made from
 * besides the values of their lines
 *
 * The boxes of the rows that are not in a line, and the set each aggregate leans with, go with the
 * values of the run, which come some frames later: they are those the run was given, or those of the
 * last frame since in which the pass had no reason to run (`ExtentReadback.stands`).
 *
 * @internal
 */
export interface GatheredFrame {
  /** A: the reference point of the values (degrees) */
  readonly anchor: readonly [number, number];
  /** The two parts of the stack of each set that moved rows (by its number; null for none) */
  readonly parts: readonly (ExtentSetParts | null)[];
  /** The aggregates of the run: the line of each, the set it leans with, and its rows */
  readonly aggregates: readonly GatherAggregate[];
  /** The selection (null when no sketch moved a row of it), with its rows in no line */
  readonly selection: GatheredSelection | null;
  /** The sets framed in a color with rows moved, with their rows in no line */
  readonly sets: readonly GatheredSet[];
}

/**
 * What a run of the gathering pass wrote, as it is to be told to the readback
 *
 * @internal
 */
export function gatheredFrameOf(
  { motion, aggregates }: GatherPlan,
  anchor: readonly [number, number],
  { selection, sets }: Pick<GatherSource, 'selection' | 'sets'>,
): GatheredFrame {
  const parts: (ExtentSetParts | null)[] = [null];
  for (let set = 1; set <= MOTION_SETS; set++) parts.push(motion.partsOf(set));
  return { anchor, parts, aggregates, selection, sets };
}

/**
 * The extents of the aggregates read back
 *
 * @internal
 */
export interface ReadExtents {
  /** What the values were gathered from */
  readonly frame: GatheredFrame;
  /**
   * The box of a line of the target, `[west, south, east, north]` in degrees, with the part before
   * of the stacks applied alone to the rows of the set the aggregate leans with (null for a line
   * not written)
   */
  boxAt(line: number): readonly [number, number, number, number] | null;
}

/**
 * How the CPU gets the extents of the aggregates
 *
 * @internal
 */
export interface ExtentReadback {
  /** The gathering pass ran: its values are to be read */
  gathered(frame: GatheredFrame): void;
  /**
   * The gathering pass did not run, since its target holds what it would write: the values of its
   * last run, read or still to be read, go with this frame from now on, with no run, no reading and
   * no frame asked for (what the CPU holds beside the lines may have changed: the selection, the
   * sets, the boxes of the rows no sketch moves, the rows without an instance). The values of an
   * older run keep the frame they came with until those of the last one come
   */
  stands(frame: GatheredFrame): void;
  /** The newest values that came (null before the first of a sketch, and once the sketch is gone) */
  latest(): ReadExtents | null;
  /**
   * Once a frame, after the passes of the extents: takes the values that came, and starts to read
   * those that wait. It asks for another frame while a reading is under way, and only then
   */
  step(): void;
  /** No sketch moves a row framed: nothing read is held, nor anything to read it with */
  release(): void;
  /** Deletes everything it holds on the GPU */
  dispose(): void;
}

/**
 * The box of a line of the aggregates from its four values, `[west, south, east, north]` in degrees
 * (null for a line not written)
 *
 * @param valueAt The value of a side of the line (`EXTENT_SIDE`)
 * @internal
 */
export function boxOfExtents(
  valueAt: (side: number) => number,
  anchor: readonly [number, number],
): [number, number, number, number] | null {
  const { west, east, south, north } = EXTENT_SIDE;
  const values = [west, south, east, north].map(valueAt);
  if (values.some(extentMissing)) return null;
  const [w, s, e, n] = values.map(extentDegreesOf);
  return [anchor[0] - w, anchor[1] - s, anchor[0] + e, anchor[1] + n];
}

/**
 * What the readback reads, and where it counts its passes (`RowExtents`)
 *
 * @internal
 */
export interface ReadbackSource {
  readonly gather: { readonly held: ExtentTargetView | null };
  readonly passRuns: ExtentPassCounts;
  readonly passDraws: ExtentPassCounts;
}

/** The bytes of the target of the aggregates packed, and of the buffer they are read through */
const PACKED_BYTES = AGGREGATE_TARGET_WIDTH * AGGREGATE_TARGET_LINES * 4;

/**
 * The readback through a pixel pack buffer and a fence
 *
 * The packed target and the buffer are made with the first reading of a sketch and held until it is
 * gone (`release`), in the part of the ledger of the target of the aggregates. The program is kept
 * until the drawing is disposed of.
 *
 * @internal
 */
export class GlExtentReadback implements ExtentReadback {
  private readonly compactor: ExtentCompactor;
  private packed: PackedTarget | null = null;
  private buffer: WebGLBuffer | null = null;
  /** The reading under way (null for none) */
  private reading: { readonly fence: WebGLSync; readonly frame: GatheredFrame } | null = null;
  /** What was gathered last and is not being read yet (null for nothing) */
  private unread: GatheredFrame | null = null;
  private read: ReadExtents | null = null;
  /** What goes with the values of the last run, wherever they are (null before one) */
  private last: GatheredFrame | null = null;

  /**
   * @param requestRepaint Asks for another frame
   */
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
    private readonly source: ReadbackSource,
    private readonly requestRepaint: () => void,
  ) {
    this.compactor = new ExtentCompactor(gl, ledger);
  }

  gathered(frame: GatheredFrame): void {
    this.unread = frame;
    this.last = frame;
  }

  stands(frame: GatheredFrame): void {
    const last = this.last;
    if (!last) return;
    const { reading, read } = this;
    if (this.unread === last) this.unread = frame;
    if (reading?.frame === last) this.reading = { ...reading, frame };
    if (read?.frame === last) this.read = { ...read, frame };
    this.last = frame;
  }

  latest(): ReadExtents | null {
    return this.read;
  }

  step(): void {
    this.finish();
    this.start();
    if (this.reading) this.requestRepaint();
  }

  /** Takes the values of the reading under way when its fence has passed (it does not wait) */
  private finish(): void {
    const gl = this.gl;
    const reading = this.reading;
    if (!reading) return;
    const status = gl.clientWaitSync(reading.fence, gl.SYNC_FLUSH_COMMANDS_BIT, 0);
    if (status === gl.TIMEOUT_EXPIRED) return;
    this.reading = null;
    gl.deleteSync(reading.fence);
    // The wait failed (a context lost): there is nothing to read
    if (status !== gl.CONDITION_SATISFIED && status !== gl.ALREADY_SIGNALED) return;
    const bytes = new Uint8Array(PACKED_BYTES);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bytes);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const view = new DataView(bytes.buffer);
    const { frame } = reading;
    this.read = {
      frame,
      boxAt: (line) =>
        boxOfExtents(
          (side) => view.getFloat32((line * AGGREGATE_TARGET_WIDTH + side) * 4, true),
          frame.anchor,
        ),
    };
  }

  /** Starts to read what was gathered last, unless it is read already or a reading is under way */
  private start(): void {
    const gl = this.gl;
    const source = this.source;
    const unread = this.unread;
    if (this.reading || !unread) return;
    this.unread = null;
    const { held } = source.gather;
    if (!held) return;
    const borrow = new GlStateBorrow(gl, [0]);
    try {
      if (!this.compactor.ensureProgram() || !this.ensureTargets()) return;
      packInto(gl, this.packed as PackedTarget, held.texture, this.compactor);
      source.passRuns.compact++;
      source.passDraws.compact++;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
      gl.readPixels(0, 0, held.width, held.height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (fence) this.reading = { fence, frame: unread };
    } finally {
      // It unbinds the pixel pack buffer too
      borrow.restore();
    }
  }

  /** Makes the packed target and the buffer it is read through once (false when GL makes none) */
  private ensureTargets(): boolean {
    const gl = this.gl;
    const ledger = this.ledger;
    const part = MOTION_AGGREGATES_PART;
    this.packed ??= makePacked(gl, ledger, part, AGGREGATE_TARGET_WIDTH, AGGREGATE_TARGET_LINES);
    if (!this.packed) return false;
    if (this.buffer) return true;
    this.buffer = gl.createBuffer();
    if (!this.buffer) return false;
    ledger.record(this.buffer, part, 'buffer');
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, PACKED_BYTES, gl.STREAM_READ);
    ledger.record(this.buffer, part, 'buffer', PACKED_BYTES);
    return true;
  }

  release(): void {
    const { gl, ledger } = this;
    this.unread = null;
    this.read = null;
    this.last = null;
    if (this.reading) gl.deleteSync(this.reading.fence);
    this.reading = null;
    if (this.packed) dropPacked(gl, ledger, this.packed);
    this.packed = null;
    if (this.buffer) {
      ledger.release(this.buffer);
      gl.deleteBuffer(this.buffer);
    }
    this.buffer = null;
  }

  dispose(): void {
    this.release();
    this.compactor.dispose();
  }
}
