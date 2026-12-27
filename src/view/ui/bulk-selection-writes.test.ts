// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The whole box of a selection of many features during the write after the release of a drag of
 * the layer selected, the layer kept selected (6.6)
 *
 * - The frames of a row group whose next version a part swapped in are still drawn: the groups of
 *   the reading are those of now
 * - After the mark, the box and the handles the select mode answers from are the box moved: the
 *   inside of the moved box is hit, where the box was is not
 * - No part reads the selection again; once the sketch goes, it is read again from the document
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
} from '../../test-utils.js';
import { TableRowState } from '../layer/table-row-state.js';
import { BulkFramesRenderer } from './bulk-frames.js';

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
const SIZE = 20_000;
const DX = 0.5;

/** The row groups and the parts of the delta of a layer now */
function groupsNow(instance: Instance, layerId: string): RowGroup[] {
  const rows = drawnRowsOf(instance.engine.context.store.getTables());
  const table = rows?.table(layerId);
  if (!rows || !table) throw new Error('the layer has no rows');
  const out: RowGroup[] = [];
  for (let g = 0; g < table.groupCount; g++) out.push(table.groupAt(g));
  for (const part of rows.deltaParts(table)) out.push(part.group);
  return out;
}

/** The whole box of the selection the select mode answers from, `[west, south, east, north]` */
function wholeBox(instance: Instance): Box | null {
  const bbox = instance.engine.customLayer.getManySelection()?.bbox;
  if (!bbox) return null;
  const xs = [bbox.topLeft[0], bbox.topRight[0], bbox.bottomRight[0], bbox.bottomLeft[0]];
  const ys = [bbox.topLeft[1], bbox.topRight[1], bbox.bottomRight[1], bbox.bottomLeft[1]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function expectBox(box: Box | null, want: Box): void {
  expect(box).not.toBeNull();
  for (let i = 0; i < 4; i++) expect((box as Box)[i]).toBeCloseTo(want[i], 6);
}

describe('the whole box of a layer selected during the write after the release of its drag', () => {
  it('keeps the frames of the groups swapped in, answers from the box moved, and is read again once the sketch goes', {
    timeout: testTimeout(120_000),
  }, async () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const ids = (draw.features.createMany(gridPoints(SIZE)) ?? []).map((f) => f.id);
    const layerId = draw.layers.list()[0].id;
    draw.selection.set('layer', [layerId]);
    draw.options.update({ snapping: { enabled: false } });
    settle(instance);
    const start = wholeBox(instance) as Box;
    expect(start).toBeTruthy();
    const moved: Box = [start[0] + DX, start[1], start[2] + DX, start[3]];
    const pressed = draw.features.get(ids[5]);
    if (!pressed) throw new Error('no feature to press');
    const at = (pressed.geometry as GeoJSON.Point).coordinates as [number, number];
    const drag = createSyntheticDrag(engine);
    drag.start(at);
    drag.move([at[0] + DX, at[1]]);
    settle(instance);
    expectBox(wholeBox(instance), moved);
    const document = engine.context.store;
    const update = document.updateFeature.bind(document);
    vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
      clock += ROW_TIME;
      return update(...args);
    });
    const swaps = vi.spyOn(TableRowState.prototype, 'versionSwapped');
    const draws = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
    instance.map.render();
    const renderer = draws.mock.contexts.at(-1) as BulkFramesRenderer;
    const readings = renderer.selection.readings;
    let done = false;
    drag.end([at[0] + DX, at[1]]);
    void draw.waitForWrites().then(() => {
      done = true;
    });
    let parts = 0;
    let hovered = false;
    while (!done) {
      if (parts > 1_000) throw new Error('the write did not end');
      await vi.advanceTimersByTimeAsync(1);
      parts += 1;
      draws.mockClear();
      instance.map.render();
      if (done) break;
      // The frames of every group of the layer are drawn: those swapped in too
      const selected = draws.mock.calls.at(-1)?.[3] as ReadonlySet<RowGroup> | undefined;
      expect(selected, `the frames drawn after part ${parts}`).toBeDefined();
      for (const group of groupsNow(instance, layerId)) {
        expect(selected?.has(group), `a group of the layer after part ${parts}`).toBe(true);
      }
      // The box the select mode answers from is the box moved, read once
      expectBox(wholeBox(instance), moved);
      expect(renderer.selection.readings, `the readings after part ${parts}`).toBe(readings);
      if (!hovered) {
        // Points have no handle but the inside of the frame: the inside of the box moved is hit,
        // where the box was is not
        hovered = true;
        const middle = (start[1] + start[3]) / 2;
        const canvas = instance.map.map.getCanvas();
        instance.input.move([start[2] + DX * 0.8, middle]);
        expect(canvas.style.cursor, 'the inside of the box moved').toBe('move');
        instance.input.move([start[0] + DX * 0.2, middle]);
        expect(canvas.style.cursor, 'where the box was').not.toBe('move');
      }
    }
    expect(parts).toBeGreaterThan(5);
    expect(swaps).toHaveBeenCalled();
    settle(instance);
    // The sketch went: the box read again from the document, the features where they were moved
    expect(engine.sketches.list().length).toBe(0);
    expect(renderer.selection.readings).toBe(readings + 1);
    expectBox(wholeBox(instance), moved);
  });
});
