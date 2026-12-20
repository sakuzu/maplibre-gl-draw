// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the frames of the sets of features framed in a color hold on the GPU
 *
 * They are drawn from the instances of the frames of a selection of many features, by the same
 * program: no GL object is made for a set, so the sets hold at most what a selection of every
 * feature of the row groups they are drawn in holds (32 bytes a row of those groups), however many
 * sets there are, and only for the groups that hold a feature of a set. Everything goes when no set
 * and no selection of many features is drawn (but the programs built ahead of a drag of the
 * selection, which stay for the next one), when the GPU side goes and when the instance goes.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { createHighlights } from '../../api/impl/highlights.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import { createStore } from '../../store/built-in/create-store.js';
import { createCountingGL, createDrawingMapStub, gridPoints } from '../../test-utils.js';
import type { GpuMemorySnapshot } from '../gpu-ledger.js';
import { HIGHLIGHT_CAPACITY } from '../highlight-sets.js';
import { BulkFramesRenderer } from './bulk-frames.js';

/** The bytes of the instance of a row */
const ROW_BYTES = 32;

/** An instance on a GL that keeps the objects it makes, the bytes given to them, and the colors */
function trackedInstance() {
  const counting = createCountingGL();
  const live = new Map<object, string>();
  const bytes = new Map<object, number>();
  const colors: number[][] = [];
  let bound: object | null = null;
  const gl = new Proxy(counting.gl, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (typeof prop !== 'string' || typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = (value as (...a: unknown[]) => unknown)(...args);
        if (prop.startsWith('create') && result && typeof result === 'object') {
          live.set(result, prop.slice('create'.length));
        } else if (prop.startsWith('delete') && args[0]) {
          live.delete(args[0] as object);
          bytes.delete(args[0] as object);
        } else if (prop === 'bindBuffer') {
          bound = (args[1] as object | null) ?? null;
        } else if (prop === 'bufferData' && bound) {
          const data = args[1] as { byteLength?: number } | number;
          bytes.set(bound, typeof data === 'number' ? data : (data.byteLength ?? 0));
        } else if (prop === 'texSubImage2D' && args[6] === target.RGBA) {
          colors.push(Array.from(args[8] as Uint8Array));
        }
        return result;
      };
    },
  }) as WebGL2RenderingContext;
  const map = createDrawingMapStub(gl);
  const store = createStore();
  checkDrawOptions({ store });
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions({ store }, () => false),
    {
      deferDefaultMode: true,
    },
  );
  const draw = createDrawOnEngine(engine, { store });
  engine.enterDefaultMode();
  const highlights = createHighlights(engine.highlights, { store: engine.context.store });
  const ledger = engine.customLayer.getGpuLedger();
  return { gl, live, bytes, colors, map, draw, engine, highlights, ledger };
}

type Tracked = ReturnType<typeof trackedInstance>;

/** The objects a ledger holds by kind, apart from the programs (those built ahead of a drag stay) */
const besidesPrograms = (held: GpuMemorySnapshot) => ({
  ...held.objectsByKind,
  program: undefined,
});

const instances: Tracked[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
  vi.restoreAllMocks();
});

