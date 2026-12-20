// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The targets the extents of the rows moved by a sketch are written into, and the mapping of their
 * values
 *
 * An extent is the westmost, eastmost, southmost or northmost value of the positions a row is drawn
 * at, in degrees. It is held in a depth texture (`DEPTH_COMPONENT32F`), as the offset d from a
 * reference point A (the center of the camera when the extents were written), mapped into [0, 1]:
 *
 *   f(d) = 0.5 + 0.5 * asinh(d / ε) / asinh(1080 / ε), ε = 1e-7 degrees
 *
 * f increases with d, so the largest value written is the largest offset, and a depth test that
 * keeps the greater value keeps the extent. The west and the south are written as -d, so that the
 * four sides are each the largest. d is clamped to ±720 degrees before it is mapped, so a value
 * written is no less than f(-720) (about 0.009): a texel left at 0 was not written.
 *
 * A's longitude is the copy of the longitude of the center of the camera, by a whole number of
 * turns of 360 degrees, nearest the rows moved (`nearestCopyLongitude`): maplibre wraps the center
 * into [-180, 180], and rows written just west of the antimeridian seen from just east of it are
 * 360 degrees from the center. A position more than 180 degrees from A along the longitude is
 * written as 1 on the four sides of its row (the far mark, `EXTENT_FAR_DEPTH`): it would be held
 * too coarsely, and its row is read as a row without extents, as a texel of 0 is. At a zoom that
 * shows the world a pixel is larger than that coarseness, and such a position is written as any
 * other (`farPositionsHeld`): shapes wider than half of the world are in view there.
 *
 * The step of the mapping D degrees from A is about 8e-6 × D degrees (the step of float32 near
 * 0.5 and the error the GLSL `log` and `exp` are allowed, `extentStepDegrees`). The GLSL of the
 * mapping is in `extent-glsl.ts`; it is the same as here but for the precision.
 *
 * A target of the extents of the rows of a row group holds the side s of the row r at the texel
 * (s × 128 + r mod 128, ⌊r / 128⌋): the lines of the texture of the state of the rows, with the
 * four sides side by side (`EXTENT_SIDE`).
 *
 * The target of the aggregates holds the side s of an aggregate at the texel (s, its line): the
 * line 0 is the whole selection, the line 1 the features selected that have an area, and the line
 * k + 1 the set framed in a color of the number k. It is written by the gathering pass
 * (`extent-gather.ts`).
 */

import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { type GpuLedger, giveStorage, textureBytes } from '../gpu-ledger.js';
import { setDepthTestEnabled } from '../layer/depth-state.js';
import { ROW_STATE_WIDTH } from '../renderers/row-state.js';

/**
 * The part of the ledger of the GPU the targets of the extents of the rows moved are recorded in
 * (with what they need while a sketch moves rows: it grows with the rows)
 *
 * @internal
 */
export const MOTION_EXTENTS_PART = 'motionExtents';

/**
 * The part of the ledger the target of the extents of the aggregates is recorded in (its size is
 * fixed: it is always held while a sketch moves rows framed)
 *
 * @internal
 */
export const MOTION_AGGREGATES_PART = 'motionAggregates';

/**
 * The width of the target of the aggregates: its four sides
 *
 * @internal
 */
export const AGGREGATE_TARGET_WIDTH = 4;

/**
 * The lines of the target of the aggregates: two of the selection, and one for each number of a
 * set framed in a color (1 to 255)
 *
 * @internal
 */
export const AGGREGATE_TARGET_LINES = 2 + 255;

/**
 * The lines of the aggregates of the selection: every feature selected, and those of them that have
 * an area
 *
 * @internal
 */
export const AGGREGATE_LINE = { selection: 0, areas: 1 } as const;

/**
 * The line of the aggregate of the set framed in a color of a number (1 to 255)
 *
 * @internal
 */
export function aggregateLineOfSet(number: number): number {
  return number + 1;
}

/**
 * The rows of a line of a target of the extents of the rows, for each side: the rows of a line of
 * the texture of the state of the rows
 *
 * @internal
 */
