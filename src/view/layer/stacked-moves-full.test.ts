// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The moves stacked on rows with no free set (6.2, user decision 10): a later sketch that names
 * some of the rows an earlier sketch being written has not written yet takes no set for them when
 * every set is held, and the fewer of the two classes is drawn as written (set 0): the rows stacked
 * when they are fewer than the other rows of the earlier set, the other rows of the earlier set
 * when the rows stacked are more (the set of the earlier sketch then moves the rows stacked by both
 * moves composed). Either way every row is drawn where the sketches draw it.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type { TransformOperation } from '../../store/types.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { TableLayerRenderer } from './table-retained.js';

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

/** The set the drawing wrote into the state of the row of a feature */
function setOfRow(instance: Instance, id: string): number {
  const renderer = instance.engine.customLayer.getTableRenderer();
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  const place = base?.placeOf(base.refOfId(id) as number);
  if (!renderer || !place) throw new Error('the feature has no row');
  const state = (
    renderer as unknown as {
      state: { cacheOfGroup(group: RowGroup): { bytes: Uint16Array } | undefined };
    }
  ).state;
  const byte = state.cacheOfGroup(place.group)?.bytes[place.row] ?? 0;
  return (byte & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
}

/** Where a point is drawn (`draw.rendered`) */
function rendered(instance: Instance, id: string): [number, number] {
  const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.Point | undefined;
  if (!geometry) throw new Error(`${id} is not drawn`);
  return geometry.coordinates as [number, number];
}

const move = (to: [number, number]): TransformOperation => ({
  kind: 'translate',
  from: [0, 0],
  to,
});

/** The features the earlier sketch moves, and those the extensions that hold sets 3 to 7 move */
const MOVED = 1_000;
const HELD = 100;
const D1: [number, number] = [0.1, 0];
const D2: [number, number] = [0, 0.1];

/**
 * An earlier drag of the select mode (set 1) being written, every set of the extensions held by
 * sketches of other features, and a later drag (set 2) of `grabbed` of its features
 */
function scene(grabbed: number) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const inputs = gridPoints(MOVED + 5 * HELD);
  const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
    (f) => f.id,
  );
  settle(instance);
  const { sketches } = engine;
  const first = `${DRAW_PROPERTY_PREFIX}drag-1`;
  const second = `${DRAW_PROPERTY_PREFIX}drag-2`;
  const moved = ids.slice(0, MOVED);
  sketches.put({ id: first, edit: { kind: 'transform', target: moved, operation: move(D1) } });
  for (let k = 0; k < 5; k++) {
    const target = ids.slice(MOVED + k * HELD, MOVED + (k + 1) * HELD);
    sketches.put({ id: `held-${k}`, edit: { kind: 'transform', target, operation: move([0, 1]) } });
  }
  settle(instance);
  sketches.markBeingWritten(first);
  const target = moved.slice(0, grabbed);
  sketches.put({ id: second, edit: { kind: 'transform', target, operation: move(D2) } });
  settle(instance);
  expect(sketches.motionSets.holderOf(1)).toBe(first);
  expect(sketches.motionSets.holderOf(2)).toBe(second);
  for (let set = 3; set <= 7; set++)
    expect(sketches.motionSets.holderOf(set)).toBe(`held-${set - 3}`);
  const start = (id: string) => inputs[ids.indexOf(id)].geometry.coordinates;
  return { instance, sketches, second, moved, target, start };
}

/** Expects a feature drawn at its start moved by some moves */
function expectDrawnAt(
  instance: Instance,
  id: string,
  start: readonly number[],
  ...moves: [number, number][]
): void {
  const want = [start[0], start[1]];
  for (const [dx, dy] of moves) {
    want[0] += dx;
    want[1] += dy;
  }
  const [x, y] = rendered(instance, id);
  expect(x, `the longitude of ${id}`).toBeCloseTo(want[0], 4);
  expect(y, `the latitude of ${id}`).toBeCloseTo(want[1], 4);
}

describe('the moves stacked on rows with no free set', () => {
  it('draws the rows stacked as written when they are fewer than the other rows of the earlier set', () => {
    const GRABBED = 10;
    const { instance, sketches, second, moved, target, start } = scene(GRABBED);
    for (const id of target) {
      expect(setOfRow(instance, id), `the set of ${id}, stacked`).toBe(0);
      expectDrawnAt(instance, id, start(id), D1, D2);
    }
    for (const id of moved.slice(GRABBED, GRABBED + 20)) {
      expect(setOfRow(instance, id), `the set of ${id}, not stacked`).toBe(1);
      expectDrawnAt(instance, id, start(id), D1);
    }
    // The later sketch moved on: the rows stacked are written again, as many as they are
    const renderer = instance.engine.customLayer.getTableRenderer() as TableLayerRenderer;
    const written = renderer.stats.rowsWrittenInPlace;
    const D3: [number, number] = [0, 0.2];
    sketches.put({ id: second, edit: { kind: 'transform', target, operation: move(D3) } });
    instance.map.render();
    expect(renderer.stats.rowsWrittenInPlace - written, 'the rows written by the move').toBe(
      GRABBED,
    );
    for (const id of target) expectDrawnAt(instance, id, start(id), D1, D3);
  });

  it('draws the other rows of the earlier set as written when the rows stacked are more, and moves those by both moves composed', () => {
    const REST = 10;
    const { instance, sketches, moved, target, start } = scene(MOVED - REST);
    const chain = sketches.stacks.chainOfSet(1, sketches.motionSets.holderOf(1));
    expect(chain?.under.length, 'the moves under the operation of set 1').toBe(1);
    for (const id of target.slice(0, 20)) {
      expect(setOfRow(instance, id), `the set of ${id}, stacked`).toBe(1);
      expectDrawnAt(instance, id, start(id), D1, D2);
    }
    for (const id of moved.slice(MOVED - REST)) {
      expect(setOfRow(instance, id), `the set of ${id}, not stacked`).toBe(0);
      expectDrawnAt(instance, id, start(id), D1);
    }
  });
});
