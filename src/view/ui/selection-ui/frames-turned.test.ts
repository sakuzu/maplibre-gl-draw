// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of a selection a rotating drag turns, on a real instance: the frame of each feature,
 * the box of all of them and the rotate handle on that box
 *
 * The expectations come from the text of the declaration (change 202): the frame of the selection
 * of a feature a `transform` sketch moves is made from the box its type gives for the feature as
 * the document holds it, its corners moved by the same move, however many features are selected, a
 * quad that leans as the feature turns (an image is framed from the image moved, its angle turned);
 * when the move turns them all together, so is the box of all the features selected, which the
 * handles of the selection sit on. Once the move is written, the boxes are those of the features
 * written:
 * the box of an area and of a line is level again, and the box of an image and of a type with an
 * outline leans as much as it did while the drag turned it. The drag reads its angle from the
 * pointer on the plane of the map and turns the features on the ellipsoid, so the rotate handle
 * stays near the pointer, within the reach of its hit, rather than under it.
 *
 * While the drag moves the features, the box of all of them and the frames of their rows are drawn
 * on the GPU: the box is read here as the CPU reads it for the hits, with the motion the drawing is
 * given to lean it by (the part after of the stack), and the frames from the instances of the rows
 * the program of the frames draws, moved by that motion. What is drawn is compared end to end
 * (`frame-pictures.e2e.test.ts`, `motion-boxes.e2e.test.ts`).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Feature } from '../../../index.js';
import { selectedFeaturesAsDrawn, selectionFrameBoxes } from '../../../modes/select/hit-helpers.js';
import { DEFAULT_SELECTION_CONFIG } from '../../../shared/config/selection.js';
import { applyMarginToBoundingBox, createCoordinateTransform } from '../../../shared/math/index.js';
import type { TransformOperation } from '../../../shared/types/model.js';
import { createCountedInstance, createSyntheticDrag } from '../../../test-utils.js';
import { movedPositions } from '../../sketch/drawn-inverse.js';
import { BulkFramesRenderer } from '../bulk-frames.js';
import { FLOATS_PER_ROW } from '../bulk-frames-instances.js';
import { computeRotateHandle } from '../handles.js';
import { computeBoundingBox, computeCombinedBoundingBox } from './bounding-box.js';
import { SelectionUIRenderer } from './renderer.js';
import type { BoundingBoxCoords } from './types.js';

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

function instanceOf(): Instance {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  instance.draw.options.update({ snapping: { enabled: false } });
  // The zoom at which a pixel of the map plane is a pixel of the stub map (100 px a degree), so
  // the handles are as far from the box as they are drawn
  instance.engine.map.getZoom = () => ZOOM;
  return instance;
}

/** The IDs of the features made */
function idsOf(made: unknown): string[] {
  return (made as Array<{ id: string }>).map((feature) => feature.id);
}

/** A square ring of `size` degrees from a corner */
function ring(x: number, y: number, size: number): Point[] {
  return [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
    [x, y],
  ];
}

/** `count` squares on a grid from (-1, -1) to (1, 1), the area the map stub shows */
function squares(count: number) {
  const side = Math.ceil(Math.sqrt(count));
  const step = 2 / side;
  return Array.from({ length: count }, (_, i) => ({
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [ring(-1 + (i % side) * step, -1 + Math.floor(i / side) * step, step / 2)],
    },
  }));
}

/** The corners of a box, top left first and round, then its center */
function cornersOf(box: BoundingBoxCoords): Point[] {
  return [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft, box.center].map(
    (p) => [p[0], p[1]] as Point,
  );
}

/** Whether a quad leans: its top side does not lie along a parallel */
function leans(box: BoundingBoxCoords): boolean {
  return Math.abs(box.topLeft[1] - box.topRight[1]) > 1e-4;
}

/** Whether a quad is level: its top and bottom sides lie along parallels */
function level(box: BoundingBoxCoords): boolean {
  return box.topLeft[1] === box.topRight[1] && box.bottomLeft[1] === box.bottomRight[1];
}

