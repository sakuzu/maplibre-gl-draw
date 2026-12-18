// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The centers of the Circles the chunks of rows hold on the GPU, for the program of the rows to
 * place the ring of a Circle of a set of motion about its center moved
 *
 * A Circle is packed as its ring and one more coordinate, its center, in the texture of the
 * coordinates of its chunk (8 bytes); the style of its row holds the number of that coordinate plus
 * 1. A chunk without a Circle holds no center and keeps none. The centers add no object to the
 * GPU: they are given back with the texture of the coordinates of their chunk, when the instance is
 * destroyed, when the layer is deleted, when the style is swapped and when the context is lost.
 * What the chunks of Circles hold more than the chunks of the same rings as polygons is the
 * texture of their coordinates grown by one coordinate per Circle (at most a line of the texture
 * more per chunk, the texture rounded up to whole lines).
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import { generateCirclePolygon } from '../../geometry/circle.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { createStore } from '../../store/built-in/create-store.js';
import { createCountingGL, createDrawingMapStub } from '../../test-utils.js';
import { textureBytes } from '../gpu-ledger.js';
import {
  ROWS_COORD_WIDTH,
  ROWS_ROW_STYLE_FLOATS,
  type RowsChunkData,
} from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer, textureSizeOf } from '../renderers/rows/rows-renderer.js';

/** A GL that keeps the objects it made and not yet deleted, and can lose its context */
function trackingGL() {
  const counting = createCountingGL();
  const live = new Set<object>();
  const state = { lost: false };
  const gl = new Proxy(counting.gl as object, {
    get(target, prop) {
      const value = Reflect.get(target, prop) as unknown;
      if (typeof prop !== 'string' || typeof value !== 'function') return value;
      if (prop === 'isContextLost') return () => state.lost;
      if (prop === 'getError') return () => Reflect.get(target, 'NO_ERROR');
      if (prop.startsWith('create')) {
        return (...args: unknown[]) => {
          if (state.lost) return null;
          const made = (value as (...a: unknown[]) => unknown)(...args);
          if (made && typeof made === 'object') live.add(made);
          return made;
        };
      }
      if (prop.startsWith('delete')) {
        return (object: unknown) => {
          if (object && typeof object === 'object') live.delete(object);
          return (value as (...a: unknown[]) => unknown)(object);
        };
      }
      return value;
    },
  }) as WebGL2RenderingContext;
  return { gl, live, state };
}

/** An instance on a tracking GL, with the events of the canvas, and the objects of its rows */
function trackedInstance() {
  const tracking = trackingGL();
  const map = createDrawingMapStub(tracking.gl);
  const listeners = new Map<string, Set<() => void>>();
  const target = map.canvas as unknown as {
    addEventListener: (type: string, fn: () => void) => void;
    removeEventListener: (type: string, fn: () => void) => void;
  };
  const add = target.addEventListener;
  const remove = target.removeEventListener;
  target.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)?.add(fn);
    add(type, fn);
  };
  target.removeEventListener = (type, fn) => {
    listeners.get(type)?.delete(fn);
    remove(type, fn);
  };
  const fire = (type: string): void => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn();
  };
  const store = createStore();
  const drawOptions = { store, rendering: { timeSlicing: false } };
  checkDrawOptions(drawOptions);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(drawOptions, () => false),
    {
      deferDefaultMode: true,
    },
  );
  const draw = createDrawOnEngine(engine, drawOptions);
  engine.enterDefaultMode();
  const ledger = engine.customLayer.getGpuLedger();
  const rows = new Set<object>();
  const record = ledger.record.bind(ledger);
  vi.spyOn(ledger, 'record').mockImplementation((object, holder, kind, bytes) => {
    if (object && holder === 'rows') rows.add(object as object);
    record(object, holder, kind, bytes);
  });
  return { ...tracking, map, fire, draw, engine, ledger, rows };
}

