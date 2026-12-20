// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The programs of a selection that moves, built one step a frame before it moves
 * (`startMotionProgram`): each of the five is started, then drawn with once, and nothing is called
 * after that. What a draw made ahead needs is in the ledger while it is held, and is deleted after
 * the draw
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { createCountingGL } from '../../test-utils.js';
import { GpuLedger } from '../gpu-ledger.js';
import { PointShapeRenderer } from '../renderers/point/point-shape.js';
import { StrokeRenderer } from '../renderers/stroke.js';
import type { ShaderData } from '../shaders/helpers.js';
import { BulkFramesRenderer } from '../ui/bulk-frames.js';
import { RowExtents } from './extent-pass.js';
import { startMotionProgram } from './motion-programs.js';

const PROGRAMS = 5;

const shaderData: ShaderData = { variantName: 'flat', vertexShaderPrelude: '', define: '' };

const mapStub = {
  getCanvas: () => ({ width: 800, height: 600, clientWidth: 800, clientHeight: 600 }),
  getZoom: () => 14,
  getTerrain: () => null,
  transform: { tileSize: 512 },
} as unknown as MapLibreMap;

/** The renderers on a GL that keeps the objects it made and tells that a program is built */
function scene() {
  const counted = createCountingGL();
  const live = new Set<object>();
  const ledger = new GpuLedger();
  /** What is bound now, by what it is bound to */
  const bound = new Map<string, unknown>();
  /** For each draw: whether the ledger holds every object there is, and the textures bound */
  const atDraws: Array<{ recorded: boolean; unit0: unknown; unit1: unknown }> = [];
  let unit = 0;
  const gl = new Proxy(counted.gl, {
    get(target, prop) {
      if (prop === 'getExtension') return () => ({ COMPLETION_STATUS_KHR: 'completion' });
      const value = Reflect.get(target, prop);
      if (typeof prop !== 'string' || typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = (value as (...a: unknown[]) => unknown)(...args);
        if (/^create(?!Shader)/.test(prop)) live.add(result as object);
        if (/^delete(?!Shader)/.test(prop) && args[0]) live.delete(args[0] as object);
        // The constants of the GL of the test do not follow one another
        if (prop === 'activeTexture') {
          unit = args[0] === target.TEXTURE1 ? 1 : (args[0] as number) - target.TEXTURE0;
        }
        if (prop === 'bindTexture') bound.set(`texture ${unit}`, args[1]);
        if (prop === 'useProgram') bound.set('program', args[0]);
        if (prop === 'bindVertexArray') bound.set('vertex array', args[0]);
        if (prop === 'bindBuffer') bound.set('buffer', args[1]);
        if (/^draw(Arrays|Elements)/.test(prop)) {
          atDraws.push({
            recorded: [...live].every((object) => ledger.holds(object)),
            unit0: bound.get('texture 0'),
            unit1: bound.get('texture 1'),
          });
        }
        return result;
      };
    },
  });
  const extents = new RowExtents(gl, ledger);
  const renderers = {
    bulkFramesRenderer: new BulkFramesRenderer(gl, ledger),
    strokeRenderer: new StrokeRenderer(mapStub, gl, undefined, undefined, ledger),
    pointShapeRenderer: new PointShapeRenderer(mapStub, gl, undefined, undefined, ledger),
  };
  renderers.strokeRenderer.ensureShader(shaderData);
  renderers.pointShapeRenderer.ensureShader(shaderData);
  const step = () => startMotionProgram(gl, extents, renderers, shaderData);
  return { counted, live, ledger, bound, atDraws, step };
}

describe('the programs of a selection that moves', () => {
  it('are each started and drawn with once, one step a frame', () => {
    const { counted, live, ledger, step } = scene();
    const before = { live: live.size, objects: ledger.snapshot().objects };
    const links = () => counted.calls.get('linkProgram') ?? 0;
    const linked = links();
    for (let i = 1; i <= PROGRAMS; i++) {
      expect(step()).toBe(true);
      expect(links()).toBe(linked + i);
      expect(counted.draws()).toBe(0);
    }
    for (let i = 1; i <= PROGRAMS; i++) {
      expect(step()).toBe(true);
      expect(counted.draws()).toBe(i);
      // Only the programs are left of it, in GL and in the ledger
      expect(live.size).toBe(before.live + PROGRAMS);
      expect(ledger.snapshot().objects).toBe(before.objects + PROGRAMS);
      expect(ledger.audit()).toBe(true);
    }
    const total = counted.total();
    expect(step()).toBe(false);
    expect(counted.total()).toBe(total);
  });

  it('are drawn with what the ledger holds and an empty unit 0, and what was bound is given back', () => {
    const { bound, atDraws, step } = scene();
    while (step());
    expect(atDraws).toHaveLength(PROGRAMS);
    for (const { recorded, unit0, unit1 } of atDraws) {
      expect(recorded).toBe(true);
      expect(unit0).toBe(null);
      expect(typeof unit1).toBe('object');
      expect(unit1).not.toBe(null);
    }
    // The GL of the test gives 4096 for whatever was bound before
    expect(bound.get('texture 0')).toBe(4096);
    expect(bound.get('texture 1')).toBe(4096);
    expect(bound.get('program')).toBe(4096);
    expect(bound.get('vertex array')).toBe(4096);
    expect(bound.get('buffer')).toBe(null);
  });
});