/** What a frame draws of the selection: the frame of each feature and the box the handles sit on */
interface Drawn {
  /** The box of the frame of each feature of a few selected, by ID */
  frames: Map<string, BoundingBoxCoords>;
  /** The box of all of them as the CPU reads it, which the rotate handle is put on */
  whole: BoundingBoxCoords | null;
  /** The motion the drawing leans the box of all of them by (empty for a level one) */
  after: readonly TransformOperation[];
}

/** A quad moved by operations, its corners and its center */
function movedBox(box: BoundingBoxCoords, after: readonly TransformOperation[]): BoundingBoxCoords {
  let at = cornersOf(box);
  for (const operation of after) at = moved(operation, at);
  const [topLeft, topRight, bottomRight, bottomLeft, center] = at as [
    Point,
    Point,
    Point,
    Point,
    Point,
  ];
  return { topLeft, topRight, bottomRight, bottomLeft, center };
}

/** Draws a frame and reads the frames of the selection it draws */
function drawnOf(instance: Instance): Drawn {
  const draw = vi.spyOn(SelectionUIRenderer.prototype, 'draw');
  const many = vi.spyOn(SelectionUIRenderer.prototype, 'drawMany');
  const listed = vi.spyOn(BulkFramesRenderer.prototype, 'drawListed');
  draw.mockClear();
  many.mockClear();
  listed.mockClear();
  instance.map.render();
  const { customLayer, context } = instance.engine;
  const moving = draw.mock.calls.at(-1)?.[3];
  const { tilt = 0, after = [] } = (moving?.whole ?? many.mock.calls.at(-1)?.[4])?.box ?? {};
  const frames = new Map<string, BoundingBoxCoords>();
  for (const [features, , given, gpu] of draw.mock.calls) {
    for (const feature of features) {
      const box = gpu?.framed.has(feature.id) ? null : given?.boxOf(feature);
      if (box) frames.set(feature.id, box);
    }
  }
  // Those the program of the frames draws: the rows of the instances, the boxes of the document
  // under the motion of the set they all turn with
  for (const [, { reader }, , made] of listed.mock.calls) {
    for (const [group, { built }] of made.parts) {
      for (let i = 0; i < built.count; i++) {
        const row = built.data[i * FLOATS_PER_ROW + 4] as number;
        const id = reader.idOf(reader.refOf(group, row)) as string;
        const box = computeBoundingBox(context.store.getFeature(id) as Feature);
        if (box) frames.set(id, movedBox(box, after));
      }
    }
  }
  draw.mockRestore();
  many.mockRestore();
  listed.mockRestore();
  const features = selectedFeaturesAsDrawn(context);
  const whole =
    customLayer.getManySelection()?.bbox ??
    selectionFrameBoxes(context, features).wholeOf(features);
  // A box is leant by the motion of one set, or by none
  expect(after.length > 0).toBe(tilt !== 0);
  return { frames, whole, after };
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

/** The operation of the drag going on */
function operationOf(instance: Instance): TransformOperation {
  const sketch = instance.engine.sketches.list().find((each) => each.edit.kind === 'transform');
  if (sketch?.edit.kind !== 'transform') throw new Error('no drag goes on');
  return sketch.edit.operation;
}

/** Positions moved by an operation */
function moved(operation: TransformOperation, points: readonly Point[]): Point[] {
  const out = movedPositions(operation, Float64Array.from(points.flat()), false);
  return points.map((_, i) => [out[i * 2], out[i * 2 + 1]] as Point);
}

function expectCorners(box: BoundingBoxCoords | null | undefined, expected: readonly Point[]) {
  expect(box).toBeTruthy();
  const at = box ? cornersOf(box) : [];
  for (let i = 0; i < expected.length; i++) {
    expect(at[i][0]).toBeCloseTo(expected[i][0], 9);
    expect(at[i][1]).toBeCloseTo(expected[i][1], 9);
  }
}

/** The largest distance on the screen between the corners of two boxes, in CSS px */
function cornersApart(instance: Instance, a: BoundingBoxCoords, b: BoundingBoxCoords): number {
  const pa = cornersOf(a).slice(0, 4);
  const pb = cornersOf(b).slice(0, 4);
  let most = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = screenOf(instance, pa[i]);
    const [bx, by] = screenOf(instance, pb[i]);
    most = Math.max(most, Math.hypot(ax - bx, ay - by));
  }
  return most;
}

