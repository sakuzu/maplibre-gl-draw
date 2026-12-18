// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The dashed rows of a set of motion the drawing packs as drawn (their patterns may slide more
 * than half their shortest dash or gap, user decision 11) in a next version of their row groups:
 * the chunks of the version are packed before it is swapped in, when its groups are not yet those
 * of the layer drawn, and its dashed rows of the set are packed as drawn there as well, listed by
 * their set and written again at the swap. The draws of the set read it for no dashed row. And
 * when the patterns of the set come to slide too far only after the chunks of a next version were
 * packed (its dashed rows packed as placed there), its dashed rows are written again as drawn once
 * it is swapped in. And when they come to slide too far while the chunks of a next version are
 * packed, and no longer once they are (what the drawing reads changes twice while the version
 * waits), the dashed rows the version packed as drawn are packed as placed again once it is
 * swapped in
 *
 * A layer of long dashed lines (about 47 px at zoom 10) and points about the center of the view,
 * moved by the sketch of an extension (set 3) under a scaling of 1.25 by 0.85, or first under a
 * scaling of 1.1 (the patterns slide less than half a dash or a gap); writes of 100 points at a
 * time until one swaps a next version in (in the last test, the builds of the chunks run one slice
 * of rows per frame).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransformOperation } from '../../index.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance } from '../../test-utils.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RowsMotion } from '../renderers/rows/rows-uniforms.js';
import type { RetainedChunkJob } from '../retained/chunk-scheduler.js';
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

/** The center of the view of the map of the tests */
const CENTER: [number, number] = [0, 0];

/** The features of the layer: more than an extension moves without a set */
const COUNT = 1_100;

/** A scaling of other factors along the east and the north: the long dashes may slide too far */
const STRETCH: TransformOperation = {
  kind: 'scale',
  center: CENTER,
  eastFactor: 1.25,
  northFactor: 0.85,
  sizeFactor: 1.1,
};

/** A layer of long dashed lines and points, every other feature a line, moved by set 3 */
function scene(first: TransformOperation = STRETCH) {
  const instance = createCountedInstance();
  instances.push(instance);
  const inputs: unknown[] = [];
  for (let i = 0; i < COUNT; i++) {
    const x = CENTER[0] - 0.6 + (i % 40) * 0.03;
    const y = CENTER[1] - 0.6 + Math.floor(i / 40) * 0.03;
    inputs.push(
      i % 2 === 0
        ? {
            type: 'LineString',
            geometry: {
              type: 'LineString',
              coordinates: [
                [x, y],
                [x + 0.015, y + 0.01],
                [x + 0.03, y],
              ],
            },
            style: { lineStyle: 'dashed', strokeWidth: 2 },
          }
        : { type: 'Point', geometry: { type: 'Point', coordinates: [x, y] } },
    );
  }
  const made = instance.draw.features.createMany(inputs as never) as unknown as Array<{
    id: string;
  }>;
  settle(instance);
  instance.engine.sketches.put({
    id: 'moving',
    edit: {
      kind: 'transform',
      target: { layerIds: [instance.draw.layers.list()[0].id] },
      operation: first,
    },
  });
  settle(instance);
  return {
    instance,
    lines: new Set(made.filter((_, i) => i % 2 === 0).map((feature) => feature.id)),
    points: made.filter((_, i) => i % 2 === 1).map((feature) => feature.id),
  };
}

/** The rows the drawing packs as drawn for set 3: how many, and how many of them are lines */
function exceptions(instance: Instance, lines: ReadonlySet<string>) {
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  const motion = instance.engine.customLayer.getTableRenderer()?.motion;
  if (!base || !motion) throw new Error('the instance draws no rows');
  const refs = motion.cachedRowsOf(3);
  return {
    rows: refs.length,
    lines: refs.filter((ref) => lines.has(base.idOf(ref) as string)).length,
  };
}

/** Whether every draw of a frame that reads set 3 reads it for the dashed rows (null for none) */
function readsDashes(instance: Instance): boolean | null {
  const draws = vi.spyOn(RowsRenderer.prototype, 'drawRange');
  instance.map.render();
  const motions: RowsMotion[] = [];
  for (const call of draws.mock.calls) {
    const motion = call[9] as RowsMotion | undefined;
    if (motion && (motion.sets & (1 << 3)) !== 0) motions.push(motion);
  }
  draws.mockRestore();
  if (motions.length === 0) return null;
  return motions.every((motion) => (motion.dashed & (1 << 3)) !== 0);
}

describe('the dashed rows of a set packed as drawn, in a next version of their row groups', () => {
  it('are packed as drawn there, and still once it is swapped in', () => {
    const { instance, lines, points } = scene();
    expect(instance.engine.sketches.motionSets.holderOf(3)).toBe('moving');
    expect(exceptions(instance, lines)).toEqual({ rows: lines.size, lines: lines.size });
    expect(readsDashes(instance)).toBe(false);
    const swaps = vi.spyOn(TableRowState.prototype, 'versionSwapped');
    for (let part = 0; part < 4 && swaps.mock.calls.length === 0; part++) {
      instance.draw.features.updateMany(
        points.slice(part * 100, part * 100 + 100).map((id, i) => ({
          id,
          patch: { geometry: { type: 'Point', coordinates: [1 + i * 1e-4, part] } },
        })) as never,
      );
      settle(instance);
    }
    expect(swaps).toHaveBeenCalled();
    // The version put in holds the lines
    const swapped = swaps.mock.calls.flatMap(([version]) => version.groups ?? []);
    expect(swapped.reduce((n, group) => n + group.data.length, 0)).toBeGreaterThan(lines.size);
    expect(exceptions(instance, lines)).toEqual({ rows: lines.size, lines: lines.size });
    expect(readsDashes(instance)).toBe(false);
  });
});

