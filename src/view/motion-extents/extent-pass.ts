// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The edge pass of the rows: the westmost, eastmost, southmost and northmost values of the
 * positions the rows moved by the sketches are drawn at, written into the target of the extents of their
 * row group (`extent-targets.ts`)
 *
 * The pass draws the instances of a chunk of rows as points, `4 × k` vertices an instance: the
 * vertex `4 p + s` takes the position `p` the instance stands for and the side `s` (west, east,
 * south, north). A point and a segment of a line stand for the position they start at (the last
 * segment of a line, whose position after is none, for its end as well), an edge of an outline
 * for its start; a fill stands for its four positions, only in a chunk that holds a row with fills
 * and no outline (`RowsChunk.fillsWithoutOutline`): the positions of the other fills are those of
 * their outlines. A vertex that stands for no position, and one of a row not written, is put out
 * of the target before any position is moved. The offset of the side from A is mapped into a depth
 * (`EXTENT_MAP_GLSL`, the west and the south negated) and the point is put at the texel of the side
 * of its row, with the depth test keeping the greatest. The target is cleared to 0 before the pass,
 * and every row is written again: a texel left at 0 is a row without extents.
 *
 * The stack of operations of a set is split after its last scaling (`stackParts`, 6.3), and the
 * extents of its rows are those of their positions moved by the part before (the whole stack unless
 * it turns). What is written of a row:
 *
 * - A row of a set the program of the rows moves (the fast path): its positions moved as that
 *   program moves them (`ROW_MOTION_GLSL`, with the Circles placed about their centers moved), by
 *   the part before written with the reference point A as its center, so that they come out as
 *   offsets from A
 * - A row of a set packed as it is drawn (moved by the CPU: the rows the drawing does not read the
 *   set for, every row of a set on the terrain and the globe): its positions as its chunk holds
 *   them, when the stack does not turn; the chunk holds them moved by the whole stack, which is
 *   not the part before of a stack that turns, whose rows so packed are not written
 * - No row of a set with nothing before (a rotation alone): its extents are the box the document
 *   holds
 * - A row of no set: its positions as its chunk holds them, moved by the CPU by a sketch without a
 *   set or not moved
 *
 * A chunk is drawn when it holds a row of a set the pass writes, or a row of a sketch without a set
 * (`ExtentMotions.forEachChunk`). Zoomed in past the zooms that show the world (`farPositionsHeld`),
 * a far chunk (`farChunk`) is left out: one whose origin is more than 180 degrees from A along the
 * longitude (`chunkFar`), the chunk holding its positions as float32 offsets from its origin, too
 * coarse for its rows near A; or one whose range is more than 180 degrees wide (`chunkWide`),
 * whichever copy A is on. A position that far from A is written as the far mark there.
 *
 * The pass runs in a frame where something it reads changed since it ran (`RowExtents.run`): the
 * part before of the stack of a set the fast path moves, the rows of a set or the rows not drawn (the bytes of the state of the rows), a
 * chunk of rows moved made, written in place or released, a group that comes to be framed or no
 * longer is, the reference point that is to move to the center of the camera (`anchorMoves`), the
 * zoom passing the one up to which the far positions are written (`farPositionsHeld`), or a
 * chunk of rows moved built again for a new origin (the values written are taken from it) unless
 * it is a far chunk, or turning far or near. A chunk of rows no sketch moves, made or released
 * as the view pans, does not run it. The targets are made when a sketch moves rows a frame may be
 * drawn around (rows selected, or of a set framed in a color) and released when no sketch moves
 * rows any more.
 *
 * @internal
 */

import type { BBox } from '../../geometry/types.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import type { GpuLedger } from '../gpu-ledger.js';
import { GlStateBorrow, releaseAttributes } from '../layer/gl-state.js';
import {
  MOTION_DASHED_SHIFT,
  MOTION_SETS,
  MOTION_SHAPES_SHIFT,
  MotionUniformValues,
  ROW_MOTION_GLSL,
} from '../renderers/row-motion.js';
import {
  ROW_HIDDEN_POSITION_GLSL,
  ROW_STATE_GLSL,
  ROW_STATE_MOTION_GLSL,
  ROW_STATE_TEXTURE_UNIT,
  type RowStateTexture,
} from '../renderers/row-state.js';
import {
  ROWS_INSTANCE_BYTES,
  ROWS_KIND,
  ROWS_KIND_MASK,
  ROWS_KIND_SHIFT,
  ROWS_ROW_MASK,
  ROWS_STYLE_TEXELS,
  ROWS_STYLE_WIDTH,
} from '../renderers/rows/rows-format.js';
import type { RowsChunk } from '../renderers/rows/rows-renderer.js';
import { UNIT_COORDS, UNIT_ROW_STYLES, UNIT_STYLES } from '../renderers/rows/rows-uniforms.js';
import { texelPlaceGlsl, widthShift } from '../renderers/rows/rows-writes.js';
import { createProgram } from '../shaders/helpers.js';
import { ProgramAhead } from '../shaders/program-ahead.js';
import { ExtentGather } from './extent-gather.js';
import { EXTENT_MAP_GLSL } from './extent-glsl.js';
import type { ExtentMotions } from './extent-motions.js';
import { ExtentCompactor, readExtentsNow } from './extent-readback.js';
import {
  anchorMoves,
  chunkFar,
  chunkWide,
  EXTENT_FAR_DEGREES,
  EXTENT_ROWS_PER_LINE,
  EXTENT_TARGET_WIDTH,
  type ExtentPassCounts,
  type ExtentView,
  farPositionsHeld,
  MOTION_EXTENTS_PART,
  nearestCopyLongitude,
  RowExtentTargets,
  writeExtentsState,
} from './extent-targets.js';

