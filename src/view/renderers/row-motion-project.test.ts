// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The projection of the rows moved by a set of motion (`ROW_MOTION_PROJECT_GLSL`) is a copy of the
 * projection the other drawings use, with the shift of the origin of the turn of the instance
 * (`g_origin_shift`) in place of `u_origin_shift`, multiplied by `g_origin_shift_on`: an unmoved
 * row projects as the others only while the copy matches its original. Each copied function, with
 * that multiplication taken out and the names of the copy given back, is the original, but for
 * comments and spaces
 */

import { describe, expect, it } from 'vitest';
import { OFFSET_MODE_GLSL } from '../shaders/helpers.js';
import { TERRAIN_SHADE_VERTEX_GLSL } from '../shaders/terrain-shade.js';
import { ROW_MOTION_PROJECT_GLSL } from './row-motion.js';

/** The multiplication the copy adds to the shift of the origin */
const SHIFT_ON = ' * g_origin_shift_on';

/** The source of a function of GLSL, from its return type to its closing brace */
function functionOf(glsl: string, name: string): string {
  const start = new RegExp(`\\b(?:void|float|vec2|vec4)\\s+${name}\\s*\\(`).exec(glsl);
  if (!start) throw new Error(`no function ${name}`);
  const open = glsl.indexOf('{', start.index);
  let depth = 0;
  for (let i = open; i < glsl.length; i++) {
    if (glsl[i] === '{') depth++;
    else if (glsl[i] === '}' && --depth === 0) return glsl.slice(start.index, i + 1);
  }
  throw new Error(`the function ${name} does not end`);
}

/** GLSL without its comments, its spaces collapsed */
function normalized(glsl: string): string {
  return glsl
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A copied function with the multiplication by `g_origin_shift_on` taken out (once each) */
function copied(name: string, shifts: number): string {
  const source = normalized(functionOf(ROW_MOTION_PROJECT_GLSL, name));
  expect(source.split(SHIFT_ON).length - 1).toBe(shifts);
  return source.replaceAll(SHIFT_ON, '');
}

/** An original function with the names of the copy */
function original(glsl: string, name: string, names: Record<string, string>): string {
  let source = normalized(functionOf(glsl, name));
  for (const [from, to] of Object.entries(names)) source = source.replaceAll(from, to);
  return source;
}

describe('the projection of the rows moved by a set of motion', () => {
  it('is project_position_to_clipspace_from_offset with the shift of the origin switched', () => {
    expect(copied('rowMotionProject', 1)).toBe(
      original(OFFSET_MODE_GLSL, 'project_position_to_clipspace_from_offset', {
        project_position_to_clipspace_from_offset: 'rowMotionProject',
        lngLatOffset: 'offset',
        u_origin_shift: 'g_origin_shift',
      }),
    );
  });

  it('is shade_mercator_offset with the shift of the origin switched', () => {
    expect(copied('rowMotionShade', 1)).toBe(
      original(OFFSET_MODE_GLSL, 'shade_mercator_offset', {
        shade_mercator_offset: 'rowMotionShade',
        lngLatOffset: 'offset',
        u_origin_shift: 'g_origin_shift',
      }),
    );
  });

  it('gives an offset the shift of the turn 0 makes the one of its turn, or of a moved row', () => {
    expect(normalized(functionOf(ROW_MOTION_PROJECT_GLSL, 'rowMotionFromOrigin'))).toBe(
      'vec2 rowMotionFromOrigin(vec2 offset) { return offset + ' +
        '(g_origin_shift - u_origin_shift) * g_origin_shift_on - ' +
        'u_origin_shift * (1.0 - g_origin_shift_on); }',
    );
  });

  it('is emitShadeOffset reading the shading of the copy', () => {
    expect(copied('rowMotionEmitShade', 0)).toBe(
      original(TERRAIN_SHADE_VERTEX_GLSL, 'emitShadeOffset', {
        emitShadeOffset: 'rowMotionEmitShade',
        shade_mercator_offset: 'rowMotionShade',
        lngLatOffset: 'offset',
      }),
    );
  });
});
