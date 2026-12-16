// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The handles of a few features selected are hit where they are drawn, on a real instance: while
 * a `transform` sketch moves the features (a rotating drag let go of, its write not yet done), the
 * handles sit on the box the document holds the features in, its corners moved (the boxes of the
 * frames, `DrawnShapes.frameBoxes`), and a press on the rotate handle drawn there grabs it again.
 * The box of the features as they are drawn, turned, is a level box of another size, whose rotate
 * handle lies elsewhere: a hit test read from it misses the handle drawn.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Feature } from '../../index.js';
import { DEFAULT_SELECTION_CONFIG } from '../../shared/config/selection.js';
import { applyMarginToBoundingBox, createCoordinateTransform } from '../../shared/math/index.js';
import { createCountedInstance, createSyntheticDrag } from '../../test-utils.js';
import { computeRotateHandle, SelectionHandlesRenderer } from '../../view/ui/handles.js';
import {
  type BoundingBoxCoords,
  computeCombinedBoundingBox,
} from '../../view/ui/selection-ui/index.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Point = [number, number];

/** The zoom at which a pixel of the map plane is a pixel of the stub map (100 px a degree) */
const ZOOM = Math.log2((360 * 100) / 512);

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

/** The point of the screen of a position, in CSS px */
function screenOf(instance: Instance, at: readonly number[]): Point {
  const p = instance.engine.map.project([at[0], at[1]]);
  return [p.x, p.y];
}

/** The position under a point of the screen */
function placeOf(instance: Instance, point: Point): Point {
  const p = instance.engine.map.unproject(point);
  return [p.lng, p.lat];
}

/** Draws a frame and reads the box the rotate handle is drawn on (null for none) */
function handleBoxOf(instance: Instance): BoundingBoxCoords | null {
  const rotate = vi.spyOn(SelectionHandlesRenderer.prototype, 'drawRotateHandle');
  rotate.mockClear();
  instance.map.render();
  const box = rotate.mock.calls.at(-1)?.[0] ?? null;
  rotate.mockRestore();
  return box;
}

/** Where the rotate handle on a box is drawn, on the screen */
function rotateHandleOf(instance: Instance, box: BoundingBoxCoords): Point {
  const zoom = instance.engine.map.getZoom();
  const transform = createCoordinateTransform(instance.engine.map, null);
  const margined = {
    ...applyMarginToBoundingBox(box, DEFAULT_SELECTION_CONFIG.boundingBox.margin, transform, zoom),
    center: box.center,
  };
  const { position } = computeRotateHandle(
    margined,
    DEFAULT_SELECTION_CONFIG.rotateHandle.distance,
    zoom,
  );
  return screenOf(instance, position);
}

/** A point of the screen turned about another by an angle in degrees */
function turned(point: Point, center: Point, degrees: number): Point {
  const angle = (degrees * Math.PI) / 180;
  const dx = point[0] - center[0];
  const dy = point[1] - center[1];
  return [
    center[0] + dx * Math.cos(angle) - dy * Math.sin(angle),
    center[1] + dx * Math.sin(angle) + dy * Math.cos(angle),
  ];
}

describe('the handles of a few features selected while a sketch moves them', () => {
  it('are hit where they are drawn: on the box of the document moved', async () => {
    const instance = createCountedInstance({ defaultMode: 'select' });
    instances.push(instance);
    const { draw, engine } = instance;
    draw.options.update({ snapping: { enabled: false } });
    engine.map.getZoom = () => ZOOM;
    const [made] = draw.features.createMany([
      {
        type: 'Polygon',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-0.4, -0.3],
              [0.4, -0.3],
              [0.4, 0.3],
              [-0.4, 0.3],
              [-0.4, -0.3],
            ],
          ],
        },
      },
    ] as never) as unknown as Feature[];
    draw.selection.set('feature', [made.id]);
    settle(instance);

    // Turn the area by 40 degrees with the rotate handle and let go of it: until the write is
    // done, the sketch of the drag draws it
    const before = handleBoxOf(instance);
    if (!before) throw new Error('no rotate handle');
    const handle = rotateHandleOf(instance, before);
    const center = screenOf(instance, before.center);
    const first = createSyntheticDrag(engine);
    instance.input.move(placeOf(instance, handle), { snap: false });
    first.start(placeOf(instance, handle));
    const end = turned(handle, center, 40);
    first.move(placeOf(instance, end));
    first.end(placeOf(instance, end));
    expect(engine.sketches.list().some((sketch) => sketch.edit.kind === 'transform')).toBe(true);

    // The rotate handle is drawn on the box of the document turned, away from where it would be
    // on the box of the area as it is drawn
    const box = handleBoxOf(instance);
    if (!box) throw new Error('no rotate handle while the write goes on');
    const drawnHandle = rotateHandleOf(instance, box);
    const shown = draw.rendered.get(made.id) as unknown as Feature;
    const shownBox = computeCombinedBoundingBox([shown]) as BoundingBoxCoords;
    const elsewhere = rotateHandleOf(instance, shownBox);
    const half = DEFAULT_SELECTION_CONFIG.rotateHandle.point.size / 2;
    expect(
      Math.max(Math.abs(drawnHandle[0] - elsewhere[0]), Math.abs(drawnHandle[1] - elsewhere[1])),
    ).toBeGreaterThan(3 * half);

    // A press on the rotate handle drawn grabs it again
    const store = engine.context.store;
    const again = createSyntheticDrag(engine);
    instance.input.move(placeOf(instance, drawnHandle), { snap: false });
    again.start(placeOf(instance, drawnHandle));
    again.move(placeOf(instance, turned(drawnHandle, screenOf(instance, box.center), 10)));
    expect(store.getDragState()?.operation).toBe('rotate');
    again.end(placeOf(instance, turned(drawnHandle, screenOf(instance, box.center), 10)));
    await draw.waitForWrites();
  });
});
