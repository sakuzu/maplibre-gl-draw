// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of one move of a drag, and of one frame of a scaling, of a few features selected, by the
 * number of their vertices: the frames of the features a set of motion moves are the vertices of
 * the hull of the feature the document holds that can be extreme, moved (the hull built once; at
 * each move fifteen positions for the lean of the operations, at the middle and the corners of the
 * box of the hull, and the candidates, one or two a side for a round shape; one for a point), and
 * no feature is made as drawn for them, so 1,000 areas of 100 vertices make as many objects in a
 * move as 1,000 points, and move some twenty positions an area
 *
 * Before the change it holds, the selection made each feature as drawn with all of its vertices
 * moved at each frame of the drag, for the frame and the handles of each.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  WORK_SCENES,
  workDuring,
} from '../../test-utils.js';

/** The positions the built-in computation has moved */
const positionsMoved = vi.hoisted(() => ({ count: 0 }));

vi.mock('../../shared/math/enu-transform.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../shared/math/enu-transform.js')>();
  return {
    ...original,
    applyBuiltInTransform: (
      ...args: Parameters<typeof original.applyBuiltInTransform>
    ): ReturnType<typeof original.applyBuiltInTransform> => {
      const [, input] = args;
      positionsMoved.count += input.coordinates.length / input.valuesPerPosition;
      return original.applyBuiltInTransform(...args);
    },
  };
});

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

const COUNT = 1_000;
const VERTICES = 100;

/** The features of a scene: points of the grid, or areas of 100 vertices around them */
function featuresOf(kind: 'points' | 'areas') {
  const points = gridPoints(COUNT);
  if (kind === 'points') return points;
  const radius = 2 / Math.ceil(Math.sqrt(COUNT)) / 4;
  return points.map(({ geometry }) => {
    const [x, y] = geometry.coordinates;
    const ring = Array.from({ length: VERTICES - 1 }, (_, k) => {
      const angle = (k / (VERTICES - 1)) * 2 * Math.PI;
      return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
    });
    ring.push(ring[0]);
    return { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } };
  });
}

/** The work of one move of a drag of every feature, selected by their IDs */
async function moveWork(kind: 'points' | 'areas') {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  const { draw, engine } = instance;
  draw.options.update({ snapping: { enabled: false } });
  const ids = (draw.features.createMany(featuresOf(kind) as never) ?? []).map(
    (f) => (f as { id: string }).id,
  );
  expect(ids).toHaveLength(COUNT);
  draw.selection.set('feature', ids);
  settle(instance);
  // Pressed on the first point, or in the middle of the first area
  const at = gridPoints(COUNT)[0].geometry.coordinates;
  const drag = createSyntheticDrag(engine);
  drag.start(at);
  // The first moves take the set and read what the drag moves
  for (const k of [1, 2]) {
    drag.move([at[0] + k * 0.05, at[1] + k * 0.02]);
    settle(instance);
  }
  positionsMoved.count = 0;
  const work = workDuring(instance.counts, () => {
    drag.move([at[0] + 0.15, at[1] + 0.06]);
    instance.map.render();
  });
  const moved = positionsMoved.count;
  drag.end([at[0] + 0.15, at[1] + 0.06]);
  await draw.waitForWrites();
  settle(instance);
  // The drag is written
  const firstOf = (geometry: GeoJSON.Geometry | undefined): number[] => {
    if (geometry?.type === 'Point') return geometry.coordinates;
    if (geometry?.type === 'Polygon') return geometry.coordinates[0][0];
    throw new Error('no point or area');
  };
  const written = firstOf(draw.features.get(ids[0])?.geometry);
  const from = firstOf(featuresOf(kind)[0].geometry as GeoJSON.Geometry);
  expect(written[0] - from[0]).toBeCloseTo(0.15, 3);
  return { objects: work.objectsCreated, moved };
}

/**
 * The work of one frame of a scaling of every feature, selected by their IDs, by a sketch whose
 * operation changes: the frames of the features, made from their hulls
 */
async function scaleWork(kind: 'points' | 'areas') {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  const { draw } = instance;
  const ids = (draw.features.createMany(featuresOf(kind) as never) ?? []).map(
    (f) => (f as { id: string }).id,
  );
  draw.selection.set('feature', ids);
  settle(instance);
  const scaling = (factor: number) => ({
    id: 'scale',
    edit: {
      kind: 'transform' as const,
      target: ids,
      operation: {
        kind: 'scale' as const,
        center: [-1.2, -1.2] as [number, number],
        eastFactor: factor,
        northFactor: factor,
        sizeFactor: factor,
      },
    },
  });
  // The first frames build the hulls
  draw.sketches.add(scaling(1.2));
  settle(instance);
  draw.sketches.add(scaling(1.3));
  settle(instance);
  positionsMoved.count = 0;
  const work = workDuring(instance.counts, () => {
    draw.sketches.add(scaling(1.4));
    instance.map.render();
  });
  return { objects: work.objectsCreated, moved: positionsMoved.count };
}

/**
 * The positions a frame moves for 1,000 areas of 100 vertices: for each, fifteen for the lean of
 * the operation (the middle and the four corners of the box of its hull, each with a point a step
 * east and one a step north) and the vertices that can be extreme, one or two a side for a round
 * shape, so some twenty; and one for each point. Far below the 100 vertices of each area
 */
const MOVED_AN_AREA = 24;

describe(`${WORK_SCENES.dragFrame}: a move of a drag of 1,000 areas of 100 vertices and of 1,000 points`, () => {
  it('makes as many objects for the areas as for the points, and moves a few positions an area', async () => {
    const points = await moveWork('points');
    const areas = await moveWork('areas');
    expect(areas.objects, 'objects made in a move').toBe(points.objects);
    // The frames are moved, a few positions a feature whatever its vertices (one for a point), with
    // a few for the box of all of them
    expect(areas.moved, 'positions moved in a move').toBeLessThanOrEqual(
      MOVED_AN_AREA * COUNT + 20,
    );
    expect(points.moved, 'positions moved in a move').toBeLessThanOrEqual(COUNT + 20);
  }, 60_000);

  it('makes as many objects for the areas as for the points in a frame of a scaling, and moves a few positions an area', async () => {
    const points = await scaleWork('points');
    const areas = await scaleWork('areas');
    expect(areas.objects, 'objects made in a frame').toBe(points.objects);
    expect(areas.moved, 'positions moved in a frame').toBeLessThanOrEqual(
      MOVED_AN_AREA * COUNT + 20,
    );
    expect(points.moved, 'positions moved in a frame').toBeLessThanOrEqual(COUNT + 20);
  }, 60_000);
});
