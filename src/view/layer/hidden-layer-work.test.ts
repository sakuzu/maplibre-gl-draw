// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of the drawing ends when the rows of a hidden layer change
 *
 * A layer drawn once and then hidden, in the document or on this client alone, draws nothing: the
 * next versions of its row groups wait for no chunk, so the frames asked for come to an end. Once
 * the layer is shown, its rows are drawn as they are then.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createCountedInstance, gridPoints } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

/** The features of the layer they are moved from: more than a row group holds */
const SIZE = 3_000;
/** The most frames the work may take */
const FRAMES = 60;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** Draws frames until the drawing has no work left (throws when it goes on) */
function settle(instance: Instance): void {
  for (let frame = 0; frame < FRAMES; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error(`the drawing still has work after ${FRAMES} frames`);
}

/** Points of a grid, or a small square at each of them */
function shapes(type: 'Point' | 'Polygon'): unknown[] {
  const points = gridPoints(SIZE);
  if (type === 'Point') return points;
  return points.map(({ geometry }) => {
    const [x, y] = (geometry as GeoJSON.Point).coordinates;
    const to = 0.001;
    const ring = [
      [x, y],
      [x + to, y],
      [x + to, y + to],
      [x, y + to],
      [x, y],
    ];
    return { type, geometry: { type, coordinates: [ring] } };
  });
}

/** An instance with the features drawn, and an empty layer drawn once in front of them */
function made(type: 'Point' | 'Polygon' = 'Point') {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  const features = draw.features.createMany(shapes(type) as never) as unknown as { id: string }[];
  settle(instance);
  const layer = draw.layers.create({ name: 'other' }) as { id: string };
  settle(instance);
  return { instance, draw, ids: features.map(({ id }) => id), layerId: layer.id };
}

/** The rows of a layer in the groups drawn in the last frame, and whether each has its texture */
function drawnRows(instance: Instance, layerId: string): number {
  let rows = 0;
  instance.engine.customLayer.getTableRenderer()?.forEachDrawnGroup((entry) => {
    if (entry.layerId !== layerId || !entry.texture) return;
    rows += entry.group.data.length;
  });
  return rows;
}

const HIDES = {
  'in the document': {
    hide: ({ draw }: Instance, id: string) => draw.layers.update(id, { visible: false }),
    show: ({ draw }: Instance, id: string) => draw.layers.update(id, { visible: true }),
  },
  'on this client': {
    hide: ({ draw }: Instance, id: string) => draw.hidden.add(id),
    show: ({ draw }: Instance, id: string) => draw.hidden.remove(id),
  },
};

for (const [where, { hide, show }] of Object.entries(HIDES)) {
  describe(`a layer drawn once and hidden ${where}`, () => {
    for (const type of ['Point', 'Polygon'] as const) {
      it(`leaves no work when a ${type} is moved to it, and draws it once shown`, () => {
        const { instance, draw, ids, layerId } = made(type);
        hide(instance, layerId);
        settle(instance);
        draw.features.move(ids[500], { layerId });
        settle(instance);
        expect(drawnRows(instance, layerId)).toBe(0);
        show(instance, layerId);
        settle(instance);
        expect(drawnRows(instance, layerId)).toBe(1);
      });
    }

    it('leaves no work when it is hidden while the rows moved to it wait', () => {
      const { instance, draw, ids, layerId } = made();
      for (let frames = 0; frames < 6; frames++) {
        show(instance, layerId);
        draw.features.move(ids[frames], { layerId });
        for (let frame = 0; frame < frames; frame++) instance.map.render();
        hide(instance, layerId);
        settle(instance);
      }
      show(instance, layerId);
      settle(instance);
      expect(drawnRows(instance, layerId)).toBe(6);
    });
  });
}
