// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A program the GPU begins to compile before it is first drawn with
 *
 * Asking whether a shader or a program was built waits until it is. The programs that draw while a
 * selection moves are large, and building them all in the frame a drag starts in stops that frame
 * for about a second when the browser has none of them in its cache. So they are started once
 * something that can be dragged is selected, one in a frame (`startMotionProgram`), and nothing is
 * asked of them that waits: the first draw takes the one started in place of building another
 * (`createProgram`), and waits only for what is left of it.
 */

import type { GpuLedger } from '../gpu-ledger.js';
import { startProgram } from './helpers.js';

/** The sources of a program */
interface ProgramSources {
  readonly vertex: string;
  readonly fragment: string;
}

/**
 * The program of a renderer started ahead (one at a time), recorded in the ledger under the part of
 * the renderer until it is taken
 *
 * @internal
 */
export class ProgramAhead {
  private held: {
    readonly variant: string;
    readonly sources: ProgramSources;
    readonly program: WebGLProgram;
    /** Whether nothing is left to do for it before it is taken */
    settled: boolean;
  } | null = null;

  /**
   * @param part The part of the ledger the program is recorded under
   */
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
    private readonly part: string,
  ) {}

  /**
   * Starts the program of a variant, in place of the one started of another variant
   *
   * @param variant What tells the sources apart (the projection variant, or '' for a program that
   *   has one form)
   * @returns Whether it was started (false when that of the variant was and is not taken yet, and
   *   on a lost context)
   */
  start(variant: string, sourcesOf: () => ProgramSources): boolean {
    if (this.held?.variant === variant || this.gl.isContextLost()) return false;
    this.drop();
    const sources = sourcesOf();
    const program = startProgram(this.gl, sources.vertex, sources.fragment);
    this.ledger.record(program, this.part, 'program');
    this.held = { variant, sources, program, settled: false };
    return true;
  }

  /**
   * Draws with the program once it is built, so that what the GPU makes for its first draw is made
   * too. Only where the browser tells that a program is built without waiting for it
   * (`KHR_parallel_shader_compile`)
   *
   * @param draw Draws with it, in the state it will draw in, and leaves no mark (what it makes on
   *   the GPU is recorded in the ledger given)
   * @returns Whether to call it again in the next frame
   */
  settle(draw: (program: WebGLProgram, ledger: GpuLedger) => void): boolean {
    const { gl, held } = this;
    if (!held || held.settled) return false;
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    if (!parallel) {
      held.settled = true;
      return false;
    }
    const { program } = held;
    if (!gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) return true;
    held.settled = true;
    // One that did not build is told when it is taken
    if (gl.getProgramParameter(program, gl.LINK_STATUS)) draw(program, this.ledger);
    return true;
  }

  /**
   * Gives the program started from these sources once it is linked, waiting for it: it is the
   * caller's from now on. Null when none was started (one started from other sources is deleted) or
   * when it does not link: `createProgram` then builds it, and tells what does not
   */
  take(vertex: string, fragment: string): WebGLProgram | null {
    const { gl, held } = this;
    const same = held?.sources.vertex === vertex && held.sources.fragment === fragment;
    if (!held || !same || !gl.getProgramParameter(held.program, gl.LINK_STATUS)) {
      this.drop();
      return null;
    }
    this.held = null;
    this.ledger.release(held.program);
    return held.program;
  }

  /** Deletes the program started and not taken */
  drop(): void {
    if (!this.held) return;
    const { program } = this.held;
    this.held = null;
    this.ledger.release(program);
    this.gl.deleteProgram(program);
  }
}