/** The texture units the pass binds a texture to */
const PASS_UNITS: readonly number[] = [
  UNIT_COORDS,
  ROW_STATE_TEXTURE_UNIT,
  UNIT_ROW_STYLES,
  UNIT_STYLES,
];

/** The vertices of a position of an instance: one for each side */
const SIDES = 4;
/** The positions an instance stands for: 4 in a chunk whose fills stand for theirs, else 2 */
const FILL_POSITIONS = 4;
const LINE_POSITIONS = 2;

/** The shift of the sets whose stack turns in `u_extent_parts` (bit `8 + s` for set s) */
const TURNS_SHIFT = 8;

/**
 * The vertex shader of the edge pass
 *
 * @internal
 */
export const EXTENT_PASS_VERTEX_SOURCE = `#version 300 es
precision highp float;
precision highp int;
${ROW_STATE_GLSL}${ROW_STATE_MOTION_GLSL}${ROW_MOTION_GLSL}${EXTENT_MAP_GLSL}
// The tag (the turn, the kind and the row) and the coordinates of the instance, as the program of
// the rows reads them
layout(location = 1) in uint a_tag;
layout(location = 2) in vec3 a_head;
layout(location = 3) in vec4 a_tail;

uniform sampler2D u_coords;
uniform int u_coord_mask;
uniform int u_coord_shift;
uniform sampler2D u_row_styles;
uniform int u_row_style_mask;
uniform int u_row_style_shift;
uniform int u_row_base;
uniform sampler2D u_styles;
// The origin of the chunk from A (degrees)
uniform vec2 u_extent_origin;
// The lines of the target
uniform float u_extent_lines;
// 1 when the fills of the chunk stand for their positions (a row with fills and no outline)
uniform float u_extent_fills;
// How far from A along the longitude a position is written as the far mark (degrees)
uniform float u_extent_far;
// Bit s: nothing moves the rows of set s before its stack turns (none is written); bit
// ${TURNS_SHIFT} + s: the stack of set s turns (its rows moved by the CPU are not written)
uniform int u_extent_parts;

vec2 rowsTexel(float index) {
    int i = int(index + 0.5);
    return texelFetch(u_coords, ${texelPlaceGlsl('i', 'u_coord_mask', 'u_coord_shift')}, 0).xy;
}

vec4 rowsStyle(int style, int texel) {
    int i = style * ${ROWS_STYLE_TEXELS} + texel;
    return texelFetch(u_styles, ${texelPlaceGlsl('i', String(ROWS_STYLE_WIDTH - 1), String(widthShift(ROWS_STYLE_WIDTH)))}, 0);
}

// The coordinate the position p of the instance is (-1 for none)
float extentCoord(int kind, int p) {
    if (kind == ${ROWS_KIND.point}) return p == 0 ? a_head.x : -1.0;
    if (kind == ${ROWS_KIND.segment}) {
        if (p == 0) return a_head.y;
        return p == 1 && a_tail.x < 0.0 ? a_head.z : -1.0;
    }
    if (kind == ${ROWS_KIND.outline} || kind == ${ROWS_KIND.dashedOutline}) {
        return p == 0 ? a_head.y : -1.0;
    }
    if (kind != ${ROWS_KIND.fill} || u_extent_fills < 0.5) return -1.0;
    return p == 0 ? a_head.x : (p == 1 ? a_head.y : (p == 2 ? a_head.z : a_tail.x));
}

void main() {
    gl_PointSize = 1.0;
    gl_Position = ${ROW_HIDDEN_POSITION_GLSL};
    int side = gl_VertexID & ${SIDES - 1};
    int kind = int((a_tag >> ${ROWS_KIND_SHIFT}u) & ${ROWS_KIND_MASK}u);
    int row = int(a_tag & ${ROWS_ROW_MASK}u);
    float coord = extentCoord(kind, gl_VertexID >> 2);
    if (coord < 0.0 || rowStateHidden(rowMotionState(row))) return;
    int motionSet = rowStateMotion(g_motion_state);
    if (motionSet != 0) {
        if (((u_extent_parts >> motionSet) & 1) != 0) return;
        bool moved = ((u_motion_sets >> motionSet) & 1) != 0;
        if (moved) {
            int local = row - u_row_base;
            vec4 rowStyle = texelFetch(
                u_row_styles,
                ${texelPlaceGlsl('local', 'u_row_style_mask', 'u_row_style_shift')},
                0
            );
            int style = int(rowStyle.x + 0.5);
            if (rowStyle.w > 0.5) rowMotionCircle(rowsTexel(rowStyle.w - 1.0));
            rowMotionReads(kind != ${ROWS_KIND.point} && rowsStyle(style, kind == ${ROWS_KIND.segment} ? 1 : 2).w > 0.5);
            // The drawing packs a row like it as it is drawn (moved by the CPU)
            moved = rowStateMotion(g_motion_state) != 0;
        }
        // Moved by the CPU through the whole of a stack that turns: not by its part before alone
        if (!moved && ((u_extent_parts >> (${TURNS_SHIFT} + motionSet)) & 1) != 0) return;
    }
    vec2 d = rowMotionOffset(g_motion_state, rowsTexel(coord)) + u_extent_origin * g_origin_shift_on;
    float value = side == 0 ? -d.x : (side == 1 ? d.x : (side == 2 ? -d.y : d.y));
    // A position too far from A along the longitude marks its row on every side (the far mark)
    float depth = abs(d.x) > u_extent_far ? EXTENT_FAR_DEPTH : extentDepth(value);
    float column = float(side * ${EXTENT_ROWS_PER_LINE} + (row & ${EXTENT_ROWS_PER_LINE - 1}));
    float line = float(row >> ${widthShift(EXTENT_ROWS_PER_LINE)});
    gl_Position = vec4(
        (column + 0.5) * ${2 / EXTENT_TARGET_WIDTH} - 1.0,
        (line + 0.5) / u_extent_lines * 2.0 - 1.0,
        2.0 * depth - 1.0,
        1.0
    );
}`;

