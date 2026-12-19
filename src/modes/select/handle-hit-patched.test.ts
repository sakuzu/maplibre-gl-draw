// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Change 202: the handles of a few features selected while a sketch draws one of them in another
 * shape, by a geometry (`update`) or by vertices placed (`placeVertices`), on a real instance. The
 * frame is the box of the shape drawn, so the handles are hit there: the cursor over the rotate
 * handle drawn, a press on it, and the box a resize starts from. A move of the same features on top
 * reads the box from before the move until its first values come, in that shape too
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Feature } from '../../index.js';
import { DEFAULT_SELECTION_CONFIG } from '../../shared/config/selection.js';
import { applyMarginToBoundingBox, createCoordinateTransform } from '../../shared/math/index.js';
import { createCountedInstance, createSyntheticDrag } from '../../test-utils.js';
import { computeRotateHandle } from '../../view/ui/handles.js';
import type { BoundingBoxCoords } from '../../view/ui/selection-ui/index.js';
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

/** The ring of a level square, its west and south side at a position */
function ringAt(x: number, y: number, size: number): Point[] {
  return [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
    [x, y],
  ];
}

const polygon = (ring: Point[]) => ({ type: 'Polygon' as const, coordinates: [ring] });

/** A level box as the handles are put on it */
function boxOf(west: number, south: number, east: number, north: number): BoundingBoxCoords {
  return {
    topLeft: [west, north],
    topRight: [east, north],
    bottomRight: [east, south],
    bottomLeft: [west, south],
    center: [(west + east) / 2, (south + north) / 2],
  };
}

/** The sides of the box the handles of the selection are hit on */
function hitBox(instance: Instance): number[] {
  const { context, customLayer } = instance.engine;
  const features = selectedFeaturesAsDrawn(context);
  // As the context of the select mode reads them
  const getSelectionFrames = customLayer.getSelectionFrames.bind(customLayer);
  const box = selectionFrameBoxes({ ...context, getSelectionFrames }, features).wholeOf(features);
  if (!box) throw new Error('there is no box');
  return [...box.bottomLeft, ...box.topRight].map((side) => Number(side.toFixed(9)));
}

/** A square of 0.2 degrees at (0, 0), selected with the others given, and drawn */
function selectedScene(others: Point[][] = []): { instance: Instance; ids: string[] } {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  const { draw, engine } = instance;
  draw.options.update({ snapping: { enabled: false } });
  engine.map.getZoom = () => ZOOM;
  const made = draw.features.createMany(
    [ringAt(0, 0, 0.2), ...others].map((ring) => ({
      type: 'Polygon',
      geometry: polygon(ring),
    })) as never,
  ) as unknown as Feature[];
  const ids = made.map(({ id }) => id);
  draw.selection.set('feature', ids);
  settle(instance);
  return { instance, ids };
}

/** The cursor with the pointer on the rotate handle of a box */
function cursorOver(instance: Instance, box: BoundingBoxCoords): string {
  const at = placeOf(instance, rotateHandleOf(instance, box));
  instance.input.move(at, { snap: false });
  return instance.engine.map.getCanvas().style.cursor;
}

/** The corner at the south west of a box with the margin of the frame, where its handle is */
function southWestHandle(instance: Instance, box: BoundingBoxCoords): Point {
  const transform = createCoordinateTransform(instance.engine.map, null);
  const { margin } = DEFAULT_SELECTION_CONFIG.boundingBox;
  const { bottomLeft } = applyMarginToBoundingBox(box, margin, transform, ZOOM);
  return [bottomLeft[0], bottomLeft[1]];
}