export const EXTENT_ROWS_PER_LINE = ROW_STATE_WIDTH;

/**
 * The sides of the extents, by their place in a line of a target (the west and the south are held
 * negated)
 *
 * @internal
 */
export const EXTENT_SIDE = { west: 0, east: 1, south: 2, north: 3 } as const;

/**
 * The width of a target of the extents of the rows: the four sides of a line of rows side by side
 *
 * @internal
 */
export const EXTENT_TARGET_WIDTH = 4 * EXTENT_ROWS_PER_LINE;

/**
 * The most lines a target of the extents of the rows has: a row group of 2^21 rows, the most a
 * group holds
 *
 * @internal
 */
export const EXTENT_MOST_LINES = 16_384;

/**
 * The view a run of a pass of the extents is decided from: the center of the camera K, the zoom and the
 * device pixels per CSS pixel
 *
 * @internal
 */
export interface ExtentView {
  readonly center: readonly [number, number];
  readonly zoom: number;
  readonly pixelRatio: number;
}

/** The bytes of a texel of a target of the extents (`DEPTH_COMPONENT32F`) */
const EXTENT_TEXEL_BYTES = 4;

/** ε of the mapping, in degrees */
const EXTENT_EPSILON_DEGREES = 1e-7;

/**
 * 1 / ε, exact in float32 (the GLSL multiplies and divides by it)
 *
 * @internal
 */
export const EXTENT_INVERSE_EPSILON = 1e7;

/**
 * The largest offset from A that is mapped, in degrees: an offset past it is clamped to it
 *
 * @internal
 */
export const EXTENT_LIMIT_DEGREES = 720;

/**
 * The far mark: the value the four sides of a row are written as when a position of it is more
 * than `EXTENT_FAR_DEGREES` from A along the longitude (above every value mapped, f(720) being
 * about 0.991), unless the view holds far positions (`farPositionsHeld`)
 *
 * @internal
 */
export const EXTENT_FAR_DEPTH = 1;

/**
 * How far from A along the longitude a position is written as the far mark, in degrees, unless the
 * view holds far positions (`farPositionsHeld`)
 *
 * @internal
 */
export const EXTENT_FAR_DEGREES = 180;

/**
 * Whether a value read of a side of a row is a row without extents: 0 (not written) or the far
 * mark
 *
 * @internal
 */
export function extentMissing(depth: number): boolean {
  return depth === 0 || depth >= EXTENT_FAR_DEPTH;
}

/**
 * The longitude of A: the longitude of the center of the camera K plus the whole number of turns of
 * 360 degrees that brings it nearest the middle of the box around the rows moved. K's own when
 * there is none, and when the box spans more than 180 degrees of longitude (rows on both sides of
 * the antimeridian, whose middle near 0 does not tell a copy)
 *
 * @param center The longitude of K, in degrees (as maplibre gives it, in [-180, 180])
 * @param moved The west and the east of the newest box around the rows moved (null: none)
 * @internal
 */
export function nearestCopyLongitude(
  center: number,
  moved: readonly [number, number] | null,
): number {
  if (moved === null) return center;
  const [west, east] = moved;
  const width = east - west;
  if (!Number.isFinite(width) || width > EXTENT_FAR_DEGREES) return center;
  return center + 360 * Math.round(((west + east) / 2 - center) / 360);
}

/**
 * Whether a chunk is too far from A for the edge pass to draw it, unless the view holds far
 * positions (`farPositionsHeld`): its origin more than 180 degrees from A along the longitude. The chunk holds its positions as float32 offsets from its origin, so
 * those of its rows near A would be held a whole turn coarsely; its rows no other chunk writes are
 * rows without extents
 *
 * @internal
 */
export function chunkFar(origin: readonly [number, number], anchor: readonly [number, number]) {
  return Math.abs(origin[0] - anchor[0]) > EXTENT_FAR_DEGREES;
}

