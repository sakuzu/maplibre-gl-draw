// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A drag of the selection drawn from the rows, on the GL that counts its calls: while it goes
 * on, nothing is written to the Store and the rows it moves are written into the chunks that draw
 * them in place, with the positions the write gives them when it is let go of; once the write
 * has arrived, the chunks hold the same positions
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Feature } from '../../index.js';
import { createCountedInstance, createSyntheticDrag, gridPoints } from '../../test-utils.js';
import type { TableLayerRenderer } from '../layer/table-retained.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** The coordinates of every chunk as uploaded, with the writes in place uploaded after */
function watchCoords(): WeakMap<RowsChunk, Float32Array> {
  const coords = new WeakMap<RowsChunk, Float32Array>();
  const proto = RowsRenderer.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const upload = proto.uploadChunk;
  vi.spyOn(proto, 'uploadChunk').mockImplementation(function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    const data = chunk.packed as RowsChunkData | null;
    if (data && !chunk.disposed) coords.set(chunk, data.coords.slice(0, data.coordCount * 2));
    return upload.apply(this, args);
  });
  const patches = proto.uploadPatches;
  vi.spyOn(proto, 'uploadPatches').mockImplementation(function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    const mirror = coords.get(chunk);
    if (mirror && chunk.writes && chunk.uploaded && !chunk.disposed) {
      chunk.writes.coords.forEach((texel: number, values: Float32Array, at: number) => {
        mirror[texel * 2] = values[at];
        mirror[texel * 2 + 1] = values[at + 1];
      });
    }
    return patches.apply(this, args);
  });
  return coords;
}

function rendererOf(instance: Instance): TableLayerRenderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

/** The chunks the renderer of an instance draws */
function chunksOf(instance: Instance): RowsChunk[] {
  const renderer = rendererOf(instance) as unknown as {
    layers: Map<
      string,
      {
        groups: Map<unknown, { chunks: Array<{ batches: RowsChunk | null }> | null }>;
        extras: Map<unknown, { chunks: Array<{ batches: RowsChunk | null }> | null }>;
      }
    >;
  };
  const out: RowsChunk[] = [];
  for (const layer of renderer.layers.values()) {
    for (const group of [...layer.groups.values(), ...layer.extras.values()]) {
      for (const chunk of group.chunks ?? []) if (chunk.batches) out.push(chunk.batches);
    }
  }
  return out;
}

/** What the chunks hold: the coordinates of each, as on the GPU */
function drawnCoords(instance: Instance, mirrors: WeakMap<RowsChunk, Float32Array>): number[][] {
  return chunksOf(instance).map((chunk) => {
    const mirror = mirrors.get(chunk);
    if (!mirror) throw new Error('a chunk was not uploaded');
    return [...mirror];
  });
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 200; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 200 frames');
}

/** A document of a square and a point, both drawn from the rows */
function instanceWithShapes(): { instance: Instance; square: Feature; point: Feature } {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  const { draw } = instance;
  const square = draw.features.create({
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0.1, 0.1],
          [0.3, 0.1],
          [0.3, 0.3],
          [0.1, 0.3],
          [0.1, 0.1],
        ],
      ],
    },
  }) as Feature;
  const point = draw.features.create({
    type: 'Point',
    geometry: { type: 'Point', coordinates: [-0.5, -0.5] },
  }) as Feature;
  return { instance, square, point };
}

