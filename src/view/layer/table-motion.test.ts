// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing of the rows of a set of motion (`table-motion.ts`) on the GL that counts its calls:
 * a chunk out of the view where the document holds its rows is built and drawn when its set moves
 * it into the view, and kept where the view written back has no answer; the write in place after
 * a drag lands the shape and the state of a row in the same frame; the GPU holds the same objects;
 * and the time of making the bytes of every row of a group again, with a set held and without
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { Feature } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { runClock } from '../../test-support/clock.js';
import { createCountedInstance, createSyntheticDrag, gridPoints } from '../../test-utils.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import { type InverseRegion, inverseRegion, regionMeets } from '../sketch/drawn-inverse.js';
import type { TableDrawRecord } from './table-draw-types.js';
import type { TableLayerRenderer } from './table-retained.js';

// It takes the time of the machine
runClock();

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

function rendererOf(instance: Instance): TableLayerRenderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

/** The bounds of a map, as maplibre gives them */
function boundsOf(west: number, south: number, east: number, north: number) {
  return {
    getWest: () => west,
    getEast: () => east,
    getSouth: () => south,
    getNorth: () => north,
    getSouthWest: () => ({ lng: west, lat: south }),
    getNorthEast: () => ({ lng: east, lat: north }),
  };
}

/** Shows a box of the map from now on */
function view(instance: Instance, box: [number, number, number, number]): void {
  Object.assign(instance.map.map as object, { getBounds: () => boundsOf(...box) });
}

/** The layers whose rows a frame drew */
function drawnLayers(instance: Instance): Set<string> {
  const record: TableDrawRecord[] = [];
  const renderer = rendererOf(instance);
  renderer.recordDraws(record);
  instance.map.render();
  renderer.recordDraws(null);
  return new Set(record.map((range) => range.layerId));
}

/** Moves features with a sketch of the select mode (it holds set 1) */
function move(instance: Instance, ids: string[], from: [number, number], to: [number, number]) {
  instance.engine.sketches.put({
    id: `${DRAW_PROPERTY_PREFIX}move`,
    edit: { kind: 'transform', target: ids, operation: { kind: 'translate', from, to } },
  });
}

/** A layer near the origin, in view, and the layer `far` with the features given */
function sceneWith(far: unknown[]) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  draw.features.createMany(gridPoints(4));
  draw.layers.create({ id: 'far', name: 'far' });
  const ids = (
    draw.features.createMany(far.map((f) => ({ ...(f as object), layerId: 'far' })) as never) ?? []
  ).map((feature) => (feature as Feature).id);
  return { instance, ids };
}

/** Points around a position */
function pointsAt(x: number, y: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    type: 'Point',
    geometry: { type: 'Point', coordinates: [x + (i % 4) * 0.01, y + Math.floor(i / 4) * 0.01] },
  }));
}

/** A line between two positions */
function lineOf(from: [number, number], to: [number, number]) {
  return { type: 'LineString', geometry: { type: 'LineString', coordinates: [from, to] } };
}

describe('a chunk of rows of a set out of the view where the document holds them', () => {
  it('is built and drawn when its set moves it into the view', () => {
    const { instance, ids } = sceneWith(pointsAt(5, 0, 8));
    view(instance, [-1, -1, 1, 1]);
    settle(instance);
    const stats = rendererOf(instance).stats;
    expect(drawnLayers(instance).has('far')).toBe(false);
    const built = stats.chunksBuilt;
    move(instance, ids, [5, 0], [0, 0]);
    settle(instance);
    expect(stats.chunksBuilt).toBeGreaterThan(built);
    expect(drawnLayers(instance).has('far')).toBe(true);
    // Moved back out of the view by the operation alone: no longer drawn
    move(instance, ids, [5, 0], [5.5, 0]);
    settle(instance);
    expect(drawnLayers(instance).has('far')).toBe(false);
  });

  it('is kept where the view written back has no answer (near a pole)', () => {
    const { instance, ids } = sceneWith(pointsAt(5, 0, 8));
    view(instance, [-10, 86, 10, 89]);
    settle(instance);
    expect(drawnLayers(instance).has('far')).toBe(false);
    move(instance, ids, [5, 0], [5.1, 0]);
    settle(instance);
    expect(drawnLayers(instance).has('far')).toBe(true);
  });

  it('is kept where the bend of its edges has no bound', () => {
    // A line of thousands of kilometers: the edges drawn moved may bend anywhere
    const { instance, ids } = sceneWith([lineOf([-60, -70], [60, 70])]);
    view(instance, [100, 0, 101, 1]);
    settle(instance);
    expect(drawnLayers(instance).has('far')).toBe(false);
    move(instance, ids, [0, 0], [0.01, 0]);
    settle(instance);
    expect(drawnLayers(instance).has('far')).toBe(true);
  });

  it('is drawn where a long edge moved comes into the view, away from the view written back', () => {
    const { instance, ids } = sceneWith([lineOf([-5, 60], [5, 60])]);
    view(instance, [-1, -1, 1, 1]);
    settle(instance);
    move(instance, ids, [0, 60], [0, 65]);
    settle(instance);
    // The edge is drawn straight between its ends moved: at longitude 0 it is at their latitude,
    // not where the middle of the line moves to
    const line = instance.draw.rendered.get(ids[0])?.geometry as unknown as {
      coordinates: [number, number][];
    };
    const [[, south]] = line.coordinates;
    view(instance, [-0.2, south - 0.004, 0.2, south + 0.004]);
    expect(drawnLayers(instance).has('far')).toBe(true);
    // The view written back, not widened for the bend, meets no box the document holds it by
    const region = inverseRegion(
      { kind: 'translate', from: [0, 60], to: [0, 65] },
      { minX: -0.2, minY: south - 0.004, maxX: 0.2, maxY: south + 0.004 },
      false,
    );
    expect(region).not.toBeNull();
    expect(regionMeets(region as InverseRegion, Float64Array.of(-5, 60, 5, 60))).toBe(false);
  });
});

