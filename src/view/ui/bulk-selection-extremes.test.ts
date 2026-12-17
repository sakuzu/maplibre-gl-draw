// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of a selection of many features a sketch of a set moves without turning them, with
 * shapes along its sides that have no position at the corners of their boxes (a diamond, a
 * triangle, a ring of many positions): the box is the level box around the vertices of the hull of
 * the rows that can be extreme, moved (user decisions 20 and 23 of the design of the drawing of
 * many features moved), and is the box written once the move is written, within a pixel of the map
 * plane at the zoom of the scene. The corners of the box of the set moved swing outward from those shapes, by up to 15
 * pixels for shapes of 3 degrees scaled at zoom 5. Under a rotation stacked over a scaling, the box
 * is the box of the rows the scaling writes, from the same rows, its corners moved by the rotation.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { TransformOperation } from '../../store/types.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { movedPositions } from '../sketch/drawn-inverse.js';
import { movedCorners } from './bulk-frames-motion.js';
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

type Point = [number, number];

/** A position in the pixels of the map plane at a zoom (x to the east, y to the north) */
function pixelOf(lng: number, lat: number, zoom: number): Point {
  const world = 512 * 2 ** zoom;
  const y = Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
  return [((lng + 180) / 360) * world, y * world];
}

/** The edges of a level box in the pixels of the map plane at a zoom: west, south, east, north */
function edgesOf(box: BoundingBoxCoords | null | undefined, zoom: number): number[] {
  if (!box) throw new Error('no box');
  return [
    ...pixelOf(box.bottomLeft[0], box.bottomLeft[1], zoom),
    ...pixelOf(box.topRight[0], box.topRight[1], zoom),
  ];
}

/** An area of positions, its ring closed */
function areaOf(positions: Point[]) {
  return {
    type: 'Polygon',
    geometry: { type: 'Polygon', coordinates: [[...positions, positions[0]]] },
  };
}

/**
 * A diamond to the west, a triangle to the east and a ring of 64 positions to the north, each in a
 * box of `half` about its center, and 1,025 points in the middle of the diamond
 */
function featuresAbout([x, y]: Point, half: number) {
  const diamond = areaOf([
    [x, y - half],
    [x + half, y],
    [x, y + half],
    [x - half, y],
  ]);
  const tx = x + 3 * half;
  const triangle = areaOf([
    [tx - half, y - half],
    [tx + half, y - half],
    [tx, y + half],
  ]);
  const [rx, ry] = [x + 1.5 * half, y + 2.5 * half];
  const ring = areaOf(
    Array.from({ length: 64 }, (_, k): Point => {
      const angle = (k / 64) * 2 * Math.PI + 0.3;
      return [rx + half * Math.cos(angle), ry + half * Math.sin(angle)];
    }),
  );
  const points = gridPoints(1_025).map(({ geometry }) => {
    const [px, py] = geometry.coordinates;
    return {
      type: 'Point',
      geometry: { type: 'Point', coordinates: [x + px * half * 0.2, y + py * half * 0.2] },
    };
  });
  return [diamond, triangle, ring, ...points];
}

/** The side of the scene of the move on the globe, in degrees: 28 pixels at zoom 1.5 */
const UNIT = (28 * 360) / (512 * 2 ** 1.5);

/** The scenes: an operation, the center and the half size of the shapes, the zoom measured at */
const SCENES: readonly {
  name: string;
  operation: TransformOperation;
  center: Point;
  half: number;
  zoom: number;
}[] = [
  {
    name: 'a move on the globe at zoom 1.5',
    operation: {
      kind: 'translate',
      from: [-3 * UNIT, 20 - 0.8 * UNIT],
      to: [-1.5 * UNIT, 20 + 0.2 * UNIT],
    },
    center: [-3 * UNIT, 20],
    half: 2 * UNIT,
    zoom: 1.5,
  },
  {
    name: 'a resize by 1.5 of shapes of 3 degrees at zoom 5',
    operation: {
      kind: 'scale',
      center: [0, 35],
      eastFactor: 1.5,
      northFactor: 1.5,
      sizeFactor: 1.5,
    },
    center: [13, 43],
    half: 1.5,
    zoom: 5,
  },
  {
    name: 'a resize by 2 of shapes of 0.3 degrees at zoom 8',
    operation: {
      kind: 'scale',
      center: [139.5, 35.5],
      eastFactor: 2,
      northFactor: 2,
      sizeFactor: 2,
    },
    center: [140.5, 36.2],
    half: 0.15,
    zoom: 8,
  },
  {
    name: 'a scaling by 1.3 along the east of shapes of 6 degrees at zoom 4',
    operation: {
      kind: 'scale',
      center: [-20, 50],
      eastFactor: 1.3,
      northFactor: 1,
      sizeFactor: 1.2,
    },
    center: [10, 50],
    half: 3,
    zoom: 4,
  },
];