describe('a drag of the selection drawn from the rows', () => {
  for (const which of ['square', 'point'] as const) {
    it(`writes the ${which} it moves into its chunk in place, as the write lands it`, async () => {
      const mirrors = watchCoords();
      const shapes = instanceWithShapes();
      const { instance } = shapes;
      const feature = shapes[which];
      settle(instance);
      instance.draw.selection.set('feature', [feature.id]);
      settle(instance);
      const before = drawnCoords(instance, mirrors);
      const at: [number, number] = which === 'square' ? [0.2, 0.2] : [-0.5, -0.5];
      const to: [number, number] = [at[0] + 0.25, at[1] + 0.15];
      const stats = rendererOf(instance).stats;
      const built = stats.chunksBuilt;
      const writtenInPlace = stats.rowsWrittenInPlace;
      const writes = instance.storeWork.featuresWritten;

      const drag = createSyntheticDrag(instance.engine);
      drag.start(at);
      drag.move([at[0] + 0.1, at[1] + 0.05]);
      settle(instance);
      drag.move(to);
      settle(instance);
      const during = drawnCoords(instance, mirrors);

      // Nothing is written while it goes on; the chunk is written in place, not built again
      expect(instance.storeWork.featuresWritten).toBe(writes);
      expect(stats.chunksBuilt).toBe(built);
      expect(stats.rowsWrittenInPlace).toBeGreaterThan(writtenInPlace);
      expect(during).not.toEqual(before);

      drag.end(to);
      await instance.draw.waitForWrites();
      await new Promise((resolve) => setTimeout(resolve, 0));
      settle(instance);

      expect(instance.storeWork.featuresWritten).toBe(writes + 1);
      expect(drawnCoords(instance, mirrors)).toEqual(during);
      expect(instance.draw.features.get(feature.id)?.geometry).not.toEqual(feature.geometry);
    });
  }

  it('moves a feature drawn at once once, also when it is read again in the middle', () => {
    const { instance } = instanceWithShapes();
    const drawn: unknown[] = [];
    instance.draw.extensions.featureTypes.add({
      type: 'Mark',
      geometry: 'Polygon',
      renderer: {
        onAdd() {},
        draw(feature: Feature) {
          drawn.push(feature.geometry);
        },
        onRemove() {},
      },
    } as never);
    const mark = instance.draw.features.create({
      type: 'Mark',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0.5, 0.1],
            [0.7, 0.1],
            [0.7, 0.3],
            [0.5, 0.3],
            [0.5, 0.1],
          ],
        ],
      },
    } as never) as Feature;
    settle(instance);
    instance.draw.selection.set('feature', [mark.id]);
    settle(instance);

    const drag = createSyntheticDrag(instance.engine);
    drag.start([0.6, 0.2]);
    drag.move([0.65, 0.25]);
    settle(instance);
    drawn.length = 0;
    instance.map.render();
    const moved = drawn[drawn.length - 1];
    expect(moved).not.toEqual(mark.geometry);
    // A change of the document in the middle makes the drawing read the feature again
    instance.draw.features.update(mark.id, { properties: { name: 'read again' } });
    settle(instance);
    drawn.length = 0;
    instance.map.render();

    expect(drawn[drawn.length - 1]).toEqual(moved);
    instance.input.key('Escape');
    drag.end([0.65, 0.25]);
  });

  it('draws the frame of a selection of many features where the drag draws them', async () => {
    const instance = createCountedInstance({ defaultMode: 'select' });
    instances.push(instance);
    const ids = (instance.draw.features.createMany(gridPoints(1_025) as never) ?? []).map(
      (f) => (f as Feature).id,
    );
    settle(instance);
    instance.draw.selection.set('feature', ids);
    settle(instance);
    const frameOf = () => {
      const box = instance.engine.customLayer.getManySelection()?.bbox;
      if (!box) throw new Error('no frame of many features');
      return [...box.topLeft, ...box.bottomRight];
    };
    const before = frameOf();
    const at = gridPoints(1_025)[0].geometry.coordinates;

    const drag = createSyntheticDrag(instance.engine);
    drag.start(at);
    drag.move([at[0] + 0.3, at[1] + 0.2]);
    settle(instance);
    const during = frameOf();
    expect(during[0]).toBeGreaterThan(before[0] + 0.2);
    expect(during[1]).toBeGreaterThan(before[1] + 0.1);
    drag.end([at[0] + 0.3, at[1] + 0.2]);
    await instance.draw.waitForWrites();
    await new Promise((resolve) => setTimeout(resolve, 0));
    settle(instance);

    const after = frameOf();
    for (let k = 0; k < 4; k++) expect(after[k]).toBeCloseTo(during[k], 9);
  });

  it('draws the features as the document holds them again when it is given up', () => {
    const mirrors = watchCoords();
    const { instance, square } = instanceWithShapes();
    settle(instance);
    instance.draw.selection.set('feature', [square.id]);
    settle(instance);
    const before = drawnCoords(instance, mirrors);
    const writes = instance.storeWork.featuresWritten;

    const drag = createSyntheticDrag(instance.engine);
    drag.start([0.2, 0.2]);
    drag.move([0.4, 0.3]);
    settle(instance);
    expect(drawnCoords(instance, mirrors)).not.toEqual(before);
    instance.input.key('Escape');
    drag.end([0.4, 0.3]);
    settle(instance);

    expect(drawnCoords(instance, mirrors)).toEqual(before);
    expect(instance.storeWork.featuresWritten).toBe(writes);
  });
});