/**
 * The fragment shader of the edge pass: it writes the depth only
 *
 * @internal
 */
export const EXTENT_PASS_FRAGMENT_SOURCE = `#version 300 es
precision highp float;

void main() {}`;

/** The attributes of the pass: those of an instance of the chunks of rows */
const ATTRIBUTES: readonly number[] = [1, 2, 3];

/** The distance from A no position is past: none is written as the far mark */
const NO_FAR_DEGREES = 1e9;

/** The uniforms of the program of the edge pass */
interface PassLocations {
  readonly coords: WebGLUniformLocation | null;
  readonly coordMask: WebGLUniformLocation | null;
  readonly coordShift: WebGLUniformLocation | null;
  readonly rowStyles: WebGLUniformLocation | null;
  readonly rowStyleMask: WebGLUniformLocation | null;
  readonly rowStyleShift: WebGLUniformLocation | null;
  readonly rowBase: WebGLUniformLocation | null;
  readonly styles: WebGLUniformLocation | null;
  readonly rowState: WebGLUniformLocation | null;
  readonly origin: WebGLUniformLocation | null;
  readonly lines: WebGLUniformLocation | null;
  readonly fills: WebGLUniformLocation | null;
  readonly far: WebGLUniformLocation | null;
  readonly parts: WebGLUniformLocation | null;
  readonly motionSets: WebGLUniformLocation | null;
  readonly motionRows: WebGLUniformLocation | null;
  readonly motionOffsets: WebGLUniformLocation | null;
  readonly motionFrom: WebGLUniformLocation | null;
  readonly motionTo: WebGLUniformLocation | null;
}

/**
 * The motion uniforms of a run: the sets the program moves, packed as `u_motion_sets`, the parts of
 * the stacks of the sets (`u_extent_parts`), whether the far positions are written
 * (`farPositionsHeld`), and the values of the parts before
 */
interface PassMotion {
  readonly packed: number;
  readonly parts: number;
  readonly farHeld: boolean;
  readonly values: MotionUniformValues;
}

/**
 * The program of the edge pass and its vertex array, made the first time a chunk is drawn and held
 * until the GPU side of the instance goes, recorded in the ledger under `motionExtents`. The vertex
 * array names no buffer after a run (`end`)
 *
 * @internal
 */
