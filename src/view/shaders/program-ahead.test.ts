// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A program started before it is drawn with (`ProgramAhead`): given to GL once, taken in place of
 * building another, drawn with once where the browser tells that it is built, and deleted when it
 * is not the one asked for. Nothing of it stays in the ledger
 */

import { describe, expect, it, vi } from 'vitest';
import { createCountingGL } from '../../test-utils.js';
import { GpuLedger } from '../gpu-ledger.js';
import { createProgram } from './helpers.js';
import { ProgramAhead } from './program-ahead.js';

const SOURCES = { vertex: '#version 300 es\n// vertex', fragment: '#version 300 es\n// fragment' };
const OTHERS = { vertex: '#version 300 es\n// other', fragment: SOURCES.fragment };

/** What the GL answers about a program */
interface Told {
  /** Whether the browser tells that a program is built without waiting for it */
  parallel?: boolean;
  built?: boolean;
  linked?: boolean;
  lost?: boolean;
}

/** The programs a ledger holds */
const programs = (ledger: GpuLedger): number => ledger.snapshot().objectsByKind.program ?? 0;

/** The program of the sources, as a renderer gets it */
const build = (gl: WebGL2RenderingContext, ahead: ProgramAhead): WebGLProgram =>
  ahead.take(SOURCES.vertex, SOURCES.fragment) ??
  createProgram(gl, SOURCES.vertex, SOURCES.fragment);

function scene(told: Told = {}) {
  const counted = createCountingGL();
  const state = { parallel: true, built: true, linked: true, lost: false, ...told };
  const extension = { COMPLETION_STATUS_KHR: 'completion' };
  const gl = new Proxy(counted.gl, {
    get(target, prop, receiver) {
      if (prop === 'getExtension') return () => (state.parallel ? extension : null);
      if (prop === 'isContextLost') return () => state.lost;
      if (prop === 'getProgramParameter') {
        return (_program: unknown, asked: unknown) =>
          asked === extension.COMPLETION_STATUS_KHR ? state.built : state.linked;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  const ledger = new GpuLedger();
  const ahead = new ProgramAhead(gl, ledger, 'frames');
  const count = (name: string) => counted.calls.get(name) ?? 0;
  return { gl, ledger, ahead, state, count };
}

describe('a program started ahead', () => {
  it('is started once for a variant, and recorded until it is taken', () => {
    const { ledger, ahead, count } = scene();
    const sourcesOf = vi.fn(() => SOURCES);
    expect(ahead.start('flat', sourcesOf)).toBe(true);
    expect(ahead.start('flat', sourcesOf)).toBe(false);
    expect(sourcesOf).toHaveBeenCalledTimes(1);
    expect(count('linkProgram')).toBe(1);
    expect(programs(ledger)).toBe(1);
  });

  it('is not started on a lost context', () => {
    const { ahead, count, state } = scene();
    state.lost = true;
    expect(ahead.start('', () => SOURCES)).toBe(false);
    expect(count('createProgram')).toBe(0);
  });

  it('is asked nothing when it is started', () => {
    const { ahead, count } = scene();
    ahead.start('', () => SOURCES);
    expect(count('getShaderParameter')).toBe(0);
    expect(count('getShaderInfoLog')).toBe(0);
    // The shaders go with the program
    expect(count('deleteShader')).toBe(2);
  });

  it('is taken for its sources in place of building another', () => {
    const { gl, ledger, ahead, count } = scene();
    ahead.start('', () => SOURCES);
    build(gl, ahead);
    expect(count('createProgram')).toBe(1);
    expect(count('deleteShader')).toBe(2);
    expect(count('deleteProgram')).toBe(0);
    expect(programs(ledger)).toBe(0);
    // Another of the same sources is built, as it was taken
    build(gl, ahead);
    expect(count('createProgram')).toBe(2);
  });

  it('is deleted when another is asked for, or another variant is started', () => {
    const { gl, ledger, ahead, count } = scene();
    ahead.start('flat', () => SOURCES);
    expect(ahead.start('globe', () => OTHERS)).toBe(true);
    expect(count('deleteProgram')).toBe(1);
    build(gl, ahead);
    expect(count('createProgram')).toBe(3);
    expect(count('deleteProgram')).toBe(2);
    expect(programs(ledger)).toBe(0);
  });

  it('is deleted when its renderer goes', () => {
    const { ledger, ahead, count } = scene();
    ahead.drop();
    expect(count('deleteProgram')).toBe(0);
    ahead.start('', () => SOURCES);
    ahead.drop();
    expect(count('deleteProgram')).toBe(1);
    expect(programs(ledger)).toBe(0);
  });

  it('is drawn with once, when the browser tells that it is built', () => {
    const { ahead, state } = scene({ built: false });
    const draw = vi.fn();
    expect(ahead.settle(draw)).toBe(false);
    ahead.start('', () => SOURCES);
    expect(ahead.settle(draw)).toBe(true);
    expect(draw).not.toHaveBeenCalled();
    state.built = true;
    expect(ahead.settle(draw)).toBe(true);
    expect(ahead.settle(draw)).toBe(false);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('is not drawn with where the browser does not tell', () => {
    const { ahead } = scene({ parallel: false });
    const draw = vi.fn();
    ahead.start('', () => SOURCES);
    expect(ahead.settle(draw)).toBe(false);
    expect(draw).not.toHaveBeenCalled();
  });

  it('is not drawn with when it does not link, which is told when it is taken', () => {
    const { gl, ledger, ahead, count } = scene({ linked: false });
    const draw = vi.fn();
    ahead.start('', () => SOURCES);
    expect(ahead.settle(draw)).toBe(true);
    expect(ahead.settle(draw)).toBe(false);
    expect(draw).not.toHaveBeenCalled();
    expect(() => build(gl, ahead)).toThrow(/Program link error/);
    expect(count('deleteProgram')).toBe(2);
    expect(count('deleteShader')).toBe(4);
    expect(programs(ledger)).toBe(0);
  });
});