/** The coordinates of every chunk as uploaded, with the writes in place uploaded after */
function watchCoords(): WeakMap<RowsChunk, Float32Array> {
  const coords = new WeakMap<RowsChunk, Float32Array>();
  const proto = RowsRenderer.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const upload = proto.uploadChunk;
  proto.uploadChunk = function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    const data = chunk.packed as RowsChunkData | null;
    if (data && !chunk.disposed) coords.set(chunk, data.coords.slice(0, data.coordCount * 2));
    return upload.apply(this, args);
  };
  const patches = proto.uploadPatches;
  proto.uploadPatches = function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    const mirror = coords.get(chunk);
    if (mirror && chunk.writes && chunk.uploaded && !chunk.disposed) {
      chunk.writes.coords.forEach((texel: number, values: Float32Array, at: number) => {
        mirror[texel * 2] = values[at];
        mirror[texel * 2 + 1] = values[at + 1];
      });
    }
    return patches.apply(this, args);
  };
  restores.push(() => {
    proto.uploadChunk = upload;
    proto.uploadPatches = patches;
  });
  return coords;
}

const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

/** The chunk that draws a row, its group cache and the byte of the state of the row */
function rowOnGpu(instance: Instance, id: string, mirrors: WeakMap<RowsChunk, Float32Array>) {
  const renderer = rendererOf(instance) as unknown as {
    state: {
      cacheOfGroup(group: RowGroup):
        | {
            bytes: Uint16Array;
            chunks: Array<{
              range: { from: number; to: number };
              batches: RowsChunk | null;
            }> | null;
          }
        | undefined;
    };
  };
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  const place = base?.placeOf(base.refOfId(id) as number);
  if (!place) throw new Error('the feature has no row');
  const cache = renderer.state.cacheOfGroup(place.group);
  const chunk = cache?.chunks?.find(
    (each) => place.row >= each.range.from && place.row < each.range.to,
  );
  const gpu = chunk?.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!cache || !chunk || !gpu || !mirror) throw new Error('the row is not on the GPU');
  const first = gpu.data.coordFirst[place.row - chunk.range.from];
  return {
    set: (cache.bytes[place.row] & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT,
    coords: [mirror[first * 2], mirror[first * 2 + 1]],
  };
}

describe('the write in place of a drag let go of', () => {
  it('draws the rows neither where they started nor moved twice, in any frame', async () => {
    const mirrors = watchCoords();
    const instance = createCountedInstance({ defaultMode: 'select' });
    instances.push(instance);
    const { draw } = instance;
    const point = draw.features.create({
      type: 'Point',
      geometry: { type: 'Point', coordinates: [-0.5, -0.5] },
    }) as Feature;
    settle(instance);
    draw.selection.set('feature', [point.id]);
    settle(instance);
    const start = rowOnGpu(instance, point.id, mirrors);
    expect(start.set).toBe(0);
    const drag = createSyntheticDrag(instance.engine);
    drag.start([-0.5, -0.5]);
    drag.move([-0.4, -0.45]);
    settle(instance);
    drag.move([-0.25, -0.35]);
    settle(instance);
    // While it goes on: the set moves the row, its chunk holds where it started
    const during = rowOnGpu(instance, point.id, mirrors);
    expect(during.set).toBe(1);
    expect(during.coords).toEqual(start.coords);

    let done = false;
    void draw.waitForWrites().then(() => {
      done = true;
    });
    drag.end([-0.25, -0.35]);
    const seen: Array<{ set: number; coords: number[] }> = [];
    for (let frame = 0; frame < 200 && !(done && !draw.hasPendingWork()); frame++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      instance.map.render();
      seen.push(rowOnGpu(instance, point.id, mirrors));
    }
    const written = rowOnGpu(instance, point.id, mirrors);
    expect(written.set).toBe(0);
    expect(written.coords).not.toEqual(start.coords);
    // In every frame: moved by its set from where it started, or written where it was moved to
    for (const each of seen) {
      const moved = each.set === 1 && each.coords[0] === start.coords[0];
      const landed = each.set === 0 && each.coords[0] === written.coords[0];
      expect(moved || landed).toBe(true);
    }
  });
});

