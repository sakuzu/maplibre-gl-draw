// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The first drawing of many rows (`RowChunks`), on a clock the test moves: they come over the
 * frames, from the bottom of the stack, within the budget of each, and in one frame when they fit
 * it or the work is not spread; and the rows the frame before drew are drawn in every frame,
 * whatever comes or changes meanwhile, the other side of the drawing on the terrain included
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrawOptions } from '../../index.js';
import { createDrapedInstance, gridPoints, putDemTerrain } from '../../test-utils.js';
import { getTerrainDrapeDebug } from '../terrain/state.js';
import type { TableDrawRecord } from './table-draw-types.js';
import type { TableLayerRenderer } from './table-retained.js';
import { TableRowState } from './table-row-state.js';

type Instance = ReturnType<typeof createDrapedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function instanceOf(options?: DrawOptions): Instance {
  const instance = createDrapedInstance(options);
  instances.push(instance);
  return instance;
}

function rendererOf({ engine }: Instance): TableLayerRenderer {
  const renderer = engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

/** Has every look at the clock take `ms` (0: the work takes no time) */
function clockOf(ms: number): void {
  let now = 1e6;
  vi.spyOn(performance, 'now').mockImplementation(() => {
    now += ms;
    return now;
  });
}

/** A clock on which a step of the builds takes the whole budget of a frame */
const slowClock = (): void => clockOf(20);

function create({ draw }: Instance, count: number, layerId?: string): string[] {
  const inputs = gridPoints(count).map((each) => ({ ...each, layerId }));
  return (draw.features.createMany(inputs as never) ?? []).map(({ id }) => id);
}

/**
 * An instance whose layer holds rows not drawn yet, in their row groups: they were read while the
 * layer was hidden, and it is shown from the next frame
 */
function readInstance(count: number, options?: DrawOptions) {
  const instance = instanceOf(options);
  const [{ id: layerId }] = instance.draw.layers.list();
  instance.draw.layers.update(layerId, { visible: false });
  const ids = create(instance, count);
  framesOf(instance);
  instance.draw.layers.update(layerId, { visible: true });
  return { instance, ids, layerId };
}

/** The features one frame draws, from the places their rows are at */
function drawnIn(instance: Instance): Set<string> {
  const renderer = rendererOf(instance);
  const record: TableDrawRecord[] = [];
  renderer.recordDraws(record);
  instance.map.render();
  renderer.recordDraws(null);
  const { rowsRead } = renderer;
  const ids = new Set<string>();
  for (const { layerId, group: handle, delta, from, to } of record) {
    const table = rowsRead.table(layerId);
    if (!table) continue;
    const group = delta
      ? rowsRead.deltaParts(table).find((part) => part.group.handle === handle)?.group
      : table.group(handle);
    if (!group) continue;
    for (let row = from; row < to; row++) {
      const ref = rowsRead.refOf(group, row);
      // The copy of a row that is drawn elsewhere now is hidden
      if (rowsRead.placeOf(ref)?.group !== group) continue;
      const id = rowsRead.idOf(ref);
      if (id !== undefined) ids.add(id);
    }
  }
  return ids;
}

/** Draws frames until no work is left, each given what it drew (throws past 300) */
function framesOf(instance: Instance, each: (drawn: Set<string>) => void = () => {}): number {
  for (let frame = 1; frame <= 300; frame++) {
    each(drawnIn(instance));
    if (!instance.draw.hasPendingWork()) return frame;
  }
  throw new Error('the drawing still has work after 300 frames');
}

const missing = (ids: readonly string[], drawn: Set<string>): number =>
  ids.reduce((count, id) => count + (drawn.has(id) ? 0 : 1), 0);

/**
 * Looks at the antimeridian, both copies of the world in view, and creates points around it
 *
 * @param side Where they are: on one side of it, or on both
 */
function createAcross(instance: Instance, count: number, side: 'west' | 'both' = 'both'): string[] {
  const view = { west: 179, east: 181 };
  Object.assign(instance.map.map as object, {
    getCenter: () => ({ lng: 180, lat: 0 }),
    getBounds: () => ({
      getWest: () => view.west,
      getEast: () => view.east,
      getSouth: () => -1,
      getNorth: () => 1,
      getSouthWest: () => ({ lng: view.west, lat: -1 }),
      getNorthEast: () => ({ lng: view.east, lat: 1 }),
    }),
  });
  const made = instance.draw.features.createMany(
    gridPoints(count).map(({ geometry }) => {
      const [x, y] = geometry.coordinates;
      const lng = side === 'west' ? 180 - Math.abs(x) : x < 0 ? 180 + x : -180 + x;
      return { type: 'Point', geometry: { type: 'Point', coordinates: [lng, y] } };
    }) as never,
  );
  return (made ?? []).map(({ id }) => id);
}

describe('many rows drawn for the first time', () => {
  it('come over the frames from the first row, and the drawing has work until the last', () => {
    const { instance, ids } = readInstance(12_000);
    slowClock();
    const counts: number[] = [];
    const frames = framesOf(instance, (drawn) => {
      counts.push(drawn.size);
      // The rows drawn are the first ones, with none left out between them
      expect(missing(ids.slice(0, drawn.size), drawn)).toBe(0);
      if (drawn.size < ids.length) expect(instance.draw.hasPendingWork()).toBe(true);
    });
    expect(frames).toBeGreaterThan(3);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(counts[0]).toBeLessThan(ids.length);
    expect(counts.at(-1)).toBe(ids.length);
    expect(instance.draw.hasPendingWork()).toBe(false);
  });

  it('come from the layer at the bottom, a small layer over it after it', () => {
    const { instance, ids: large, layerId } = readInstance(9_000);
    instance.draw.layers.update(layerId, { visible: false });
    const over = instance.draw.layers.create({ name: 'over', visible: false })?.id as string;
    const small = create(instance, 100, over);
    framesOf(instance);
    for (const id of [layerId, over]) instance.draw.layers.update(id, { visible: true });
    slowClock();
    framesOf(instance, (drawn) => {
      if (small.some((id) => drawn.has(id))) expect(missing(large, drawn)).toBe(0);
    });
    expect(missing([...large, ...small], drawnIn(instance))).toBe(0);
  });

  it('are all in the first frame when they fit its budget', () => {
    const { instance, ids } = readInstance(12_000);
    clockOf(0);
    expect(missing(ids, drawnIn(instance))).toBe(0);
  });

  it('are all in the first frame when the work is not spread over the frames', () => {
    const { instance, ids } = readInstance(12_000, { rendering: { timeSlicing: false } });
    slowClock();
    expect(missing(ids, drawnIn(instance))).toBe(0);
  });

  it('come over the frames into a layer drawn empty before', () => {
    const instance = instanceOf();
    framesOf(instance);
    const ids = create(instance, 12_000);
    slowClock();
    expect(missing(ids, drawnIn(instance))).toBeGreaterThan(0);
    expect(framesOf(instance)).toBeGreaterThan(1);
    expect(missing(ids, drawnIn(instance))).toBe(0);
  });

  it('are drawn to the end across the antimeridian, on both copies of the world', () => {
    const instance = instanceOf();
    const ids = createAcross(instance, 9_000);
    slowClock();
    expect(framesOf(instance)).toBeGreaterThan(1);
    expect(missing(ids, drawnIn(instance))).toBe(0);
  });
});

describe('the rows the frame before drew', () => {
  /** An instance with rows drawn, on the slow clock from then on */
  function drawnInstance(count: number) {
    const instance = instanceOf();
    const ids = create(instance, count);
    framesOf(instance);
    slowClock();
    return { instance, ids };
  }

  it('are drawn in every frame while many rows come', () => {
    const { instance, ids } = drawnInstance(5_000);
    const more = create(instance, 12_000);
    framesOf(instance, (drawn) => expect(missing(ids, drawn)).toBe(0));
    expect(missing([...ids, ...more], drawnIn(instance))).toBe(0);
  });

  it('are drawn in every frame while their row groups are made again', () => {
    const instance = instanceOf();
    const lineOf = (positions: number) => ({
      type: 'LineString' as const,
      coordinates: Array.from({ length: positions }, (_, i): [number, number] => [i / 100, 0]),
    });
    const made = instance.draw.features.createMany(
      Array.from({ length: 9_000 }, () => ({ type: 'LineString' as const, geometry: lineOf(2) })),
    );
    const ids = (made ?? []).map(({ id }) => id);
    framesOf(instance);
    slowClock();
    const swaps = vi.spyOn(TableRowState.prototype, 'versionSwapped');
    // Lines longer than their places in the chunks go to the delta, then into groups made again
    for (let part = 0; part < 8; part++) {
      instance.draw.transact(() => {
        for (const id of ids.slice(part * 500, part * 500 + 500)) {
          instance.draw.features.update(id, { geometry: lineOf(8) });
        }
      });
      for (let frame = 0; frame < 3; frame++) expect(missing(ids, drawnIn(instance))).toBe(0);
    }
    framesOf(instance, (drawn) => expect(missing(ids, drawn)).toBe(0));
    expect(swaps).toHaveBeenCalled();
  });

  it('are drawn in the frame the terrain comes, and in the frame it goes', () => {
    const { instance, ids } = drawnInstance(9_000);
    // An area for the drape to paint
    instance.draw.features.create({
      type: 'Polygon',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [0.1, 0],
            [0.1, 0.1],
            [0, 0],
          ],
        ],
      },
    });
    framesOf(instance);
    const used = () => getTerrainDrapeDebug(instance.engine.customLayer.getTerrainContext()).used;
    const take = putDemTerrain(instance.map);
    expect(missing(ids, drawnIn(instance))).toBe(0);
    expect(used()).toBe(true);
    framesOf(instance, (drawn) => expect(missing(ids, drawn)).toBe(0));
    take();
    expect(missing(ids, drawnIn(instance))).toBe(0);
    framesOf(instance, (drawn) => expect(missing(ids, drawn)).toBe(0));
  });
});