/**
 * Whether a chunk is too wide for the edge pass to draw it, whichever copy A is on, unless the view
 * holds far positions (`farPositionsHeld`): its range more than 180 degrees wide along the
 * longitude (rows on both sides of the antimeridian). Its origin is
 * on the copy of the build adopted last, which two copies in view, built in turn, swap between
 * them; its rows no other chunk writes are rows without extents
 *
 * @param bounds The range of the chunk (`RetainedChunkState.bounds`)
 * @internal
 */
export function chunkWide(bounds: readonly [number, number, number, number]): boolean {
  return bounds[2] - bounds[0] > EXTENT_FAR_DEGREES;
}

/** The offset whose mapping is 1, in degrees */
const EXTENT_SPAN_DEGREES = 1080;

/**
 * asinh(1080 / ε), as the float32 the GLSL holds it in: the JavaScript divides by the same number
 *
 * @internal
 */
export const EXTENT_SCALE = Math.fround(Math.asinh(EXTENT_SPAN_DEGREES * EXTENT_INVERSE_EPSILON));

/**
 * The step of the mapping, as a part of the distance from A (6e-8, the step of float32 near 0.5,
 * through the slope of the mapping, with the error of `log` and `exp` in GLSL)
 */
const EXTENT_STEP_RATIO = 8e-6;

/**
 * The value an offset from A is held as (d clamped to ±720 degrees, then mapped into [0, 1])
 *
 * @param degrees The offset from A, in degrees (the west and the south give it negated)
 * @internal
 */
export function extentDepthOf(degrees: number): number {
  const d = Math.min(Math.max(degrees, -EXTENT_LIMIT_DEGREES), EXTENT_LIMIT_DEGREES);
  return 0.5 + (0.5 * Math.asinh(d * EXTENT_INVERSE_EPSILON)) / EXTENT_SCALE;
}

/**
 * The offset from A a value held stands for, in degrees: the inverse of `extentDepthOf` (in
 * float64)
 *
 * @internal
 */
export function extentDegreesOf(depth: number): number {
  return Math.sinh((2 * depth - 1) * EXTENT_SCALE) / EXTENT_INVERSE_EPSILON;
}

/**
 * The step of the mapping at an offset from A: what a value held gives back is within it, about
 * 8e-6 × the distance from A (and never less than 8e-6 × ε, near A)
 *
 * @internal
 */
export function extentStepDegrees(degrees: number): number {
  return EXTENT_STEP_RATIO * Math.hypot(degrees, EXTENT_EPSILON_DEGREES);
}

/** A device pixel of the frame along the longitude, in degrees */
function pixelDegrees(zoom: number, pixelRatio: number): number {
  return 360 / (512 * 2 ** zoom * Math.max(pixelRatio, 1));
}

/**
 * Whether a view holds the positions more than 180 degrees from A as finely as it needs: the step
 * of the mapping at its limit (±720 degrees, the coarsest) is within a quarter of a device pixel
 * along the longitude, up to zoom 4.9 at one device pixel per CSS pixel and 3.9 at two. The edge
 * pass then writes the positions and the chunks far from A too. The latitude of the center does not
 * count, so that a pan does not turn it: the latitudes are never more than 180 degrees from A
 *
 * @param zoom The zoom of the frame
 * @param pixelRatio Device pixels per CSS pixel
 * @internal
 */
export function farPositionsHeld(zoom: number, pixelRatio: number): boolean {
  return extentStepDegrees(EXTENT_LIMIT_DEGREES) <= pixelDegrees(zoom, pixelRatio) / 4;
}

/**
 * Whether the reference point A is to move to the center of the camera K: the step of the mapping
 * at K (`extentStepDegrees` of the distance of K from A) is more than a quarter of a device pixel of
 * the frame along the latitude there (a pixel along the longitude times the cosine of the latitude
 * of K, which a pixel along the latitude is on the Web Mercator plane)
 *
 * @param anchor A, in degrees
 * @param center K, in degrees
 * @param zoom The zoom of the frame
 * @param pixelRatio Device pixels per CSS pixel
 * @internal
 */
