// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of a selection of many features a sketch of a set of motion scales, with features that
 * keep their shape (circles: a scaling moves them by `sizeFactor` along both axes, in place of the
 * factors along the east and the north): the rows that keep their shape are moved apart from the
 * others, so that the box holds them where they are drawn, and is the box written once the scaling
 * is written, within a pixel. So are they when a row is followed into the set of a resize (written
 * by the write of a sketch under it), and under a rotation stacked over the scaling, where the box
 * turned is taken around the rows moved up to the scaling. Under other stacks (a scaling over a
 * rotation, a move under the scaling or between it and the rotation), the box holds every row
 * moved, and every circle with its radius times `sizeFactor`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX, drawPropertyKey } from '../../shared/properties.js';
import type { Feature, TransformOperation } from '../../store/types.js';
import { createCountedInstance, gridPoints, testTimeout } from '../../test-utils.js';
import { movedPositions } from '../sketch/drawn-inverse.js';
import { BulkFramesRenderer } from './bulk-frames.js';
import type { SelectedRows } from './bulk-selection.js';
import { type BoundingBoxCoords, computeBoundingBox } from './selection-ui/index.js';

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

/** The edges of the level box around the corners of a box, at zoom 9: west, south, east, north */
function levelEdgesOf(box: BoundingBoxCoords | null | undefined): number[] {
  if (!box) throw new Error('no box');
  const corners = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft];
  const edges = corners.map((corner) => edgesOf({ ...box, bottomLeft: corner, topRight: corner }));
  return [
    Math.min(...edges.map((edge) => edge[0])),
    Math.min(...edges.map((edge) => edge[1])),
    Math.max(...edges.map((edge) => edge[2])),
    Math.max(...edges.map((edge) => edge[3])),
  ];
}

/** The two circles of the scenes, to the north-east of the points on a grid */
const CIRCLES = [
  [1.6, 0.4],
  [1.2, 1.5],
].map((coordinates) => ({
  type: 'Circle',
  geometry: { type: 'Point', coordinates },
  properties: { [drawPropertyKey('radiusMeters')]: 20_000 },
}));

