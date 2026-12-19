// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The handles of a few features selected are hit where they are drawn, on a real instance: while
 * a `transform` sketch moves the features (a rotating drag let go of, its write not yet done), the
 * handles sit on the box the document holds the features in, its corners moved (the boxes of the
 * frames, `DrawnShapes.frameBoxes`), and a press on the rotate handle drawn there grabs it again.
 * The box of the features as they are drawn, turned, is a level box of another size, whose rotate
 * handle lies elsewhere: a hit test read from it misses the handle drawn. The cursor over the
 * handle drawn is that of the handle, and a click on a vertex handle drawn where a resize handle of
 * that level box would be selects the vertex.
 *
 * While the box a sketch turns leans (a rotation let go of, its write not yet done), its resize
 * handles are neither drawn nor hit, for a few features and for many: a resize reads a level box,
 * and stretched along the sides of a box turned by 90 degrees it would scale nothing. Its rotate
 * handle is.
 *
 * While the sketch moves the features, the handles are drawn on the GPU from the extents of their
 * rows: where they are is read here from the box the CPU reads for the hits, by the placing of the
 * handles on a box; what is drawn is compared end to end (`motion-boxes.e2e.test.ts`).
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
import { selectedFeaturesAsDrawn, selectionFrameBoxes } from './hit-helpers.js';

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

/**
 * Draws a frame and reads the box of all the features selected, which the handles are put on and
 * are hit on (null when the frame draws no rotate handle)
 */
function handleBoxOf(instance: Instance): BoundingBoxCoords | null {
  const rotate = vi.spyOn(SelectionHandlesRenderer.prototype, 'drawRotateHandle');
  rotate.mockClear();
  instance.map.render();
  const drawn = rotate.mock.calls.length > 0;
  rotate.mockRestore();
  if (!drawn) return null;
  const { customLayer, context } = instance.engine;
  const many = customLayer.getManySelection();
  if (many) return many.bbox;
  const features = selectedFeaturesAsDrawn(context);
  return selectionFrameBoxes(context, features).wholeOf(features);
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

    // The cursor over the rotate handle drawn is that of the handle
    instance.input.move(placeOf(instance, drawnHandle), { snap: false });
    expect(engine.map.getCanvas().style.cursor).toBe('grab');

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

/** A rectangle of 0.8 by 0.6 degrees about (0, 0) */
const RECTANGLE = {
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
};

/** A polygon moved by some degrees east and north */
function shifted(polygon: typeof RECTANGLE, east: number, north: number) {
  const ring = polygon.geometry.coordinates[0].map(([x, y]) => [x + east, y + north]);
  return { ...polygon, geometry: { type: 'Polygon', coordinates: [ring] } };
}

/** `count` squares on a grid from (-1, -1) to (1, 1), the area the map stub shows */
function squares(count: number) {
  const side = Math.ceil(Math.sqrt(count));
  const step = 2 / side;
  return Array.from({ length: count }, (_, i) => {
    const x = -1 + (i % side) * step;
    const y = -1 + Math.floor(i / side) * step;
    const size = step / 2;
    return {
      type: 'Polygon',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [x, y],
            [x + size, y],
            [x + size, y + size],
            [x, y + size],
            [x, y],
          ],
        ],
      },
    };
  });
}

/** An instance with features made and selected, drawn */
function selectedScene(features: readonly unknown[]) {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  const { draw, engine } = instance;
  draw.options.update({ snapping: { enabled: false } });
  engine.map.getZoom = () => ZOOM;
  const made = draw.features.createMany(features as never) as unknown as Feature[];
  draw.selection.set(
    'feature',
    made.map((feature) => feature.id),
  );
  settle(instance);
  return { instance, made };
}

/** Turns the selection by an angle with its rotate handle and lets go of it */
function turnAndRelease(instance: Instance, degrees: number): void {
  const before = handleBoxOf(instance);
  if (!before) throw new Error('no rotate handle');
  const handle = rotateHandleOf(instance, before);
  const center = screenOf(instance, before.center);
  const drag = createSyntheticDrag(instance.engine);
  instance.input.move(placeOf(instance, handle), { snap: false });
  drag.start(placeOf(instance, handle));
  for (const step of [degrees / 2, degrees]) {
    drag.move(placeOf(instance, turned(handle, center, step)));
  }
  drag.end(placeOf(instance, turned(handle, center, degrees)));
}

/** The corners of a box with the margin of the frame, where its resize handles are, on the screen */
function resizeHandlesOf(instance: Instance, box: BoundingBoxCoords): Point[] {
  const zoom = instance.engine.map.getZoom();
  const transform = createCoordinateTransform(instance.engine.map, null);
  const margined = applyMarginToBoundingBox(
    box,
    DEFAULT_SELECTION_CONFIG.boundingBox.margin,
    transform,
    zoom,
  );
  return [margined.topLeft, margined.topRight, margined.bottomRight, margined.bottomLeft].map(
    (corner) => screenOf(instance, corner),
  );
}

/** Draws a frame and reads whether the resize handles were drawn */
function resizeHandlesDrawn(instance: Instance): boolean {
  const resize = vi.spyOn(SelectionHandlesRenderer.prototype, 'drawResizeHandles');
  const all = vi.spyOn(SelectionHandlesRenderer.prototype, 'drawAllHandles');
  resize.mockClear();
  all.mockClear();
  instance.map.render();
  const drawn =
    resize.mock.calls.length > 0 || all.mock.calls.some(([, , options]) => options.showResize);
  resize.mockRestore();
  all.mockRestore();
  return drawn;
}

/**
 * Presses at a point of the screen and drags a little outward, then back: the operation that
 * starts
 */
