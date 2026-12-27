// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of a drag started again while the write of the one before arrives (5.4), at two sizes
 * of a layer of points selected: what is done at the first move of the second drag (its sketch
 * added over the set of the first one) and in each part of the first write that follows, with a
 * move of the second drag and a frame after each part
 *
 * - At the first move, the rows told written are the rows the first write wrote so far: the rows
 *   of the set of the first sketch not written yet stay in it, composed with the move of the
 *   second sketch, and are not told (6.2, 6.6)
 * - In each part after the first, the hits read the sizes of the rows the part wrote again, not of
 *   the selection (`drawn-sizes.ts`: they are counted once, at the first query); the part, a write of shapes the first sketch writes, tells no row as one
 *   whose lock may have changed, and the locks of the rows of the sets read once stay read
 *
 * Each count is the same at both sizes (the parts write as many rows: a row written takes 1 ms of
 * the clock), and was larger at the larger size before the change it holds.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
  WORK_SCENES,
} from '../../test-utils.js';
import type { HeldTarget } from '../sketch/sketches.js';
import { TableLayerRenderer } from './table-retained.js';

type Instance = ReturnType<typeof createCountedInstance>;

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

/** The work of the scene at one size */
interface Regrab {
  /** The rows the first write wrote before the second drag moved */
  writtenBefore: number;
  /** The rows told written to the drawing at the first move of the second drag (and its frame) */
  toldAtAdd: number;
  /** The parts of the first write after the second drag moved */
  parts: number;
  /** In those parts, with their moves and frames: the rows whose sizes the hits read */
  sizeRows: number;
  /** The rows the parts told as rows whose lock may have changed */
  lockTold: number;
  /** The locks of rows read one at a time */
  locksAlone: number;
  /** The rows the parts wrote */
  rowsWritten: number;
}

/** The scene: a layer of `size` points selected, dragged, let go of, and dragged again */
async function regrab(size: number): Promise<Regrab> {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const ids = (draw.features.createMany(gridPoints(size)) ?? []).map((f) => f.id);
  draw.selection.set('layer', [draw.layers.list()[0].id]);
  settle(instance);
  const document = engine.context.store;
  const update = document.updateFeature.bind(document);
  vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
    clock += 1;
    return update(...args);
  });
  const told = vi.spyOn(
    TableLayerRenderer.prototype as unknown as {
      rowsWritten(layerId: string, writes: readonly unknown[]): void;
    },
    'rowsWritten',
  );
  const rowsTold = (): number =>
    told.mock.calls.reduce((sum, call) => sum + (call[1] as readonly unknown[]).length, 0);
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
  const written = { rows: 0 };
  const stopWritten = document.subscribe((change) => {
    written.rows += change.features?.updated?.length ?? 0;
  });
  for (let part = 0; part < 3; part++) {
    await vi.advanceTimersByTimeAsync(1);
    instance.map.render();
  }
  expect(state.done, 'the first write still goes on').toBe(false);
  const writtenBefore = written.rows;
  const second = createSyntheticDrag(engine);
  second.start(grab);
  instance.map.render();
  told.mockClear();
  second.move([grab[0], grab[1] + 0.1]);
  instance.map.render();
  const toldAtAdd = rowsTold();
  expect(engine.sketches.motionSets.holderOf(2), 'the second drag holds set 2').not.toBeNull();
  // One part, with a move and a frame: the hits count the sizes of the target of the second
  // sketch once, at its first query
  await vi.advanceTimersByTimeAsync(1);
  second.move([grab[0], grab[1] + 0.15]);
  instance.map.render();
  // The parts that follow, each with a move of the second drag and a frame
  const { drawnIndex } = engine.context;
  const sizeRowsBefore = drawnIndex.work.sizeRowsRead;
  const lockTold = { rows: 0 };
  const stopTold = engine.drawn.subscribe((targets: readonly HeldTarget[]) => {
    for (const { set } of targets) lockTold.rows += set.count();
  });
  const locked = vi.spyOn(document, 'isRowLocked');
  const writtenAtAdd = written.rows;
  let parts = 0;
  for (let step = 2; parts < 6 && !state.done; step++) {
    await vi.advanceTimersByTimeAsync(1);
    second.move([grab[0], grab[1] + 0.1 * step]);
    instance.map.render();
    parts++;
  }
  stopTold();
  stopWritten();
  const result: Regrab = {
    writtenBefore,
    toldAtAdd,
    parts,
    sizeRows: drawnIndex.work.sizeRowsRead - sizeRowsBefore,
    lockTold: lockTold.rows,
    locksAlone: locked.mock.calls.length,
    rowsWritten: written.rows - writtenAtAdd,
  };
  second.end([grab[0], grab[1] + 0.1]);
  for (let part = 0; part < 2_000 && instance.draw.hasPendingWork(); part++) {
    await vi.advanceTimersByTimeAsync(1);
    instance.map.render();
  }
  return result;
}

describe(`${WORK_SCENES.releasePart}: a drag started again while the write of the one before arrives (5.4)`, () => {
  it('tells at its first move the rows written so far, and reads in each part the rows written', {
    timeout: testTimeout(120_000),
  }, async () => {
    const small = await regrab(4_000);
    const large = await regrab(16_000);
    for (const [name, at] of [
      ['4,000', small],
      ['16,000', large],
    ] as const) {
      expect(at.writtenBefore, `${name}: rows written before the second drag`).toBeGreaterThan(0);
      expect(at.parts, `${name}: parts after the second drag moved`).toBe(6);
      // The rows the first write wrote change the set that moves them; the others stay in set 1
      expect(at.toldAtAdd, `${name}: rows told at the first move`).toBeLessThanOrEqual(
        at.writtenBefore,
      );
      expect(at.lockTold, `${name}: rows told as rows whose lock may have changed`).toBe(0);
      expect(at.rowsWritten, `${name}: rows written in the parts`).toBeGreaterThan(0);
      expect(at.sizeRows, `${name}: rows whose sizes the hits read`).toBeLessThanOrEqual(
        2 * at.rowsWritten,
      );
    }
    expect(large.writtenBefore / small.writtenBefore, 'rows written before').toBeLessThan(2);
    expect(
      large.toldAtAdd / Math.max(small.toldAtAdd, 1),
      'rows told at the first move',
    ).toBeLessThan(2);
    expect(large.rowsWritten / small.rowsWritten, 'rows written in the parts').toBeLessThan(2);
    expect(large.sizeRows / Math.max(small.sizeRows, 1), 'rows whose sizes are read').toBeLessThan(
      2,
    );
    expect(large.locksAlone / Math.max(small.locksAlone, 1), 'locks read alone').toBeLessThan(2);
  });
});