describe('the GPU while a sketch holds a set', () => {
  it('holds the same objects and bytes before and after', () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const ids = (instance.draw.features.createMany(gridPoints(200)) ?? []).map((f) => f.id);
    settle(instance);
    const ledger = instance.engine.customLayer.getGpuLedger();
    const held = ledger.snapshot();
    move(instance, ids, [0, 0], [0.1, 0]);
    settle(instance);
    move(instance, ids, [0, 0], [0.2, 0.1]);
    settle(instance);
    const moving = ledger.snapshot();
    instance.engine.sketches.remove(`${DRAW_PROPERTY_PREFIX}move`);
    settle(instance);
    const after = ledger.snapshot();
    expect([moving.objects, moving.bytes]).toEqual([held.objects, held.bytes]);
    expect([after.objects, after.bytes]).toEqual([held.objects, held.bytes]);
    expect(ledger.audit()).toBe(true);
  });
});

describe('making the bytes of every row of a group again', () => {
  it('is timed with a sketch that holds a set and without', () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const ids = (instance.draw.features.createMany(gridPoints(10_000)) ?? []).map((f) => f.id);
    settle(instance);
    const renderer = rendererOf(instance) as unknown as {
      state: {
        remakeBytes(layerId: string, groupCache: unknown): void;
        cacheOfGroup(group: RowGroup): unknown;
      };
    };
    const base = drawnRowsOf(instance.engine.context.store.getTables());
    const place = base?.placeOf(base.refOfId(ids[0]) as number);
    if (!place) throw new Error('the feature has no row');
    const groupCache = renderer.state.cacheOfGroup(place.group);
    const time = (): number => {
      const runs: number[] = [];
      for (let run = 0; run < 5; run++) {
        const at = performance.now();
        renderer.state.remakeBytes(place.layerId, groupCache);
        runs.push(performance.now() - at);
      }
      return runs.sort((a, b) => a - b)[2];
    };
    const without = time();
    move(instance, ids, [0, 0], [0.1, 0]);
    settle(instance);
    const withSet = time();
    const rows = (groupCache as { bytes: Uint16Array }).bytes.length;
    // The record of 10.1: the times are kept in the report of the work
    if (process.env.RECORD_REMAKE_BYTES) {
      process.stdout.write(
        `remakeBytes of ${rows} rows: ${without.toFixed(3)} ms without a set, ${withSet.toFixed(3)} ms with one\n`,
      );
    }
    expect(rows).toBeGreaterThan(0);
    expect(Number.isFinite(without) && Number.isFinite(withSet)).toBe(true);
  });
});

describe('the rows a sketch without a set drew, once its write wrote them', () => {
  /**
   * The rows written in place when an extension takes a set over a layer of 3,000 points: on a
   * fresh instance, or after a third drag of the select mode (sets 1 and 2 held elsewhere) moved
   * the layer without a set, its write wrote every row and it was removed
   */
  function writtenAtPress(afterDrag: boolean): number {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const ids = (draw.features.createMany(gridPoints(3_000)) ?? []).map((f) => f.id);
    const layerIds = [draw.layers.list()[0].id];
    draw.layers.create({ id: 'b', name: 'b' });
    const others = (
      draw.features.createMany(pointsAt(5, 5, 2).map((f) => ({ ...f, layerId: 'b' })) as never) ??
      []
    ).map((f) => (f as Feature).id);
    settle(instance);
    const sketches = engine.sketches;
    const moveOf = (target: unknown, x: number) =>
      ({
        kind: 'transform',
        target,
        operation: { kind: 'translate', from: [0, 0], to: [x, 0] },
      }) as never;
    if (afterDrag) {
      sketches.put({ id: `${DRAW_PROPERTY_PREFIX}1`, edit: moveOf([others[0]], 0.1) });
      sketches.put({ id: `${DRAW_PROPERTY_PREFIX}2`, edit: moveOf([others[1]], 0.1) });
      const third = `${DRAW_PROPERTY_PREFIX}3`;
      sketches.put({ id: third, edit: moveOf({ layerIds }, 0.1) });
      settle(instance);
      expect([1, 2].map((set) => sketches.motionSets.holderOf(set))).not.toContain(third);
      sketches.markBeingWritten(third);
      draw.features.updateMany(
        ids.map((id, i) => ({
          id,
          patch: { geometry: { type: 'Point', coordinates: [(i % 100) * 0.01 + 0.1, i * 1e-4] } },
        })) as never,
      );
      settle(instance);
      sketches.remove(third);
      settle(instance);
    }
    const { stats } = rendererOf(instance);
    const before = stats.rowsWrittenInPlace;
    sketches.put({ id: 'extension', edit: moveOf({ layerIds }, 0.2) });
    settle(instance);
    expect(sketches.motionSets.holderOf(3)).toBe('extension');
    return stats.rowsWrittenInPlace - before;
  }

  it('are written no shape when a set is taken over them later', () => {
    expect(writtenAtPress(false)).toBe(0);
    expect(writtenAtPress(true)).toBe(0);
  });
});