type Instance = ReturnType<typeof trackedInstance>;

const instances: Instance[] = [];

/** An instance destroyed at the end of the test */
function tracked(): Instance {
  const instance = trackedInstance();
  instances.push(instance);
  return instance;
}

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.map.triggerRepaint?.();
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** A chunk written to the GPU: its packed arrays, and what it keeps of them */
interface Uploaded {
  packed: RowsChunkData;
  kept: RowsChunk['data'];
}

/** The packed arrays of every chunk as it is written to the GPU */
function watchUploads(): Uploaded[] {
  const uploaded: Uploaded[] = [];
  const proto = RowsRenderer.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const upload = proto.uploadChunk;
  vi.spyOn(proto, 'uploadChunk').mockImplementation(function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    if (chunk.packed && !chunk.disposed) uploaded.push({ packed: chunk.packed, kept: chunk.data });
    return upload.apply(this, args);
  });
  return uploaded;
}

const RADIUS = 300;
const RADIUS_KEY = `${DRAW_PROPERTY_PREFIX}radiusMeters`;

/** The centers of a grid of `count` Circles about the place the map stub shows */
function centers(count: number): Array<[number, number]> {
  const side = Math.ceil(Math.sqrt(count));
  return Array.from({ length: count }, (_, i): [number, number] => [
    -0.5 + (i % side) * 0.01,
    -0.5 + Math.floor(i / side) * 0.01,
  ]);
}

/** Circles in a layer of their own, with the ids given (random without): the id of the layer */
function addCircles(instance: Instance, count: number, idOf?: (i: number) => string): string {
  const made = instance.draw.layers.create({ name: 'circles' }) as unknown as
    | { id: string }
    | string;
  const layerId = typeof made === 'string' ? made : made.id;
  instance.draw.features.createMany(
    centers(count).map((coordinates, i) => ({
      ...(idOf && { id: idOf(i) }),
      type: 'Circle',
      layerId,
      geometry: { type: 'Point', coordinates },
      properties: { [RADIUS_KEY]: RADIUS },
    })) as never,
  );
  return layerId;
}

/** The same rings as polygons in a layer of their own, with the ids given (random without) */
function addRings(instance: Instance, count: number, idOf?: (i: number) => string): void {
  const made = instance.draw.layers.create({ name: 'rings' }) as unknown as { id: string } | string;
  const layerId = typeof made === 'string' ? made : made.id;
  instance.draw.features.createMany(
    centers(count).map((center, i) => ({
      ...(idOf && { id: idOf(i) }),
      type: 'Polygon',
      layerId,
      geometry: { type: 'Polygon', coordinates: [generateCirclePolygon(center, RADIUS)] },
    })) as never,
  );
}

/** The bytes of the texture of the coordinates of a chunk of `count` coordinates */
function coordBytes(count: number): number {
  const { width, height } = textureSizeOf(count, ROWS_COORD_WIDTH);
  return textureBytes(width, height, 8);
}

/** The rows of the chunks of the rows held on the GPU, and whether the instance holds them */
function expectRowsHeld(instance: Instance, held: boolean): void {
  expect(instance.rows.size).toBeGreaterThan(0);
  const wrong: string[] = [];
  for (const object of instance.rows) {
    const kept = instance.ledger.holds(object as never);
    if (kept && !held) wrong.push('held');
    if (kept && !instance.live.has(object)) wrong.push('held but deleted');
    if (!kept && instance.live.has(object)) wrong.push('alive but not held');
  }
  expect(wrong).toEqual([]);
  expect(instance.ledger.audit()).toBe(true);
}

const COUNT = 500;