describe('the box of many features scaled by a sketch of a set', () => {
  it('holds the circles where they are drawn, and is the box written', {
    timeout: testTimeout(60_000),
  }, async () => {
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
      edit: {
        kind: 'transform',
        target: ids,
        operation: { kind: 'scale', ...SCALING },
      },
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
  });

  it('holds a circle the write of an earlier sketch writes where it is drawn: the row followed keeps its shape', {
    timeout: testTimeout(60_000),
  }, async () => {
    const instance = createCountedInstance({ defaultMode: 'select' });
    instances.push(instance);
    const { draw, engine } = instance;
    draw.options.update({ snapping: { enabled: false } });
    const made = draw.features.createMany([...gridPoints(1_025), ...CIRCLES] as never) ?? [];
    const ids = made.map((feature) => (feature as { id: string }).id);
    settle(instance);
    const frames = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
    draw.selection.set('feature', ids);
    settle(instance);
    const renderer = frames.mock.contexts.at(-1) as { selection: SelectedRows } | undefined;
    frames.mockRestore();
    if (!renderer) throw new Error('the frames of the selection are not drawn');
    // A drag of the select mode let go of, its write going on, and a resize started over it: the
    // first holds set 1, the second set 2
    const first = `${DRAW_PROPERTY_PREFIX}first`;
    const second = `${DRAW_PROPERTY_PREFIX}second`;
    const translation = {
      from: [0, 0] as [number, number],
      to: [0.1, 0] as [number, number],
    };
    engine.sketches.put({
      id: first,
      edit: {
        kind: 'transform',
        target: ids,
        operation: { kind: 'translate', ...translation },
      },
    });
    settle(instance);
    engine.sketches.markBeingWritten(first);
    engine.sketches.put({
      id: second,
      edit: {
        kind: 'transform',
        target: ids,
        operation: { kind: 'scale', ...SCALING },
      },
    });
    settle(instance);
    expect(engine.sketches.motionSets.holderOf(2)).toBe(second);
    // The first write writes a circle: its row leaves set 1 for set 2, and is followed, not the
    // selection read again; in set 2 it keeps its shape
    const circle = ids[ids.length - 2];
    const { readings, followed } = renderer.selection;
    await draw.features.translate([circle], translation);
    settle(instance);
    expect(renderer.selection.followed, 'rows followed').toBeGreaterThan(followed);
    expect(renderer.selection.readings, 'readings').toBe(readings);
    const whole = edgesOf(engine.customLayer.getManySelection()?.bbox);
    const shown = edgesOf(computeBoundingBox(draw.rendered.get(circle) as unknown as Feature));
    // The circle is the feature farthest to the east: the box ends where it is drawn
    expect(Math.abs(whole[2] - shown[2]), 'east').toBeLessThan(1);
  });

  // A rotation stacked over the scaling while the scaling is written (the rotate handle grabbed
  // again): the set moves the rows by both, and the box, turned, holds the circles, which the
  // scaling moved by `sizeFactor` and not by the factors along the axes
  for (const angle of [1, 10]) {
    it(`holds the circles under a rotation of ${angle} stacked over the scaling`, {
      timeout: testTimeout(60_000),
    }, () => {
      const instance = createCountedInstance({ defaultMode: 'select' });
      instances.push(instance);
      const { draw, engine } = instance;
      draw.options.update({ snapping: { enabled: false } });
      const made = draw.features.createMany([...gridPoints(1_025), ...CIRCLES] as never) ?? [];
      const ids = made.map((feature) => (feature as { id: string }).id);
      settle(instance);
      draw.selection.set('feature', ids);
      settle(instance);
      const scaling: TransformOperation = { kind: 'scale', ...SCALING };
      const rotation: TransformOperation = {
        kind: 'rotate',
        center: [0.3, 0.3],
        counterclockwiseDegrees: angle,
      };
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
      const whole = levelEdgesOf(engine.customLayer.getManySelection()?.bbox);
      for (const circle of CIRCLES) {
        let at: Float64Array = Float64Array.from(circle.geometry.coordinates);
        for (const operation of [scaling, rotation]) at = movedPositions(operation, at, true);
        const [x, y] = edgesOf({
          topLeft: [at[0], at[1]],
          topRight: [at[0], at[1]],
          bottomRight: [at[0], at[1]],
          bottomLeft: [at[0], at[1]],
          center: [at[0], at[1]],
        });
        expect(x, 'east').toBeLessThanOrEqual(whole[2]);
        expect(y, 'north').toBeLessThanOrEqual(whole[3]);
      }
    });
  }

  // Stacks of sketches marked being written, each under the next: the box holds every point and
  // every circle (its radius times `sizeFactor`) moved through all of them, within a pixel
  const rotation: TransformOperation = {
    kind: 'rotate',
    center: [0.3, 0.3],
    counterclockwiseDegrees: 10,
  };
  const scaling: TransformOperation = { kind: 'scale', ...SCALING };
  const translation: TransformOperation = {
    kind: 'translate',
    from: [0, 0],
    to: [0.4, 0.3],
  };
  for (const [name, chain] of [
    ['a scaling over a rotation', [rotation, scaling]],
    ['a rotation over a scaling over a move', [translation, scaling, rotation]],
    ['a rotation over a move over a scaling', [scaling, translation, rotation]],
  ] as const) {
    it(`holds every row moved under ${name}`, { timeout: testTimeout(60_000) }, () => {
      const instance = createCountedInstance({ defaultMode: 'select' });
      instances.push(instance);
      const { draw, engine } = instance;
      draw.options.update({ snapping: { enabled: false } });
      const made = draw.features.createMany([...gridPoints(1_025), ...CIRCLES] as never) ?? [];
      const ids = made.map((feature) => (feature as { id: string }).id);
      settle(instance);
      draw.selection.set('feature', ids);
      settle(instance);
      chain.forEach((operation, i) => {
        const id = `stacked-${i}`;
        draw.sketches.add({
          id,
          edit: { kind: 'transform', target: ids, operation },
        });
        settle(instance);
        if (i < chain.length - 1) engine.sketches.markBeingWritten(id);
      });
      const box = engine.customLayer.getManySelection()?.bbox;
      if (!box) throw new Error('no box');
      // A scaling last leaves the box level
      if (chain[chain.length - 1] === scaling) {
        expect(box.topLeft[1]).toBe(box.topRight[1]);
        expect(box.topLeft[0]).toBe(box.bottomLeft[0]);
      }
      let worst = Number.NEGATIVE_INFINITY;
      for (const id of ids) {
        const feature = draw.features.get(id) as unknown as Feature;
        const keeps = feature.type === 'Circle';
        let at: Float64Array = Float64Array.from((feature.geometry as GeoJSON.Point).coordinates);
        for (const operation of chain) at = movedPositions(operation, at, keeps);
        const radius = keeps
          ? radiusPixels(
              (feature.properties[drawPropertyKey('radiusMeters')] as number) * SCALING.sizeFactor,
              at[1],
            )
          : 0;
        worst = Math.max(worst, outsideQuad(box, at[0], at[1]) + radius);
      }
      expect(worst, 'farthest outside, in pixels').toBeLessThan(1);
    });
  }
});

/** A distance on the ground, in the pixels of the map plane at zoom 9 at a latitude */
function radiusPixels(meters: number, latitude: number): number {
  const world = 512 * 2 ** 9;
  return (meters / (2 * Math.PI * 6_378_137 * Math.cos((latitude * Math.PI) / 180))) * world;
}

/**
 * How far a position lies outside a box (its four corners a quad), in the pixels of the map plane
 * at zoom 9: the largest distance beyond one of its sides (negative inside, by the distance to the
 * nearest side)
 */
function outsideQuad(box: BoundingBoxCoords, lng: number, lat: number): number {
  const pixels = (p: readonly number[]) => {
    const [x, , , y] = edgesOf({
      ...box,
      bottomLeft: p as never,
      topRight: p as never,
    });
    return [x, y];
  };
  const corners = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft].map(pixels);
  const [x, y] = pixels([lng, lat]);
  // The corners go clockwise on the map plane (y to the north): the inside is to the right
  let worst = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = corners[i];
    const [bx, by] = corners[(i + 1) % 4];
    const length = Math.hypot(bx - ax, by - ay);
    worst = Math.max(worst, ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / length);
  }
  return worst;
}
