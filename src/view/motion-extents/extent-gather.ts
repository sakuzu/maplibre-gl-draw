// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The gathering pass of the extents (6.8): the extents of the aggregates (the whole selection, the
 * features of it with an area, and each set of features framed in a color) taken from the extents
 * of their rows, into one depth target (`AggregateTarget`), on the GPU
 *
 * The rows come as the instances of their frames (`ui/bulk-frames-instances.ts`): those the frames
 * of a selection of many features hold, and, for a selection of a few features and for each set
 * framed in a color, instances made here of the rows a sketch moves alone (`GatherInstances`; the
 * box of the others is held by the CPU, `gather-source.ts`). Each instance is a point for each side
 * (and for each of the two aggregates of the selection), put on the texel of the side in the line of
 * the aggregate, its depth the extent, and the depth test keeps the greatest.
 *
 * The rows of the selection are those its box holds at rest: the ones drawn, and, of many features,
 * the ones of a layer or of a group selected that this client alone hides.
 *
 * The extent of a row is read from the target of the extents of its group where the edge pass wrote
 * it. A row without extents takes the box of its instance, its corners and its center moved by the
 * part of the stack of its set before the last scaling ends (a row no set moves, and one written that
 * waits for its chunk: that box as it is). A row of a set whose stack turns is then, in an aggregate
 * that does not lean with that set, the level box around its corners and its center moved by the
 * part after; in one that does (`tiltingSet`), the box as it is, which what is drawn moves whole.
 *
 * As the frames are (`FrameMotion.drawGroup`), the rows of a group are drawn twice when it has a
 * second origin: those a set moves from the second origin apart, by the motions written for it.
 *
 * The pass runs after the edge pass, and alone when what it reads of the rows alone changed (their
 * state, their instances) or while no chunk is written by the edge pass (a stack that only turns).
 * The extents are offsets from A, as those of the rows; while the edge pass wrote none, A is put by
 * the same rule (`RowExtents.centerFor`).
 *
 * @internal
 */

