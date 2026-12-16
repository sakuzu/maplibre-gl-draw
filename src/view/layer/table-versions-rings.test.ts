// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The Circles of a set of motion the drawing comes to pack as drawn (their rings placed about
 * their centers moved would lie more than half a pixel from the rings written) while the chunks of
 * a next version of their row groups were already packed, the Circles read there, as placed: once
 * the version is swapped in, its Circles are written again as drawn, listed by their set, and the
 * draws of the set read it for no row that keeps its shape
 *
 * A layer of points and Circles of 20 km around Tokyo, moved to Sapporo by the sketch of an
 * extension (set 3), shown about Sapporo at zoom 10 (the drawing reads the set for the Circles); writes of 100
 * points at a time until one swaps a next version in, the zoom going to 18 once the chunks of the
 * version are packed.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance } from '../../test-utils.js';
import { RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RowsMotion } from '../renderers/rows/rows-uniforms.js';
import type { TableLayerRenderer } from './table-retained.js';
import { TableRowState } from './table-row-state.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

function rendererOf(instance: Instance): TableLayerRenderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

/** Shows the map about a point from now on */
function viewAt(instance: Instance, [lng, lat]: readonly [number, number]): void {
  Object.assign(instance.map.map as object, {
    getCenter: () => ({ lng, lat }),
    getBounds: () => ({
      getWest: () => lng - 4,
      getEast: () => lng + 4,
      getSouth: () => lat - 3,
      getNorth: () => lat + 3,
      getSouthWest: () => ({ lng: lng - 4, lat: lat - 3 }),
      getNorthEast: () => ({ lng: lng + 4, lat: lat + 3 }),
    }),
  });
}

/** Shows the map at a zoom from now on */
function zoomTo(instance: Instance, zoom: number): void {
  Object.assign(instance.map.map as object, { getZoom: () => zoom });
}

const TOKYO: [number, number] = [139.7, 35.68];
const SAPPORO: [number, number] = [141.3544, 43.0621];

/** The points of the layer: more than an extension moves without a set */
const POINTS = 1_100;

/** The Circles of the layer */
const CIRCLES = 60;

/** The layer moved from Tokyo to Sapporo at zoom 10, the IDs of its points and its Circles */
function scene() {
  const instance = createCountedInstance();
  instances.push(instance);
  zoomTo(instance, 10);
  viewAt(instance, SAPPORO);
  const inputs: unknown[] = [];
  for (let i = 0; i < POINTS; i++) {
    inputs.push({
      type: 'Point',
      geometry: {
        type: 'Point',
        coordinates: [TOKYO[0] - 0.5 + (i % 50) * 0.02, TOKYO[1] - 0.5 + Math.floor(i / 50) * 0.01],
      },
    });
  }
  for (let i = 0; i < CIRCLES; i++) {
    inputs.push({
      type: 'Circle',
      geometry: {
        type: 'Point',
        coordinates: [TOKYO[0] + (i % 10) * 0.05, TOKYO[1] + Math.floor(i / 10) * 0.05],
      },
      properties: { [`${DRAW_PROPERTY_PREFIX}radiusMeters`]: 20_000 },
    });
  }
  const made = instance.draw.features.createMany(inputs as never) as unknown as Array<{
    id: string;
  }>;
  settle(instance);
  instance.engine.sketches.put({
    id: 'turn',
    edit: {
      kind: 'transform',
      target: { layerIds: [instance.draw.layers.list()[0].id] },
      operation: { kind: 'translate', from: TOKYO, to: SAPPORO },
    },
  });
  settle(instance);
  return {
    instance,
    points: made.slice(0, POINTS).map((feature) => feature.id),
    circles: new Set(made.slice(POINTS).map((feature) => feature.id)),
  };
}

/** The rows the drawing packs as drawn for set 3 that are Circles */
function circlesListed(instance: Instance, circles: ReadonlySet<string>): number {
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  if (!base) throw new Error('the instance has no rows');
  const refs = rendererOf(instance).motion.cachedRowsOf(3);
  return refs.filter((ref) => circles.has(base.idOf(ref) as string)).length;
}

/** Whether every draw of a frame that reads set 3 reads it for the rows that keep their shapes */
function readsCircles(instance: Instance): boolean | null {
  const draws = vi.spyOn(RowsRenderer.prototype, 'drawRange');
  instance.map.render();
  const motions: RowsMotion[] = [];
  for (const call of draws.mock.calls) {
    const motion = call[9] as RowsMotion | undefined;
    if (motion && (motion.sets & (1 << 3)) !== 0) motions.push(motion);
  }
  draws.mockRestore();
  if (motions.length === 0) return null;
  return motions.every((motion) => (motion.shapes & (1 << 3)) !== 0);
}

/** Whether the chunks of a next version waiting to be swapped in are packed, in part at least */
function versionPacked(instance: Instance): boolean {
  const renderer = rendererOf(instance) as unknown as {
    pendingCaches: TableLayerRenderer['pendingCaches'];
  };
  return [...renderer.pendingCaches.values()].some((caches) =>
    caches.some((groupCache) => (groupCache.chunks?.length ?? 0) > 0),
  );
}

describe('the Circles of a set whose rings come to lie too far while a version waits', () => {
  it('are written again as drawn once the version packed before is swapped in', () => {
    const { instance, points, circles } = scene();
    expect(instance.engine.sketches.motionSets.holderOf(3)).toBe('turn');
    expect(circlesListed(instance, circles)).toBe(0);
    expect(readsCircles(instance)).toBe(true);
    const swaps = vi.spyOn(TableRowState.prototype, 'versionSwapped');
    let zoomed = false;
    for (let part = 0; part < 6 && swaps.mock.calls.length === 0; part++) {
      instance.draw.features.updateMany(
        points.slice(part * 100, part * 100 + 100).map((id, i) => ({
          id,
          patch: { geometry: { type: 'Point', coordinates: [TOKYO[0] + i * 1e-4, part] } },
        })) as never,
      );
      for (let frame = 0; frame < 60 && swaps.mock.calls.length === 0; frame++) {
        instance.map.render();
        if (!zoomed && versionPacked(instance)) {
          // The rings would lie too far from now on: the Circles drawn are written as drawn
          zoomed = true;
          zoomTo(instance, 18);
        }
        if (!instance.draw.hasPendingWork()) break;
      }
    }
    settle(instance);
    expect(zoomed).toBe(true);
    expect(swaps).toHaveBeenCalled();
    // The version put in holds the Circles
    const swapped = swaps.mock.calls.flatMap(([version]) => version.groups ?? []);
    expect(swapped.reduce((n, group) => n + group.data.length, 0)).toBeGreaterThan(CIRCLES);
    expect(readsCircles(instance)).toBe(false);
    expect(circlesListed(instance, circles)).toBe(CIRCLES);
  });
});
