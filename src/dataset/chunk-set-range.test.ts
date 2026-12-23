// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the origin of the chunks of a dataset, chosen from what the whole frame shows: across
 * the antimeridian the two copies of the world do not have a chunk built again for each, and a
 * chunk settles on an origin near the view in the frames its dataset asks for
 */

import type { ProjectionData } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FEATURE_STYLE_CONFIG } from '../shared/config/feature-style.js';
import type { Feature } from '../shared/types/model.js';
import { displayFeature } from '../test-utils.js';
import { FeatureDrawer } from '../view/renderers/drawer.js';
import type { RetainedRendererSet } from '../view/renderers/retained.js';
import { TerrainContext } from '../view/terrain/context.js';
import { setTerrainCameraMoving } from '../view/terrain/state.js';
import { frameRangeOf, splitLongitudeCopies } from '../view/viewport.js';
import { type DisplayChunk, partitionIntoChunks } from './chunk.js';
import { DisplayChunkSet } from './chunk-set.js';
import { collectFeatures } from './retained.js';

const GLOBE = { minX: -180, minY: -90, maxX: 180, maxY: 90 };

/** The renderers, which keep the origin of every batch built */
function createRenderers() {
  const origins: Array<readonly [number, number]> = [];
  const build = (_items: unknown, options?: { origin?: readonly [number, number] }): object => {
    if (!options?.origin) throw new Error('a batch without an origin');
    origins.push(options.origin);
    return {};
  };
  const none = (): void => {};
  const gl = {
    createBuffer: () => ({}),
    createVertexArray: () => ({}),
    bindBuffer: none,
    bindVertexArray: none,
    enableVertexAttribArray: none,
    vertexAttribPointer: none,
  };
  const renderers = {
    polygon: { buildRetained: build, drawRetained: none, disposeRetained: none },
    line: {
      buildRetainedBatch: (items: unknown, _shape: unknown, options: never) =>
        build(items, options),
      drawRetainedBatch: none,
      disposeRetainedBatch: none,
    },
    point: {
      buildRetained: (items: unknown, _shape: unknown, options: never) => build(items, options),
      drawRetained: none,
      disposeRetained: none,
    },
    styles: new FeatureDrawer({
      gl: gl as never,
      map: {} as never,
      sdfLineRenderer: {} as never,
      pointShapeRenderer: {} as never,
      imageRenderer: {} as never,
      featureStyle: DEFAULT_FEATURE_STYLE_CONFIG,
    }),
    viewport: () => [1_920, 1_080],
  } as unknown as RetainedRendererSet;
  return { renderers, origins };
}

/** What a camera shows */
interface View {
  readonly west: number;
  readonly east: number;
  readonly zoom: number;
}

function about(lng: number, zoom: number): View {
  const half = (1_280 * 360) / (512 * 2 ** zoom);
  return { west: lng - half, east: lng + half, zoom };
}

/** A map that shows one dataset, with a pass for each copy of the world in view */
function mapOf(features: readonly Feature[], { ranged = true, budgetMs = 1_000 } = {}) {
  const { renderers, origins } = createRenderers();
  const terrain = new TerrainContext();
  let asked = false;
  const set = new DisplayChunkSet({
    collector: (rows, options) =>
      collectFeatures(rows.length, (i) => features[rows[i]] as Feature, options),
    drawnRows: () => null,
    externalPointFilter: () => undefined,
    drapedFills: () => false,
    requestRepaint: () => {
      asked = true;
    },
    onInvalidateAll: () => {},
    buildBudgetMs: budgetMs,
    pixelRatio: 1,
  });
  const chunks: DisplayChunk[] = partitionIntoChunks(features);
  set.replace(chunks);
  const frame = ({ west, east, zoom }: View): void => {
    const center = Math.fround((west + east) / 2);
    const range = frameRangeOf({ west, east, south: -1, north: 1 }, center, 0, GLOBE);
    asked = false;
    for (const { minX, maxX } of splitLongitudeCopies(west, east)) {
      set.draw({
        target: { beginFrame: () => {}, processFeature: () => false, endFrame: () => {} },
        renderers,
        terrain,
        projectionData: {} as ProjectionData,
        zoom,
        bounds: { minX, minY: -1, maxX, maxY: 1 },
        ...(ranged ? { range } : {}),
        factors: { scale: 1, opacity: 1 },
      });
    }
  };
  return {
    set,
    chunks,
    origins,
    terrain,
    frame,
    asks: () => asked,
    /** Draws a frame, and then those asked for */
    show: (view: View): void => {
      frame(view);
      for (let frames = 0; asked; frames++) {
        if (frames > 60) throw new Error('frames are asked for without end');
        frame(view);
      }
    },
  };
}

const point = (id: string, lng: number): Feature =>
  displayFeature({ id, type: 'Point', coordinates: [lng, 0] });

const rectangle = (west: number, east: number): [number, number][] => [
  [west, -1],
  [east, -1],
  [east, 1],
  [west, 1],
  [west, -1],
];