export class RowExtentPass {
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private locations: PassLocations | null = null;
  /** Whether the program did not build (it is not tried again) */
  private broken = false;
  readonly ahead: ProgramAhead;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
  ) {
    this.ahead = new ProgramAhead(gl, ledger, MOTION_EXTENTS_PART);
  }

  /** Starts to build the program before it is drawn with (false when there is nothing to start) */
  startAhead(): boolean {
    if (this.program || this.broken) return false;
    return this.ahead.start('', () => ({
      vertex: EXTENT_PASS_VERTEX_SOURCE,
      fragment: EXTENT_PASS_FRAGMENT_SOURCE,
    }));
  }

  /** Builds the program and the vertex array once (false when they cannot be built) */
  ensure(): boolean {
    if (this.program) return true;
    if (this.broken) return false;
    const gl = this.gl;
    let program: WebGLProgram;
    try {
      program =
        this.ahead.take(EXTENT_PASS_VERTEX_SOURCE, EXTENT_PASS_FRAGMENT_SOURCE) ??
        createProgram(gl, EXTENT_PASS_VERTEX_SOURCE, EXTENT_PASS_FRAGMENT_SOURCE);
    } catch (error) {
      this.broken = true;
      console.warn('The edge pass of the extents did not build:', error);
      return false;
    }
    this.ledger.record(program, MOTION_EXTENTS_PART, 'program');
    const vao = gl.createVertexArray();
    this.ledger.record(vao, MOTION_EXTENTS_PART, 'vertex-array');
    gl.bindVertexArray(vao);
    for (const location of ATTRIBUTES) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.bindVertexArray(null);
    const at = (name: string) => gl.getUniformLocation(program, name);
    this.locations = {
      coords: at('u_coords'),
      coordMask: at('u_coord_mask'),
      coordShift: at('u_coord_shift'),
      rowStyles: at('u_row_styles'),
      rowStyleMask: at('u_row_style_mask'),
      rowStyleShift: at('u_row_style_shift'),
      rowBase: at('u_row_base'),
      styles: at('u_styles'),
      rowState: at('u_row_state'),
      origin: at('u_extent_origin'),
      lines: at('u_extent_lines'),
      fills: at('u_extent_fills'),
      far: at('u_extent_far'),
      parts: at('u_extent_parts'),
      motionSets: at('u_motion_sets'),
      motionRows: at('u_motion_rows'),
      motionOffsets: at('u_motion_offsets'),
      motionFrom: at('u_motion_from'),
      motionTo: at('u_motion_to'),
    };
    this.program = program;
    this.vao = vao;
    return true;
  }

  /**
   * Puts the program in use with the values of a run that do not depend on the chunk (the program
   * must be built)
   */
  begin(motion: PassMotion): void {
    const gl = this.gl;
    const l = this.locations as PassLocations;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    if (l.coords) gl.uniform1i(l.coords, UNIT_COORDS);
    if (l.rowStyles) gl.uniform1i(l.rowStyles, UNIT_ROW_STYLES);
    if (l.styles) gl.uniform1i(l.styles, UNIT_STYLES);
    if (l.rowState) gl.uniform1i(l.rowState, ROW_STATE_TEXTURE_UNIT);
    if (l.motionSets) gl.uniform1i(l.motionSets, motion.packed);
    if (l.parts) gl.uniform1i(l.parts, motion.parts);
    if (l.far) gl.uniform1f(l.far, motion.farHeld ? NO_FAR_DEGREES : EXTENT_FAR_DEGREES);
    if (l.motionRows) gl.uniform4fv(l.motionRows, motion.values.rows);
    if (l.motionFrom) gl.uniform4fv(l.motionFrom, motion.values.from);
    if (l.motionTo) gl.uniform4fv(l.motionTo, motion.values.to);
  }

  /**
   * Draws the instances of a chunk into the target bound (`begin` first)
   *
   * @param anchor A, in degrees
   * @param lines The lines of the target
   * @returns Whether it was drawn (false for a chunk whose GPU side is not complete)
   */
  draw(
    chunk: RowsChunk,
    state: RowStateTexture,
    motion: PassMotion,
    anchor: readonly [number, number],
    lines: number,
  ): boolean {
    const data = chunk.data;
    const { coords, rowStyles, instanceBuffer } = chunk;
    const palette = data.palette.gpu;
    if (!coords || !rowStyles || !instanceBuffer || !palette || data.instanceCount <= 0) {
      return false;
    }
    const gl = this.gl;
    const l = this.locations as PassLocations;
    if (l.coordMask) gl.uniform1i(l.coordMask, (1 << coords.shift) - 1);
    if (l.coordShift) gl.uniform1i(l.coordShift, coords.shift);
    if (l.rowStyleMask) gl.uniform1i(l.rowStyleMask, (1 << rowStyles.shift) - 1);
    if (l.rowStyleShift) gl.uniform1i(l.rowStyleShift, rowStyles.shift);
    if (l.rowBase) gl.uniform1i(l.rowBase, data.rowBase);
    // O − A in float64, rounded once
    if (l.origin) gl.uniform2f(l.origin, data.origin[0] - anchor[0], data.origin[1] - anchor[1]);
    if (l.lines) gl.uniform1f(l.lines, lines);
    if (l.fills) gl.uniform1f(l.fills, chunk.fillsWithoutOutline ? 1 : 0);
    if (motion.packed !== 0) {
      motion.values.writeOrigin(data.origin);
      if (l.motionOffsets) gl.uniform4fv(l.motionOffsets, motion.values.offsets);
    }
    for (const [unit, texture] of [
      [ROW_STATE_TEXTURE_UNIT, state.texture],
      [UNIT_ROW_STYLES, rowStyles.texture],
      [UNIT_STYLES, palette.texture],
      [UNIT_COORDS, coords.texture],
    ] as const) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
    gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, ROWS_INSTANCE_BYTES, 0);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, ROWS_INSTANCE_BYTES, 4);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, ROWS_INSTANCE_BYTES, 16);
    const positions = chunk.fillsWithoutOutline ? FILL_POSITIONS : LINE_POSITIONS;
    gl.drawArraysInstanced(gl.POINTS, 0, SIDES * positions, data.instanceCount);
    return true;
  }

  /** Lets go of the buffers of the chunks drawn, at the end of a run */
  end(): void {
    releaseAttributes(this.gl, this.vao, ATTRIBUTES);
  }

  /** Deletes the program and the vertex array */
  dispose(): void {
    const { gl, ledger } = this;
    this.ahead.drop();
    if (this.vao) {
      ledger.release(this.vao);
      gl.deleteVertexArray(this.vao);
    }
    if (this.program) {
      ledger.release(this.program);
      gl.deleteProgram(this.program);
    }
    this.vao = null;
    this.program = null;
    this.locations = null;
  }
}

