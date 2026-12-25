// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The order of the items of a layer read while the drawing has not taken in groups that moved
 *
 * The rows of the features of a group that moved are drawn where they were until the drawing is
 * ready with them in their new order, a frame or more later, and no event tells it.
 *
 * - `layers.listItemIds` and `groups.getPosition` give the new order from the event of the move on,
 *   for the whole order and as a viewer sees it (`ItemFilter`)
 * - A group moved after another, before the drawing is ready, goes to the position given in the
 *   order the reads give
 * - The order is the same once the drawing is ready
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountingGL, createDrawingMapStub, gridPoints } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { IndexRange, ItemFilter } from '../model.js';
import { createDrawOnEngine } from './create-draw.js';
import { createEngine } from './engine.js';
import { checkDrawOptions, toEngineOptions } from './options.js';

const VISIBLE: ItemFilter = { visible: true };
const GROUPS = 40;
const MEMBERS = 50;
/** Every item of the layer */
const ALL: IndexRange = { start: 0, end: GROUPS };

const draws: Draw[] = [];

afterEach(() => {
  for (const draw of draws.splice(0)) draw.destroy();
});

/** A layer of groups whose rows are drawn by a drawing that is ready when it is let (`ready`) */
function layerOfGroups(): { draw: Draw; layerId: string; ready: () => void; waits: () => boolean } {
  const store = createStore();
  const options = { store };
  checkDrawOptions(options);
  const engine = createEngine(
    createDrawingMapStub(createCountingGL().gl).map as MapLibreMap,
    toEngineOptions(options, () => false),
    { deferDefaultMode: true },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  draws.push(draw);
  const layerId = draw.layers.create({ name: 'groups' })?.id as string;
  const inputs = gridPoints(GROUPS * MEMBERS);
  for (let g = 0; g < GROUPS; g++) {
    const members = inputs
      .slice(g * MEMBERS, (g + 1) * MEMBERS)
      .map((input, i) => ({ ...input, id: `g${g}-${i}`, layerId }));
    draw.features.createMany(members);
    draw.groups.create({ id: `g${g}`, featureIds: members.map(({ id }) => id) });
  }
  const rows = drawnRowsOf(store.tables);
  if (!rows) throw new Error('the Store gives no rows to draw');
  const all = { canStep: () => true, step: (work: (n: number) => unknown) => work(1e9) };
  const settle = (): void => {
    for (let i = 0; i < 100 && rows.hasPendingWork; i++) {
      rows.advance(all as never);
      rows.swap();
    }
  };
  settle();
  let up = false;
  rows.attachReceiver({ uploaded: () => up, swapped() {}, dropped() {} });
  return {
    draw,
    layerId,
    waits: () => rows.hasPendingWork || rows.builtVersions(layerId).length > 0,
    ready: () => {
      up = true;
      settle();
      up = false;
    },
  };
}

describe('the order read while the drawing has not taken in groups that moved', () => {
  it('is the new one from the event of the move on', () => {
    const { draw, layerId, ready, waits } = layerOfGroups();
    const before = draw.layers.listItemIds(layerId, ALL);
    expect(before.length).toBe(GROUPS);
    const told: string[][] = [];
    draw.on('document.changed', () => told.push(draw.layers.listItemIds(layerId, ALL)));
    const want = before.filter((id) => id !== 'g3');
    want.splice(30, 0, 'g3');
    draw.groups.move('g3', { layerId, index: 30 });
    expect(waits()).toBe(true);
    expect(told.at(-1)).toEqual(want);
    expect(draw.layers.listItemIds(layerId, ALL)).toEqual(want);
    expect(draw.layers.listItemIds(layerId, ALL, VISIBLE)).toEqual(want);
    expect(want.map((id) => draw.groups.getPosition(id)?.index)).toEqual(want.map((_, i) => i));
    ready();
    expect(waits()).toBe(false);
    expect(draw.layers.listItemIds(layerId, ALL)).toEqual(want);
  });

  it('is the one groups moved one after the other are put in', () => {
    const { draw, layerId, ready } = layerOfGroups();
    let want = draw.layers.listItemIds(layerId, ALL);
    for (const [id, index] of [
      ['g3', 30],
      ['g10', 29],
      ['g3', 0],
      ['g39', 5],
      ['g20', 39],
    ] as const) {
      draw.groups.move(id, { layerId, index });
      want = want.filter((other) => other !== id);
      want.splice(index, 0, id);
      expect(draw.layers.listItemIds(layerId, ALL)).toEqual(want);
      expect(draw.groups.getPosition(id)).toMatchObject({ index });
    }
    ready();
    expect(draw.layers.listItemIds(layerId, ALL)).toEqual(want);
  });
});
