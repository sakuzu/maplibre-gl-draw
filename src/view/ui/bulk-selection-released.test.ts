// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the rows a reading of a selection of many features keeps while a write of a sketch
 * is being written (`SetRowBoxes`, under a drag started again while the write of the one before
 * arrives, 5.4) go with the reading once the selection is no longer of many features: when nothing
 * is selected, and when fewer features than are framed one by one are (`FEATURES_KEPT`), during
 * the write or after it
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURES_KEPT } from '../../store/document-access.js';
import { createCountedInstance, createSyntheticDrag, gridPoints } from '../../test-utils.js';
import { BulkFramesRenderer } from './bulk-frames.js';
import type { SelectedRows } from './bulk-selection.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];
let clock = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});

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

/** The features of the layer: more than are framed one by one */
const SIZE = 2_000;

/**
 * A layer of points selected, dragged and let go of, grabbed again while the write arrives (5.4):
 * the reading of the selection then keeps the boxes of its rows
 */
async function regrabbed() {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const ids = (draw.features.createMany(gridPoints(SIZE)) ?? []).map((f) => f.id);
  const layerId = draw.layers.list()[0].id;
  draw.selection.set('layer', [layerId]);
  draw.options.update({ snapping: { enabled: false } });
  settle(instance);
  const pressed = draw.features.get(ids[5]);
  if (!pressed) throw new Error('no feature to press');
  const at = (pressed.geometry as GeoJSON.Point).coordinates as [number, number];
  const drag = createSyntheticDrag(engine);
  drag.start(at);
  drag.move([at[0] + 0.5, at[1] + 0.5]);
  const frames = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  settle(instance);
  const renderer = frames.mock.contexts.at(-1) as BulkFramesRenderer | undefined;
  if (!renderer) throw new Error('the frames of the selection are not drawn');
  const selection: SelectedRows = renderer.selection;
  const document = engine.context.store;
  const update = document.updateFeature.bind(document);
  vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
    clock += 1;
    return update(...args);
  });
  const state = { done: false };
  const grab: [number, number] = [at[0] + 0.5, at[1] + 0.5];
  drag.end(grab);
  void draw.waitForWrites().then(() => {
    state.done = true;
  });
  for (let part = 0; part < 3; part++) {
    await vi.advanceTimersByTimeAsync(1);
    instance.map.render();
  }
  expect(state.done).toBe(false);
  const second = createSyntheticDrag(engine);
  second.start(grab);
  second.move([grab[0], grab[1] + 0.3]);
  instance.map.render();
  expect(engine.sketches.motionSets.holderOf(2)).not.toBeNull();
  expect(selection.boxesKept, 'the boxes kept under the write').toBe(SIZE);
  /** Lets the write arrive to its end */
  const finish = async () => {
    for (let part = 0; part < 1_000 && !state.done; part++) {
      await vi.advanceTimersByTimeAsync(1);
      instance.map.render();
    }
    expect(state.done).toBe(true);
    settle(instance);
  };
  return { instance, ids, layerId, selection, finish };
}

describe('the boxes of the rows a reading of many features selected keeps under a write', () => {
  it('go when nothing is selected', async () => {
    const { instance, selection, finish } = await regrabbed();
    instance.draw.selection.clear();
    instance.map.render();
    expect(selection.boxesKept, 'nothing selected').toBe(0);
    await finish();
    expect(selection.boxesKept, 'the write arrived').toBe(0);
  });

  it('go when fewer features are selected than are framed one by one', async () => {
    const { instance, ids, layerId, selection, finish } = await regrabbed();
    const few = ids.slice(0, 10);
    expect(few.length).toBeLessThan(FEATURES_KEPT);
    instance.draw.selection.set('feature', few);
    instance.map.render();
    expect(selection.boxesKept, 'a few selected').toBe(0);
    await finish();
    expect(selection.boxesKept, 'the write arrived').toBe(0);
    // Many selected again: read again, with no box kept (no write is being written)
    const readings = selection.readings;
    instance.draw.selection.set('layer', [layerId]);
    settle(instance);
    expect(selection.readings).toBeGreaterThan(readings);
    expect(selection.boxesKept).toBe(0);
  });
});