describe('the box of many features moved without turning, with shapes along its sides', () => {
  for (const { name, operation, center, half, zoom } of SCENES) {
    it(`is the box written under ${name}`, async () => {
      const instance = createCountedInstance({ defaultMode: 'select' });
      instances.push(instance);
      const { draw, engine } = instance;
      draw.options.update({ snapping: { enabled: false } });
      const made = draw.features.createMany(featuresAbout(center, half) as never) ?? [];
      const ids = made.map((feature) => (feature as { id: string }).id);
      settle(instance);
      draw.selection.set('feature', ids);
      settle(instance);
      const many = () => engine.customLayer.getManySelection();
      expect(many()?.count).toBe(ids.length);

      draw.sketches.add({ id: 'move', edit: { kind: 'transform', target: ids, operation } });
      settle(instance);
      // The sketch holds a set of motion: the rows are moved by it, and the box from their sides
      const held = [1, 2, 3, 4, 5, 6, 7].filter(
        (set) => engine.sketches.motionSets.holderOf(set) === 'move',
      );
      expect(held).toHaveLength(1);
      const during = edgesOf(many()?.bbox, zoom);
      const duringAreas = edgesOf(many()?.areaBbox, zoom);

      draw.sketches.remove('move');
      const { kind, ...values } = operation;
      if (kind === 'translate') await draw.features.translate(ids, values as never);
      else await draw.features.scale(ids, values as never);
      await draw.waitForWrites();
      settle(instance);
      const after = edgesOf(many()?.bbox, zoom);
      const afterAreas = edgesOf(many()?.areaBbox, zoom);
      during.forEach((edge, i) => {
        expect(Math.abs(edge - after[i]), `edge ${i}`).toBeLessThan(1);
        expect(Math.abs(duringAreas[i] - afterAreas[i]), `edge ${i} of the areas`).toBeLessThan(1);
      });
    }, 60_000);
  }
});

describe('the box of many features turned over a scaling, with shapes along its sides', () => {
  it('is the box the scaling writes, its corners moved by the rotation', () => {
    const instance = createCountedInstance({ defaultMode: 'select' });
    instances.push(instance);
    const { draw, engine } = instance;
    draw.options.update({ snapping: { enabled: false } });
    const { operation: scaling, center, half, zoom } = SCENES[3];
    const features = featuresAbout(center, half);
    const made = draw.features.createMany(features as never) ?? [];
    const ids = made.map((feature) => (feature as { id: string }).id);
    settle(instance);
    draw.selection.set('feature', ids);
    settle(instance);
    const rotation: TransformOperation = {
      kind: 'rotate',
      center: [center[0] + half, center[1]],
      counterclockwiseDegrees: 10,
    };
    // The rotate handle grabbed again while the scaling is written: both move the rows
    draw.sketches.add({
      id: 'scaling',
      edit: { kind: 'transform', target: ids, operation: scaling },
    });
    settle(instance);
    engine.sketches.markBeingWritten('scaling');
    draw.sketches.add({
      id: 'rotation',
      edit: { kind: 'transform', target: ids, operation: rotation },
    });
    settle(instance);
    const box = engine.customLayer.getManySelection()?.bbox;
    if (!box) throw new Error('no box');
    // The box of every position the scaling writes, its corners moved by the rotation
    const positions = features.flatMap((feature) => {
      const { geometry } = feature as { geometry: GeoJSON.Polygon | GeoJSON.Point };
      return geometry.type === 'Point' ? [geometry.coordinates] : geometry.coordinates[0];
    });
    const scaled = movedPositions(scaling, Float64Array.from(positions.flat()), false);
    const xs = scaled.filter((_, i) => i % 2 === 0);
    const ys = scaled.filter((_, i) => i % 2 === 1);
    const [west, south, east, north] = [
      Math.min(...xs),
      Math.min(...ys),
      Math.max(...xs),
      Math.max(...ys),
    ];
    const expected = movedCorners(rotation, west, south, east, north);
    [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft].forEach(([x, y], k) => {
      const [px, py] = pixelOf(x, y, zoom);
      const [ex, ey] = pixelOf(expected[k * 2], expected[k * 2 + 1], zoom);
      expect(Math.hypot(px - ex, py - ey), `corner ${k}`).toBeLessThan(1);
    });
  }, 60_000);
});
