// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of the sets of features framed in a color, drawn one at a time on the terrain and on
 * two copies of the world
 *
 * On the terrain, the images the drape draws are framed from their features once each, and count
 * toward the number the sets hold. Across the antimeridian, each copy frames the features in its
 * range; without the drawing of the rows, the features framed over both copies are at most the
 * number the sets hold.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { createHighlights } from '../../api/impl/highlights.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import type { DrawOptions } from '../../api/options.js';
import { createStore } from '../../store/built-in/create-store.js';
import { createCountingGL, createDrawingMapStub } from '../../test-utils.js';
import { getTerrainDrapeDebug } from '../terrain/state.js';
import { getViewportCopies } from '../viewport.js';
import { SelectionUIRenderer } from './selection-ui/renderer.js';

/** An instance on the counting GL, whose allocations succeed (the drape checks them) */
function trackedInstance(options: Partial<DrawOptions> = {}) {
  const counting = createCountingGL();
  const gl = new Proxy(counting.gl as object, {
    get(target, prop) {
      if (prop === 'getError') return () => Reflect.get(target, 'NO_ERROR');
      return Reflect.get(target, prop);
    },
  }) as WebGL2RenderingContext;
  const map = createDrawingMapStub(gl);
  const drawOptions = { ...options, store: createStore() } as DrawOptions;
  checkDrawOptions(drawOptions);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(drawOptions, () => false),
    { deferDefaultMode: true },
  );
  const draw = createDrawOnEngine(engine, drawOptions);
  engine.enterDefaultMode();
  const highlights = createHighlights(engine.highlights, { store: engine.context.store });
  return { map, draw, engine, highlights };
}

type Instance = ReturnType<typeof trackedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
});

function instanceOf(options: Partial<DrawOptions> = {}): Instance {
  const instance = trackedInstance(options);
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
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

/** The terrain of the map stub: four DEM tiles over the area it shows */
function putTerrain(instance: Instance): void {
  const keys = ['7/63/63', '7/64/63', '7/63/64', '7/64/64'];
  Object.assign(instance.map.map as object, {
    terrain: {
      exaggeration: 1,
      meshSize: 32,
      tileManager: {
        getRenderableTiles: () =>
          keys.map((key) => {
            const [z, x, y] = key.split('/').map(Number);
            return { tileID: { canonical: { x, y, z }, key, wrap: 0 } };
          }),
      },
      getTerrainData: (tileID: { key: string }) => ({
        texture: { id: tileID.key },
        u_terrain_matrix: new Float64Array(16).fill(1),
        u_terrain_unpack: [6553.6, 25.6, 0.1, 10000],
        u_terrain_dim: 512,
      }),
    },
    queryTerrainElevation: ([lng, lat]: [number, number]) => 100 + 40 * lng + 25 * lat,
    getZoom: () => 13,
  });
}

/** Puts the view of an instance across the antimeridian */
function putAcross(instance: Instance): void {
  Object.assign(instance.map.map as object, {
    getCenter: () => ({ lng: 180, lat: 0 }),
    getBounds: () => boundsOf(178, -3, 182, 3),
  });
}

/** An image at a place */
function imageAt(at: [number, number]) {
  return {
    type: 'Image',
    geometry: { type: 'Point', coordinates: at },
    properties: {
      'maplibre-gl-draw:imageWidth': 200,
      'maplibre-gl-draw:imageHeight': 100,
      'maplibre-gl-draw:createdZoom': 8,
    },
  };
}

/** Points on each side of the antimeridian, in the view across it */
function pointsAcross(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const offset = 0.1 + (i >> 1) * 0.05;
    const lng = i % 2 === 0 ? 180 - offset : -180 + offset;
    return { type: 'Point', geometry: { type: 'Point', coordinates: [lng, (i % 5) * 0.2] } };
  });
}

/** The IDs framed one at a time by each call in a frame drawn */
function framedIn(instance: Instance): string[][] {
  const one = vi.spyOn(SelectionUIRenderer.prototype, 'drawSetFrames');
  instance.map.render();
  const calls = one.mock.calls.map(([entries]) => entries.map((entry) => entry.feature.id));
  one.mockRestore();
  return calls;
}

describe('the frames of the sets drawn one at a time', () => {
  it('frame the images the drape draws on the terrain once each, counted toward the number', () => {
    const instance = instanceOf();
    putTerrain(instance);
    const { draw } = instance;
    draw.features.createMany([
      ...Array.from({ length: 20 }, (_, i) => ({
        type: 'Point',
        geometry: { type: 'Point', coordinates: [i * 0.01, 0] },
      })),
      {
        type: 'Polygon',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-0.2, -0.2],
              [0.2, -0.2],
              [0.2, 0.2],
              [-0.2, -0.2],
            ],
          ],
        },
      },
    ] as never);
    const images = idsOf(
      draw.features.createMany(
        Array.from({ length: 6 }, (_, i) => imageAt([0.1 + i * 0.05, 0.05])) as never,
      ),
    );
    settle(instance);
    expect(getTerrainDrapeDebug(instance.engine.customLayer.getTerrainContext()).used).toBe(true);
    instance.highlights.set({ id: 'a', target: images, color: '#ff0000' });
    const [all] = framedIn(instance);
    expect([...all].sort()).toEqual([...images].sort());
    instance.engine.highlights.framesOneAtATime = 4;
    const [some] = framedIn(instance);
    expect(some).toHaveLength(4);
    expect(new Set(some).size).toBe(4);
    for (const id of some) expect(images).toContain(id);
  });

  it('frame on each of two copies the features in its range, each once', () => {
    const instance = instanceOf();
    putAcross(instance);
    const ids = idsOf(instance.draw.features.createMany(pointsAcross(20) as never));
    const images = idsOf(
      instance.draw.features.createMany([imageAt([179.5, 0.5]), imageAt([-179.5, 0.5])] as never),
    );
    settle(instance);
    expect(getViewportCopies(instance.engine.map, 2)).toHaveLength(2);
    instance.highlights.set({ id: 'a', target: [...ids, ...images], color: '#ff0000' });
    const copies = framedIn(instance);
    expect(copies).toHaveLength(2);
    // Each image on the copy of its side only
    expect(copies.map((each) => each.length)).toEqual([1, 1]);
    expect(copies.flat().sort()).toEqual([...images].sort());
  });

  it('frame over both copies at most the number, without the drawing of the rows', () => {
    const instance = instanceOf({ rendering: { cacheGeometry: false } });
    expect(instance.engine.customLayer.getTableRenderer()).toBeNull();
    putAcross(instance);
    const ids = idsOf(instance.draw.features.createMany(pointsAcross(20) as never));
    settle(instance);
    instance.highlights.set({ id: 'a', target: ids, color: '#ff0000' });
    const all = framedIn(instance);
    expect(all).toHaveLength(2);
    for (const each of all) expect(each.length).toBeGreaterThan(0);
    expect(all.flat().sort()).toEqual([...ids].sort());
    instance.engine.highlights.framesOneAtATime = 5;
    const some = framedIn(instance);
    expect(some).toHaveLength(2);
    expect(some.flat()).toHaveLength(5);
    expect(new Set(some.flat()).size).toBe(5);
  });
});