function instanceOf(): Tracked {
  const instance = trackedInstance();
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle(instance: Tracked): void {
  for (let frame = 0; frame < 30; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 30 frames');
}

/** The IDs of the features made */
function idsOf(made: unknown): string[] {
  return (made as Array<{ id: string }>).map((feature) => feature.id);
}

/** The objects made since `before`, and the bytes given to them */
function madeSince(instance: Tracked, before: ReadonlySet<object>) {
  const made = [...instance.live.keys()].filter((object) => !before.has(object));
  const bytes = made.reduce((sum, object) => sum + (instance.bytes.get(object) ?? 0), 0);
  return { made, bytes };
}

describe('the frames of the sets on the GPU', () => {
  it('are recorded under the frames of the ledger, and go with the last set', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(2_000) as never));
    settle(instance);
    const { ledger } = instance;
    const held = ledger.snapshot();
    const before = new Set(instance.live.keys());
    instance.highlights.set({ id: 'a', target: ids, color: '#ff8000' });
    instance.map.render();
    const { made } = madeSince(instance, before);
    expect(made.length).toBeGreaterThan(0);
    for (const object of made) expect(ledger.partOf(object)).toBe('frames');
    expect(ledger.snapshot().byPart.frames).toBeGreaterThan(0);
    expect(ledger.snapshot().objects).toBeGreaterThan(held.objects);
    // The color of its number is written to the texture of the colors
    expect(instance.colors.some((c) => c[0] === 255 && c[1] === 128 && c[2] === 0)).toBe(true);
    expect(ledger.audit()).toBe(true);
    instance.highlights.remove('a');
    instance.map.render();
    expect(ledger.snapshot().byPart.frames).toBeUndefined();
    expect(ledger.snapshot().objects).toBe(held.objects);
    expect(madeSince(instance, before).made).toEqual([]);
    expect(ledger.audit()).toBe(true);
  });

  it('stay while a selection of many features is drawn, and go with it', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(2_000) as never));
    settle(instance);
    const { ledger } = instance;
    const held = ledger.snapshot();
    instance.highlights.set({ id: 'a', target: ids.slice(0, 10), color: '#ff0000' });
    instance.draw.selection.set('feature', ids);
    instance.map.render();
    instance.highlights.remove('a');
    instance.map.render();
    expect(ledger.snapshot().byPart.frames).toBeGreaterThan(0);
    instance.draw.selection.clear();
    instance.map.render();
    expect(ledger.snapshot().byPart.frames).toBeUndefined();
    // Two frames drew the selection, and each started a program for a drag of it
    expect(ledger.snapshot().objects).toBe(held.objects + 2);
    expect(besidesPrograms(ledger.snapshot())).toEqual(besidesPrograms(held));
    expect(ledger.audit()).toBe(true);
  });

  it('hold as much for seven sets as for one over the same rows', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(2_000) as never));
    settle(instance);
    const { ledger } = instance;
    instance.highlights.set({ id: 's0', target: ids, color: '#ff0000' });
    instance.map.render();
    const one = ledger.snapshot();
    const renderers = vi.spyOn(BulkFramesRenderer.prototype, 'drawSets');
    for (let i = 1; i < 7; i++) {
      instance.highlights.set({ id: `s${i}`, target: ids, color: '#00ff00' });
    }
    instance.map.render();
    expect(instance.highlights.list()).toHaveLength(7);
    const seven = ledger.snapshot();
    expect(seven.byPart.frames).toBe(one.byPart.frames);
    expect(seven.objects).toBe(one.objects);
    const [renderer] = renderers.mock.contexts as BulkFramesRenderer[];
    // One draw per row group, whatever the number of sets
    const draws = renderer.setDraws;
    instance.map.render();
    expect(renderer.setDraws - draws).toBe(1);
    expect(ledger.audit()).toBe(true);
  });

  it('hold the instances of the row group of a feature of a set only, 32 bytes a row at most', () => {
    for (const which of ['delta', 'group'] as const) {
      const instance = instanceOf();
      const ids = idsOf(instance.draw.features.createMany(gridPoints(2_000) as never));
      settle(instance);
      // Rows added after are in a part of the delta of the layer: a row group of their own
      const added = idsOf(instance.draw.features.createMany(gridPoints(50) as never));
      instance.map.render();
      const before = new Set(instance.live.keys());
      const id = which === 'delta' ? added[0] : ids[0];
      instance.highlights.set({ id: 'a', target: [id], color: '#ff0000' });
      instance.map.render();
      const table = instance.engine.customLayer.getTableRenderer();
      const sizes: number[] = [];
      table?.forEachDrawnGroup((entry) => sizes.push(entry.group.data.length));
      expect(sizes).toEqual([2_000, 50]);
      const rows = which === 'delta' ? 50 : 2_000;
      const { made } = madeSince(instance, before);
      // A buffer of the frames and its vertex array (and the program, made once)
      const frames = made.filter((object) => instance.ledger.partOf(object) === 'frames');
      const buffers = frames.filter((object) => instance.live.get(object) === 'Buffer');
      expect(buffers).toHaveLength(1);
      const bytes = instance.bytes.get(buffers[0]) ?? 0;
      expect(bytes).toBeGreaterThan(0);
      expect(bytes).toBeLessThanOrEqual(ROW_BYTES * rows);
      // And the texture of the colors of the sets (four bytes a set it can hold)
      const colors = 4 * HIGHLIGHT_CAPACITY;
      expect(instance.ledger.snapshot().byPart.frames).toBeLessThanOrEqual(
        ROW_BYTES * rows + colors,
      );
      instance.highlights.remove('a');
      instance.map.render();
      expect(instance.ledger.snapshot().byPart.frames).toBeUndefined();
    }
  });

  it('go with the GPU side, and with the instance, nothing left behind', () => {
    for (const end of ['gpu', 'destroy'] as const) {
      const instance = instanceOf();
      const ids = idsOf(instance.draw.features.createMany(gridPoints(2_000) as never));
      settle(instance);
      instance.highlights.set({ id: 'a', target: ids, color: '#ff0000' });
      instance.map.render();
      const { ledger } = instance;
      expect(ledger.snapshot().byPart.frames).toBeGreaterThan(0);
      if (end === 'gpu') instance.engine.customLayer.destroyGpu();
      else instance.draw.destroy();
      expect(ledger.snapshot().leakedObjects).toBe(0);
      expect(ledger.snapshot().objects).toBe(0);
      expect(ledger.audit()).toBe(true);
    }
  });
});
