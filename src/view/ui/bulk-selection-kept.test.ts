// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of a selection of many features a sketch of a set of motion scales, with features that
 * keep their shape (circles: a scaling moves them by `sizeFactor` along both axes, in place of the
 * factors along the east and the north): the rows that keep their shape are moved apart from the
 * others, so that the box holds them where they are drawn, and is the box written once the scaling
 * is written, within a pixel.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { drawPropertyKey } from '../../shared/properties.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import type { BoundingBoxCoords } from './selection-ui/index.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** The edges of a level box in the pixels of the map plane at zoom 9: west, south, east, north */
function edgesOf(box: BoundingBoxCoords | null | undefined): number[] {
  if (!box) throw new Error('no box');
  const world = 512 * 2 ** 9;
  const x = (lng: number) => ((lng + 180) / 360) * world;
  const y = (lat: number) =>
    (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)) * world;
  return [x(box.bottomLeft[0]), y(box.bottomLeft[1]), x(box.topRight[0]), y(box.topRight[1])];
}

/** The scaling of the scene: the north-east handle pulled to the west */
const SCALING = {
  center: [-1, -1] as [number, number],
  eastFactor: 0.5,
  northFactor: 1,
  sizeFactor: 0.79,
};

describe('the box of many features scaled by a sketch of a set', () => {
  it('holds the circles where they are drawn, and is the box written', async () => {
    const instance = createCountedInstance({ defaultMode: 'select' });
    instances.push(instance);
    const { draw, engine } = instance;
    draw.options.update({ snapping: { enabled: false } });
    // Points on a grid from (-1, -1), and two circles to the north-east of them
    const circles = [
      [1.6, 0.4],
      [1.2, 1.5],
    ].map((coordinates) => ({
      type: 'Circle',
      geometry: { type: 'Point', coordinates },
      properties: { [drawPropertyKey('radiusMeters')]: 20_000 },
    }));
    const made = draw.features.createMany([...gridPoints(1_025), ...circles] as never) ?? [];
    const ids = made.map((feature) => (feature as { id: string }).id);
    settle(instance);
    draw.selection.set('feature', ids);
    settle(instance);
    const manyBox = () => engine.customLayer.getManySelection()?.bbox;
    expect(manyBox()).toBeTruthy();

    draw.sketches.add({
      id: 'scaling',
      edit: { kind: 'transform', target: ids, operation: { kind: 'scale', ...SCALING } },
    });
    settle(instance);
    const during = edgesOf(manyBox());

    draw.sketches.remove('scaling');
    await draw.features.scale(ids, SCALING);
    await draw.waitForWrites();
    settle(instance);
    const after = edgesOf(manyBox());
    // The circles are scaled by `sizeFactor` about the center, and lie east of where the factor
    // along the east would put them: the box holds them
    during.forEach((edge, i) => {
      expect(Math.abs(edge - after[i]), `edge ${i}`).toBeLessThan(1);
    });
  }, 60_000);
});