export function anchorMoves(
  anchor: readonly [number, number],
  center: readonly [number, number],
  zoom: number,
  pixelRatio: number,
): boolean {
  const pixel = pixelDegrees(zoom, pixelRatio) * Math.cos((center[1] * Math.PI) / 180);
  const step = extentStepDegrees(Math.hypot(center[0] - anchor[0], center[1] - anchor[1]));
  return step > pixel / 4;
}

/**
 * Counts of the passes of the extents, each apart: the edge pass of the rows, the gathering pass
 * and the compacting pass
 *
 * @internal
 */
export interface ExtentPassCounts {
  edge: number;
  gather: number;
  compact: number;
}

/**
 * A depth texture of `DEPTH_COMPONENT32F` extents are written into, as the depth attachment of its
 * framebuffer
 *
 * @internal
 */
export interface ExtentDepthTarget {
  readonly texture: WebGLTexture;
  readonly framebuffer: WebGLFramebuffer;
  readonly width: number;
  readonly height: number;
}

/**
 * A target of the extents of the rows of a row group
 *
 * @internal
 */
export interface RowExtentTarget extends ExtentDepthTarget {
  /** The rows of the group it was made for */
  readonly rows: number;
}

/**
 * The lines a GPU lets a target of a width have: the most lines, within the size of a texture, of a
 * viewport and of a render buffer (a target is drawn into); 0 when the width does not fit. A limit
 * given as one number (as the counting GL of the tests gives every parameter) is taken for both
 * sides
 */
function linesAllowed(gl: WebGL2RenderingContext, width: number): number {
  const side = (value: unknown, i: number): number => {
    const read =
      value !== null && typeof value === 'object' && 'length' in value
        ? (value as ArrayLike<unknown>)[i]
        : value;
    return typeof read === 'number' && Number.isFinite(read) ? read : 0;
  };
  const texture = side(gl.getParameter(gl.MAX_TEXTURE_SIZE), 0);
  const buffer = side(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), 0);
  const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as unknown;
  if (Math.min(texture, buffer, side(viewport, 0)) < width) return 0;
  return Math.min(EXTENT_MOST_LINES, texture, buffer, side(viewport, 1));
}

/**
 * Makes a depth target, recorded in the ledger under a part (null when GL makes none). Its texture
 * is bound to the active unit and its framebuffer left bound: it is made under the GL state taken by
 * a pass (`GlStateBorrow`)
 */
function makeTarget(
  gl: WebGL2RenderingContext,
  ledger: GpuLedger,
  part: string,
  width: number,
  height: number,
): ExtentDepthTarget | null {
  const texture = gl.createTexture();
  if (!texture) return null;
  ledger.record(texture, part, 'texture');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  giveStorage(gl, ledger, texture, () =>
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, width, height),
  );
  ledger.record(texture, part, 'texture', textureBytes(width, height, EXTENT_TEXEL_BYTES));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const framebuffer = gl.createFramebuffer();
  if (!framebuffer) {
    ledger.release(texture);
    gl.deleteTexture(texture);
    return null;
  }
  ledger.record(framebuffer, part, 'framebuffer');
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
  return { texture, framebuffer, width, height };
}

/** Deletes a depth target and takes it out of the ledger */
function dropTarget(
  gl: WebGL2RenderingContext,
  ledger: GpuLedger,
  target: ExtentDepthTarget,
): void {
  ledger.release(target.framebuffer);
  gl.deleteFramebuffer(target.framebuffer);
  ledger.release(target.texture);
  gl.deleteTexture(target.texture);
}

/**
 * Sets the GL state extents are written in (the state taken first, `GlStateBorrow`): the depth alone,
 * the greater value kept, over the whole depth range (in a render, maplibre narrows the range for
 * each of its layers), and a clear to 0
 *
 * @internal
 */
export function writeExtentsState(gl: WebGL2RenderingContext): void {
  gl.colorMask(false, false, false, false);
  gl.disable(gl.BLEND);
  gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.STENCIL_TEST);
  setDepthTestEnabled(gl, true);
  gl.depthFunc(gl.GREATER);
  gl.depthMask(true);
  gl.clearDepth(0);
  gl.depthRange(0, 1);
}

