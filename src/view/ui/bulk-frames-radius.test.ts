// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The keys of the instances of the frames of a selection of many Circles scaled (6.6): a part of
 * the write after the release of the scaling writes the radius and the center of some Circles, and
 * the frames of the row groups that part wrote are made again, no other
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { BulkFramesRenderer } from './bulk-frames.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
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

/** The Circles of the layer: several row groups */
const COUNT = 12_000;
const RADIUS = `${DRAW_PROPERTY_PREFIX}radiusMeters`;
const SKETCH = `${DRAW_PROPERTY_PREFIX}scale`;

/** The row group the row of a feature is read from */
function groupOf(instance: Instance, id: string): RowGroup {
  const rows = drawnRowsOf(instance.engine.context.store.getTables());
  const place = rows?.placeOf(rows.refOfId(id) as number);
  if (!place) throw new Error('no row');
  return place.group;
}

describe('the frames of a selection of many Circles at a part of the write of a scaling', () => {
  it('are made again for the row groups the part wrote alone', () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const inputs = gridPoints(COUNT).map((point) => ({
      type: 'Circle',
      geometry: point.geometry,
      properties: { [RADIUS]: 500 },
    }));
    const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
      (f) => f.id,
    );
    const layerId = draw.layers.list()[0].id;
    draw.selection.set('layer', [layerId]);
    settle(instance);
    engine.sketches.put({
      id: SKETCH,
      edit: {
        kind: 'transform',
        target: { layerIds: [layerId] },
        operation: {
          kind: 'scale',
          center: [0, 0],
          eastFactor: 1.5,
          northFactor: 1.5,
          sizeFactor: 1.5,
        },
      },
    });
    settle(instance);
    expect(engine.sketches.motionSets.holderOf(1)).toBe(SKETCH);
    const groups = new Set(ids.map((id) => groupOf(instance, id)));
    expect(groups.size).toBeGreaterThan(2);
    engine.sketches.markBeingWritten(SKETCH);
    // The frames made again, by row group
    const proto = BulkFramesRenderer.prototype as unknown as {
      framesOf(entry: { group: RowGroup }, rows: unknown): unknown;
    };
    const framesOf = proto.framesOf;
    const framed = new Set<RowGroup>();
    vi.spyOn(proto, 'framesOf').mockImplementation(function (
      this: BulkFramesRenderer,
      ...args: [{ group: RowGroup }, unknown]
    ) {
      // Made again, or written again in place
      const built = this.instancesBuilt + this.instancesPatched;
      const out = framesOf.apply(this, args);
      if (this.instancesBuilt + this.instancesPatched > built) framed.add(args[0].group);
      return out;
    });
    // A part: the first 50 Circles written scaled, their centers and their radii
    const written = ids.slice(0, 50);
    draw.features.updateMany(
      written.map((id) => {
        const feature = draw.features.get(id);
        if (!feature) throw new Error('no feature');
        const [x, y] = (feature.geometry as GeoJSON.Point).coordinates;
        return {
          id,
          patch: {
            geometry: { type: 'Point', coordinates: [x * 1.5, y * 1.5] },
            properties: { [RADIUS]: 750 },
          },
        };
      }) as never,
    );
    settle(instance);
    const wrote = new Set(written.map((id) => groupOf(instance, id)));
    expect(framed.size).toBeGreaterThan(0);
    for (const group of framed) expect(wrote.has(group), 'a group framed again').toBe(true);
    expect(framed.size).toBeLessThan(groups.size);
  });
});
