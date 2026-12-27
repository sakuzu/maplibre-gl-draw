// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Which sketches take a set of motion: a sketch of an extension takes one when its rows written at
 * every move would take more than about 2 ms a move, told by the number of the features it names
 * (`EXTENSION_ROWS`) and, within that, by the positions of their rows (`EXTENSION_VERTICES`); one
 * within both is drawn by writing its rows at every move. The features a sketch leaves out are not
 * taken off the count. A third drag of the select mode started
 * while the writes of the two before still arrive takes a free set of the extensions.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SketchEdit } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
} from '../../test-utils.js';
import { EXTENSION_ROWS, EXTENSION_VERTICES } from './motion-sets.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  vi.useRealTimers();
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

/** A line of `positions` positions about a place */
function lineOf(positions: number, at: number) {
  const coordinates: [number, number][] = [];
  for (let k = 0; k < positions; k++) coordinates.push([at * 0.01 + k * 0.001, (k % 2) * 0.001]);
  return { type: 'LineString' as const, geometry: { type: 'LineString' as const, coordinates } };
}

/** An instance of features, and their IDs */
function scene(inputs: readonly unknown[]) {
  const instance = createCountedInstance();
  instances.push(instance);
  const made = (instance.draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>;
  settle(instance);
  return { instance, ids: made.map(({ id }) => id) };
}

/** A move of features */
function moveOf(
  target: string[] | { layerIds: string[]; exceptIds?: string[] },
  x: number,
): SketchEdit {
  return { kind: 'transform', target, operation: { kind: 'translate', from: [0, 0], to: [x, 0] } };
}

/** The set a sketch holds (0 for none) */
function setOf(instance: Instance, id: string): number {
  for (let set = 1; set <= 7; set++) {
    if (instance.engine.sketches.motionSets.holderOf(set) === id) return set;
  }
  return 0;
}

/** The rows the drawing writes in place over three moves of a sketch of an extension */
function rowsWrittenByMoves(instance: Instance, target: string[] | { layerIds: string[] }) {
  const { sketches } = instance.engine;
  sketches.put({ id: 'moving', edit: moveOf(target, 0.01) });
  settle(instance);
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  const before = renderer.stats.rowsWrittenInPlace;
  for (let move = 1; move <= 3; move++) {
    sketches.put({ id: 'moving', edit: moveOf(target, 0.01 + move * 0.001) });
    instance.map.render();
  }
  return renderer.stats.rowsWrittenInPlace - before;
}

describe('the sketches of the extensions within and just above the bounds of the rows written', () => {
  for (const count of [EXTENSION_ROWS, EXTENSION_ROWS + 1]) {
    it(`a layer of ${count} points: ${count > EXTENSION_ROWS ? 'a set' : 'written'}`, () => {
      const { instance } = scene(gridPoints(count));
      const layerIds = [instance.draw.layers.list()[0].id];
      const written = rowsWrittenByMoves(instance, { layerIds });
      if (count > EXTENSION_ROWS) {
        expect(setOf(instance, 'moving')).toBe(3);
        expect(written, 'the rows written in place by the moves').toBe(0);
      } else {
        expect(setOf(instance, 'moving')).toBe(0);
        expect(written, 'the rows written in place by the moves').toBe(3 * count);
      }
    });
  }

  for (const extra of [0, 1]) {
    const positions = EXTENSION_VERTICES + extra;
    it(`${EXTENSION_ROWS} lines of ${positions} positions in all: ${extra > 0 ? 'a set' : 'written'}`, () => {
      const each = EXTENSION_VERTICES / EXTENSION_ROWS;
      const inputs = Array.from({ length: EXTENSION_ROWS }, (_, k) =>
        lineOf(each + (k === 0 ? extra : 0), k),
      );
      const { instance, ids } = scene(inputs);
      const written = rowsWrittenByMoves(instance, ids);
      if (extra > 0) {
        expect(setOf(instance, 'moving')).toBe(3);
        expect(written, 'the rows written in place by the moves').toBe(0);
      } else {
        expect(setOf(instance, 'moving')).toBe(0);
        expect(written, 'the rows written in place by the moves').toBe(3 * EXTENSION_ROWS);
      }
    });
  }

  it('counts the features of the layers with those a sketch leaves out among them', () => {
    const { instance, ids } = scene(gridPoints(EXTENSION_ROWS + 1));
    const layerIds = [instance.draw.layers.list()[0].id];
    instance.engine.sketches.put({
      id: 'moving',
      edit: moveOf({ layerIds, exceptIds: [ids[0]] }, 0.01),
    });
    // Counted more than it moves, it takes a set: that only leans to the side of a set
    expect(setOf(instance, 'moving')).toBe(3);
  });
});

describe('a third drag of the select mode started while the writes of the two before arrive', () => {
  let clock = 0;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  });

  it('takes a free set of the extensions, and writes no row at its moves', {
    timeout: testTimeout(60_000),
  }, async () => {
    const SIZE = 3_000;
    const inputs = gridPoints(SIZE);
    const { instance } = scene(inputs);
    const { draw, engine } = instance;
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    draw.options.update({ snapping: { enabled: false } });
    settle(instance);
    const document = engine.context.store;
    const update = document.updateFeature.bind(document);
    vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
      clock += 1;
      return update(...args);
    });
    let done = false;
    let at = inputs[5].geometry.coordinates;
    const dragOnce = (): void => {
      const drag = createSyntheticDrag(engine);
      drag.start(at);
      at = [at[0] + 0.05, at[1]];
      drag.move(at);
      drag.end(at);
    };
    dragOnce();
    void draw.waitForWrites().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(1);
    instance.map.render();
    dragOnce();
    await vi.advanceTimersByTimeAsync(1);
    instance.map.render();
    expect(done).toBe(false);
    const held = [1, 2].map((set) => engine.sketches.motionSets.holderOf(set));
    expect(held.every((id) => id?.startsWith(DRAW_PROPERTY_PREFIX))).toBe(true);
    // The third drag, while the writes of the two before still arrive
    const third = createSyntheticDrag(engine);
    third.start(at);
    third.move([at[0], at[1] + 0.01]);
    instance.map.render();
    const added = engine.sketches
      .list()
      .find((sketch) => !held.includes(sketch.id) && sketch.id.startsWith(DRAW_PROPERTY_PREFIX));
    expect(added).toBeDefined();
    expect(setOf(instance, added?.id as string)).toBe(3);
    const renderer = engine.customLayer.getTableRenderer();
    if (!renderer) throw new Error('the instance draws no rows');
    const before = renderer.stats.rowsWrittenInPlace;
    for (let step = 2; step <= 4; step++) {
      third.move([at[0], at[1] + 0.01 * step]);
      instance.map.render();
    }
    expect(renderer.stats.rowsWrittenInPlace - before, 'the rows written by its moves').toBe(0);
    third.end([at[0], at[1] + 0.04]);
  });
});
