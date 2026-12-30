// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of a set framed in a color whose rows a sketch with a set of motion moves (6.8)
 *
 * - During the write of the sketch (the write after a release), a part that writes rows of the set
 *   widens the box by them, the box of the set of motion kept as it was: no part reads the whole
 *   set again, and the box stays where the rows are drawn
 * - When the sketch goes, the set is read again once from the document
 * - When the features of the set change while the sketch holds its set, the set is read again
 *   once, and its box holds the features come in
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { FEATURES_KEPT } from '../../store/document-access.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';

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

/** The features of the set: more than are read from their features */
const SIZE = 4 * FEATURES_KEPT;
/** The rows a part of the write writes */
const PART = 200;
const SKETCH = `${DRAW_PROPERTY_PREFIX}move`;
const DX = 0.1;

/** The positions of points */
type Points = Map<string, [number, number]>;

/**
 * A layer of points all in the set `all` framed in a color, another layer with one point in the set
 * `other`, moved by a sketch of the select mode (it holds set 1)
 */
function scene() {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const inputs = gridPoints(SIZE);
  const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
    (f) => f.id,
  );
  const at: Points = new Map(ids.map((id, i) => [id, inputs[i].geometry.coordinates]));
  draw.layers.create({ id: 'far', name: 'far' });
  const [far] = (draw.features.createMany([
    { type: 'Point', geometry: { type: 'Point', coordinates: [5, 5] }, layerId: 'far' },
  ] as never) ?? []) as Array<{ id: string }>;
  draw.highlights.set({ id: 'all', target: ids, color: '#ff0000' });
  draw.highlights.set({ id: 'other', target: [far.id], color: '#0000ff' });
  settle(instance);
  draw.highlights.getBBox('all');
  engine.sketches.put({
    id: SKETCH,
    edit: {
      kind: 'transform',
      target: { layerIds: [draw.layers.list()[0].id] },
      operation: { kind: 'translate', from: [0, 0], to: [DX, 0] },
    },
  });
  settle(instance);
  const boxes = engine.customLayer.getSetBoxes();
  if (!boxes) throw new Error('the instance has no sets');
  return { instance, ids, at, far: far.id, boxes };
}

/** The box of positions */
function boxOf(points: Iterable<[number, number]>): BBox {
  const box: BBox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

function expectBox(box: BBox | null, want: BBox): void {
  expect(box).not.toBeNull();
  for (let i = 0; i < 4; i++) expect((box as BBox)[i]).toBeCloseTo(want[i], 6);
}

describe('the box of a set framed in a color during the write of the sketch of its rows', () => {
  it('widens by the rows each part writes, reads the set whole at no part, and again once the sketch goes', () => {
    const { instance, ids, at, boxes } = scene();
    const { draw, engine } = instance;
    const moved = boxOf([...at.values()].map(([x, y]) => [x + DX, y] as [number, number]));
    expectBox(draw.highlights.getBBox('all'), moved);
    const readings = boxes.readings.get('all') ?? 0;
    const parts = boxes.partReadings.get('all') ?? 0;
    engine.sketches.markBeingWritten(SKETCH);
    // The parts write the rows where the sketch draws them, from the edges of the set in
    const order = [...ids.slice(0, PART * 2), ...ids.slice(-PART * 2)];
    for (let part = 0; part * PART < order.length; part++) {
      const written = order.slice(part * PART, (part + 1) * PART);
      draw.features.updateMany(
        written.map((id) => {
          const [x, y] = at.get(id) as [number, number];
          at.set(id, [x + DX, y]);
          return { id, patch: { geometry: { type: 'Point', coordinates: [x + DX, y] } } };
        }) as never,
      );
      settle(instance);
      // Where the rows are drawn: written, or moved by the set
      expectBox(draw.highlights.getBBox('all'), moved);
      expect(boxes.readings.get('all') ?? 0, `the set read whole at part ${part}`).toBe(readings);
    }
    expect(boxes.partReadings.get('all') ?? 0).toBeGreaterThan(parts);
    // The sketch goes: the rows not written are drawn where the document holds them
    engine.sketches.remove(SKETCH);
    settle(instance);
    expectBox(draw.highlights.getBBox('all'), boxOf(at.values()));
    expect(boxes.readings.get('all') ?? 0).toBe(readings + 1);
  });
});

describe('the box of a set framed in a color whose features change while a sketch holds a set', () => {
  it('is read again once, with the features come in', () => {
    const { instance, ids, at, far, boxes } = scene();
    const { draw } = instance;
    const other = boxes.readings.get('other') ?? 0;
    // The set set again is a new set: its readings are counted from none
    draw.highlights.set({ id: 'all', target: [...ids, far], color: '#ff0000' });
    settle(instance);
    const moved = [...at.values()].map(([x, y]) => [x + DX, y] as [number, number]);
    expectBox(draw.highlights.getBBox('all'), boxOf([...moved, [5, 5]]));
    expect(boxes.readings.get('all')).toBe(1);
    expect(boxes.readings.get('other') ?? 0).toBe(other);
    // The operation alone changes: no set is read again
    instance.engine.sketches.put({
      id: SKETCH,
      edit: {
        kind: 'transform',
        target: { layerIds: [draw.layers.list()[0].id] },
        operation: { kind: 'translate', from: [0, 0], to: [2 * DX, 0] },
      },
    });
    settle(instance);
    const twice = [...at.values()].map(([x, y]) => [x + 2 * DX, y] as [number, number]);
    expectBox(draw.highlights.getBBox('all'), boxOf([...twice, [5, 5]]));
    expect(boxes.readings.get('all')).toBe(1);
  });
});