/**
 * The target of a group read by a test (`RowExtents.readTargets`)
 *
 * @internal
 */
export interface ExtentTargetRead {
  readonly group: RowGroup;
  readonly rows: number;
  readonly values: Float32Array | null;
}

/** The motion of the sets of the drawing of the layers, with what the pass reads of it */
interface ExtentTable {
  readonly extents: ExtentMotions;
}

/** What a run read: when it changes, the pass runs again */
interface RunKey {
  /** The sets the program of the rows moves with a part before, packed as `u_motion_sets` */
  readonly packed: number;
  /** The parts of the stacks of the sets (`u_extent_parts`) */
  readonly parts: number;
  /** The sets of which a row may be written (bit s for set s) */
  readonly sets: number;
  /** Whether the view holds the positions and the chunks far from A (`farPositionsHeld`) */
  readonly farHeld: boolean;
  /** The fallback and the operations of the part before of each set of `packed` (1 to 7) */
  readonly motions: ReadonlyArray<readonly unknown[] | null>;
  readonly states: number;
  /** The chunks the pass draws (those of rows moved, of the groups framed), in the order drawn */
  readonly chunks: readonly ExtentChunk[];
  /**
   * The generation of what each of them holds when it was read (the `content` of its state), and
   * the version of its batches (`RowsChunk.version`)
   */
  readonly contents: readonly number[];
  readonly versions: readonly number[];
  /**
   * The origin of each of them, its longitude and its latitude, as the pass reads it; for a far
   * chunk (`farChunk`), drawn or not, `FAR_ORIGIN` twice in its place
   */
  readonly origins: readonly number[];
}

/** No row group */
const NO_GROUPS: Iterable<RowGroup> = Object.freeze([]);

/** What the key holds in place of the origin of a far chunk: none is infinite */
const FAR_ORIGIN = Number.POSITIVE_INFINITY;

/**
 * A chunk the edge pass draws, with its layer, its group, the texture of its row state, and the
 * state of the chunk that names it
 */
interface ExtentChunk {
  readonly layerId: string;
  readonly group: RowGroup;
  readonly chunk: RowsChunk;
  readonly state: RowStateTexture;
  readonly held: { readonly content: number; readonly bounds: BBox };
}

/**
 * Whether a chunk is a far one (6.5), which the pass leaves out unless the view holds far positions
 * (`farPositionsHeld`): its range more than 180 degrees wide along the longitude, whichever copy A
 * is on, or its origin more than 180 degrees from A (not told before a run puts A)
 */
function farChunk(entry: ExtentChunk, anchor: readonly [number, number] | null): boolean {
  return (
    chunkWide(entry.held.bounds) || (anchor !== null && chunkFar(entry.chunk.data.origin, anchor))
  );
}

