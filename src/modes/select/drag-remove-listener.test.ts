// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.drag.remove` called from a listener of an event of the drag: what it starts waits until
 * that event has reached every listener
 *
 * - The provider of a handle is told the end of its drag after `drag.ended`, with `write` or
 *   without it, as when the drag is let go of
 * - A write waiting so that throws (the instance destroyed by the same listener) is logged, and
 *   is not thrown out of the input being handled
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandleProvider, Position } from '../../index.js';
import { createCountedInstance, createSyntheticDrag } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  // An instance destroyed by a test is destroyed again with no effect
  for (const { draw } of instances.splice(0)) draw.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** An instance with the lines `ln` and `b` in layer L, snapping off */
function scene(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  draw.options.update({ snapping: { enabled: false } });
  draw.layers.create({ id: 'L', name: 'L' });
  draw.layers.setActive('L');
  draw.features.createMany([
    {
      id: 'ln',
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [1, 0],
        ],
      },
    },
    {
      id: 'b',
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 1],
          [1, 1],
        ],
      },
    },
  ]);
  return instance;
}

describe('the end of the drag of a handle taken out from a listener', () => {
  for (const write of [false, true]) {
    it(`reaches its provider after drag.ended, ${write ? 'with' : 'without'} its write`, async () => {
      const instance = scene();
      const { draw, engine } = instance;
      const order: string[] = [];
      const provider: HandleProvider = {
        name: 'grips',
        listHandles: (feature) =>
          feature.id === 'ln' ? [{ id: 'h', position: [1, 0.5], kind: 'grip' }] : [],
        onDragStart: () => true,
        onDrag: (_feature, _handle, event) => ({
          geometry: {
            type: 'LineString',
            coordinates: [[0, 0], event.lngLat as Position],
          },
        }),
        onDragEnd: () => {
          order.push('onDragEnd');
        },
      };
      draw.extensions.handleProviders.add(provider);
      draw.selection.set('feature', ['ln']);
      let removed = false;
      draw.on('drag.changed', () => {
        if (removed) return;
        removed = true;
        draw.drag.remove(['ln'], { write });
        order.push('removed');
      });
      draw.on('drag.ended', ({ cancelled }) => order.push(`drag.ended ${cancelled}`));
      draw.on('drag.written', () => order.push('drag.written'));
      const drag = createSyntheticDrag(engine);
      drag.start([1, 0.5]);
      drag.move([1.2, 0.6]);
      await vi.runAllTimersAsync();
      await draw.waitForWrites();
      expect(order).toEqual(
        write
          ? ['removed', 'drag.ended false', 'onDragEnd', 'drag.written']
          : ['removed', 'drag.ended true', 'onDragEnd'],
      );
    });
  }
});

describe('a write taken out from a listener that throws', () => {
  for (const target of [['ln'], ['ln', 'b']]) {
    it(`is logged, not thrown out of the move: ${target.length === 1 ? 'a part' : 'all'} of a move`, () => {
      const { draw, engine } = scene();
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      draw.selection.set('feature', ['ln', 'b']);
      let removed = false;
      draw.on('drag.changed', () => {
        if (removed) return;
        removed = true;
        draw.drag.remove(target, { write: true });
        // Its write, waiting behind this event, throws on the instance destroyed
        draw.destroy();
      });
      const drag = createSyntheticDrag(engine);
      drag.start([0.5, 0]);
      expect(() => drag.move([0.6, 0.1])).not.toThrow();
      expect(removed).toBe(true);
      expect(errors).toHaveBeenCalledWith(
        'Error in a drag ended or taken out from an event listener:',
        expect.anything(),
      );
    });
  }
});
