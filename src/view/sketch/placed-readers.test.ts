// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The two readers of the rows while a sketch that holds a set of motion moves features: the rows
 * as placed give a row of the set as the document holds it, with its set and the looks the sketch
 * puts over it; what reads the shapes as drawn (the hits, `draw.rendered`, `hitTest` and `snap` of
 * a context) answers with the shapes moved, after a change of the operation alone too
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { Feature, PluginContext } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance } from '../../test-utils.js';
import type { PlacedRows } from './drawn-shapes.js';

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

const SKETCH = `${DRAW_PROPERTY_PREFIX}move`;

/** A square and a point drawn from the rows, a plugin to ask, and a sketch of the select mode */
function scene() {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  let plugin: PluginContext | null = null;
  draw.extensions.plugins.add({
    name: 'asker',
    onAdd(given) {
      plugin = given;
    },
  });
  draw.options.update({ snapping: { enabled: true } });
  const square = draw.features.create({
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0.1, 0.1],
          [0.3, 0.1],
          [0.3, 0.3],
          [0.1, 0.3],
          [0.1, 0.1],
        ],
      ],
    },
  }) as Feature;
  const point = draw.features.create({
    type: 'Point',
    geometry: { type: 'Point', coordinates: [-0.5, -0.5] },
  }) as Feature;
  settle(instance);
  const move = (x: number, y: number): void => {
    engine.sketches.put({
      id: SKETCH,
      edit: {
        kind: 'transform',
        target: [square.id, point.id],
        operation: { kind: 'translate', from: [0, 0], to: [x, y] },
      },
      style: { fillColor: '#00ff00' },
    });
  };
  const ask = (): PluginContext => {
    if (!plugin) throw new Error('the plugin was not added');
    return plugin;
  };
  return { instance, square, point, move, ask };
}

/** The screen point of a position */
function pointOf(instance: Instance, at: [number, number]): [number, number] {
  const { x, y } = instance.engine.map.project(at);
  return [x, y];
}

/** The feature hit at a position through the hits of the shapes as drawn (undefined for none) */
function hitAt(instance: Instance, at: [number, number]): string | undefined {
  const { engine } = instance;
  const [x, y] = pointOf(instance, at);
  return engine.context.hitTestService.hitTest({ x, y }, (p) => engine.map.unproject([p.x, p.y]))
    ?.feature.id;
}

/** The position of a point as drawn */
function renderedPoint(instance: Instance, id: string): [number, number] {
  const geometry = instance.draw.rendered.get(id)?.geometry as unknown as {
    coordinates: [number, number];
  };
  return geometry.coordinates;
}

describe('the readers of the rows while a sketch with a set moves features', () => {
  it('give the shapes as drawn moved to the hits, draw.rendered, hitTest and snap', () => {
    const { instance, point, square, move, ask } = scene();
    move(0.2, 0.1);
    settle(instance);
    // Only the operation changes: the sketch holds set 1 and its targets are not told again
    move(0.4, 0.2);
    settle(instance);
    expect(instance.engine.sketches.motionSets.holderOf(1)).toBe(SKETCH);
    // Moved on the sphere: within 1e-3 degree of the offset
    const moved = renderedPoint(instance, point.id);
    expect(moved[0]).toBeCloseTo(-0.1, 3);
    expect(moved[1]).toBeCloseTo(-0.3, 3);
    expect(hitAt(instance, moved)).toBe(point.id);
    expect(hitAt(instance, [-0.5, -0.5])).toBeUndefined();
    expect(hitAt(instance, [0.6, 0.4])).toBe(square.id);
    expect(hitAt(instance, [0.2, 0.2])).toBeUndefined();
    const hit = ask().hitTest(pointOf(instance, moved));
    expect(hit?.featureId ?? hit?.id).toBe(point.id);
    expect(ask().snap(pointOf(instance, moved)).target?.featureId).toBe(point.id);
  });

  it('place a row of the set as the document holds it, with its set and the looks of the sketch', () => {
    const { instance, point, move } = scene();
    move(0.2, 0.1);
    settle(instance);
    move(0.4, 0.2);
    settle(instance);
    const renderer = instance.engine.customLayer.getTableRenderer();
    if (!renderer) throw new Error('the instance draws no rows');
    const placed = renderer.rowsRead as PlacedRows;
    const base = drawnRowsOf(instance.engine.context.store.getTables());
    if (!base) throw new Error('the instance has no rows');
    const ref = base.refOfId(point.id) as number;
    const place = placed.placeOf(ref);
    if (!place) throw new Error('the point has no row');
    const { group, row } = place;
    expect(placed.motionOf(group, row)).toBe(1);
    expect(placed.movingSketchOf(group, row)).toBeNull();
    // The shape the document holds, as its box
    const box = new Float64Array(4);
    placed.boxOf(group, row, box);
    expect([...box]).toEqual([-0.5, -0.5, -0.5, -0.5]);
    const documentBox = new Float64Array(4);
    placed.documentBoxOf(group, row, documentBox);
    expect([...documentBox]).toEqual([...box]);
    // The looks the sketch puts over it, as the rows as drawn give them
    expect(placed.styleNumberOf(group, row)).toBe(placed.drawn.styleNumberOf(group, row));
    expect(placed.styleNumberOf(group, row)).not.toBe(base.styleNumberOf(group, row));
    // The operation of its set, and the revision of its group the same after a change of the
    // operation alone
    expect(placed.setMotionOf(1)?.operation).toEqual({
      kind: 'translate',
      from: [0, 0],
      to: [0.4, 0.2],
    });
    const revision = placed.revision;
    const groupRevision = placed.groupRevision(group.handle);
    move(0.5, 0.3);
    expect(placed.revision).toBe(revision);
    expect(placed.groupRevision(group.handle)).toBe(groupRevision);
    expect(placed.drawn.revision).not.toBe(revision);
  });
});
