// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of the start of a drag of many features selected by their IDs, at two sizes of a layer
 * of points: the rows of the selection are cut into runs of rows of one layer
 * (`DocumentPlaces.layerRunsOf`) with the rows of one layer read at once, not asked one at a time
 * whether they are rows of the layer of the run (`LayerTableView.getRowType`), and the drag and
 * its write go on as before
 *
 * The rows asked one at a time were as many as the features selected but one before the change it
 * holds.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
  WORK_SCENES,
} from '../../test-utils.js';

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

/** The work of the start of the drag at one size, and where the features are once written */
async function dragStart(size: number): Promise<{ rowsAlone: number; moved: number }> {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const ids = (draw.features.createMany(gridPoints(size)) ?? []).map((f) => f.id);
  draw.selection.set('feature', ids);
  settle(instance);
  // The rows read one at a time, counted by the counting Store under the instance
  const rowsRead = (): number => instance.storeWork.calls.get('getRowType') ?? 0;
  const pressed = draw.features.get(ids[5]);
  if (!pressed) throw new Error('no feature to press');
  const at = (pressed.geometry as GeoJSON.Point).coordinates as [number, number];
  const drag = createSyntheticDrag(engine);
  const rowsBefore = rowsRead();
  drag.press(at);
  drag.begin(at);
  drag.move([at[0] + 0.5, at[1]]);
  const rowsAlone = rowsRead() - rowsBefore;
  settle(instance);
  drag.end([at[0] + 0.5, at[1]]);
  await draw.waitForWrites();
  settle(instance);
  const last = draw.features.get(ids[ids.length - 1]);
  const was = gridPoints(size)[size - 1].geometry.coordinates;
  const now = (last?.geometry as GeoJSON.Point | undefined)?.coordinates ?? [Number.NaN, 0];
  return { rowsAlone, moved: now[0] - was[0] };
}

describe(`${WORK_SCENES.dragFrame}: the start of a drag of many features selected by their IDs`, () => {
  it('asks no row alone whether it is a row of the layer, at both sizes, and the drag is written', {
    timeout: testTimeout(60_000),
  }, async () => {
    const small = await dragStart(2_000);
    const large = await dragStart(16_000);
    expect(small.rowsAlone, 'rows asked alone at 2,000').toBe(0);
    expect(large.rowsAlone, 'rows asked alone at 16,000').toBe(0);
    expect(small.moved).toBeCloseTo(0.5, 1);
    expect(large.moved).toBeCloseTo(0.5, 1);
  });
});