/**
 * Whether two keys of a run are the same. A chunk is compared by its state, the generation of what
 * it holds and its origin, not by its batches: batches built again for a new origin only hold the
 * same rows at the same places, but the values the pass writes are taken from the positions held
 * about the origin (coarser the farther they are from it). The origin of a far chunk (`farChunk`)
 * is not compared, a mark standing in its place: a chunk left out writes nothing, one drawn at a
 * zoom that shows the world is held by float32 far more finely than a pixel there about either
 * origin, and a chunk turning far or near still changes the key. A chunk with rows on two copies of the world in
 * view is built again for each copy, and when a build takes more than a frame the origin read at
 * the end of a frame swaps between the copies; such a chunk is wider than 180 degrees, far
 * whichever copy A is on, so the swap does not run the pass. The marks are those of the A of the
 * last run (`anchor`): A moves only in a run
 */
function sameKey(a: RunKey, b: RunKey): boolean {
  if (a.packed !== b.packed || a.parts !== b.parts || a.states !== b.states) return false;
  if (a.farHeld !== b.farHeld) return false;
  if (a.chunks.length !== b.chunks.length) return false;
  for (let i = 0; i < a.chunks.length; i++) {
    if (a.chunks[i]?.held !== b.chunks[i]?.held || a.contents[i] !== b.contents[i]) return false;
    if (a.versions[i] !== b.versions[i]) return false;
  }
  for (let i = 0; i < a.origins.length; i++) if (a.origins[i] !== b.origins[i]) return false;
  for (let set = 1; set <= MOTION_SETS; set++) {
    const x = a.motions[set];
    const y = b.motions[set];
    if (x === y) continue;
    if (!x || !y || x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  }
  return true;
}

/**
 * The extents of the rows moved by the sketches: the targets of the row groups, the edge pass, and
 * when it runs (6.4, 6.6)
 *
 * `run` is called once a frame, before the main pass (or at the start of the first render of a
 * frame `prerender` did not come before). It runs the pass when what the pass reads changed since
 * it ran, or when A is to move to the center of the camera; it makes the targets of the groups
 * whose rows may be framed (rows selected, or a set framed in a color) or are gathered (a set whose
 * box alone is drawn marks no row: the groups of its rows moved are given by the gathering pass,
 * `groupsGathered`) and releases them when no sketch moves rows any more.
 *
 * @internal
 */
export class RowExtents {
  /** The runs of each pass so far */
  readonly passRuns: ExtentPassCounts = { edge: 0, gather: 0, compact: 0 };
  /** The draws of each pass so far */
  readonly passDraws: ExtentPassCounts = { edge: 0, gather: 0, compact: 0 };
  /**
   * A, the center of the camera when the pass ran last, its longitude on the copy of the world
   * nearest the rows moved (null while it did not run for a sketch)
   */
  anchor: [number, number] | null = null;
  /**
   * The west and the east of the newest box the frames hold around the rows moved (the box of the
   * selection, or of the sets framed in a color; null for none): A is put on the copy of the center
   * of the camera nearest its middle (`nearestCopyLongitude`)
   */
  private movedSpan: readonly [number, number] | null = null;
  private readonly targets: RowExtentTargets;
  private readonly pass: RowExtentPass;
  private readonly values = new MotionUniformValues();
  /** The layer of each group with a target */
  private readonly layerOf = new Map<RowGroup, string>();
  /** What the last run read (null before one, and after the sketches) */
  private last: RunKey | null = null;
  /** The reader of the tests (made when a test reads first) */
  private compactor: ExtentCompactor | null = null;
  /** The sets whose rows the last run wrote (bit s for set s) */
  private written = 0;
  /** The gathering pass of the extents of the aggregates, run after this one */
  readonly gather: ExtentGather;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
  ) {
    this.targets = new RowExtentTargets(gl, ledger);
    this.pass = new RowExtentPass(gl, ledger);
    this.gather = new ExtentGather(gl, ledger, this);
  }

  /**
   * Starts to build the program of the edge pass or, with it started, that of the gathering pass
   * (false when there is nothing to start)
   */
  startAhead(): boolean {
    return this.pass.startAhead() || this.gather.startAhead();
  }

  /** The programs of the edge pass and of the gathering pass started and not drawn with yet */
  get ahead(): { readonly edge: ProgramAhead; readonly gather: ProgramAhead } {
    return { edge: this.pass.ahead, gather: this.gather.ahead };
  }

  /**
   * What the pass reads now (null when no sketch moves rows the pass writes)
   *
   * @param anchor The A the chunks far from it are told by (null: only the wide ones)
   * @param view The view of the frame
   * @param gathered The groups whose rows are gathered, framed or not
   */
  private keyOf(
    motion: ExtentMotions,
    anchor: readonly [number, number] | null,
    view: ExtentView,
    gathered: ReadonlySet<RowGroup>,
  ): RunKey | null {
    const reads = motion.reads();
    const motions: Array<readonly unknown[] | null> = new Array(MOTION_SETS + 1).fill(null);
    let moved = 0;
    let parts = 0;
    let sets = 0;
    for (let set = 1; set <= MOTION_SETS; set++) {
      const of = motion.partsOf(set);
      if (!of) continue;
      const bit = 1 << set;
      if (of.turns) parts |= bit << TURNS_SHIFT;
      if (of.before.length === 0) {
        parts |= bit;
      } else if ((reads.sets & bit) !== 0) {
        moved |= bit;
        sets |= bit;
        motions[set] = [of.fallback[0], of.fallback[1], ...of.before];
      } else if (!of.turns) {
        sets |= bit;
      }
    }
    if (sets === 0 && !motion.withoutSet) return null;
    const packed =
      moved |
      ((reads.dashed & moved) << MOTION_DASHED_SHIFT) |
      ((reads.shapes & moved) << MOTION_SHAPES_SHIFT);
    // A chunk of rows moved made, made again for a change or for a new origin, written in place or
    // released runs the pass again, and so does a group that comes to be framed (its target is made
    // then); a chunk of rows no sketch moves does not
    const chunks: ExtentChunk[] = [];
    const contents: number[] = [];
    const versions: number[] = [];
    const origins: number[] = [];
    motion.forEachChunk(sets, (layerId, group, framed, chunk, state, held) => {
      if (!framed && !gathered.has(group)) return;
      const entry = { layerId, group, chunk, state, held };
      chunks.push(entry);
      contents.push(held.content);
      versions.push(chunk.version);
      if (farChunk(entry, anchor)) origins.push(FAR_ORIGIN, FAR_ORIGIN);
      else origins.push(chunk.data.origin[0], chunk.data.origin[1]);
    });
    const { states } = motion;
    const farHeld = farPositionsHeld(view.zoom, view.pixelRatio);
    return { packed, parts, sets, farHeld, motions, states, chunks, contents, versions, origins };
  }

  /**
   * Notes the newest box around the rows moved, by its west and its east (null for none), for the
   * copy of the world A is put on from the next run
   */
  noteMovedSpan(span: readonly [number, number] | null): void {
    this.movedSpan = span;
  }

  /** K, its longitude on the copy of the world nearest the rows moved */
  centerFor(view: ExtentView): [number, number] {
    return [nearestCopyLongitude(view.center[0], this.movedSpan), view.center[1]];
  }

  /** Whether a reference point is to move to K (`centerFor`) */
  movesFrom(anchor: readonly [number, number], view: ExtentView): boolean {
    return anchorMoves(anchor, this.centerFor(view), view.zoom, view.pixelRatio);
  }

  /** Whether A is to move to the center of the camera (on the copy nearest the rows moved) */
  private anchorMovesFor(view: ExtentView): boolean {
    return this.anchor !== null && this.movesFrom(this.anchor, view);
  }

  /** Whether the pass is to run for what it reads now and the view (`run`) */
  stale(table: ExtentTable, view: ExtentView, gathered = NO_GROUPS): boolean {
    const key = this.keyOf(table.extents, this.anchor, view, new Set(gathered));
    if (!key) return this.last !== null || this.targets.size > 0;
    if (!this.last || !sameKey(key, this.last)) return true;
    return this.anchorMovesFor(view);
  }

  /**
   * Runs the pass when it is to run (`stale`), and releases the targets when no sketch moves rows
   * the pass writes
   *
   * @param gathered The groups whose rows the gathering pass reads after it, framed or not
   * @returns Whether it ran
   */
  run(table: ExtentTable, view: ExtentView, gathered = NO_GROUPS): boolean {
    const motion = table.extents;
    const groups = new Set(gathered);
    const read = this.keyOf(motion, this.anchor, view, groups);
    if (!read) {
      this.release();
      return false;
    }
    if (this.last && sameKey(read, this.last) && !this.anchorMovesFor(view)) return false;
    const anchor = this.centerFor(view);
    // The chunks far from A are told again for a new A
    const key =
      this.anchor?.[0] === anchor[0] ? read : (this.keyOf(motion, anchor, view, groups) ?? read);
    this.last = key;
    this.anchor = anchor;
    this.passRuns.edge++;
    const values = this.values;
    this.written = key.sets;
    let { packed } = key;
    for (let set = 1; set <= MOTION_SETS; set++) {
      const of = (packed & (1 << set)) !== 0 ? motion.partsOf(set) : null;
      const last = of?.before.at(-1) ?? null;
      // A set whose part before moves no position: its rows are where their chunks hold them
      if (!values.writeSet(set, last, anchor, of?.fallback ?? anchor, of?.before.slice(0, -1))) {
        packed &= ~(1 << set);
      }
    }
    const passMotion: PassMotion = { packed, parts: key.parts, farHeld: key.farHeld, values };
    this.draw(key.chunks, passMotion, anchor);
    return true;
  }

  /**
   * Draws the chunks of the groups that may be framed or are gathered into their targets
   *
   * The GL state is taken before anything of the pass is made or bound (its program, its vertex
   * array, a target and its framebuffer), so that it is given back as the caller left it: in the
   * render of a frame `prerender` did not come before, the layer goes on drawing into the
   * framebuffer of maplibre after the pass.
   */
  private draw(
    chunks: readonly ExtentChunk[],
    passMotion: PassMotion,
    anchor: readonly [number, number],
  ): void {
    const gl = this.gl;
    const drawn = new Set<RowGroup>();
    const cleared = new Set<RowGroup>();
    let borrow: GlStateBorrow | null = null;
    /** Whether the program of the pass is in use (null before the first chunk framed) */
    let ready: boolean | null = null;
    let arrayBuffer: WebGLBuffer | null = null;
    let bound: RowGroup | null = null;
    try {
      for (const entry of chunks) {
        const { layerId, group, chunk, state } = entry;
        drawn.add(group);
        this.layerOf.set(group, layerId);
        if (ready === null) {
          borrow = new GlStateBorrow(gl, PASS_UNITS);
          arrayBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
          ready = this.begin(passMotion);
        }
        if (!ready) continue;
        // A target made binds its texture to the active unit, one of those taken
        const target = this.targets.targetOf(group, state.rows);
        if (!target) continue;
        if (bound !== group) {
          bound = group;
          gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
          gl.viewport(0, 0, target.width, target.height);
          if (!cleared.has(group)) {
            cleared.add(group);
            gl.clear(gl.DEPTH_BUFFER_BIT);
          }
        }
        // A far chunk is not drawn unless the view holds it (6.5): its rows no other chunk writes
        // are left at 0, rows without extents
        if (!passMotion.farHeld && farChunk(entry, anchor)) continue;
        if (this.pass.draw(chunk, state, passMotion, anchor, target.height)) {
          this.passDraws.edge++;
        }
      }
    } finally {
      if (borrow) {
        if (ready) this.pass.end();
        gl.bindBuffer(gl.ARRAY_BUFFER, arrayBuffer);
        (borrow as GlStateBorrow).restore();
      }
    }
    this.targets.keepOnly(drawn);
    for (const group of [...this.layerOf.keys()]) if (!drawn.has(group)) this.layerOf.delete(group);
  }

  /**
   * Builds the program of the pass when it is not built, and sets the state the pass writes in
   * (the state taken first)
   *
   * @returns Whether the program is in use (false when it cannot be built)
   */
  private begin(passMotion: PassMotion): boolean {
    const gl = this.gl;
    if (!this.pass.ensure()) return false;
    writeExtentsState(gl);
    gl.activeTexture(gl.TEXTURE0 + UNIT_COORDS);
    this.pass.begin(passMotion);
    return true;
  }

  /** Releases the targets (no sketch moves rows the pass writes) */
  release(): void {
    this.targets.release();
    this.layerOf.clear();
    this.last = null;
    this.anchor = null;
    this.written = 0;
  }

  /** The sets whose rows the last run wrote, for the frames (bit s for set s; none without A) */
  get extentSets(): number {
    return this.anchor ? this.written : 0;
  }

  /** The target of the extents of the rows of a group, for the frames (null: none held) */
  extentTextureOf(group: RowGroup): WebGLTexture | null {
    return this.targets.heldOf(group)?.texture ?? null;
  }

  /**
   * Reads the targets of the groups of a layer at once, for the tests on a real WebGL2: the rows of
   * each group and the value of each texel of its target, line by line (0 for a texel not written;
   * null for a group refused a target)
   */
  readTargets(layerId: string): ExtentTargetRead[] {
    const out: ExtentTargetRead[] = [];
    for (const [group, target] of this.targets.entries()) {
      if (this.layerOf.get(group) !== layerId) continue;
      if (!target) {
        out.push({ group, rows: 0, values: null });
        continue;
      }
      this.compactor ??= new ExtentCompactor(this.gl, this.ledger);
      const [values] = readExtentsNow(this.gl, [target], this.compactor);
      out.push({ group, rows: target.rows, values: values ?? null });
    }
    return out;
  }

  /**
   * Reads the target of the aggregates at once, for the tests on a real WebGL2: the four sides of
   * each line (0 for one not written), with the A they are from; null while none is gathered
   */
  readAggregates(): { anchor: readonly [number, number]; values: Float32Array } | null {
    const { held, anchor } = this.gather;
    if (!held || !anchor) return null;
    this.compactor ??= new ExtentCompactor(this.gl, this.ledger);
    const [values] = readExtentsNow(this.gl, [held], this.compactor);
    return values ? { anchor, values } : null;
  }

  /** Deletes everything it holds on the GPU */
  dispose(): void {
    this.gather.dispose();
    this.release();
    this.pass.dispose();
    this.compactor?.dispose();
    this.compactor = null;
  }
}