/**
 * The target of the extents of the aggregates, recorded in the ledger under `motionAggregates` while
 * it is held: made when a sketch comes to move rows framed, and released when none does any more
 *
 * @internal
 */
export class AggregateTarget {
  private target: ExtentDepthTarget | null = null;
  /** Whether the GPU let none be made (not asked again until it is released) */
  private refused = false;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
  ) {}

  /** The target held (null: none) */
  get held(): ExtentDepthTarget | null {
    return this.target;
  }

  /** The target, made when it is not held (null when the GPU lets none be made; see `makeTarget`) */
  ensure(): ExtentDepthTarget | null {
    if (this.target || this.refused) return this.target;
    const { gl, ledger } = this;
    if (linesAllowed(gl, AGGREGATE_TARGET_WIDTH) >= AGGREGATE_TARGET_LINES) {
      this.target = makeTarget(
        gl,
        ledger,
        MOTION_AGGREGATES_PART,
        AGGREGATE_TARGET_WIDTH,
        AGGREGATE_TARGET_LINES,
      );
    }
    this.refused = this.target === null;
    return this.target;
  }

  /** Releases the target */
  release(): void {
    if (this.target) dropTarget(this.gl, this.ledger, this.target);
    this.target = null;
    this.refused = false;
  }
}

/**
 * The targets of the extents of the rows of the row groups that hold rows moved, recorded in the
 * ledger under `motionExtents` while they are held
 *
 * A target is made for a group the first time it is asked for, when its lines fit what the GPU
 * lets a target have; a group that does not fit gets none (its rows have no extents) and is not
 * asked again while it is held. The targets of the groups a pass does not draw are released
 * (`keepOnly`), and every target when no sketch moves rows any more (`release`).
 *
 * @internal
 */
export class RowExtentTargets {
  private readonly held = new Map<RowGroup, RowExtentTarget | null>();
  /** The lines the GPU lets a target have (read once) */
  private allowed = -1;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
  ) {}

  /**
   * The target of a group of `rows` rows, made when it is asked for first (null when too large).
   * Making one binds its texture to the active unit and leaves its framebuffer bound: it is asked
   * for under the GL state taken by the pass (`GlStateBorrow`)
   */
  targetOf(group: RowGroup, rows: number): RowExtentTarget | null {
    const held = this.held.get(group);
    if (held !== undefined && (held === null || held.rows === rows)) return held;
    if (held) dropTarget(this.gl, this.ledger, held);
    const lines = Math.max(1, Math.ceil(rows / EXTENT_ROWS_PER_LINE));
    if (this.allowed < 0) this.allowed = linesAllowed(this.gl, EXTENT_TARGET_WIDTH);
    const made =
      lines <= this.allowed
        ? makeTarget(this.gl, this.ledger, MOTION_EXTENTS_PART, EXTENT_TARGET_WIDTH, lines)
        : null;
    const target = made && { ...made, rows };
    this.held.set(group, target);
    return target;
  }

  /** The target held for a group (null: none, or none made) */
  heldOf(group: RowGroup): RowExtentTarget | null {
    return this.held.get(group) ?? null;
  }

  /** The targets held, by their groups */
  entries(): IterableIterator<[RowGroup, RowExtentTarget | null]> {
    return this.held.entries();
  }

  /** The groups a target, or the refusal of one, is held for */
  get size(): number {
    return this.held.size;
  }

  /** Releases the targets of the groups that are not among `groups` */
  keepOnly(groups: ReadonlySet<RowGroup>): void {
    for (const [group, target] of this.held) {
      if (groups.has(group)) continue;
      if (target) dropTarget(this.gl, this.ledger, target);
      this.held.delete(group);
    }
  }

  /** Releases every target */
  release(): void {
    for (const target of this.held.values()) {
      if (target) dropTarget(this.gl, this.ledger, target);
    }
    this.held.clear();
  }
}