/**
 * Grabs the rotate handle of the selection and turns the pointer about the center of the box of
 * all of them, `degrees` at a time on the screen; `onMove` is called after each move
 */
function turnWithHandle(
  instance: Instance,
  steps: readonly number[],
  onMove: (pointer: Point) => void,
): () => Promise<void> {
  settle(instance);
  const before = drawnOf(instance).whole;
  if (!before) throw new Error('no box of the selection');
  const handle = rotateHandleOf(instance, before);
  const center = screenOf(instance, before.center);
  const drag = createSyntheticDrag(instance.engine);
  instance.input.move(placeOf(instance, handle), { snap: false });
  drag.start(placeOf(instance, handle));
  let last = handle;
  for (const degrees of steps) {
    const angle = (degrees * Math.PI) / 180;
    const dx = handle[0] - center[0];
    const dy = handle[1] - center[1];
    last = [
      center[0] + dx * Math.cos(angle) - dy * Math.sin(angle),
      center[1] + dx * Math.sin(angle) + dy * Math.cos(angle),
    ];
    drag.move(placeOf(instance, last));
    onMove(last);
  }
  return async () => {
    drag.end(placeOf(instance, last));
    await instance.draw.waitForWrites();
    await new Promise((resolve) => setTimeout(resolve, 0));
    settle(instance);
  };
}

describe('a rotating drag of a few features', () => {
  it('turns the box of all of them and the features by one formula, its handle near the pointer', async () => {
    const instance = instanceOf();
    const { draw } = instance;
    const ids = idsOf(
      draw.features.createMany([
        { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring(-0.6, -0.5, 0.4)] } },
        { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring(0.1, -0.4, 0.3)] } },
        { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring(-0.2, 0.2, 0.5)] } },
      ] as never),
    );
    draw.selection.set('feature', ids);
    const held = ids.map((id) => draw.features.get(id) as unknown as Feature);
    const box = computeCombinedBoundingBox(held);
    if (!box) throw new Error('no box');
    const halfSize = DEFAULT_SELECTION_CONFIG.rotateHandle.point.size / 2;
    let moves = 0;
    const end = turnWithHandle(instance, [10, 25, 45, 70], (pointer) => {
      moves++;
      const operation = operationOf(instance);
      const drawn = drawnOf(instance);
      // The box of all of them is the box of the document with its corners and center moved
      expectCorners(drawn.whole, moved(operation, cornersOf(box)));
      expect(drawn.whole && leans(drawn.whole)).toBe(true);
      expect(drawn.after).toEqual([operation]);
      // The features are drawn moved by the same operation
      for (const feature of held) {
        const ringHeld = (feature.geometry as GeoJSON.Polygon).coordinates[0] as Point[];
        const shown = draw.rendered.get(feature.id)?.geometry as GeoJSON.Polygon;
        const expected = moved(operation, ringHeld);
        shown.coordinates[0].forEach((p, i) => {
          expect(p[0]).toBeCloseTo(expected[i][0], 9);
          expect(p[1]).toBeCloseTo(expected[i][1], 9);
        });
      }
      // The rotate handle drawn is where the pointer can grab it again
      const handle = rotateHandleOf(instance, drawn.whole as BoundingBoxCoords);
      expect(Math.abs(handle[0] - pointer[0])).toBeLessThanOrEqual(halfSize);
      expect(Math.abs(handle[1] - pointer[1])).toBeLessThanOrEqual(halfSize);
    });
    expect(moves).toBe(4);
    await end();
  });
});