function pressAt(instance: Instance, point: Point, center: Point): string | null {
  const drag = createSyntheticDrag(instance.engine);
  instance.input.move(placeOf(instance, point), { snap: false });
  drag.start(placeOf(instance, point));
  const out: Point = [
    point[0] + (point[0] - center[0]) * 0.2,
    point[1] + (point[1] - center[1]) * 0.2,
  ];
  drag.move(placeOf(instance, out));
  const operation = instance.engine.context.store.getDragState()?.operation ?? null;
  // Back where it was pressed: what it started changes nothing
  drag.move(placeOf(instance, point));
  drag.end(placeOf(instance, point));
  return operation;
}

describe('the resize handles of a box a sketch turns', () => {
  // One feature, and two the same sketch turns together
  for (const [name, features] of [
    ['one feature', [RECTANGLE]],
    ['two features', [RECTANGLE, shifted(RECTANGLE, 0.9, 0.2)]],
  ] as const) {
    it(`are neither drawn nor hit for a few features, until the write is done: ${name}`, async () => {
      const { instance } = selectedScene(features);
      expect(resizeHandlesDrawn(instance)).toBe(true);
      turnAndRelease(instance, 90);
      const { engine, draw } = instance;
      expect(engine.sketches.list().some((sketch) => sketch.edit.kind === 'transform')).toBe(true);
      const box = handleBoxOf(instance);
      if (!box) throw new Error('no rotate handle while the write goes on');
      expect(Math.abs(box.topLeft[1] - box.topRight[1])).toBeGreaterThan(0.1);
      expect(resizeHandlesDrawn(instance)).toBe(false);
      const center = screenOf(instance, box.center);
      for (const corner of resizeHandlesOf(instance, box)) {
        expect(pressAt(instance, corner, center)).not.toBe('resize');
      }
      await draw.waitForWrites();
      await new Promise((resolve) => setTimeout(resolve, 0));
      settle(instance);
      // Written: the box is level again, and its handles are drawn and hit
      expect(resizeHandlesDrawn(instance)).toBe(true);
      const after = handleBoxOf(instance) as BoundingBoxCoords;
      const corner = resizeHandlesOf(instance, after)[1];
      expect(pressAt(instance, corner, screenOf(instance, after.center))).toBe('resize');
    });
  }

  it('are neither drawn nor hit for many features, until the write is done', async () => {
    const { instance } = selectedScene(squares(1_025));
    const { engine, draw } = instance;
    expect(engine.customLayer.getManySelection()).not.toBeNull();
    expect(resizeHandlesDrawn(instance)).toBe(true);
    turnAndRelease(instance, 90);
    settle(instance);
    const box = engine.customLayer.getManySelection()?.bbox;
    if (!box) throw new Error('no box of many features');
    expect(Math.abs(box.topLeft[1] - box.topRight[1])).toBeGreaterThan(0.1);
    expect(resizeHandlesDrawn(instance)).toBe(false);
    const center = screenOf(instance, box.center);
    for (const corner of resizeHandlesOf(instance, box)) {
      expect(pressAt(instance, corner, center)).not.toBe('resize');
    }
    await draw.waitForWrites();
    await new Promise((resolve) => setTimeout(resolve, 0));
    settle(instance);
    // Written: the box is level again, and its handles are drawn and hit
    const after = engine.customLayer.getManySelection()?.bbox;
    if (!after) throw new Error('no box of many features once written');
    expect(Math.abs(after.topLeft[1] - after.topRight[1])).toBeLessThan(1e-9);
    expect(resizeHandlesDrawn(instance)).toBe(true);
    const corner = resizeHandlesOf(instance, after)[1];
    expect(pressAt(instance, corner, screenOf(instance, after.center))).toBe('resize');
  }, 60_000);
});

describe('a click on a vertex handle of a feature a sketch turns', () => {
  it('selects the vertex where a resize handle of the box of the feature as drawn would be hit', async () => {
    const instance = createCountedInstance({ defaultMode: 'select' });
    instances.push(instance);
    const { draw, engine } = instance;
    draw.options.update({ snapping: { enabled: false } });
    engine.map.getZoom = () => ZOOM;
    const [made] = draw.features.createMany([RECTANGLE] as never) as unknown as Feature[];
    draw.selection.set('feature', [made.id]);
    settle(instance);
    turnAndRelease(instance, 90);
    expect(engine.sketches.list().some((sketch) => sketch.edit.kind === 'transform')).toBe(true);
    // The rectangle drawn turned by a right angle has a vertex at the north-east corner of its
    // level box as drawn. The resize handle of that box sits the margin of the frame (10 pixels)
    // out from the corner along both sides, and is hit 5 pixels around it; the vertex handle is
    // hit 6 pixels around the vertex: halfway between them, both are hit, the resize handle first
    const shown = draw.rendered.get(made.id) as unknown as Feature;
    const box = computeCombinedBoundingBox([shown]) as BoundingBoxCoords;
    const corner = screenOf(instance, box.topRight);
    const vertices = (shown.geometry as GeoJSON.Polygon).coordinates[0].map((p) =>
      screenOf(instance, p),
    );
    expect(
      Math.min(...vertices.map((v) => Math.hypot(v[0] - corner[0], v[1] - corner[1]))),
    ).toBeLessThan(0.5);
    instance.input.click(placeOf(instance, [corner[0] + 5.5, corner[1] - 5.5]), { snap: false });
    // The box the handles are drawn on is that of the document turned, whose resize handles are
    // not hit while it leans: the vertex is
    expect(engine.context.store.getVertexSelection()?.featureId).toBe(made.id);
    await draw.waitForWrites();
  });
});