/** An area parted at the antimeridian */
const PARTED = displayFeature({
  id: 'parted',
  type: 'MultiPolygon',
  coordinates: [[rectangle(172, 180)], [rectangle(-180, -170)]],
});

/** The views across the antimeridian, the center on either side of it and on the line */
const ACROSS = [180, 180.00004, 179.99996, -180, -179.99996];

describe('the chunks of a dataset across the antimeridian', () => {
  it.each([12, 14, 18])('are not built again once settled, with points at zoom %i', (zoom) => {
    for (const lng of ACROSS) {
      const map = mapOf([point('e', 179.9999), point('w', -179.9998)]);
      expect(map.chunks).toHaveLength(2);
      const view = about(lng, zoom);
      expect(splitLongitudeCopies(view.west, view.east)).toHaveLength(2);
      map.show(view);
      expect(map.origins.length).toBe(2);
      for (let frame = 0; frame < 5; frame++) map.frame(view);
      expect(map.asks()).toBe(false);
      expect(map.origins.length).toBe(2);
    }
  });

  it.each([12, 14, 18])(
    'are not built again once settled, with an area parted there at zoom %i',
    (zoom) => {
      for (const lng of ACROSS) {
        const map = mapOf([PARTED, point('e', 179.9999)]);
        // The area is in a chunk of its own, which both copies draw
        expect(map.chunks.map(({ rows }) => [...rows])).toEqual([[0], [1]]);
        const view = about(lng, zoom);
        map.show(view);
        // The area is built about the center of its extent, then about the view
        expect(map.origins).toHaveLength(3);
        const last = map.origins[2][0];
        expect(Math.abs(Math.abs(last) - 180)).toBeLessThan(view.east - view.west);
        for (let frame = 0; frame < 5; frame++) map.frame(view);
        expect(map.asks()).toBe(false);
        expect(map.origins).toHaveLength(3);
      }
    },
  );
});

describe('a chunk of a dataset whose first origin is far from the view', () => {
  const FAR_APART = [point('a', 100), point('b', 139.7)];

  it.each([
    ['the range of the frame', true],
    ['their box alone', false],
  ])('is built again about the view in the frames asked for, which tell %s', (_name, ranged) => {
    const map = mapOf(FAR_APART, { ranged });
    expect(map.chunks).toHaveLength(1);
    const view = about(139.7, 18);
    map.frame(view);
    expect(map.origins).toEqual([[119.85, 0]]);
    // The build is done, and the frame that moves the origin is asked for
    expect(map.asks()).toBe(true);
    expect(map.set.hasPendingBuild).toBe(true);
    map.show(view);
    expect(map.origins).toHaveLength(2);
    expect(map.origins[1][0]).toBeCloseTo(139.7, 2);
    map.frame(view);
    expect(map.asks()).toBe(false);
    expect(map.origins).toHaveLength(2);
  });

  it('is not built again where the first origin is near enough', () => {
    const map = mapOf(FAR_APART);
    map.frame(about(139.7, 8));
    expect(map.asks()).toBe(false);
    expect(map.origins).toHaveLength(1);
  });

  it('settles about the last view when the view moves while it is built', () => {
    // Polygons are built in bundles of about 2,000 vertices, one a frame without a budget
    const ring = (lng: number): [number, number][] =>
      Array.from({ length: 1_801 }, (_, i) => {
        const angle = ((i % 1_800) * Math.PI) / 900;
        return [lng + Math.cos(angle), Math.sin(angle)];
      });
    const features = [100, 110, 120, 130, 140].map((lng) =>
      displayFeature({ id: `at${lng}`, type: 'Polygon', coordinates: [ring(lng)] }),
    );
    const map = mapOf(features, { budgetMs: 0 });
    expect(map.chunks).toHaveLength(1);
    map.show(about(140, 18));
    expect(map.origins.at(-1)?.[0]).toBeCloseTo(140, 2);

    // A build about 100 degrees starts, and the camera is back before it ends
    const before = map.origins.length;
    map.frame(about(100, 18));
    expect(map.asks()).toBe(true);
    map.show(about(140, 18));
    expect(map.origins.slice(before).some(([lng]) => Math.abs(lng - 100) < 0.01)).toBe(true);
    expect(map.origins.at(-1)?.[0]).toBeCloseTo(140, 2);
    const settled = map.origins.length;
    map.frame(about(140, 18));
    expect(map.asks()).toBe(false);
    expect(map.origins).toHaveLength(settled);
  });

  it('waits for the camera over a terrain, and settles once it stops', () => {
    const map = mapOf(FAR_APART);
    map.show(about(100, 18));
    const before = map.origins.length;
    setTerrainCameraMoving(map.terrain, true);
    map.frame(about(120, 18));
    map.frame(about(139.7, 18));
    expect(map.asks()).toBe(true);
    expect(map.origins).toHaveLength(before);
    setTerrainCameraMoving(map.terrain, false);
    map.show(about(139.7, 18));
    expect(map.origins).toHaveLength(before + 1);
    expect(map.origins.at(-1)?.[0]).toBeCloseTo(139.7, 2);
  });
});