const drapeUsed = ({ engine }: Instance): boolean =>
  getTerrainDrapeDebug(engine.customLayer.getTerrainContext()).used;

describe('rows on one side of the antimeridian, both copies in view', () => {
  it('are drawn in the frame the terrain comes, and in the frame it goes', () => {
    const instance = instanceOf();
    const ids = createAcross(instance, 6_000, 'west');
    instance.draw.features.create({
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [179.5, 0],
          [179.6, 0.1],
        ],
      },
    });
    framesOf(instance);
    slowClock();
    const take = putDemTerrain(instance.map);
    expect(missing(ids, drawnIn(instance))).toBe(0);
    expect(drapeUsed(instance)).toBe(true);
    framesOf(instance, (drawn) => expect(missing(ids, drawn)).toBe(0));
    take();
    framesOf(instance, (drawn) => expect(missing(ids, drawn)).toBe(0));
  });
});

describe('a first drawing under way', () => {
  it('goes on with every row drawn so far when the terrain comes, and when it goes', () => {
    for (const first of ['flat', 'terrain']) {
      const { instance, ids } = readInstance(12_000);
      const corner = [0, 0];
      instance.draw.features.create({
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [[corner, [0.1, 0], [0.1, 0.1], corner]] },
      } as never);
      let take = first === 'terrain' ? putDemTerrain(instance.map) : null;
      slowClock();
      let drawn = drawnIn(instance);
      for (let i = 0; i < 50 && drawn.size <= 100; i++) drawn = drawnIn(instance);
      expect(drawn.size).toBeGreaterThan(100);
      expect(missing(ids, drawn)).toBeGreaterThan(0);
      if (take) take();
      else take = putDemTerrain(instance.map);
      const before = ids.filter((id) => drawn.has(id));
      const painted = drapeUsed(instance);
      expect(missing(before, drawnIn(instance)), first).toBe(0);
      expect(drapeUsed(instance)).toBe(!painted);
      framesOf(instance, (now) => expect(missing(before, now)).toBe(0));
      expect(missing(ids, drawnIn(instance))).toBe(0);
      vi.restoreAllMocks();
    }
  });

  it('draws what the drape painted in the frame the terrain goes, cut for the drape or not', () => {
    const instance = instanceOf();
    const [{ id: layerId }] = instance.draw.layers.list();
    instance.draw.layers.update(layerId, { visible: false });
    const made = instance.draw.features.createMany(
      gridPoints(12_000).map(({ geometry }) => {
        const [x, y] = geometry.coordinates;
        const to = [x + 1e-3, y + 1e-3];
        return { type: 'LineString', geometry: { type: 'LineString', coordinates: [[x, y], to] } };
      }) as never,
    );
    const ids = (made ?? []).map(({ id }) => id);
    framesOf(instance);
    instance.draw.layers.update(layerId, { visible: true });
    const take = putDemTerrain(instance.map);
    slowClock();
    instance.map.render();
    expect(drapeUsed(instance)).toBe(true);
    take();
    expect(missing(ids, drawnIn(instance))).toBe(0);
  });

  it('is finished when rows are deleted and moved, and their layer hidden, meanwhile', () => {
    const { instance, ids, layerId } = readInstance(12_000);
    slowClock();
    drawnIn(instance);
    expect(instance.draw.hasPendingWork()).toBe(true);
    instance.draw.transact(() => {
      for (const id of ids.slice(0, 100)) instance.draw.features.delete(id);
    });
    drawnIn(instance);
    const at = { type: 'Point' as const, coordinates: [0.5, 0.5] as [number, number] };
    instance.draw.transact(() => {
      for (const id of ids.slice(6_000, 6_200)) instance.draw.features.update(id, { geometry: at });
    });
    drawnIn(instance);
    instance.draw.layers.update(layerId, { visible: false });
    framesOf(instance);
    expect(drawnIn(instance).size).toBe(0);
    instance.draw.layers.update(layerId, { visible: true });
    framesOf(instance);
    const drawn = drawnIn(instance);
    expect(missing(ids.slice(100), drawn)).toBe(0);
    expect(drawn.size).toBe(ids.length - 100);
  });
});
