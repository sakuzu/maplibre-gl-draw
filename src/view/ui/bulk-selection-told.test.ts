// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The bounds of what the reading of a selection of many features follows (6.6): it follows the
 * rows told written up to the rows it keeps (`toldKept`), and reads the selection again past it,
 * the rows told one by one as the rows of a row group swapped in; a row selected with a geometry
 * but no box (a line of zeros) is kept as read without one, so that a write of it reads nothing
 * again. The box stays the box of the features as drawn either way.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
} from '../../test-utils.js';
import { BulkFramesRenderer } from './bulk-frames.js';
import { SelectedRows } from './bulk-selection.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Box = [number, number, number, number];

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

function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/**
 * A layer of points selected (and other features of it), the reading of the selection keeping
 * `kept` rows told
 */
function selectedLayer(size: number, kept: number, more: unknown[] = []) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  const ids = (draw.features.createMany([...gridPoints(size), ...more] as never) ?? []).map(
    (f: { id: string }) => f.id,
  );
  const layerId = draw.layers.list()[0].id;
  draw.selection.set('layer', [layerId]);
  draw.options.update({ snapping: { enabled: false } });
  const frames = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  settle(instance);
  const renderer = frames.mock.contexts.at(-1) as BulkFramesRenderer | undefined;
  if (!renderer) throw new Error('the frames of the selection are not drawn');
  frames.mockRestore();
  Object.assign(renderer, { selection: new SelectedRows(kept) });
  settle(instance);
  return { instance, ids: ids.slice(0, size), more: ids.slice(size), renderer };
}

function wholeBox(instance: Instance): Box {
  const bbox = instance.engine.customLayer.getManySelection()?.bbox;
  if (!bbox) throw new Error('no box of the selection');
  const xs = [bbox.topLeft[0], bbox.topRight[0], bbox.bottomRight[0], bbox.bottomLeft[0]];
  const ys = [bbox.topLeft[1], bbox.topRight[1], bbox.bottomRight[1], bbox.bottomLeft[1]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The box of the points as they are drawn */
function drawnBox(instance: Instance, ids: readonly string[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  // Read many at a time: every feature is read again after each part of a write
  const drawn = instance.draw.rendered.getMany(ids);
  for (let i = 0; i < ids.length; i++) {
    const geometry = drawn[i]?.geometry as GeoJSON.Point | undefined;
    if (!geometry) throw new Error(`${ids[i]} is not drawn`);
    const [x, y] = geometry.coordinates;
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

function expectDrawnBox(instance: Instance, ids: readonly string[], when: string): void {
  const box = wholeBox(instance);
  const want = drawnBox(instance, ids);
  for (let i = 0; i < 4; i++) {
    expect(Math.abs(box[i] - want[i]), `${when}: side ${i}`).toBeLessThan(1e-4);
  }
}

describe('the rows told written the reading of a selection follows', () => {
  it('follows the rows told up to the rows it keeps, and reads the selection again past them', () => {
    // The rows a sketch without a set moves are told written at each of its moves
    const KEPT = 8;
    const { instance, ids, renderer } = selectedLayer(2_000, KEPT);
    const { sketches } = instance.engine;
    const { selection } = renderer;
    const move = (target: string[], dx: number) =>
      sketches.put({
        id: 'other',
        edit: {
          kind: 'transform',
          target,
          operation: { kind: 'translate', from: [0, 0], to: [dx, 0] },
        },
      });
    // The features of the east edge, moved east: the box widens with them
    const east = ids.filter((_, i) => i % 45 === 44);
    let readings = selection.readings;
    move(east.slice(0, KEPT / 2), 0.3);
    settle(instance);
    expect(sketches.motionSets.holderOf(3), 'a set of the sketch').toBeNull();
    expect(selection.readings - readings, 'readings for fewer rows told than kept').toBe(0);
    expectDrawnBox(instance, ids, 'fewer rows told than kept');
    sketches.remove('other');
    settle(instance);
    readings = selection.readings;
    move(east.slice(0, 4 * KEPT), 0.4);
    settle(instance);
    expect(selection.readings - readings, 'readings for more rows told than kept').toBe(1);
    expectDrawnBox(instance, ids, 'more rows told than kept');
  });

  it('reads the selection again when a row group swapped in holds more rows than it keeps', {
    timeout: testTimeout(120_000),
  }, async () => {
    const SIZE = 20_000;
    // More than the rows of a part tell, fewer than those of a group
    const KEPT = 1_000;
    const { instance, ids, renderer } = selectedLayer(SIZE, KEPT);
    const { draw, engine } = instance;
    const pressed = draw.features.get(ids[5])?.geometry as GeoJSON.Point | undefined;
    if (!pressed) throw new Error('no feature to press');
    const at = pressed.coordinates as [number, number];
    const drag = createSyntheticDrag(engine);
    drag.start(at);
    drag.move([at[0] + 0.5, at[1]]);
    settle(instance);
    const document = engine.context.store;
    const update = document.updateFeature.bind(document);
    vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
      clock += 1;
      return update(...args);
    });
    const readings = renderer.selection.readings;
    let done = false;
    drag.end([at[0] + 0.5, at[1]]);
    void draw.waitForWrites().then(() => {
      done = true;
    });
    let parts = 0;
    while (!done) {
      if (parts > 1_000) throw new Error('the write did not end');
      await vi.advanceTimersByTimeAsync(1);
      parts += 1;
      instance.map.render();
      if (done) break;
      expectDrawnBox(instance, ids, `after part ${parts}`);
    }
    expect(parts).toBeGreaterThan(5);
    // Read again at the groups swapped in, not followed row by row
    expect(renderer.selection.readings - readings, 'readings in the parts').toBeGreaterThan(5);
  });

  it('keeps a row read without a box as read: a write of it reads nothing again', async () => {
    const zero = {
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [0, 0],
        ],
      },
    };
    const { instance, ids, more, renderer } = selectedLayer(2_000, 1 << 17, [zero]);
    const { selection } = renderer;
    const readings = selection.readings;
    for (let k = 0; k < 3; k++) {
      instance.draw.features.update(more[0], {
        geometry: {
          type: 'LineString',
          coordinates: [
            [0, 0],
            [0, 0],
            [0, 0],
          ],
        },
        properties: { k },
      });
      settle(instance);
    }
    expect(selection.readings - readings, 'readings for the writes of the row').toBe(0);
    expectDrawnBox(instance, ids, 'after the writes');
  });
});