describe('the frames of features of several types turned', () => {
  it('lean while they turn; once written, those of areas and lines are level, the others lean as much', async () => {
    const instance = instanceOf();
    const { draw } = instance;
    const renderer = { onAdd: vi.fn(), draw: vi.fn(), onRemove: vi.fn() };
    // A type whose outline is the first four vertices of its ring, so it turns as they do
    draw.extensions.featureTypes.add({
      type: 'note',
      geometry: 'Polygon',
      renderer,
      getOutline: (feature, ctx) =>
        (feature.geometry as GeoJSON.Polygon).coordinates[0]
          .slice(0, 4)
          .map((p) => ctx.project([p[0], p[1]])),
    });
    const ids = idsOf(
      draw.features.createMany([
        { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring(-0.7, -0.6, 0.4)] } },
        {
          type: 'LineString',
          geometry: {
            type: 'LineString',
            coordinates: [
              [0.1, -0.6],
              [0.5, -0.3],
              [0.6, -0.5],
            ],
          },
        },
        {
          type: 'Image',
          geometry: { type: 'Point', coordinates: [-0.4, 0.4] },
          properties: {
            'maplibre-gl-draw:imageWidth': 40,
            'maplibre-gl-draw:imageHeight': 20,
            'maplibre-gl-draw:createdZoom': instance.engine.map.getZoom(),
            'maplibre-gl-draw:rotation': 20,
          },
        },
        { type: 'note', geometry: { type: 'Polygon', coordinates: [ring(0.2, 0.2, 0.3)] } },
      ] as never),
    );
    const [area, line, image, note] = ids;
    draw.selection.set('feature', ids);
    settle(instance);
    const start = drawnOf(instance);
    expect(start.frames.size).toBe(4);
    for (const id of [area, line])
      expect(level(start.frames.get(id) as BoundingBoxCoords)).toBe(true);
    let during: Drawn | null = null;
    const end = turnWithHandle(instance, [15, 30], () => {
      during = drawnOf(instance);
      for (const id of ids) {
        expect(leans(during.frames.get(id) as BoundingBoxCoords), id).toBe(true);
      }
    });
    await end();
    const after = drawnOf(instance);
    const turned = during as Drawn | null;
    if (!turned) throw new Error('no frame while the drag turned');
    for (const id of [area, line]) {
      expect(level(after.frames.get(id) as BoundingBoxCoords), id).toBe(true);
    }
    for (const id of [image, note]) {
      const box = after.frames.get(id) as BoundingBoxCoords;
      expect(leans(box), id).toBe(true);
      expect(cornersApart(instance, box, turned.frames.get(id) as BoundingBoxCoords)).toBeLessThan(
        1,
      );
    }
  });
});

describe('the frames of a few and of many features turned', () => {
  for (const count of [1_000, 2_000]) {
    it(`are quads that lean with ${count.toLocaleString('en-US')} features selected`, async () => {
      const instance = instanceOf();
      const { draw } = instance;
      const ids = idsOf(draw.features.createMany(squares(count) as never));
      draw.selection.set('feature', ids);
      settle(instance);
      const held = ids.map((id) => draw.features.get(id) as unknown as Feature);
      const box = computeCombinedBoundingBox(held);
      if (!box) throw new Error('no box');
      const end = turnWithHandle(instance, [20, 40], () => {
        const operation = operationOf(instance);
        const drawn = drawnOf(instance);
        expectCorners(drawn.whole, moved(operation, cornersOf(box)));
        expect(drawn.whole && leans(drawn.whole)).toBe(true);
        expect(drawn.after).toEqual([operation]);
        if (count <= 1_024) {
          // The frame of each, from the instances listed for them; past 1,024 those of their groups
          expect(drawn.frames.size).toBe(count);
          for (const frame of drawn.frames.values()) expect(leans(frame)).toBe(true);
        } else {
          expect(drawn.frames.size).toBe(0);
          expect(instance.engine.customLayer.getManySelection()).not.toBeNull();
        }
      });
      await end();
    }, 60_000);
  }
});