import type { DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { GpuLedger } from '../gpu-ledger.js';
import { GlStateBorrow, releaseAttributes } from '../layer/gl-state.js';
import { MOTION_SETS, ROW_MOTION_GLSL } from '../renderers/row-motion.js';
import {
  ROW_HIDDEN_POSITION_GLSL,
  ROW_STATE_BOXED_GLSL,
  ROW_STATE_GLSL,
  ROW_STATE_MOTION_GLSL,
  ROW_STATE_TEXTURE_UNIT,
  type RowStateTexture,
  RowStateUniforms,
} from '../renderers/row-state.js';
import { createProgram } from '../shaders/helpers.js';
import { ProgramAhead } from '../shaders/program-ahead.js';
import { type BuiltInstances, FLOATS_PER_ROW } from '../ui/bulk-frames-instances.js';
import { FRAME_MOTION_ROW_GLSL, FrameMotion } from '../ui/bulk-frames-motion.js';
import { EXTENT_FRAMES_TEXTURE_UNIT } from './extent-frames.js';
import { EXTENT_AFTER_GLSL, EXTENT_MAP_GLSL, EXTENT_READ_GLSL } from './extent-glsl.js';
import type { ExtentMotions } from './extent-motions.js';
import {
  AGGREGATE_LINE,
  AGGREGATE_TARGET_LINES,
  AGGREGATE_TARGET_WIDTH,
  AggregateTarget,
  type ExtentPassCounts,
  type ExtentView,
  MOTION_EXTENTS_PART,
  writeExtentsState,
} from './extent-targets.js';

/** The bytes of an instance */
const STRIDE = FLOATS_PER_ROW * 4;

/** The attributes of the pass: the two halves of an instance */
const ATTRIBUTES: readonly number[] = [0, 1];

/** The texture units the pass binds a texture to */
const PASS_UNITS: readonly number[] = [0, ROW_STATE_TEXTURE_UNIT, EXTENT_FRAMES_TEXTURE_UNIT];

/**
 * The vertex shader of the gathering pass
 *
 * @internal
 */
export const EXTENT_GATHER_VERTEX_SOURCE = `#version 300 es
precision highp float;
precision highp int;
${ROW_STATE_GLSL}${ROW_STATE_BOXED_GLSL}${ROW_STATE_MOTION_GLSL}${ROW_MOTION_GLSL}${FRAME_MOTION_ROW_GLSL}${EXTENT_MAP_GLSL}${EXTENT_READ_GLSL}${EXTENT_AFTER_GLSL}
// The instance of the frame of a row: its box from an origin of its group, then the row, the half
// extent of its marker and its kind (bit 0: one position; bit 1: the second origin; bit 2: written,
// its set not read)
layout(location = 0) in vec4 a_bounds;
layout(location = 1) in vec4 a_meta;

// The target of the extents of the rows of the group, and the sets whose rows the edge pass wrote
// (bit s for set s, bit 0 for the rows of no set; 0 for a group without a target)
uniform highp sampler2D u_extent_rows;
uniform int u_extent_sets;
// The two origins of the group from A (degrees)
uniform vec4 u_gather_origins;
// The line of the aggregate, or -1 for the two aggregates of the selection
uniform int u_gather_line;
// The set each aggregate leans with (0 for none): the second is that of the features with an area
uniform ivec2 u_gather_tilts;

// The level box around the corners and the center of a box, each moved by the part before of the
// stack of the set of the row (offsets from A)
vec4 gatherInstanceBox(uint state, vec4 bounds, vec2 origin) {
    vec2 at = rowMotionOffset(state, extentCenter(bounds));
    vec2 shift = origin * g_origin_shift_on;
    // Not moved: the box of the instance as it is
    if (g_origin_shift_on > 0.5) return bounds + shift.xyxy;
    vec4 box = at.xyxy;
    for (int corner = 0; corner < 4; corner++) {
        at = rowMotionOffset(state, extentCorner(bounds, corner));
        box = vec4(min(box.xy, at), max(box.zw, at));
    }
    return box;
}

void main() {
    gl_PointSize = 1.0;
    gl_Position = ${ROW_HIDDEN_POSITION_GLSL};
    int side = gl_VertexID & 3;
    int aggregate = gl_VertexID >> 2;
    int row = int(a_meta.x);
    bool second = mod(a_meta.w, 4.0) > 1.5;
    uint state = frameMotionState(readRowState(row), a_meta.w);
    // The state marks the rows the box of the selection holds, those this client alone hides among
    // them (no chunk draws them: by the box of their instance); those of a set framed in a color are
    // listed, and the hidden ones are in no box
    if (u_gather_line < 0 ? !rowStateBoxed(state) : rowStateHidden(state)) return;
    // Only a row with an area is in the second aggregate of the selection
    if (aggregate == 1 && mod(a_meta.w, 2.0) > 0.5) return;
    if (!frameMotionDrawn(state, second)) return;
    int motionSet = rowStateMotion(state);
    vec4 box = vec4(0.0);
    bool written = a_meta.w <= 3.5 && ((u_extent_sets >> motionSet) & 1) != 0 &&
        extentRowRead(u_extent_rows, row, box);
    if (!written) {
        box = gatherInstanceBox(state, a_bounds, second ? u_gather_origins.zw : u_gather_origins.xy);
    }
    float depth;
    if (extentTurns(motionSet) && motionSet != u_gather_tilts[aggregate]) {
        // In an aggregate that does not lean with its set: the level box around its frame
        vec2 at = extentAfter(motionSet, extentCenter(box));
        vec4 level = at.xyxy;
        for (int corner = 0; corner < 4; corner++) {
            at = extentAfter(motionSet, extentCorner(box, corner));
            level = vec4(min(level.xy, at), max(level.zw, at));
        }
        box = level;
        written = false;
    }
    if (written) {
        // As the edge pass wrote it
        depth = extentTexel(u_extent_rows, row, side);
    } else {
        depth = extentDepth(side == 0 ? -box.x : (side == 1 ? box.z : (side == 2 ? -box.y : box.w)));
    }
    float line = float(u_gather_line < 0 ? aggregate : u_gather_line);
    gl_Position = vec4(
        (float(side) + 0.5) * ${2 / AGGREGATE_TARGET_WIDTH} - 1.0,
        (line + 0.5) / ${AGGREGATE_TARGET_LINES}.0 * 2.0 - 1.0,
        2.0 * depth - 1.0,
        1.0
    );
}`;

/**
 * The fragment shader of the gathering pass: it writes the depth only
 *
 * @internal
 */
export const EXTENT_GATHER_FRAGMENT_SOURCE = `#version 300 es
precision highp float;

void main() {}`;

/**
 * The instances of rows of one group the pass draws
 *
 * @internal
 */
export interface GatherRows {
  readonly group: RowGroup;
  /** The texture of the state of the rows of the group */
  readonly state: RowStateTexture;
  readonly buffer: WebGLBuffer;
  /** The instances as the buffer holds them (`FLOATS_PER_ROW` values a row) */
  readonly data: Float32Array;
  /** Where the instances start in the buffer, in bytes */
  readonly at: number;
  readonly count: number;
  readonly origin: readonly [number, number];
  /** The second origin (the first itself when the group has one) */
  readonly second: readonly [number, number];
}

/**
 * An aggregate the pass writes: the two of the selection, or that of a set framed in a color
 *
 * @internal
 */
export interface GatherAggregate {
  /** The line it is written in (`AGGREGATE_LINE.selection`: that line, and that of the areas) */
  readonly line: number;
  /**
   * The set each of its boxes leans with (`tiltingSet`): the box of all of its rows, and for the
   * selection the box of those with an area (0 for a level box). Of a selection of many features,
   * both lean with the set of the selection whole
   */
  readonly tilts: readonly [number, number];
  readonly rows: readonly GatherRows[];
  /**
   * What tells the instances of its rows from others, compared value by value: an object another
   * one stands in for whenever they are made or written again, and the textures of the state
   */
  readonly made: readonly unknown[];
}

/**
 * What a run of the pass reads
 *
 * @internal
 */
export interface GatherPlan {
  /** The rows as they are placed, whose sets move them */
  readonly reader: DrawnRows;
  readonly motion: ExtentMotions;
  readonly aggregates: readonly GatherAggregate[];
}

/**
 * The groups of the rows a run of the pass gathers (with a group once for each aggregate): the edge
 * pass writes the extents of their rows first, framed or not
 *
 * @internal
 */
export function* groupsGathered(plan: GatherPlan | null): Iterable<RowGroup> {
  for (const { rows } of plan?.aggregates ?? []) for (const { group } of rows) yield group;
}

/**
 * The extents of the rows as the pass reads them (`RowExtents`)
 *
 * @internal
 */
export interface GatherExtents {
  readonly anchor: readonly [number, number] | null;
  readonly extentSets: number;
  readonly passRuns: ExtentPassCounts;
  readonly passDraws: ExtentPassCounts;
  extentTextureOf(group: RowGroup): WebGLTexture | null;
  /** The center of the camera, on the copy of the world nearest the rows moved */
  centerFor(view: ExtentView): [number, number];
  /** Whether a reference point is to move to the center of the camera */
  movesFrom(anchor: readonly [number, number], view: ExtentView): boolean;
}

/** The uniforms of the program of the pass, but those of the state of the rows and the motions */
interface GatherLocations {
  readonly rows: WebGLUniformLocation | null;
  readonly sets: WebGLUniformLocation | null;
  readonly origins: WebGLUniformLocation | null;
  readonly line: WebGLUniformLocation | null;
  readonly tilts: WebGLUniformLocation | null;
}

/**
 * The gathering pass: its program and its vertex array (which names no buffer after a run), made
 * when it first runs and held until the GPU side of the instance goes, the target of the aggregates,
 * and when it runs
 *
 * `run` is called once a frame after the edge pass, with what there is to gather (null while no
 * sketch moves a row framed: the target is released then).
 *
 * @internal
 */
export class ExtentGather {
  /** The reference point of the extents of the target (null while it holds none) */
  anchor: readonly [number, number] | null = null;
  private readonly target: AggregateTarget;
  private readonly motion = new FrameMotion();
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private rowState: RowStateUniforms | null = null;
  private locations: GatherLocations | null = null;
  /** Whether the program did not build (it is not tried again) */
  private broken = false;
  /** What the last run read (null before one, and once the target is released) */
  private last: readonly unknown[] | null = null;
  readonly ahead: ProgramAhead;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
    private readonly extents: GatherExtents,
  ) {
    this.target = new AggregateTarget(gl, ledger);
    this.ahead = new ProgramAhead(gl, ledger, MOTION_EXTENTS_PART);
  }

  /** The target of the aggregates as the last run wrote it (null: none held) */
  get held() {
    return this.last && !this.broken ? this.target.held : null;
  }

  /** What the pass reads for a plan: compared value by value */
  private keyOf({ motion, aggregates }: GatherPlan): unknown[] {
    const key: unknown[] = [this.extents.passRuns.edge, this.extents.anchor, motion.gatherStates];
    for (let set = 1; set <= MOTION_SETS; set++) {
      const parts = motion.partsOf(set);
      if (parts) key.push(set, ...parts.fallback, ...parts.before, null, ...parts.after);
    }
    for (const { line, tilts, made } of aggregates) key.push(line, ...tilts, ...made);
    return key;
  }

  /** Whether the pass is to run for what it reads now and the view (null: nothing to gather) */
  stale(plan: GatherPlan | null, view: ExtentView): boolean {
    if (!plan) return this.last !== null;
    if (!this.last || !sameValues(this.last, this.keyOf(plan))) return true;
    // The extents of the rows keep their own reference point: the edge pass moves it
    return (
      !this.extents.anchor && this.anchor !== null && this.extents.movesFrom(this.anchor, view)
    );
  }

  /**
   * Runs the pass when it is to run (`stale`), and releases the target when there is nothing to
   * gather
   *
   * @returns Whether it ran
   */
  run(plan: GatherPlan | null, view: ExtentView): boolean {
    if (!plan) {
      this.release();
      return false;
    }
    if (!this.stale(plan, view)) return false;
    this.last = this.keyOf(plan);
    const anchor = this.extents.anchor ?? this.extents.centerFor(view);
    this.anchor = [anchor[0], anchor[1]];
    this.extents.passRuns.gather++;
    const gl = this.gl;
    // The state is taken before anything of the pass is made or bound (as in the edge pass)
    const arrayBuffer: WebGLBuffer | null = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    const borrow = new GlStateBorrow(gl, PASS_UNITS);
    try {
      this.draw(plan, this.anchor);
    } finally {
      gl.bindBuffer(gl.ARRAY_BUFFER, arrayBuffer);
      borrow.restore();
    }
    return true;
  }

  /** Clears the target and draws the instances of every aggregate into it */
  private draw(plan: GatherPlan, anchor: readonly [number, number]): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    const target = this.target.ensure();
    if (!target || !this.ensure()) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, target.width, target.height);
    writeExtentsState(gl);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    const l = this.locations as GatherLocations;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    if (l.rows) gl.uniform1i(l.rows, EXTENT_FRAMES_TEXTURE_UNIT);
    this.motion.begin(gl, plan.reader, anchor);
    for (const { line, tilts, rows } of plan.aggregates) {
      const selection = line === AGGREGATE_LINE.selection;
      if (l.line) gl.uniform1i(l.line, selection ? -1 : line);
      if (l.tilts) gl.uniform2i(l.tilts, tilts[0], tilts[1]);
      for (const each of rows) this.drawRows(each, anchor, selection ? 8 : 4);
    }
    releaseAttributes(gl, this.vao, ATTRIBUTES);
  }

  /** Draws the instances of rows of one group (twice when it has a second origin) */
  private drawRows(rows: GatherRows, anchor: readonly [number, number], vertices: number): void {
    const gl = this.gl;
    const l = this.locations as GatherLocations;
    const { origin, second, count, at } = rows;
    const texture = this.extents.extentTextureOf(rows.group);
    if (l.sets) gl.uniform1i(l.sets, texture ? this.extents.extentSets | 1 : 0);
    if (l.origins) {
      const [x, y] = anchor;
      gl.uniform4f(l.origins, origin[0] - x, origin[1] - y, second[0] - x, second[1] - y);
    }
    gl.activeTexture(gl.TEXTURE0 + EXTENT_FRAMES_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    this.rowState?.bind(rows.state);
    gl.bindBuffer(gl.ARRAY_BUFFER, rows.buffer);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, STRIDE, at);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE, at + 16);
    this.motion.drawGroup(gl, origin, second, () => {
      gl.drawArraysInstanced(gl.POINTS, 0, vertices, count);
      this.extents.passDraws.gather++;
    });
  }

  /** Starts to build the program before it is drawn with (false when there is nothing to start) */
  startAhead(): boolean {
    if (this.program || this.broken) return false;
    return this.ahead.start('', () => ({
      vertex: EXTENT_GATHER_VERTEX_SOURCE,
      fragment: EXTENT_GATHER_FRAGMENT_SOURCE,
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
        this.ahead.take(EXTENT_GATHER_VERTEX_SOURCE, EXTENT_GATHER_FRAGMENT_SOURCE) ??
        createProgram(gl, EXTENT_GATHER_VERTEX_SOURCE, EXTENT_GATHER_FRAGMENT_SOURCE);
    } catch (error) {
      this.broken = true;
      console.warn('The gathering pass of the extents did not build:', error);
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
      rows: at('u_extent_rows'),
      sets: at('u_extent_sets'),
      origins: at('u_gather_origins'),
      line: at('u_gather_line'),
      tilts: at('u_gather_tilts'),
    };
    this.motion.locate(gl, program);
    this.rowState = new RowStateUniforms(gl, program);
    this.program = program;
    this.vao = vao;
    return true;
  }

  /** Releases the target (no sketch moves a row framed) */
  release(): void {
    this.target.release();
    this.last = null;
    this.anchor = null;
  }

  /** Deletes everything it holds on the GPU */
  dispose(): void {
    this.release();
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
    this.motion.release();
    this.vao = null;
    this.program = null;
    this.locations = null;
    this.rowState = null;
  }
}

/**
 * Whether two lists hold the same values
 *
 * @internal
 */
export function sameValues(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
}

/**
 * Instances of rows of one group as they were made (`buildFrameInstancesOf`)
 *
 * @internal
 */
export interface GatherPart {
  readonly group: RowGroup;
  readonly built: BuiltInstances;
}

/**
 * The instances made for one holder, in one buffer
 *
 * @internal
 */
export interface MadeInstances {
  readonly key: readonly unknown[];
  readonly buffer: WebGLBuffer | null;
  readonly parts: ReadonlyMap<RowGroup, { readonly built: BuiltInstances; readonly at: number }>;
  /** The rows of the holder framed from their features, with no instance */
  readonly without: RowsByGroup;
  /** The groups its rows were in (null when a row was in none drawn: any group may hold it since) */
  readonly from: readonly RowGroup[] | null;
}

/**
 * Rows, by the groups they are in
 *
 * @internal
 */
export type RowsByGroup = ReadonlyArray<readonly [RowGroup, readonly number[]]>;

/**
 * The instances made for the pass alone, one buffer a holder (a set framed in a color, or the
 * selection of a few features): those of the rows a sketch moves, recorded in the ledger under
 * `motionExtents`, made again when the key of what they come from changes
 *
 * @internal
 */
export class GatherInstances {
  private readonly holders = new Map<string, MadeInstances>();
  /** The instances made (one a row), counted for the tests */
  built = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
  ) {}

  /** The instances of a holder, when they were made for a key (null: to be made) */
  heldFor(holder: string, key: readonly unknown[]): MadeInstances | null {
    const held = this.holders.get(holder);
    return held && sameValues(held.key, key) ? held : null;
  }

  /** The instances made last for a holder (undefined: none) */
  of(holder: string): MadeInstances | undefined {
    return this.holders.get(holder);
  }

  /** The instances of rows of a group made last for a holder (undefined: none) */
  before(holder: string, group: RowGroup): BuiltInstances | undefined {
    return this.holders.get(holder)?.parts.get(group)?.built;
  }

  /** Puts the instances made of a holder in place of those it had */
  put(
    holder: string,
    key: readonly unknown[],
    made: readonly GatherPart[],
    from: readonly RowGroup[] | null,
  ): MadeInstances {
    const { gl, ledger } = this;
    const count = made.reduce((sum, { built }) => sum + built.count, 0);
    let buffer = this.holders.get(holder)?.buffer ?? null;
    if (count === 0 && buffer) {
      this.drop(buffer);
      buffer = null;
    }
    const parts = new Map<RowGroup, { built: BuiltInstances; at: number }>();
    if (count > 0) {
      const data = new Float32Array(count * FLOATS_PER_ROW);
      let at = 0;
      for (const { group, built } of made) {
        if (built.count === 0) continue;
        data.set(built.data, at);
        parts.set(group, { built, at: at * 4 });
        at += built.data.length;
      }
      if (!buffer) {
        buffer = gl.createBuffer();
        if (buffer) ledger.record(buffer, MOTION_EXTENTS_PART, 'buffer');
      }
      if (buffer) {
        const arrayBuffer: WebGLBuffer | null = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, arrayBuffer);
        ledger.record(buffer, MOTION_EXTENTS_PART, 'buffer', data.byteLength);
      }
    }
    this.built += count;
    const without = made
      .filter(({ built }) => built.without.length > 0)
      .map(({ group, built }) => [group, built.without] as const);
    const held = { key, buffer, parts, without, from };
    this.holders.set(holder, held);
    return held;
  }

  /** Releases the instances of the holders that are not among `holders` */
  keepOnly(holders: ReadonlySet<string>): void {
    for (const [holder, { buffer }] of this.holders) {
      if (holders.has(holder)) continue;
      if (buffer) this.drop(buffer);
      this.holders.delete(holder);
    }
  }

  private drop(buffer: WebGLBuffer): void {
    this.ledger.release(buffer);
    this.gl.deleteBuffer(buffer);
  }
}
