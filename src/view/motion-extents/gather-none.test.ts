// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Change 202: a sketch that moves features drawn one at a time alone (images, with a table in the
 * document or without one) gathers nothing. None of the rows of the selection or of a set framed in
 * a color has an instance, so no target of the aggregates is made, neither the gathering pass nor
 * the readback runs, and nothing is drawn from a target; a row that comes to have an instance while
 * the sketch stays is gathered as any other change is
 */

import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX, drawPropertyKey } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { MOTION_AGGREGATES_PART } from './extent-targets.js';

type Instance = ReturnType<typeof createCountedInstance>;

const MOVE = `${DRAW_PROPERTY_PREFIX}move`;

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

/** An instance whose table draws rows, with a point in it, or one without the drawing of the rows */
function instanceOf(table: boolean): Instance {
  const instance = createCountedInstance(table ? {} : { rendering: { cacheGeometry: false } });
  instances.push(instance);
  return instance;
}

const imageAt = (x: number, y: number) => ({
  type: 'Image',
  geometry: { type: 'Point', coordinates: [x, y] },
  properties: {
    [drawPropertyKey('imageWidth')]: 20,
    [drawPropertyKey('imageHeight')]: 10,
    [drawPropertyKey('createdZoom')]: 10,
  },
});

function create(instance: Instance, features: unknown[]): string[] {
  return (instance.draw.features.createMany(features as never) ?? []).map(({ id }) => id);
}

const by = (x: number): TransformOperation => ({ kind: 'translate', from: [0, 0], to: [x, 0] });

/** Moves features with the sketch of the select mode, as a drag does at every move */
function move(instance: Instance, target: readonly string[], operation: TransformOperation): void {
  instance.engine.sketches.put({
    id: MOVE,
    edit: { kind: 'transform', target: [...target], operation },
  });
}

/** What is held of the aggregates, and how often they were gathered and read back */
function gathered(instance: Instance) {
  const { customLayer } = instance.engine;
  const extents = customLayer.getRowExtents();
  return {
    bytes: customLayer.getGpuLedger().snapshot().byPart[MOTION_AGGREGATES_PART] ?? 0,
    held: extents?.gather.held != null,
    runs: extents?.passRuns.gather ?? 0,
    read: customLayer.getReadback()?.latest() != null,
  };
}

const NOTHING = { bytes: 0, held: false, runs: 0, read: false };

describe('a sketch that moves features drawn one at a time alone', () => {
  for (const table of [true, false]) {
    for (const [label, count] of [
      ['a few', 3],
      ['many', 1_100],
    ] as const) {
      const where = table ? 'with a table drawn' : 'without one';
      it(`makes no target and runs no pass: ${label} selected, a set framed, ${where}`, () => {
        const instance = instanceOf(table);
        // Points in the same layer, in no aggregate
        create(instance, gridPoints(20));
        const images = create(
          instance,
          gridPoints(count).map(({ geometry: { coordinates: at } }) => imageAt(at[0], at[1])),
        );
        instance.draw.selection.set('feature', images);
        instance.draw.highlights.set({ id: 'a', target: images.slice(0, 2), color: '#ff0000' });
        settle(instance);
        for (const x of [0.1, 0.2, 0.3]) {
          move(instance, images, by(x));
          settle(instance);
          expect(gathered(instance)).toEqual(NOTHING);
        }
        instance.engine.sketches.remove(MOVE);
        settle(instance);
        expect(gathered(instance)).toEqual(NOTHING);
      });
    }
  }
});

describe('an aggregate whose rows come to have an instance, or have none any more', () => {
  it('is gathered from then on, and the target goes with the last of them', () => {
    const instance = instanceOf(true);
    const [point] = create(instance, gridPoints(4));
    const [image] = create(instance, [imageAt(0.5, 0.5)]);
    const both = [image, point];
    instance.draw.selection.set('feature', both);
    settle(instance);
    move(instance, [image], by(0.1));
    settle(instance);
    expect(gathered(instance)).toEqual(NOTHING);
    // The sketch takes the point too
    move(instance, both, by(0.1));
    settle(instance);
    const now = gathered(instance);
    expect(now.held).toBe(true);
    expect(now.read).toBe(true);
    expect(now.bytes).toBeGreaterThan(0);
    // The image alone again
    move(instance, [image], by(0.2));
    settle(instance);
    const { runs } = gathered(instance);
    expect(gathered(instance)).toEqual({ ...NOTHING, runs });
  });

  it('is gathered or not as the type of its rows comes to be drawn from the rows or not', () => {
    const instance = instanceOf(true);
    const points = create(instance, gridPoints(4));
    instance.draw.selection.set('feature', points);
    const renderer = { name: 'points', onAdd: () => {}, draw: () => {}, onRemove: () => {} };
    const drop = instance.engine.customLayer.registerFeatureRenderer('Point', renderer);
    settle(instance);
    move(instance, points, by(0.1));
    settle(instance);
    expect(gathered(instance)).toEqual(NOTHING);
    // The sketch stays as it is
    drop();
    settle(instance);
    expect(gathered(instance)).toMatchObject({ held: true, runs: 1, read: true });
    instance.engine.customLayer.registerFeatureRenderer('Point', renderer);
    settle(instance);
    expect(gathered(instance)).toEqual({ ...NOTHING, runs: 1 });
  });

  it('is left out while the other aggregates are gathered', () => {
    const instance = instanceOf(true);
    const points = create(instance, gridPoints(4));
    const [image] = create(instance, [imageAt(0.5, 0.5)]);
    instance.draw.selection.set('feature', [image]);
    instance.draw.highlights.set({ id: 'a', target: points, color: '#ff0000' });
    settle(instance);
    move(instance, [image, ...points], by(0.1));
    settle(instance);
    const { gather } = instance.engine.customLayer.getRowExtents() ?? {};
    expect(gather?.held).not.toBeNull();
    const read = instance.engine.customLayer.getReadback()?.latest();
    expect(read?.frame.aggregates).toHaveLength(1);
    expect(read?.frame.selection?.gathered).toBe(false);
    expect(read?.frame.sets.map((set) => set.gathered)).toEqual([true]);
  });
});
