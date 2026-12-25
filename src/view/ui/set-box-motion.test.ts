// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the sets framed in a color while a sketch that holds a set of motion moves their
 * rows: the box of a set is the box of its rows as they are drawn, those that move and those that do
 * not (change 202). A set whose rows all turn by one set of motion is drawn as the quad
 * of the corners of its box moved; `HighlightsCollection.getBBox` gives the box around it. A change
 * of the operation alone reads no box of a set again.
 *
 * While rows of a set move, its box is drawn on the GPU from the extents of its rows, so it is read
 * here as the CPU reads it (`getBBox`), with the motion the drawing is given to lean it by (the part
 * after of the stack of its set); what is drawn is compared end to end (`motion-boxes.e2e.test.ts`).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SketchEdit, TransformOperation } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { createCountedInstance, createSyntheticDrag, gridPoints } from '../../test-utils.js';
import { movedPositions } from '../sketch/drawn-inverse.js';
import { movedCorners } from './bulk-frames-motion.js';
import { SelectionUIRenderer } from './selection-ui/renderer.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Box = [number, number, number, number];

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** A layer of points drawn from the rows, and their IDs */
function scene(count: number) {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  const points = gridPoints(count);
  const ids = (instance.draw.features.createMany(points as never) ?? []).map(
    (f) => (f as { id: string }).id,
  );
  instance.draw.options.update({ snapping: { enabled: false } });
  settle(instance);
  return { instance, ids, points };
}

/** Where the document holds a point */
function heldAt(instance: Instance, id: string): [number, number] {
  const feature = instance.draw.features.get(id);
  if (!feature) throw new Error(`no feature ${id}`);
  return (feature.geometry as GeoJSON.Point).coordinates as [number, number];
}