describe('the centers of the Circles the chunks of rows hold', () => {
  it('are one coordinate per Circle, the style of its row naming it, in chunks of Circles only', () => {
    const uploads = watchUploads();
    const instance = tracked();
    addCircles(instance, COUNT);
    addRings(instance, COUNT);
    settle(instance);
    const withCenters = uploads.filter(({ kept }) => kept.centers);
    const without = uploads.filter(({ kept }) => !kept.centers);
    expect(withCenters.length).toBeGreaterThan(0);
    expect(without.length).toBeGreaterThan(0);
    const places = centers(COUNT);
    let circles = 0;
    for (const { packed: data, kept } of withCenters) {
      const held = kept.centers as Float32Array;
      for (let row = 0; row < data.rows; row++) {
        const number = held[row] as number;
        // The style of the row as written names the center
        expect(data.rowStyles[row * ROWS_ROW_STYLE_FLOATS + 3]).toBe(number);
        if (number === 0) continue;
        circles++;
        const index = number - 1;
        expect(index).toBeLessThan(data.coordCount);
        const x = (data.coords[index * 2] as number) + data.origin[0];
        const y = (data.coords[index * 2 + 1] as number) + data.origin[1];
        const near = places.some(([cx, cy]) => Math.abs(cx - x) < 1e-6 && Math.abs(cy - y) < 1e-6);
        expect(near, `center ${x}, ${y}`).toBe(true);
      }
    }
    expect(circles).toBe(COUNT);
    // The chunks of polygons hold none: no style of a row names a coordinate
    for (const { packed: data } of without) {
      for (let row = 0; row < data.rows; row++) {
        expect(data.rowStyles[row * ROWS_ROW_STYLE_FLOATS + 3]).toBe(0);
      }
    }
  });

  it('hold at most 8 bytes per Circle more than the same rings as polygons, the texture rounded up', () => {
    // The same ids for both: the rows are cut into row groups by their ids, so random ids would
    // cut the Circles and the rings into other chunks
    const idOf = (i: number) => `f${i}`;
    const measure = (circles: boolean) => {
      const uploads = watchUploads();
      const instance = tracked();
      if (circles) addCircles(instance, COUNT, idOf);
      else addRings(instance, COUNT, idOf);
      settle(instance);
      const bytes = instance.ledger.snapshot().rowBytes;
      const chunks = uploads.map(({ packed, kept }) => ({
        coords: packed.coordCount,
        centers: kept.centers ? kept.centers.filter((n) => n > 0).length : 0,
      }));
      vi.restoreAllMocks();
      return { bytes, chunks };
    };
    const rings = measure(false);
    const circles = measure(true);
    expect(circles.chunks.length).toBe(rings.chunks.length);
    const more = circles.bytes - rings.bytes;
    // The texture of the coordinates of each chunk grown by its centers, and nothing else
    let grown = 0;
    let lines = 0;
    for (const { coords, centers: held } of circles.chunks) {
      expect(held).toBeGreaterThan(0);
      grown += coordBytes(coords) - coordBytes(coords - held);
      lines += textureSizeOf(coords, ROWS_COORD_WIDTH).width * 8;
    }
    expect(more).toBe(grown);
    expect(more).toBeLessThanOrEqual(8 * COUNT + lines);
  });

  it('are kept by a write of the style of a Circle, and moved by a write of its center', () => {
    const instance = tracked();
    addCircles(instance, COUNT);
    settle(instance);
    const proto = RowsRenderer.prototype as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const writeTexel = proto.writeTexel;
    const written: Array<{ chunk: RowsChunk; target: string; texel: number; values: number[] }> =
      [];
    vi.spyOn(proto, 'writeTexel').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const [chunk, target, texel, source, at = 0] = args as [
        RowsChunk,
        string,
        number,
        ArrayLike<number>,
        number,
      ];
      const floats = target === 'coords' ? 2 : 4;
      written.push({
        chunk,
        target,
        texel,
        values: Array.from({ length: floats }, (_, k) => source[at + k] as number),
      });
      return writeTexel.apply(this, args);
    });
    const ids = instance.draw.features.list().map((feature) => feature.id);
    const styleOf = (from: number) =>
      written.slice(from).filter(({ target }) => target === 'rowStyles');
    // The style only: the style of the row names the center still
    instance.draw.features.update(ids[3] as string, { style: { fillColor: '#ff0000' } } as never);
    settle(instance);
    const styled = styleOf(0);
    expect(styled.length).toBeGreaterThan(0);
    for (const { chunk, texel, values } of styled) {
      expect(values[3]).toBeGreaterThan(0);
      expect(values[3]).toBe(chunk.data.centers?.[texel]);
    }
    // The center moved: the row packed again into its place, its center written where the style
    // of the row names it
    const from = written.length;
    const to: [number, number] = [0.31, 0.27];
    instance.draw.features.update(
      ids[5] as string,
      {
        geometry: { type: 'Point', coordinates: to },
      } as never,
    );
    settle(instance);
    const moved = styleOf(from);
    expect(moved.length).toBeGreaterThan(0);
    for (const { chunk, texel, values } of moved) {
      const number = values[3] as number;
      expect(number).toBe(chunk.data.centers?.[texel]);
      const center = written
        .slice(from)
        .find(
          (each) => each.chunk === chunk && each.target === 'coords' && each.texel === number - 1,
        );
      if (!center) throw new Error(`no center written for the row ${texel}`);
      const [x, y] = center.values as [number, number];
      expect(x + chunk.data.origin[0]).toBeCloseTo(to[0], 6);
      expect(y + chunk.data.origin[1]).toBeCloseTo(to[1], 6);
    }
  });

  it('are given back when the instance is destroyed', () => {
    const instance = tracked();
    addCircles(instance, COUNT);
    settle(instance);
    expect(instance.ledger.snapshot().rowBytes).toBeGreaterThan(0);
    expectRowsHeld(instance, true);
    instance.draw.destroy();
    expectRowsHeld(instance, false);
    expect(instance.ledger.snapshot().rowBytes).toBe(0);
  });

  it('are given back when the layer of the Circles is deleted', async () => {
    const instance = tracked();
    settle(instance);
    const before = instance.ledger.snapshot().rowBytes;
    const layerId = addCircles(instance, COUNT);
    settle(instance);
    expect(instance.ledger.snapshot().rowBytes).toBeGreaterThan(before);
    await instance.draw.layers.delete(layerId);
    settle(instance);
    expect(instance.ledger.snapshot().rowBytes).toBe(before);
    expectRowsHeld(instance, true);
  });

  it('are given back when the style is swapped, and held again when the layers come back', () => {
    const instance = tracked();
    addCircles(instance, COUNT);
    settle(instance);
    const held = instance.ledger.snapshot().rowBytes;
    const layers = instance.engine.customLayer.getSlotLayers();
    const stub = instance.map.map as unknown as {
      removeLayer: (id: string) => void;
      addLayer: (layer: unknown) => void;
    };
    for (const layer of layers) stub.removeLayer(layer.id);
    expectRowsHeld(instance, false);
    expect(instance.ledger.snapshot().rowBytes).toBe(0);
    for (const layer of layers) stub.addLayer(layer);
    settle(instance);
    expect(instance.ledger.snapshot().rowBytes).toBe(held);
    expect(instance.ledger.audit()).toBe(true);
  });

  it('are given back when the context is lost, and held again when it comes back', () => {
    const instance = tracked();
    addCircles(instance, COUNT);
    settle(instance);
    const held = instance.ledger.snapshot().rowBytes;
    instance.state.lost = true;
    instance.fire('webglcontextlost');
    for (const object of instance.rows) expect(instance.ledger.holds(object as never)).toBe(false);
    expect(instance.ledger.snapshot().rowBytes).toBe(0);
    instance.state.lost = false;
    instance.fire('webglcontextrestored');
    settle(instance);
    expect(instance.ledger.snapshot().rowBytes).toBe(held);
    expect(instance.ledger.audit()).toBe(true);
  });
});
