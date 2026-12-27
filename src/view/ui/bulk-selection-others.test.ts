// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of a selection of many features while writes other than a drag of the select mode
 * reach its rows (6.6, 6.7)
 *
 * - Another person moves 20 of the features selected: the drag shown with their sketch (no set of
 *   motion) and then their write, made outside the instance. The selection is read in neither,
 *   and the rows read and the instances of the frames made or written again are as many with
 *   20,000 features selected as with 40,000. The whole box is the box of the features as drawn
 * - `draw.features.translate` of the layer selected, kept selected, and the values before written back
 *   (`draw.features.restore`): no part reads the selection, and each touches as many rows as it
 *   wrote, at 2,000 and at 20,000 features
 * - A drag started again while the write of the one before arrives (5.4): the press reads no row
 *   of the selection, and the whole box is the box of the features as drawn
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureValues } from '../../api/model.js';
import type { GeometryColumn } from '../../store/built-in/types.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
  WORK_SCENES,
  workDuring,
} from '../../test-utils.js';
import { BulkFramesRenderer } from './bulk-frames.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Box = [number, number, number, number];

const instances: Instance[] = [];
/** The clock of the writes in parts (ms; a row written takes 1) */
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

/** A layer of `size` points selected, drawn, and the renderer of the frames of the selection */
function selectedLayer(size: number) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  const ids = (draw.features.createMany(gridPoints(size)) ?? []).map((f) => f.id);
  const layerId = draw.layers.list()[0].id;
  draw.selection.set('layer', [layerId]);
  draw.options.update({ snapping: { enabled: false } });
  const frames = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  settle(instance);
  const renderer = frames.mock.contexts.at(-1) as BulkFramesRenderer | undefined;
  if (!renderer) throw new Error('the frames of the selection are not drawn');
  frames.mockRestore();
  return { instance, ids, layerId, renderer };
}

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

/** The box of the selection is that of the points drawn, to a ten-thousandth of a degree */
function expectDrawnBox(instance: Instance, ids: readonly string[], when: string): void {
  const box = wholeBox(instance);
  const want = renderedBox(instance, ids);
  expect(box, when).not.toBeNull();
  for (let i = 0; i < 4; i++) {
    const off = Math.abs((box as Box)[i] - want[i]);
    expect(off, `${when}: side ${i} of ${box}, drawn ${want}`).toBeLessThan(1e-4);
  }
}

/** The work of the selection and of its frames while `fn` ran */
function selectionWork(instance: Instance, renderer: BulkFramesRenderer, fn: () => void) {
  const { selection } = renderer;
  const readings = selection.readings;
  const followed = selection.followed;
  const built = renderer.instancesBuilt;
  const patched = renderer.instancesPatched;
  const work = workDuring(instance.counts, fn);
  return {
    readings: selection.readings - readings,
    followed: selection.followed - followed,
    instancesBuilt: renderer.instancesBuilt - built,
    instancesPatched: renderer.instancesPatched - patched,
    rowsTouched: work.rowsTouched,
  };
}

