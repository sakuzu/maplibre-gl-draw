// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The whole box of a selection of many features while other sketches come over its rows during the
 * write after the release of a drag of the layer selected (6.6): the box the select mode answers
 * from is the box of the features as they are drawn (`draw.rendered`) in every frame
 *
 * - A drag started again while the write arrives (5.4): the second drag holds set 2, and the box
 *   follows it, and follows the rows the first write writes under it
 * - A sketch of an extension that takes a set, and a sketch without a set, over rows selected
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
} from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Box = [number, number, number, number];

const instances: Instance[] = [];

/** The time the rows of a part take (ms per row written, on the clock of the test) */
const ROW_TIME = 1;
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

/** The features of the layer (more than are read one by one) */
const SIZE = 5_000;
/**
 * The move of the first drag: north too, so that the rows its write writes leave the south edge of
 * the selection part after part (the rows are written from the south)
 */
const DX = 0.5;
const LIFT = 0.5;
/** The move of the sketches that come over the rows */
const DY = 0.3;

/** The whole box of the selection the select mode answers from, `[west, south, east, north]` */
function wholeBox(instance: Instance): Box | null {
  const bbox = instance.engine.customLayer.getManySelection()?.bbox;
  if (!bbox) return null;
  const xs = [bbox.topLeft[0], bbox.topRight[0], bbox.bottomRight[0], bbox.bottomLeft[0]];
  const ys = [bbox.topLeft[1], bbox.topRight[1], bbox.bottomRight[1], bbox.bottomLeft[1]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The box of the points as they are drawn (`draw.rendered`) */
function renderedBox(instance: Instance, ids: readonly string[]): Box {
  const box: Box = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const id of ids) {
    const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.Point | undefined;
    if (!geometry) throw new Error(`${id} is not drawn`);
    const [x, y] = geometry.coordinates;
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/**
 * The box of the selection moved is the box of the corners of the box the document holds moved
 * (6.7), which lies within a few ten-thousandths of a degree of the box of the points moved one by
 * one for these moves; a box left where it was lies a whole move off
 */
const NEAR = 1e-3;

function expectDrawnBox(instance: Instance, ids: readonly string[], when: string): void {
  const box = wholeBox(instance);
  const want = renderedBox(instance, ids);
  expect(box, when).not.toBeNull();
  for (let i = 0; i < 4; i++) {
    const off = Math.abs((box as Box)[i] - want[i]);
    expect(off, `${when}: side ${i} of ${box}, drawn ${want}`).toBeLessThan(NEAR);
  }
}

/** A layer of points selected, a drag of it let go of, and its write arriving in parts */
async function releasedScene() {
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
  drag.move([at[0] + DX, at[1] + LIFT]);
  settle(instance);
  expectDrawnBox(instance, ids, 'the first drag');
  const document = engine.context.store;
  const update = document.updateFeature.bind(document);
  vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
    clock += ROW_TIME;
    return update(...args);
  });
  const state = { done: false };
  drag.end([at[0] + DX, at[1] + LIFT]);
  void draw.waitForWrites().then(() => {
    state.done = true;
  });
  // A few parts of the write: the row of the feature pressed is written by then
  for (let part = 0; part < 3; part++) {
    await vi.advanceTimersByTimeAsync(1);
    instance.map.render();
  }
  expect(state.done).toBe(false);
  expectDrawnBox(instance, ids, 'the parts before the sketch came');
  return { instance, ids, layerId, at, state };
}

/** The parts left of the write, the box checked after each */
async function partsLeft(
  instance: Instance,
  ids: readonly string[],
  state: { done: boolean },
  when: string,
): Promise<number> {
  let parts = 0;
  while (!state.done) {
    if (parts > 1_000) throw new Error('the write did not end');
    await vi.advanceTimersByTimeAsync(1);
    instance.map.render();
    parts += 1;
    expectDrawnBox(instance, ids, `${when}, part ${parts}`);
  }
  return parts;
}

describe('the whole box of a layer selected while another sketch comes during the write', () => {
  it('follows a drag started again while the write arrives (5.4), and answers the pointer from where it is drawn', {
    timeout: testTimeout(120_000),
  }, async () => {
    const { instance, ids, at, state } = await releasedScene();
    const { engine, draw } = instance;
    const second = createSyntheticDrag(engine);
    const grab: [number, number] = [at[0] + DX, at[1] + LIFT];
    second.start(grab);
    second.move([grab[0], grab[1] + DY]);
    instance.map.render();
    expect(engine.sketches.motionSets.holderOf(2)).not.toBeNull();
    expectDrawnBox(instance, ids, 'the second drag');
    // The rows the first write writes under the second drag
    const parts = await partsLeft(instance, ids, state, 'the first write under the second drag');
    expect(parts).toBeGreaterThan(2);
    instance.map.render();
    expectDrawnBox(instance, ids, 'the first sketch gone');
    second.move([grab[0], grab[1] + 2 * DY]);
    instance.map.render();
    expectDrawnBox(instance, ids, 'the second drag moved again');
    // Let go of: during its write, the inside of the box drawn is hit, outside it is not
    const written = { done: false };
    second.end([grab[0], grab[1] + 2 * DY]);
    void draw.waitForWrites().then(() => {
      written.done = true;
    });
    await vi.advanceTimersByTimeAsync(1);
    instance.map.render();
    expect(written.done).toBe(false);
    expectDrawnBox(instance, ids, 'the write of the second drag');
    const box = renderedBox(instance, ids);
    const canvas = instance.map.map.getCanvas();
    const middle = (box[0] + box[2]) / 2;
    instance.input.move([middle, box[3] - 0.05]);
    expect(canvas.style.cursor, 'the inside of the box drawn').toBe('move');
    instance.input.move([middle, box[1] - 0.2]);
    expect(canvas.style.cursor, 'below the box drawn').not.toBe('move');
    await partsLeft(instance, ids, written, 'the write of the second drag');
    settle(instance);
    expect(engine.sketches.list().length).toBe(0);
    expectDrawnBox(instance, ids, 'both written');
  });

  it('follows a sketch of an extension that takes a set', {
    timeout: testTimeout(120_000),
  }, async () => {
    const { instance, ids, layerId, state } = await releasedScene();
    const { engine } = instance;
    engine.sketches.put({
      id: 'extension-move',
      edit: {
        kind: 'transform',
        target: { layerIds: [layerId] },
        operation: { kind: 'translate', from: [0, 0], to: [0, DY] },
      },
    });
    expect(engine.sketches.motionSets.holderOf(3)).toBe('extension-move');
    instance.map.render();
    expectDrawnBox(instance, ids, 'the sketch of the extension');
    engine.sketches.put({
      id: 'extension-move',
      edit: {
        kind: 'transform',
        target: { layerIds: [layerId] },
        operation: { kind: 'translate', from: [0, 0], to: [0, -DY] },
      },
    });
    instance.map.render();
    expectDrawnBox(instance, ids, 'the sketch of the extension moved');
    await partsLeft(instance, ids, state, 'the write under the sketch of the extension');
    engine.sketches.remove('extension-move');
    instance.map.render();
    expectDrawnBox(instance, ids, 'the sketch of the extension gone');
  });

  it('follows a sketch without a set', { timeout: testTimeout(120_000) }, async () => {
    const { instance, ids, state } = await releasedScene();
    const { engine } = instance;
    // Fewer features than are kept: no set
    const named = ids.slice(-10);
    const put = (dy: number) =>
      engine.sketches.put({
        id: 'extension-few',
        edit: {
          kind: 'transform',
          target: named,
          operation: { kind: 'translate', from: [0, 0], to: [0, dy] },
        },
      });
    put(DY);
    expect(engine.sketches.motionSets.held & ~0b110).toBe(0);
    instance.map.render();
    expectDrawnBox(instance, ids, 'the sketch without a set');
    put(2 * DY);
    instance.map.render();
    expectDrawnBox(instance, ids, 'the sketch without a set moved');
    await partsLeft(instance, ids, state, 'the write under the sketch without a set');
    engine.sketches.remove('extension-few');
    instance.map.render();
    expectDrawnBox(instance, ids, 'the sketch without a set gone');
  });
});