/** A scaling of one factor: the patterns slide less than half a dash or a gap */
const UNIFORM: TransformOperation = {
  kind: 'scale',
  center: CENTER,
  eastFactor: 1.1,
  northFactor: 1.1,
  sizeFactor: 1.1,
};

/** Whether the chunks of a next version waiting to be swapped in are packed, in part at least */
function versionPacked(instance: Instance): boolean {
  const renderer = instance.engine.customLayer.getTableRenderer() as unknown as {
    pendingCaches: TableLayerRenderer['pendingCaches'];
  };
  return [...renderer.pendingCaches.values()].some((caches) =>
    caches.some((groupCache) => (groupCache.chunks?.length ?? 0) > 0),
  );
}

describe('the dashed rows of a set whose patterns come to slide too far while a version waits', () => {
  it('are written again as drawn once the version packed before is swapped in', () => {
    const { instance, lines, points } = scene(UNIFORM);
    expect(exceptions(instance, lines).rows).toBe(0);
    expect(readsDashes(instance)).toBe(true);
    const swaps = vi.spyOn(TableRowState.prototype, 'versionSwapped');
    let changed = false;
    for (let part = 0; part < 6 && swaps.mock.calls.length === 0; part++) {
      instance.draw.features.updateMany(
        points.slice(part * 100, part * 100 + 100).map((id, i) => ({
          id,
          patch: { geometry: { type: 'Point', coordinates: [1 + i * 1e-4, part] } },
        })) as never,
      );
      for (let frame = 0; frame < 60 && swaps.mock.calls.length === 0; frame++) {
        instance.map.render();
        if (!changed && versionPacked(instance)) {
          // The patterns slide too far from now on: the dashed rows drawn are written as drawn
          changed = true;
          instance.engine.sketches.put({
            id: 'moving',
            edit: {
              kind: 'transform',
              target: { layerIds: [instance.draw.layers.list()[0].id] },
              operation: STRETCH,
            },
          });
        }
        if (!instance.draw.hasPendingWork()) break;
      }
    }
    settle(instance);
    expect(changed).toBe(true);
    expect(swaps).toHaveBeenCalled();
    expect(readsDashes(instance)).toBe(false);
    expect(exceptions(instance, lines)).toEqual({ rows: lines.size, lines: lines.size });
  });
});

/**
 * The chunks of the next versions waiting to be swapped in: how many are cut, and how many of them
 * are packed
 */
function versionChunks(instance: Instance): { cut: number; packed: number } {
  const renderer = instance.engine.customLayer.getTableRenderer() as unknown as {
    pendingCaches: TableLayerRenderer['pendingCaches'];
  };
  let cut = 0;
  let packed = 0;
  for (const caches of renderer.pendingCaches.values()) {
    for (const groupCache of caches) {
      for (const chunk of groupCache.chunks ?? []) {
        cut++;
        if (chunk.type !== 'immediate' && chunk.batches) packed++;
      }
    }
  }
  return { cut, packed };
}

/** The builds of the chunks of rows run one slice of rows per frame */
function slowBuilds(instance: Instance): void {
  const host = (
    instance.engine.customLayer.getTableRenderer() as unknown as {
      rowsHost: { startJob(...args: unknown[]): RetainedChunkJob<RowsChunk> };
    }
  ).rowsHost;
  const start = host.startJob;
  host.startJob = (...args: unknown[]) => {
    const job = start(...args);
    return {
      step: (_deadline, now) => job.step(Number.NEGATIVE_INFINITY, now),
      take: () => job.take(),
      dispose: () => job.dispose(),
    };
  };
}

describe('the dashed rows of a set whose patterns slide too far and back while a version waits', () => {
  it('are packed as placed once the version is swapped in, read by the draws again', () => {
    const { instance, lines, points } = scene(UNIFORM);
    expect(exceptions(instance, lines).rows).toBe(0);
    expect(readsDashes(instance)).toBe(true);
    slowBuilds(instance);
    const layerId = instance.draw.layers.list()[0].id;
    const putOperation = (operation: TransformOperation) =>
      instance.engine.sketches.put({
        id: 'moving',
        edit: { kind: 'transform', target: { layerIds: [layerId] }, operation },
      });
    const swaps = vi.spyOn(TableRowState.prototype, 'versionSwapped');
    let changes = 0;
    for (let part = 0; part < 6 && swaps.mock.calls.length === 0; part++) {
      instance.draw.features.updateMany(
        points.slice(part * 100, part * 100 + 100).map((id, i) => ({
          id,
          patch: { geometry: { type: 'Point', coordinates: [1 + i * 1e-4, part] } },
        })) as never,
      );
      for (let frame = 0; frame < 60 && swaps.mock.calls.length === 0; frame++) {
        instance.map.render();
        const chunks = versionChunks(instance);
        if (changes === 0 && chunks.cut > chunks.packed) {
          // The patterns slide too far while the chunks of the version are packed: the rows
          // packed from now on are packed as drawn
          changes = 1;
          putOperation(STRETCH);
        } else if (changes === 1 && chunks.cut > 0 && chunks.cut === chunks.packed) {
          // And no longer, once they are packed: the drawing reads the set for them again
          changes = 2;
          putOperation(UNIFORM);
        }
        if (!instance.draw.hasPendingWork()) break;
      }
    }
    settle(instance);
    expect(changes, 'what the drawing reads changed twice while the version waited').toBe(2);
    expect(swaps).toHaveBeenCalled();
    expect(readsDashes(instance)).toBe(true);
    expect(exceptions(instance, lines)).toEqual({ rows: 0, lines: 0 });
  });
});