describe(`${WORK_SCENES.receiveChange}: another person moves 20 features of a layer of many selected`, () => {
  /** The features moved: spread over the layer, the north-east corner among them */
  const PICKED = 20;
  /** The moves of the drag of the other person, north (out of the box of the others) */
  const MOVES = 5;
  const STEP = 0.1;

  function othersMove(size: number) {
    const { instance, ids, renderer } = selectedLayer(size);
    const { engine, store } = instance;
    const picked = Array.from({ length: PICKED }, (_, k) =>
      k === PICKED - 1 ? ids[ids.length - 1] : ids[Math.floor((k * size) / PICKED)],
    );
    const put = (dy: number) =>
      engine.sketches.put({
        id: 'another-person:drag',
        edit: {
          kind: 'transform',
          target: picked,
          operation: { kind: 'translate', from: [0, 0], to: [0, dy] },
        },
      });
    const drag = selectionWork(instance, renderer, () => {
      for (let move = 1; move <= MOVES; move++) {
        put(move * STEP);
        instance.map.render();
        expectDrawnBox(instance, ids, `the drag of the other person, move ${move}`);
      }
    });
    expect(engine.sketches.motionSets.held, 'no set taken').toBe(0);
    // Their write, made outside the instance (as a write another instance made), and their
    // sketch gone with it
    const refs = picked.map((id) => store.tables.getRowRef(id) as number);
    const coordinates = picked.flatMap((id) => {
      const feature = instance.draw.features.get(id);
      if (!feature) throw new Error(`no feature ${id}`);
      const [x, y] = (feature.geometry as GeoJSON.Point).coordinates;
      return [x, y + MOVES * STEP];
    });
    const starts = Int32Array.from({ length: PICKED + 1 }, (_, i) => i);
    const geometry: GeometryColumn = {
      types: new Uint8Array(PICKED),
      coordinates: Float64Array.from(coordinates),
      valuesPerPosition: 2,
      partStarts: starts,
      ringStarts: starts,
      positionStarts: starts,
    };
    const write = selectionWork(instance, renderer, () => {
      store.writeRows({ rows: Int32Array.from(refs), fields: new Map(), geometry });
      engine.sketches.remove('another-person:drag');
      instance.map.render();
    });
    expect(instance.draw.hasPendingWork()).toBe(false);
    expectDrawnBox(instance, ids, 'the write of the other person');
    return { drag, write };
  }

  it('reads the selection in neither, and reads and makes as much at 20,000 and at 40,000 selected', {
    timeout: testTimeout(120_000),
  }, () => {
    const small = othersMove(20_000);
    const large = othersMove(40_000);
    for (const [when, at20, at40] of [
      ['the drag', small.drag, large.drag],
      ['the write', small.write, large.write],
    ] as const) {
      expect(at20.readings, `${when}: the readings at 20,000`).toBe(0);
      expect(at40.readings, `${when}: the readings at 40,000`).toBe(0);
      expect(at40.followed, `${when}: the rows followed`).toBe(at20.followed);
      expect(at40.instancesBuilt, `${when}: the instances made`).toBe(at20.instancesBuilt);
      expect(at40.instancesPatched, `${when}: the instances written again`).toBe(
        at20.instancesPatched,
      );
      expect(at40.rowsTouched / Math.max(at20.rowsTouched, 1), `${when}: rows`).toBeLessThan(2);
    }
    // The rows of the features moved, once a move
    expect(small.drag.followed).toBeLessThanOrEqual(PICKED * MOVES);
    expect(small.drag.instancesPatched).toBeLessThanOrEqual(PICKED * MOVES);
  });
});

/** What each part of a write in parts did, on average */
interface PartWork {
  parts: number;
  /** The readings of the selection while the parts arrived */
  readings: number;
  /** The rows touched in a part and the frame after it, and the rows written in a part */
  rowsTouched: number;
  rowsWritten: number;
  /** The instances of the frames made again or written again in a part */
  instances: number;
}

/** Runs the write `begin` starts in parts (each row written takes 1 ms), a frame after each */
async function inParts(
  instance: Instance,
  renderer: BulkFramesRenderer,
  begin: () => Promise<unknown>,
): Promise<PartWork> {
  const { counts } = instance;
  const state = { done: false };
  void begin().then(() => {
    state.done = true;
  });
  const total = { parts: 0, readings: 0, rowsTouched: 0, rowsWritten: 0, instances: 0 };
  while (!state.done) {
    if (total.parts > 1_000) throw new Error('the write did not end');
    const readings = renderer.selection.readings;
    const instances = renderer.instancesBuilt + renderer.instancesPatched;
    const work = workDuring(counts, () => {
      void vi.advanceTimersByTime(1);
    });
    await Promise.resolve();
    const frame = workDuring(counts, () => instance.map.render());
    if (state.done) break;
    total.parts += 1;
    total.readings += renderer.selection.readings - readings;
    total.rowsTouched += work.rowsTouched + frame.rowsTouched;
    total.rowsWritten += work.rowsWritten;
    total.instances += renderer.instancesBuilt + renderer.instancesPatched - instances;
  }
  const parts = Math.max(total.parts, 1);
  return {
    parts: total.parts,
    readings: total.readings,
    rowsTouched: total.rowsTouched / parts,
    rowsWritten: total.rowsWritten / parts,
    instances: total.instances / parts,
  };
}

