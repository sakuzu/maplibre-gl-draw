// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes the drawing keeps of the features (the triangles of a polygon), dropped for the
 * features of a sketch put, on an instance
 *
 * - A set an extension gives names its features by their IDs, as its set answers `has`: a feature
 *   deleted and made again with an ID of the set, on another row, is one of it, and its shape kept
 *   is dropped (the set is listed by its IDs, not read by the references of its rows)
 * - The set of rows a drag of the select mode gives names its features by their rows: its shapes
 *   kept are dropped by the references of its rows, with no ID of a row read
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IdSet } from '../../api/model.js';
import { createCountedInstance, createSyntheticDrag, gridPoints } from '../../test-utils.js';
import { EarcutCache } from '../cache/earcut.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

/** An instance with points, and the cache of the triangles its drawing keeps */
function scene(count: number) {
  let cache: EarcutCache | null = null;
  const readRowsWith = EarcutCache.prototype.readRowsWith;
  vi.spyOn(EarcutCache.prototype, 'readRowsWith').mockImplementation(function (
    this: EarcutCache,
    ...args: Parameters<typeof readRowsWith>
  ) {
    cache = this;
    return readRowsWith.apply(this, args);
  });
  const instance = createCountedInstance();
  instances.push(instance);
  const ids = (instance.draw.features.createMany(gridPoints(count)) ?? []).map(
    (feature) => feature.id,
  );
  instance.map.render();
  if (!cache) throw new Error('the drawing keeps no triangles');
  return { instance, ids, cache: cache as EarcutCache };
}

/** Keeps triangles of features in the cache, as the drawing keeps them */
function keep(cache: EarcutCache, ids: readonly string[]): void {
  for (const id of ids) cache.set(id, [0, 1, 2]);
}

describe('the shapes kept of the features of a sketch put', () => {
  it('are dropped for a feature made again with an ID of a set an extension gives', () => {
    const { instance, ids, cache } = scene(6);
    const { draw } = instance;
    const store = instance.engine.context.store;
    // A set of rows the instance made, given by an extension
    const set: IdSet = store.featureSetOf([ids[0], ids[1]]);
    const made = draw.features.get(ids[0]);
    draw.features.delete(ids[0]);
    draw.features.create({ ...made, id: ids[0] } as never);
    expect(set.has(ids[0])).toBe(true);
    keep(cache, [ids[0], ids[2], ids[3], ids[4]]);
    draw.sketches.add({
      id: 's',
      edit: {
        kind: 'transform',
        target: set,
        operation: { kind: 'translate', from: [0, 0], to: [0.5, 0] },
      },
    });
    expect(cache.get(ids[0])).toBeNull();
    expect(cache.get(ids[2])).not.toBeNull();
  });

  it('are dropped by the references of the rows of a drag of the select mode, no ID read', () => {
    const { instance, ids, cache } = scene(40);
    const { draw } = instance;
    draw.options.update({ snapping: { enabled: false } });
    draw.selection.set('feature', ids.slice(0, 3));
    instance.map.render();
    const at = gridPoints(40)[0].geometry.coordinates;
    instance.input.move(at);
    const drag = createSyntheticDrag(instance.engine);
    drag.start(at);
    keep(cache, ids.slice(0, 10));
    const read = () => instance.storeWork.calls.get('getRowId') ?? 0;
    const before = read();
    drag.move([at[0] + 0.01, at[1]]);
    expect(read() - before).toBe(0);
    expect(ids.slice(0, 10).map((id) => cache.get(id) !== null)).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
    drag.end([at[0] + 0.01, at[1]]);
  });
});