for (const [kind, edit] of [
  [
    'update',
    (featureId: string) => ({
      kind: 'update',
      featureId,
      patch: { geometry: polygon(ringAt(-1, -1, 3)) },
    }),
  ],
  [
    'placeVertices',
    (featureId: string) => ({
      kind: 'placeVertices',
      vertices: ringAt(-1, -1, 3)
        .slice(0, 4)
        .map((position, index) => ({ featureId, vertex: { part: 0, ring: 0, index }, position })),
    }),
  ],
] as const) {
  describe(`the handles of a feature a sketch draws in another shape by ${kind}`, () => {
    const drawn = boxOf(-1, -1, 2, 2);

    function patched(others: Point[][] = []) {
      const scene = selectedScene(others);
      const { instance, ids } = scene;
      instance.draw.sketches.add({ id: 'shape', edit: edit(ids[0]) } as never);
      settle(instance);
      return scene;
    }

    it('are under the pointer where they are drawn, and not where they were', () => {
      const { instance } = patched();
      expect(hitBox(instance)).toEqual([-1, -1, 2, 2]);
      expect(cursorOver(instance, drawn)).toBe('grab');
      expect(cursorOver(instance, boxOf(0, 0, 0.2, 0.2))).not.toBe('grab');
    });

    it('are so with another feature selected that no sketch draws', () => {
      const { instance } = patched([ringAt(3, 0, 0.2)]);
      expect(hitBox(instance)).toEqual([-1, -1, 3.2, 2]);
      expect(cursorOver(instance, boxOf(-1, -1, 3.2, 2))).toBe('grab');
    });

    it('turn the feature when the rotate handle drawn is pressed', () => {
      const { instance } = patched();
      const at = placeOf(instance, rotateHandleOf(instance, drawn));
      const drag = createSyntheticDrag(instance.engine);
      drag.start(at);
      drag.move([at[0] + 0.4, at[1]]);
      expect(instance.engine.context.store.getDragState()?.operation).toBe('rotate');
      drag.move(at);
      drag.end(at);
    });

    it('resize the feature from the box drawn when a corner of it is pressed', () => {
      const { instance } = patched();
      const at = southWestHandle(instance, drawn);
      const drag = createSyntheticDrag(instance.engine);
      drag.start(at);
      drag.move([at[0] - 0.3, at[1] - 0.3]);
      expect(instance.engine.context.store.getDragState()?.operation).toBe('resize');
      const moving = instance.engine.sketches
        .list()
        .flatMap(({ edit }) => (edit.kind === 'transform' ? [edit.operation] : []));
      expect(moving).toHaveLength(1);
      const [operation] = moving;
      if (operation.kind !== 'scale') throw new Error('the corner does not scale');
      // About the corner across, from the width of the box drawn
      expect(operation.center[0]).toBeCloseTo(2, 6);
      expect(operation.center[1]).toBeCloseTo(2, 6);
      expect(operation.eastFactor).toBeGreaterThan(1.05);
      expect(operation.eastFactor).toBeLessThan(1.15);
      drag.move(at);
      drag.end(at);
    });

    it('stand on the box from before a move on top, in the shape drawn, until its first values come', () => {
      const { instance, ids } = patched([ringAt(3, 0, 0.2)]);
      const latest = vi.spyOn(instance.readback, 'latest').mockReturnValue(null);
      instance.engine.sketches.put({
        id: 'maplibre-gl-draw:move',
        edit: {
          kind: 'transform',
          target: ids,
          operation: { kind: 'translate', from: [0, 0], to: [0.5, 0] },
        },
        isBeingWritten: false,
      });
      expect(hitBox(instance)).toEqual([-1, -1, 3.2, 2]);
      settle(instance);
      expect(hitBox(instance)).toEqual([-1, -1, 3.2, 2]);
      latest.mockRestore();
      expect(hitBox(instance)).toEqual([-0.5, -1, 3.7, 2]);
    });
  });
}

it('the handles of a feature drawn in one shape after another wait for no value read back', () => {
  const { instance, ids } = selectedScene([ringAt(3, 0, 0.2)]);
  instance.draw.selection.set('feature', ids.slice(0, 1));
  const shape = (size: number) =>
    instance.engine.sketches.put({
      id: 'shape',
      edit: {
        kind: 'update',
        featureId: ids[0],
        patch: { geometry: polygon(ringAt(0, 0, size)) },
      },
      isBeingWritten: false,
    });
  // The other feature moves meanwhile, so that the passes of the extents run
  instance.engine.sketches.put({
    id: 'maplibre-gl-draw:move',
    edit: {
      kind: 'transform',
      target: ids.slice(1),
      operation: { kind: 'translate', from: [0, 0], to: [0.5, 0] },
    },
    isBeingWritten: false,
  });
  shape(1);
  settle(instance);
  expect(hitBox(instance)).toEqual([0, 0, 1, 1]);
  // No newer value comes from here on
  const read = instance.readback.latest();
  vi.spyOn(instance.readback, 'latest').mockReturnValue(read);
  for (const size of [2, 3]) {
    shape(size);
    settle(instance);
    expect(hitBox(instance)).toEqual([0, 0, size, size]);
  }
});
