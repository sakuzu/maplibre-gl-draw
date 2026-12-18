// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of a move of a later sketch whose overlap with an earlier one being written is drawn as
 * written (6.2): when either sketch holds no set, or when no set is free and the overlap is the
 * fewer. A change of the operation of the later sketch alone tells the rows of that overlap only,
 * not the other rows of its target (its set moves them), and none once the earlier sketch is gone.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../store/types.js';
import { createCountedInstance, gridPoints, WORK_SCENES } from '../../test-utils.js';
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

const move = (to: [number, number]): TransformOperation => ({
  kind: 'translate',
  from: [0, 0],
  to,
});

/** Where a point is drawn (`draw.rendered`) */
function rendered(instance: Instance, id: string): [number, number] {
  const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.Point | undefined;
  if (!geometry) throw new Error(`${id} is not drawn`);
  return geometry.coordinates as [number, number];
}

const DRAG = `${DRAW_PROPERTY_PREFIX}drag-1`;
const EARLIER: [number, number] = [0.1, 0];

/** The rows told and the state rows read per move of a sketch, over 5 moves */
function perMove(instance: Instance, id: string, target: readonly string[], base = 0.01) {
  const { sketches } = instance.engine;
  const renderer = instance.engine.customLayer.getTableRenderer() as TableLayerRenderer;
  let told = 0;
  const stop = sketches.subscribe((targets) => {
    for (const each of targets) told += each.set.count();
  });
  const read = renderer.stats.stateRowsRead;
  for (let k = 2; k < 7; k++) {
    sketches.put({ id, edit: { kind: 'transform', target, operation: move([0, base * k]) } });
    instance.map.render();
  }
  stop();
  return { told: told / 5, read: (renderer.stats.stateRowsRead - read) / 5 };
}

describe(`${WORK_SCENES.dragFrame}: a drag stacked on rows of an earlier sketch drawn as written`, () => {
  it('tells the rows of the overlap only while an extension sketch without a set is written, and none once it is gone', () => {
    const N = 3_000;
    const OVERLAP = 10;
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const inputs = gridPoints(N);
    const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
      (f) => f.id,
    );
    settle(instance);
    const { sketches } = engine;
    // A small sketch of an extension: below the size of a set, it holds none
    const small = ids.slice(0, OVERLAP);
    sketches.put({
      id: 'ext',
      edit: { kind: 'transform', target: small, operation: move(EARLIER) },
    });
    sketches.markBeingWritten('ext');
    settle(instance);
    sketches.put({
      id: DRAG,
      edit: { kind: 'transform', target: ids, operation: move([0, 0.01]) },
    });
    settle(instance);
    expect(sketches.motionSets.holderOf(1)).toBe(DRAG);

    const over = perMove(instance, DRAG, ids);
    expect(over.told, 'the rows told per move while stacked').toBe(OVERLAP);
    expect(over.read, 'the state rows read per move while stacked').toBe(0);
    // The rows stacked are drawn by both moves, the others by the drag alone
    const at = (id: string) => inputs[ids.indexOf(id)].geometry.coordinates as number[];
    for (const id of [small[0], small[OVERLAP - 1]]) {
      const [x, y] = rendered(instance, id);
      expect(x).toBeCloseTo(at(id)[0] + EARLIER[0], 4);
      expect(y).toBeCloseTo(at(id)[1] + 0.06, 4);
    }
    const [x, y] = rendered(instance, ids[N - 1]);
    expect(x).toBeCloseTo(at(ids[N - 1])[0], 4);
    expect(y).toBeCloseTo(at(ids[N - 1])[1] + 0.06, 4);

    sketches.remove('ext');
    settle(instance);
    const after = perMove(instance, DRAG, ids, 0.02);
    expect(after.told, 'the rows told per move after the earlier sketch is gone').toBe(0);
    expect(after.read, 'the state rows read per move after the earlier sketch is gone').toBe(0);
  });

  it('tells the rows of the overlap only when no set is free and the overlap is the fewer', () => {
    const MOVED = 1_000;
    const HELD = 100;
    const OTHER = 2_000;
    const OVERLAP = 10;
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const inputs = gridPoints(MOVED + 5 * HELD + OTHER);
    const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
      (f) => f.id,
    );
    settle(instance);
    const { sketches } = engine;
    const moved = ids.slice(0, MOVED);
    sketches.put({
      id: DRAG,
      edit: { kind: 'transform', target: moved, operation: move(EARLIER) },
    });
    for (let k = 0; k < 5; k++) {
      const target = ids.slice(MOVED + k * HELD, MOVED + (k + 1) * HELD);
      sketches.put({
        id: `held-${k}`,
        edit: { kind: 'transform', target, operation: move([0, 1]) },
      });
    }
    settle(instance);
    sketches.markBeingWritten(DRAG);
    // A later drag of 10 rows of the earlier one and of 2,000 rows of no other sketch
    const second = `${DRAW_PROPERTY_PREFIX}drag-2`;
    const target = [...moved.slice(0, OVERLAP), ...ids.slice(MOVED + 5 * HELD)];
    sketches.put({ id: second, edit: { kind: 'transform', target, operation: move([0, 0.01]) } });
    settle(instance);
    expect(sketches.motionSets.holderOf(2)).toBe(second);

    const over = perMove(instance, second, target);
    expect(over.told, 'the rows told per move while stacked').toBe(OVERLAP);
    expect(over.read, 'the state rows read per move while stacked').toBe(0);
    const at = (id: string) => inputs[ids.indexOf(id)].geometry.coordinates as number[];
    const [x, y] = rendered(instance, moved[0]);
    expect(x).toBeCloseTo(at(moved[0])[0] + EARLIER[0], 4);
    expect(y).toBeCloseTo(at(moved[0])[1] + 0.06, 4);

    sketches.remove(DRAG);
    settle(instance);
    const after = perMove(instance, second, target, 0.02);
    expect(after.told, 'the rows told per move after the earlier sketch is gone').toBe(0);
    expect(after.read, 'the state rows read per move after the earlier sketch is gone').toBe(0);
  });
});