describe(`${WORK_SCENES.releasePart}: a translate of the API of the layer kept selected, and the values before written back`, () => {
  async function translatedAndBack(size: number) {
    const { instance, ids, layerId, renderer } = selectedLayer(size);
    const { draw, engine } = instance;
    const document = engine.context.store;
    const update = document.updateFeature.bind(document);
    vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
      clock += 1;
      return update(...args);
    });
    // The rows written back, each 1 ms too
    const writeRowValues = document.writeRowValues.bind(document);
    vi.spyOn(document, 'writeRowValues').mockImplementation((layerId, values, options) => {
      clock += values.rows.length;
      return writeRowValues(layerId, values, options);
    });
    const before: FeatureValues[] = [];
    const stop = draw.document.subscribe(
      (change) => {
        if (change.previousValues) before.push(change.previousValues);
      },
      { previousValues: true },
    );
    const translate = await inParts(instance, renderer, () =>
      draw.features.translate({ layerIds: [layerId] }, { from: [0, 0], to: [0.2, 0.1] }),
    );
    stop();
    settle(instance);
    expectDrawnBox(instance, ids, 'translated');
    const back = await inParts(instance, renderer, () => draw.features.restore(before));
    settle(instance);
    expectDrawnBox(instance, ids, 'written back');
    return { translate, back };
  }

  it('reads the selection in no part, and each part touches as many rows as it wrote', {
    timeout: testTimeout(120_000),
  }, async () => {
    const small = await translatedAndBack(2_000);
    const large = await translatedAndBack(20_000);
    for (const what of ['translate', 'back'] as const) {
      const [at2, at20] = [small[what], large[what]];
      expect(at2.parts, `${what}: parts at 2,000`).toBeGreaterThan(2);
      expect(at20.parts, `${what}: parts at 20,000`).toBeGreaterThan(at2.parts);
      expect(at2.readings, `${what}: readings in the parts at 2,000`).toBe(0);
      expect(at20.readings, `${what}: readings in the parts at 20,000`).toBe(0);
      expect(at20.rowsWritten / at2.rowsWritten, `${what}: rows written`).toBeLessThan(2);
      expect(at20.rowsTouched / at2.rowsTouched, `${what}: rows touched`).toBeLessThan(2);
      expect(at20.instances / Math.max(at2.instances, 1), `${what}: instances`).toBeLessThan(2);
    }
  });
});

describe(`${WORK_SCENES.dragFrame}: a drag started again while the write of the one before arrives (5.4)`, () => {
  it('reads no row of the selection at the press, and the box is where the features are drawn', {
    timeout: testTimeout(120_000),
  }, async () => {
    const { instance, ids, renderer } = selectedLayer(5_000);
    const { draw, engine } = instance;
    const document = engine.context.store;
    const update = document.updateFeature.bind(document);
    vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
      clock += 1;
      return update(...args);
    });
    const pressed = draw.features.get(ids[5]);
    if (!pressed) throw new Error('no feature to press');
    const at = (pressed.geometry as GeoJSON.Point).coordinates as [number, number];
    const drag = createSyntheticDrag(engine);
    drag.start(at);
    drag.move([at[0] + 0.5, at[1] + 0.5]);
    settle(instance);
    const grab: [number, number] = [at[0] + 0.5, at[1] + 0.5];
    const state = { done: false };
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
    const press = selectionWork(instance, renderer, () => {
      second.start(grab);
      instance.map.render();
    });
    expect(press.readings, 'the readings at the press').toBe(0);
    expectDrawnBox(instance, ids, 'pressed again');
    const moved = selectionWork(instance, renderer, () => {
      second.move([grab[0], grab[1] + 0.3]);
      instance.map.render();
    });
    expect(engine.sketches.motionSets.holderOf(2)).not.toBeNull();
    expect(moved.readings, 'the readings at the start of the drag').toBe(0);
    expectDrawnBox(instance, ids, 'dragged again');
    second.end([grab[0], grab[1] + 0.3]);
    for (let part = 0; part < 1_000 && instance.draw.hasPendingWork(); part++) {
      await vi.advanceTimersByTimeAsync(1);
      instance.map.render();
    }
    await vi.advanceTimersByTimeAsync(1_000);
    settle(instance);
    expectDrawnBox(instance, ids, 'both written');
  });
});
