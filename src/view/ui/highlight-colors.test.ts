// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The numbers and the colors of as many sets framed in a color as an instance holds
 *
 * The number of the set a row is framed by is a byte of its own in the state of the row (two bytes
 * a row, whether a set is drawn or not), so that 255 sets are drawn at once; the colors of the
 * numbers are a texture the frames on the GPU read, written when the sets change and again
 * whenever it is made again. A row in several sets takes the number of the set set last, and that
 * of the set left set last once that one is removed, whatever number a set set afterwards takes.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHighlights } from '../../api/impl/highlights.js';
import { createCountedInstance, createCountingGL, gridPoints } from '../../test-utils.js';
import { GpuLedger } from '../gpu-ledger.js';
import { HIGHLIGHT_CAPACITY } from '../highlight-sets.js';
import type { TableLayerRenderer } from '../layer/table-retained.js';
import {
  ROW_STATE_HIGHLIGHT_MASK,
  ROW_STATE_HIGHLIGHT_SHIFT,
  ROW_STATE_WIDTH,
} from '../renderers/row-state.js';
import { BulkFramesRenderer } from './bulk-frames.js';
import { SelectionUIRenderer } from './selection-ui/renderer.js';
import { type SetColors, SetColorsTexture } from './set-colors.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
  vi.restoreAllMocks();
});

function instanceOf(options: Parameters<typeof createCountedInstance>[0] = {}): Instance {
  const instance = createCountedInstance(options);
  instances.push(instance);
  return instance;
}

function highlightsOf(instance: Instance) {
  return createHighlights(instance.engine.highlights, { store: instance.engine.context.store });
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 30; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 30 frames');
}

function idsOf(made: unknown): string[] {
  return (made as Array<{ id: string }>).map((feature) => feature.id);
}

function tableOf(instance: Instance): TableLayerRenderer {
  const table = instance.engine.customLayer.getTableRenderer();
  if (!table) throw new Error('the instance draws no rows');
  return table;
}

/** The number of the set the state of the row of a feature marks (0 for none or no row) */
function numberOf(instance: Instance, id: string): number {
  const table = tableOf(instance);
  const reader = table.rowsRead;
  const ref = reader.refOfId(id);
  const place = ref === undefined ? undefined : reader.placeOf(ref);
  return place ? table.rowHighlight(place.group, place.row) : 0;
}

/** The texture of the colors of a drawing of the frames */
function paletteOf(renderer: BulkFramesRenderer): SetColorsTexture {
  return (renderer as unknown as { palette: SetColorsTexture }).palette;
}

/** A GL that records the colors written to a texture of `RGBA` texels */
function recordingGL() {
  const counting = createCountingGL();
  const written: number[][] = [];
  const gl = new Proxy(counting.gl, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (prop !== 'texSubImage2D' || typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (args[6] === target.RGBA) written.push(Array.from(args[8] as Uint8Array));
        return (value as (...a: unknown[]) => unknown)(...args);
      };
    },
  }) as WebGL2RenderingContext;
  return { gl, written };
}

describe('the texture of the colors of the sets', () => {
  it('is written when the colors change, and again whenever it is made again', () => {
    const { gl, written } = recordingGL();
    const ledger = new GpuLedger();
    const palette = new SetColorsTexture(gl, ledger, 'frames');
    const bytes = new Uint8Array(4 * HIGHLIGHT_CAPACITY);
    bytes.set([255, 128, 0, 255], 4 * 9);
    const colors: SetColors = { colors: bytes, version: 1 };
    expect(palette.bind(colors, null)).toBe(true);
    expect(written).toHaveLength(1);
    expect(written[0].slice(36, 40)).toEqual([255, 128, 0, 255]);
    expect(written[0]).toHaveLength(4 * HIGHLIGHT_CAPACITY);
    expect(ledger.snapshot().byPart.frames).toBe(4 * HIGHLIGHT_CAPACITY);
    // The same colors are not written again
    palette.bind(colors, null);
    expect(palette.writes).toBe(1);
    palette.bind({ colors: bytes, version: 2 }, null);
    expect(palette.writes).toBe(2);
    // Released, it is made again and written, the version of the colors the same
    palette.release();
    expect(palette.held).toBe(false);
    expect(ledger.snapshot().byPart.frames).toBeUndefined();
    palette.bind({ colors: bytes, version: 2 }, null);
    expect(palette.writes).toBe(3);
    expect(ledger.snapshot().byPart.frames).toBe(4 * HIGHLIGHT_CAPACITY);
    palette.release();
    expect(ledger.snapshot().objects).toBe(0);
  });
});

