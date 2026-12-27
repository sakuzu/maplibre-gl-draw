// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of the points of a selection of many features, in a layer with a base style
 *
 * They span the marker the base style of the layer of their row group gives, also while the group
 * still holds a row that moved to another layer.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURES_KEPT } from '../../store/document-access.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import type { DrawnRowGroup } from '../layer/table-group-cache.js';
import { type BulkFrameRows, BulkFramesRenderer, buildFrameInstances } from './bulk-frames.js';
import { FLOATS_PER_ROW } from './bulk-frames-instances.js';

const instances: Array<ReturnType<typeof createCountedInstance>> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

describe('the frames of the points of a layer with a base style', () => {
  it('span its marker, also while their group still holds a row moved to another layer', () => {
    const instance = createCountedInstance({ initDefaultLayer: false });
    instances.push(instance);
    const { draw, map } = instance;
    draw.layers.create({ id: 'a', baseStyle: { point: { pointRadius: 20 } } });
    draw.layers.create({ id: 'b', baseStyle: { point: { pointRadius: 3 } } });
    const ids = Array.from({ length: FEATURES_KEPT + 50 }, (_, i) => `p${i}`);
    draw.features.createMany(
      gridPoints(ids.length).map(({ geometry }, i) => ({
        id: ids[i],
        type: 'Point',
        geometry,
        layerId: 'a',
      })) as never,
    );
    for (let frame = 0; frame < 30; frame++) map.render();
    expect(draw.hasPendingWork()).toBe(false);
    const drawn = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
    draw.selection.set('feature', ids);

    /** The half widths of the frames of the rows of the group of `a`, and the layers of its rows */
    const read = () => {
      drawn.mockClear();
      map.render();
      const rows = drawn.mock.calls[0][1] as BulkFrameRows;
      const groups: DrawnRowGroup[] = [];
      instance.engine.customLayer.getTableRenderer()?.forEachDrawnGroup((entry) => {
        if (entry.layerId === 'a') groups.push(entry);
      });
      expect(groups).toHaveLength(1);
      const [entry] = groups;
      const { data, count } = buildFrameInstances(entry, rows);
      const halves = new Set<number>();
      const layers: Array<string | undefined> = [];
      for (let i = 0; i < count; i++) {
        const row = data[i * FLOATS_PER_ROW + 4];
        halves.add(data[i * FLOATS_PER_ROW + 5]);
        layers.push(rows.reader.placeOf(rows.reader.refOf(entry.group, row))?.layerId);
      }
      return { halves: [...halves], layers };
    };

    const before = read();
    expect(before.halves).toHaveLength(1);
    expect(before.halves[0]).toBeGreaterThanOrEqual(20);
    expect(before.layers[0]).toBe('a');

    // The first row of the group: the one the extent of the marker is first asked for
    draw.features.move(ids[0], { layerId: 'b' });
    const after = read();
    expect(after.layers[0], 'the group still holds the row moved').toBe('b');
    expect(after.halves).toEqual(before.halves);
  });
});
