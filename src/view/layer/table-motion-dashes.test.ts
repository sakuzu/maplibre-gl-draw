// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The dashed rows of a set of motion the drawing packs as drawn once their patterns may slide more
 * than half their shortest dash or gap (user decision 11, `row-motion-dash.ts`)
 *
 * A layer of dashed lines 2 px wide and points about the center of the view, at zoom 10, moved by
 * the sketch of an extension (set 3). Long lines (about 47 px): under a scaling of 1.25 by 0.85,
 * and a move 40 degrees to the north, the bound of the slide passes half the gap of 4 px, and the drawing packs every line as
 * drawn (no point), the draws of the set reading it for no dashed row; back under a uniform scaling
 * they are packed as placed again. Short lines (about 3 px): the drawing packs none as drawn under
 * the same operations.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransformOperation } from '../../index.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance } from '../../test-utils.js';
import { RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RowsMotion } from '../renderers/rows/rows-uniforms.js';
import type { TableLayerRenderer } from './table-retained.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

function rendererOf(instance: Instance): TableLayerRenderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

/** The center of the view of the map of the tests */
const CENTER: [number, number] = [0, 0];

/** The features of the layer: more than an extension moves without a set */
const COUNT = 1_100;

/**
 * An instance with a layer of dashed lines and points, every other feature a line,
 * and the IDs of the lines
 *
 * @param span The span of a line in degrees of longitude (about 1,456 px a degree at zoom 10)
 */
function scene(span: number) {
  const instance = createCountedInstance();
  instances.push(instance);
  const inputs: unknown[] = [];
  for (let i = 0; i < COUNT; i++) {
    const x = CENTER[0] - 0.6 + (i % 40) * 0.03;
    const y = CENTER[1] - 0.6 + Math.floor(i / 40) * 0.03;
    inputs.push(
      i % 2 === 0
        ? {
            type: 'LineString',
            geometry: {
              type: 'LineString',
              coordinates: [
                [x, y],
                [x + span / 2, y + span / 3],
                [x + span, y],
              ],
            },
            style: { lineStyle: 'dashed', strokeWidth: 2 },
          }
        : { type: 'Point', geometry: { type: 'Point', coordinates: [x, y] } },
    );
  }
  const made = instance.draw.features.createMany(inputs as never) as unknown as Array<{
    id: string;
  }>;
  const lines = new Set(made.filter((_, i) => i % 2 === 0).map((feature) => feature.id));
  settle(instance);
  const draws = vi.spyOn(RowsRenderer.prototype, 'drawRange');
  return { instance, lines, draws };
}

/** Moves the layer with the sketch of an extension (it holds set 3) */
function put(instance: Instance, operation: TransformOperation): void {
  instance.engine.sketches.put({
    id: 'moving',
    edit: {
      kind: 'transform',
      target: { layerIds: [instance.draw.layers.list()[0].id] },
      operation,
    },
  });
  settle(instance);
}

/** The rows the drawing packs as drawn for set 3: how many, and how many of them are lines */
function exceptions(instance: Instance, lines: ReadonlySet<string>) {
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  if (!base) throw new Error('the instance has no rows');
  const refs = rendererOf(instance).motion.cachedRowsOf(3);
  return {
    rows: refs.length,
    lines: refs.filter((ref) => lines.has(base.idOf(ref) as string)).length,
  };
}

/**
 * Whether the draws of a frame that read set 3 read it for the dashed rows (null when none reads
 * it: the rows moved out of the view)
 */
function readsDashes(instance: Instance, draws: ReturnType<typeof scene>['draws']): boolean | null {
  draws.mockClear();
  instance.map.render();
  const motions: RowsMotion[] = [];
  for (const call of draws.mock.calls) {
    const motion = call[9] as RowsMotion | undefined;
    if (motion && (motion.sets & (1 << 3)) !== 0) motions.push(motion);
  }
  if (motions.length === 0) return null;
  return motions.every((motion) => (motion.dashed & (1 << 3)) !== 0);
}

const STRETCH: TransformOperation = {
  kind: 'scale',
  center: CENTER,
  eastFactor: 1.25,
  northFactor: 0.85,
  sizeFactor: 1.1,
};
const UNIFORM: TransformOperation = {
  kind: 'scale',
  center: CENTER,
  eastFactor: 1.25,
  northFactor: 1.25,
  sizeFactor: 1.25,
};
const FAR: TransformOperation = { kind: 'translate', from: CENTER, to: [0, 40] };
const NEAR: TransformOperation = { kind: 'translate', from: CENTER, to: [0.05, 0.02] };

describe('the dashed rows of a set whose patterns may slide past half a dash or a gap', () => {
  it('are packed as drawn, long lines under a scaling of other factors and a move far', () => {
    const { instance, lines, draws } = scene(0.03);
    put(instance, NEAR);
    expect(instance.engine.sketches.motionSets.holderOf(3)).toBe('moving');
    expect(exceptions(instance, lines).rows).toBe(0);
    expect(readsDashes(instance, draws)).toBe(true);
    for (const operation of [STRETCH, UNIFORM, FAR, NEAR]) {
      put(instance, operation);
      const falls = operation === STRETCH || operation === FAR;
      const off = exceptions(instance, lines);
      expect(off.rows, `${operation.kind} ${falls}`).toBe(falls ? lines.size : 0);
      expect(off.lines).toBe(off.rows);
      expect(readsDashes(instance, draws)).toBe(!falls);
    }
  });

  it('are none, short lines under the same operations', () => {
    const { instance, lines, draws } = scene(0.002);
    for (const operation of [NEAR, STRETCH, FAR, UNIFORM]) {
      put(instance, operation);
      expect(exceptions(instance, lines).rows).toBe(0);
      expect(readsDashes(instance, draws)).toBe(true);
    }
  });
});