describe(`${HIGHLIGHT_CAPACITY} sets`, () => {
  it('mark each its rows with its own number, in a byte of the state of their own', () => {
    expect(ROW_STATE_HIGHLIGHT_SHIFT).toBe(8);
    // The bits 5 to 7 of the first byte are not used
    expect(ROW_STATE_HIGHLIGHT_MASK & 0xff).toBe(0);
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(300) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    const gpu = vi.spyOn(BulkFramesRenderer.prototype, 'drawSets');
    const color = (i: number) => `#${(i + 1).toString(16).padStart(2, '0')}0000`;
    for (let i = 0; i < HIGHLIGHT_CAPACITY; i++) {
      highlights.set({ id: `s${i}`, target: [ids[i]], color: color(i) });
    }
    instance.map.render();
    const sets = instance.engine.highlights.list();
    expect(sets).toHaveLength(HIGHLIGHT_CAPACITY);
    const calls = gpu.mock.calls;
    const colors = calls[calls.length - 1][4].colors;
    for (let i = 0; i < HIGHLIGHT_CAPACITY; i++) {
      const { number } = sets[i];
      expect(numberOf(instance, ids[i])).toBe(number);
      expect(Array.from(colors.subarray(4 * (number - 1), 4 * number))).toEqual([i + 1, 0, 0, 255]);
    }
    expect(numberOf(instance, ids[HIGHLIGHT_CAPACITY])).toBe(0);
    expect(new Set(sets.map((set) => set.number)).size).toBe(HIGHLIGHT_CAPACITY);
  });

  it('make no chunk drawn by kind again when they are set', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(300) as never));
    const table = tableOf(instance);
    table.setDrawingByKind(true);
    settle(instance);
    const built = table.stats.chunksBuilt;
    const highlights = highlightsOf(instance);
    for (let i = 0; i < HIGHLIGHT_CAPACITY; i++) {
      highlights.set({ id: `s${i}`, target: [ids[i]], color: '#ff0000' });
    }
    settle(instance);
    expect(numberOf(instance, ids[HIGHLIGHT_CAPACITY - 1])).toBe(HIGHLIGHT_CAPACITY);
    expect(table.stats.chunksBuilt).toBe(built);
  });
});

describe('the number of a row in several sets', () => {
  it('goes back to the set left set last when one is removed, whatever a later set takes', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(30) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: ids.slice(0, 10), color: '#ff0000' });
    highlights.set({ id: 'b', target: ids.slice(5, 15), color: '#00ff00' });
    instance.map.render();
    const numbers = new Map(instance.engine.highlights.list().map((s) => [s.id, s.number]));
    expect(numberOf(instance, ids[7])).toBe(numbers.get('b'));
    highlights.remove('b');
    instance.map.render();
    expect(numberOf(instance, ids[7])).toBe(numbers.get('a'));
    expect(numberOf(instance, ids[12])).toBe(0);
    // A new set takes the number b left: the rows of a keep the number of a
    highlights.set({ id: 'c', target: ids.slice(20, 25), color: '#0000ff' });
    instance.map.render();
    const c = instance.engine.highlights.list().find((s) => s.id === 'c');
    expect(c?.number).toBe(numbers.get('b'));
    expect(numberOf(instance, ids[7])).toBe(numbers.get('a'));
    expect(numberOf(instance, ids[12])).toBe(0);
    expect(numberOf(instance, ids[22])).toBe(c?.number);
  });
});

