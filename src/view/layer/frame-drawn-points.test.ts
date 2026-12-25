// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frame of a point of a type that gives the outline of its frame, selected with an area and
 * moved by a drag, on a real instance: the frames of the features a `transform` sketch moves are
 * drawn from their boxes moved, and the features given to the drawing of the frames are those the
 * document holds, but for a point whose frame reads its shape (an outline or an extent of its own,
 * read from the feature): that one is given as it is drawn, moved, so that its frame follows it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Feature } from '../../index.js';
import { createCountedInstance, createSyntheticDrag } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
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

describe('the frame of a point whose type gives its outline, moved with an area', () => {
  it('is read from the point as it is drawn, moved', async () => {
    const instance = createCountedInstance({ defaultMode: 'select' });
    instances.push(instance);
    const { draw, engine } = instance;
    draw.options.update({ snapping: { enabled: false } });
    /** The positions the outline is given, while it is recorded */
    const given: number[][] = [];
    let recording = false;
    draw.extensions.featureTypes.add({
      type: 'pin',
      geometry: 'Point',
      renderer: { onAdd: vi.fn(), draw: vi.fn(), onRemove: vi.fn() },
      getOutline: (feature, ctx) => {
        const at = (feature.geometry as GeoJSON.Point).coordinates;
        if (recording) given.push([at[0], at[1]]);
        const [x, y] = ctx.project([at[0], at[1]]);
        return [
          [x - 8, y - 8],
          [x + 8, y - 8],
          [x + 8, y + 8],
          [x - 8, y + 8],
        ];
      },
    });
    const [area, pin] = draw.features.createMany([
      {
        type: 'Polygon',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-0.4, -0.3],
              [0.1, -0.3],
              [0.1, 0.2],
              [-0.4, 0.2],
              [-0.4, -0.3],
            ],
          ],
        },
      },
      { type: 'pin', geometry: { type: 'Point', coordinates: [0.4, 0.3] } },
    ] as never) as unknown as Feature[];
    draw.selection.set('feature', [area.id, pin.id]);
    settle(instance);

    // A move of both, pressed on the area
    const drag = createSyntheticDrag(engine);
    instance.input.move([-0.2, -0.1], { snap: false });
    drag.start([-0.2, -0.1]);
    drag.move([0.1, 0.2]);
    const shown = draw.rendered.get(pin.id);
    if (!shown) throw new Error('the pin is not drawn');
    const drawn = (shown.geometry as GeoJSON.Point).coordinates;
    // Drawn moved, about 0.3 degrees to the east and the north
    expect(drawn[0]).toBeCloseTo(0.7, 3);
    expect(drawn[1]).toBeCloseTo(0.6, 3);
    recording = true;
    instance.map.render();
    recording = false;
    // The frame of the pin is read from the pin where it is drawn, not where the document holds it
    expect(given.length).toBeGreaterThan(0);
    for (const at of given) {
      expect(at[0]).toBeCloseTo(drawn[0], 9);
      expect(at[1]).toBeCloseTo(drawn[1], 9);
    }
    drag.end([0.1, 0.2]);
    await draw.waitForWrites();
  });
});