/** The box of points, as `[west, south, east, north]` */
function boxOfPoints(points: readonly (readonly number[])[]): Box {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Points moved by an operation as the write moves them */
function pointsMoved(operation: TransformOperation, points: readonly number[][]): number[][] {
  const at = movedPositions(operation, Float64Array.from(points.flat()), false);
  return points.map((_, i) => [at[i * 2], at[i * 2 + 1]]);
}

/** The four corners `movedCorners` gives, as points */
function cornersOf(corners: Float64Array): number[][] {
  return [0, 1, 2, 3].map((k) => [corners[k * 2], corners[k * 2 + 1]]);
}

function expectBox(actual: readonly number[] | null | undefined, expected: readonly number[]) {
  expect(actual).toBeTruthy();
  for (let i = 0; i < 4; i++) expect(actual?.[i]).toBeCloseTo(expected[i], 9);
}

/**
 * The boxes of the only set framed in a color that the next frame draws: the box the CPU reads
 * (`getBBox`), and for a box that leans, the corners of the box of its rows in the document (`held`)
 * moved by the motion the drawing is given to lean it by (null for a level box)
 */
function boxesDrawn(instance: Instance, held: Box) {
  const spy = vi.spyOn(SelectionUIRenderer.prototype, 'drawSetBox');
  spy.mockClear();
  instance.map.render();
  const drawn = spy.mock.calls.map(([, , , , , moving]) => {
    const { tilt, after } = moving?.box ?? { tilt: 0, after: [] };
    const [west, south, east, north] = held;
    let corners: Float64Array = Float64Array.of(
      ...[west, north, east, north],
      ...[east, south, west, south],
    );
    for (const operation of after) corners = movedPositions(operation, corners, false);
    return {
      box: instance.draw.highlights.getBBox('a'),
      corners: tilt === 0 ? null : Array.from(corners),
      moving: moving != null,
    };
  });
  spy.mockRestore();
  return drawn;
}

/** The operation of the sketch that holds a set of motion */
function operationOfSet(instance: Instance, set: number) {
  const { sketches } = instance.engine;
  const holder = sketches.motionSets.holderOf(set);
  const edit = holder ? sketches.get(holder)?.edit : undefined;
  if (edit?.kind !== 'transform') throw new Error(`no sketch holds set ${set}`);
  return edit.operation;
}

function readingsOf(instance: Instance, id: string): number {
  return instance.engine.customLayer.getSetBoxes()?.readings.get(id) ?? 0;
}

describe('the box of a set while a drag of the select mode moves some of its features', () => {
  for (const size of [20, 1_100]) {
    it(`is the box of those as they are drawn with the box of the others (${size} features)`, async () => {
      const { instance, ids } = scene(size);
      const { draw, engine } = instance;
      // A set of every feature; the drag moves the first half, selected
      draw.highlights.set({ id: 'a', target: ids, color: '#ff0000' });
      const moving = ids.slice(0, size / 2);
      const staying = ids.slice(size / 2);
      draw.selection.set('feature', moving);
      settle(instance);
      let readings = 0;
      const at = heldAt(instance, moving[1]);
      instance.input.move(at);
      const drag = createSyntheticDrag(engine);
      drag.start(at);
      for (const k of [1, 2, 3]) {
        const to: [number, number] = [at[0] + k * 0.4, at[1] + k * 0.1];
        drag.move(to);
        const held = boxOfPoints(moving.map((id) => heldAt(instance, id)));
        const drawn = boxesDrawn(instance, held);
        // The box of those that move is that of their positions moved, as they are drawn
        const drawnAt = pointsMoved(
          operationOfSet(instance, 1),
          moving.map((id) => heldAt(instance, id)),
        );
        const others = boxOfPoints(staying.map((id) => heldAt(instance, id)));
        const expected = boxOfPoints([...drawnAt, [others[0], others[1]], [others[2], others[3]]]);
        expectBox(draw.highlights.getBBox('a'), expected);
        expect(drawn).toHaveLength(1);
        expect(drawn[0].moving).toBe(true);
        expectBox(drawn[0].box, expected);
        // Rows that move and rows that do not: a box, not a quad
        expect(drawn[0].corners).toBeNull();
        // Read when the sketch takes the rows (its targets told), not at a move of it
        if (k === 1) readings = readingsOf(instance, 'a');
        expect(readingsOf(instance, 'a')).toBe(readings);
      }
      drag.end([at[0] + 1.2, at[1] + 0.3]);
      await draw.waitForWrites();
      await new Promise((resolve) => setTimeout(resolve, 0));
      settle(instance);
      expectBox(draw.highlights.getBBox('a'), boxOfPoints(ids.map((id) => heldAt(instance, id))));
    });
  }
});

describe('the box of a set whose features all move by one set of motion', () => {
  /** A rotation of features about a point, as a sketch of the select mode puts it */
  const turnOf = (ids: string[], degrees: number): SketchEdit => ({
    kind: 'transform',
    target: ids,
    operation: { kind: 'rotate', center: [0, 0], counterclockwiseDegrees: degrees },
  });

  it('is drawn as the quad of the corners of its box moved, and getBBox gives the box around it', () => {
    const { instance, ids } = scene(20);
    const { draw, engine } = instance;
    const members = ids.slice(0, 12);
    draw.highlights.set({ id: 'a', target: members, color: '#ff0000' });
    settle(instance);
    const held = boxOfPoints(members.map((id) => heldAt(instance, id)));
    const sketch = `${DRAW_PROPERTY_PREFIX}turn`;
    for (const degrees of [10, 30]) {
      engine.sketches.put({ id: sketch, edit: turnOf(members, degrees) });
      expect(engine.sketches.motionSets.holderOf(1)).toBe(sketch);
      const drawn = boxesDrawn(instance, held);
      const corners = movedCorners(operationOfSet(instance, 1), ...held);
      const quad = cornersOf(corners);
      expect(drawn).toHaveLength(1);
      expect(drawn[0].corners).not.toBeNull();
      const given = drawn[0].corners ?? [];
      expect(given).toHaveLength(8);
      for (let i = 0; i < 8; i++) expect(given[i]).toBeCloseTo(corners[i], 9);
      // Tilted: no side of the quad lies along a parallel
      expect(Math.abs(quad[0][1] - quad[1][1])).toBeGreaterThan(1e-3);
      expectBox(draw.highlights.getBBox('a'), boxOfPoints(quad));
      expectBox(drawn[0].box, boxOfPoints(quad));
    }
    engine.sketches.remove(sketch);
    settle(instance);
    const drawn = boxesDrawn(instance, held);
    expect(drawn[0].moving).toBe(false);
    expect(drawn[0].corners).toBeNull();
    expectBox(draw.highlights.getBBox('a'), held);
  });

  it('reads no box of a set again at a change of the operation alone', () => {
    const { instance, ids } = scene(1_100);
    const { draw, engine } = instance;
    draw.highlights.set({ id: 'a', target: ids.slice(0, 600), color: '#ff0000' });
    draw.highlights.set({ id: 'b', target: ids.slice(400), color: '#00ff00' });
    settle(instance);
    const layerIds = [draw.layers.list()[0].id];
    const move = (x: number): SketchEdit => ({
      kind: 'transform',
      target: { layerIds },
      operation: { kind: 'translate', from: [0, 0], to: [x, 0] },
    });
    engine.sketches.put({ id: 'many', edit: move(0.1) });
    settle(instance);
    expect(engine.sketches.motionSets.holderOf(3)).toBe('many');
    const readings = [readingsOf(instance, 'a'), readingsOf(instance, 'b')];
    for (const x of [0.2, 0.3, 0.4]) {
      engine.sketches.put({ id: 'many', edit: move(x) });
      instance.map.render();
      for (const [id, members] of [
        ['a', ids.slice(0, 600)],
        ['b', ids.slice(400)],
      ] as const) {
        const at = members.map((each) => heldAt(instance, each));
        const moved = pointsMoved(operationOfSet(instance, 3), at);
        expectBox(draw.highlights.getBBox(id), boxOfPoints(moved));
      }
    }
    expect([readingsOf(instance, 'a'), readingsOf(instance, 'b')]).toEqual(readings);
  });
});