describe('the state of the rows on the GPU', () => {
  it('takes two bytes a row, a line of its texture at a time, whatever the sets', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(2_000) as never));
    settle(instance);
    const ledger = instance.engine.customLayer.getGpuLedger();
    const sizes: number[] = [];
    tableOf(instance).forEachDrawnGroup((entry) => sizes.push(entry.group.data.length));
    expect(sizes.length).toBeGreaterThan(0);
    const expected = sizes.reduce(
      (sum, n) => sum + Math.max(1, Math.ceil(n / ROW_STATE_WIDTH)) * ROW_STATE_WIDTH * 2,
      0,
    );
    expect(ledger.snapshot().byPart.rowState).toBe(expected);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: ids, color: '#ff0000' });
    settle(instance);
    expect(ledger.snapshot().byPart.rowState).toBe(expected);
  });

  it('frames the sets in their colors after the objects of the frames are released and made again', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(200) as never));
    settle(instance);
    const gpu = vi.spyOn(BulkFramesRenderer.prototype, 'drawSets');
    highlightsOf(instance).set({ id: 'a', target: ids, color: '#ff8000' });
    instance.map.render();
    const [renderer] = gpu.mock.contexts as BulkFramesRenderer[];
    const palette = paletteOf(renderer);
    expect(palette.held).toBe(true);
    const writes = palette.writes;
    const ledger = instance.engine.customLayer.getGpuLedger();
    const held = ledger.snapshot().byPart.frames ?? 0;
    expect(held).toBeGreaterThanOrEqual(4 * HIGHLIGHT_CAPACITY);
    // Released as a lost context or a refresh releases them, the sets unchanged
    renderer.releaseAll();
    expect(palette.held).toBe(false);
    instance.map.render();
    expect(palette.held).toBe(true);
    expect(palette.writes).toBe(writes + 1);
    // As much as before: one texture of the colors only
    expect(ledger.snapshot().byPart.frames).toBe(held);
    renderer.releaseAll();
    expect(ledger.snapshot().byPart.frames).toBeUndefined();
    expect(ledger.audit()).toBe(true);
  });

  it('frames the sets in their colors after the GPU side is dropped and built again', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(200) as never));
    settle(instance);
    const gpu = vi.spyOn(BulkFramesRenderer.prototype, 'drawSets');
    highlightsOf(instance).set({ id: 'a', target: ids, color: '#ff8000' });
    instance.map.render();
    const version = instance.engine.highlights.version;
    // As a lost context and its restore, or draw.refresh, drop the renderers and make them again
    instance.engine.customLayer.refresh();
    gpu.mockClear();
    instance.map.render();
    expect(instance.engine.highlights.version).toBe(version);
    const [renderer] = gpu.mock.contexts as BulkFramesRenderer[];
    const palette = paletteOf(renderer);
    expect(palette.held).toBe(true);
    expect(palette.writes).toBe(1);
    const colors = gpu.mock.calls[0][4].colors;
    expect(Array.from(colors.subarray(0, 4))).toEqual([255, 128, 0, 255]);
    // One texture of the colors in the ledger
    const ledger = instance.engine.customLayer.getGpuLedger();
    expect(ledger.audit()).toBe(true);
  });

  it('gives back the texture of the colors once no set and no selection of many is drawn', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(200) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: ids, color: '#ff8000' });
    instance.map.render();
    const ledger = instance.engine.customLayer.getGpuLedger();
    expect(ledger.snapshot().byPart.frames ?? 0).toBeGreaterThanOrEqual(4 * HIGHLIGHT_CAPACITY);
    highlights.remove('a');
    instance.map.render();
    expect(ledger.snapshot().byPart.frames).toBeUndefined();
  });
});

/** The last of the calls of a mock */
function last<T>(calls: readonly T[]): T | undefined {
  return calls[calls.length - 1];
}

describe('the frames of a set turned off and on again', () => {
  function setFrames(instance: Instance, id: string, frames: boolean): void {
    const set = instance.engine.highlights.list().find((each) => each.id === id);
    if (!set) throw new Error(`no set ${id}`);
    instance.engine.highlights.set({ ...set, frames });
  }

  it('draws no frame of its rows while off, its number kept, and its box for one feature', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(200) as never));
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: ids.slice(0, 1), color: '#ff0000' });
    instance.map.render();
    const number = instance.engine.highlights.list()[0].number;
    const gpu = vi.spyOn(BulkFramesRenderer.prototype, 'drawSets');
    const box = vi.spyOn(SelectionUIRenderer.prototype, 'drawSetBox');
    setFrames(instance, 'a', false);
    instance.map.render();
    expect(instance.engine.highlights.list()[0].number).toBe(number);
    expect(numberOf(instance, ids[0])).toBe(0);
    const lit = last(gpu.mock.calls)?.[3];
    expect(lit?.size ?? 0).toBe(0);
    expect(box).toHaveBeenCalledTimes(1);
    gpu.mockClear();
    box.mockClear();
    setFrames(instance, 'a', true);
    instance.map.render();
    expect(numberOf(instance, ids[0])).toBe(number);
    expect(last(gpu.mock.calls)?.[3].size).toBe(1);
    expect(box).not.toHaveBeenCalled();
  });

  it('frames none of its features one at a time while off', () => {
    const instance = instanceOf({ rendering: { cacheGeometry: false } });
    const ids = idsOf(instance.draw.features.createMany(gridPoints(20) as never));
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: ids.slice(0, 5), color: '#ff0000' });
    const one = vi.spyOn(SelectionUIRenderer.prototype, 'drawSetFrames');
    instance.map.render();
    expect(last(one.mock.calls)?.[0]).toHaveLength(5);
    setFrames(instance, 'a', false);
    one.mockClear();
    instance.map.render();
    expect(last(one.mock.calls)?.[0] ?? []).toHaveLength(0);
  });
});
