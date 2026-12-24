// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures the points of a dataset are drawn with (`pointPictures`), on the GL that counts its
 * calls: when a row is asked for its picture, when the places are asked for, what is drawn while a
 * picture or its source is not there, and what is on the GPU. The pixels are in
 * `view/renderers/rows/rows-pictures.test.ts` and `e2e/dataset-order.e2e.test.ts`
 */

import type { ProjectionData } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FEATURE_STYLE_CONFIG } from '../shared/config/feature-style.js';
import { SELECTION_HIGHLIGHT_COLOR } from '../shared/config/selection-highlight.js';
import type { Feature } from '../shared/types/model.js';
import { createCountingGL } from '../test-utils.js';
import { GpuLedger } from '../view/gpu-ledger.js';
import { FeatureDrawer } from '../view/renderers/drawer.js';
import type { PointShape } from '../view/renderers/point/point-shape.js';
import type { RetainedRendererSet } from '../view/renderers/retained.js';
import type { DrawnPictures } from '../view/renderers/rows/rows-pictures.js';
import { type RowsChunk, RowsRenderer } from '../view/renderers/rows/rows-renderer.js';
import { createChunkBuildBudget } from '../view/retained/chunk-scheduler.js';
import { TerrainContext } from '../view/terrain/context.js';
import { INACTIVE_TERRAIN_STATE, setTerrainRenderState } from '../view/terrain/state.js';
import { DatasetImpl } from './dataset.js';
import type {
  DatasetOptions,
  DatasetPass,
  DatasetPointPictures,
  DatasetRow,
  PointPictureRequest,
  PointPictureResult,
} from './types.js';

const PROJECTION = {
  mainMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  tileMercatorCoords: [0, 0, 1, 1],
  clippingPlane: [0, 0, 0, 0],
  projectionTransition: 0,
  fallbackMatrix: new Float32Array(16),
} as unknown as ProjectionData;

const BOUNDS = { minX: -10, minY: -10, maxX: 10, maxY: 10 };

const point = (id: string, picture?: string, style?: Feature['style']): DatasetRow => ({
  type: 'Feature',
  id,
  geometry: { type: 'Point', coordinates: [0, 0] },
  properties: { picture },
  style,
});
const line = (id: string): DatasetRow => ({
  type: 'Feature',
  id,
  geometry: {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [1, 1],
    ],
  },
  properties: {},
});

/** One draw of a chunk: its rows, and the picture its instances have, drawn or not */
interface Drawn {
  chunk: RowsChunk;
  rows: string;
  /** The atlas and the places (u0 and the width by the height of each picture; null for none) */
  pictures: { atlas: unknown; places: number[][] } | null;
}

function scene({ shape = 'circle' as PointShape, oneDraw = true } = {}) {
  const { gl } = createCountingGL();
  const ledger = new GpuLedger();
  const terrain = new TerrainContext();
  const rows = new RowsRenderer(gl, ledger, terrain);
  if (oneDraw) rows.ensureShader({ variantName: 'mercator', vertexShaderPrelude: '', define: '' });
  const before = ledger.snapshot();
  const drawn: Drawn[] = [];
  const ones: Feature[] = [];
  /** What is drawn, in order: the chunks by their rows, and the rows drawn at once by their ids */
  const order: string[] = [];
  const drawRange = rows.drawRange.bind(rows);
  vi.spyOn(rows, 'drawRange').mockImplementation((chunk, from, to, ...rest) => {
    if (!drawRange(chunk, from, to, ...rest)) return false;
    const pictures = rest.at(-1) as DrawnPictures | null;
    const values = pictures && (Reflect.get(pictures, 'values') as Float32Array);
    const { rowBase } = chunk.data;
    drawn.push({
      chunk,
      rows: `${rowBase + from}-${rowBase + to}`,
      pictures:
        pictures && values && chunk.data.pictures
          ? {
              atlas: pictures.atlas,
              places: Array.from(chunk.data.pictures.numbers, (n) => [
                values[(n - 1) * 8],
                values[(n - 1) * 8 + 4],
              ]),
            }
          : null,
    });
    order.push(`rows ${rowBase + from}-${rowBase + to}`);
    return true;
  });
  const { point: pointDefaults } = DEFAULT_FEATURE_STYLE_CONFIG;
  const none = { drawRetained: () => {}, disposeRetained: () => {} };
  const renderers = {
    styles: new FeatureDrawer({
      gl,
      map: {} as never,
      sdfLineRenderer: {} as never,
      pointShapeRenderer: {} as never,
      imageRenderer: {} as never,
      featureStyle: {
        ...DEFAULT_FEATURE_STYLE_CONFIG,
        point: { ...pointDefaults, point: { ...pointDefaults.point, shape } },
      },
    }),
    point: { ...none, buildRetained: () => ({}) },
    line: {
      buildRetainedBatch: () => ({}),
      drawRetainedBatch: () => {},
      disposeRetainedBatch: () => {},
    },
    polygon: { ...none, buildRetained: () => ({}) },
    viewport: () => [800, 600],
  } as unknown as RetainedRendererSet;
  const target: DatasetPass['target'] = {
    beginFrame: () => {},
    processFeature: (feature) => {
      ones.push(feature);
      order.push(
        `${feature.style?.pointColor === SELECTION_HIGHLIGHT_COLOR ? 'halo' : 'one'} ${feature.id}`,
      );
      return true;
    },
    endFrame: () => {},
    getRetainedRenderers: () => renderers,
    getTerrain: () => terrain,
  };

  const add = (options: Partial<DatasetOptions> & { rows: DatasetRow[] }): DatasetImpl =>
    new DatasetImpl(
      { id: 'data', ...options },
      {
        requestRepaint: () => {},
        providerDebounceMs: 0,
        onRemove: () => {},
        getViewportState: () => ({ bounds: BOUNDS, zoom: 4 }),
        getPitchZoomDrop: () => 0,
        getZoom: () => 4,
        pixelRatio: 2,
      },
    );

  /** Draws one frame of datasets, and gives what it drew of the rows */
  const frame = (datasets: readonly DatasetImpl[], { settled = true, ms = Infinity } = {}) => {
    drawn.length = 0;
    ones.length = 0;
    order.length = 0;
    rows.flushUploads();
    const budget = createChunkBuildBudget(ms);
    for (const dataset of datasets) {
      dataset.beginFrame({ gl, ledger, rows, zoom: 4, settled }, budget);
    }
    const pass: DatasetPass = {
      target,
      projectionData: PROJECTION,
      bounds: BOUNDS,
      surface: { kind: terrain.renderState.active ? 'terrain' : 'flat', draped: false },
    };
    for (const dataset of datasets) dataset.draw(pass, BOUNDS);
    return [...drawn];
  };
  const held = () => {
    const now = ledger.snapshot();
    return { bytes: now.bytes - before.bytes, objects: now.objects - before.objects };
  };
  return { gl, add, frame, order, ones, held, terrain };
}

/** Pictures named by the property `picture` of the rows, all of them in an atlas */
function picturesIn(atlas: WebGLTexture, u0 = 0.25) {
  const requests: PointPictureRequest[] = [];
  const asked: string[] = [];
  /** The width by the height of each picture (0: not there yet), and its u0 */
  const state = { u0, aspect: 1 };
  const resolve = (request: PointPictureRequest): PointPictureResult | null => {
    requests.push(request);
    const places = request.pictures.flatMap(() => [state.u0, 0, 1, 1, state.aspect]);
    return { texture: atlas, places: Float32Array.from(places) };
  };
  const given: DatasetPointPictures = {
    pictureOf: (row) => {
      asked.push(row.id);
      return (row.properties?.picture as string | undefined) ?? null;
    },
    source: { resolve },
  };
  return { given, requests, asked, state };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the pictures of the points of a dataset', () => {
  it('are asked for once a draw, by name, with the largest height they are drawn at', () => {
    const { gl, add, frame } = scene();
    const { given, requests } = picturesIn({});
    const dataset = add({
      rows: [
        point('a', 'star', { pointRadius: 4 }),
        line('b'),
        point('c', 'star', { pointRadius: 10 }),
        point('d', 'moon', { pointRadius: 5 }),
        point('e'),
      ],
      pointPictures: given,
      zoomScale: () => ({ scale: 2, opacity: 1 }),
    });
    const [drawn] = frame([dataset], { settled: true });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.gl).toBe(gl);
    expect([request.pixelRatio, request.settled]).toEqual([2, true]);
    expect(request.pictures).toEqual(['star', 'moon']);
    // Twice the radius, by the factor of the zoom
    expect([...request.heights]).toEqual([40, 20]);
    expect(drawn.pictures?.places).toEqual([
      [0.25, 1],
      [0.25, 1],
    ]);
    // Asked on every draw, so that the source keeps what is on screen
    frame([dataset], { settled: false });
    expect(requests).toHaveLength(2);
    expect(requests[1].settled).toBe(false);
  });

  it('arrive, and move in the atlas, without a chunk built again', () => {
    const { add, frame } = scene();
    const { given, state } = picturesIn({});
    state.aspect = 0;
    const dataset = add({ rows: [point('a', 'star')], pointPictures: given });
    const [waiting] = frame([dataset]);
    expect(waiting.pictures?.places).toEqual([[0.25, 0]]);
    state.aspect = 1.5;
    const [there] = frame([dataset]);
    expect(there.pictures?.places).toEqual([[0.25, 1.5]]);
    state.u0 = 0.5;
    const [moved] = frame([dataset]);
    expect(moved.pictures?.places).toEqual([[0.5, 1.5]]);
    expect(there.chunk).toBe(waiting.chunk);
    expect(moved.chunk).toBe(waiting.chunk);
  });

  it('are not asked for again of a row until its look or its pictures change', () => {
    const { add, frame, terrain } = scene();
    const { given, asked } = picturesIn({});
    const dataset = add({
      rows: [point('a', 'star'), line('b'), point('c')],
      pointPictures: given,
    });
    frame([dataset]);
    // The points only
    expect(asked).toEqual(['a', 'c']);
    // Packed again for a terrain, and for another one
    for (const generation of [1, 2]) {
      setTerrainRenderState(terrain, {
        ...INACTIVE_TERRAIN_STATE,
        active: true,
        stepGrid: 0.01,
        stepMeters: 400_000,
        generation,
      });
      frame([dataset]);
      frame([dataset]);
    }
    setTerrainRenderState(terrain, INACTIVE_TERRAIN_STATE);
    frame([dataset]);
    expect(asked).toEqual(['a', 'c']);
    const changes = [
      () => dataset.setBaseStyle({ point: { pointRadius: 9 } }),
      () => dataset.setStyleRule(undefined),
      () => dataset.setPointPictures(given),
      () => dataset.setRows([point('a', 'star'), point('c')]),
    ];
    for (const change of changes) {
      asked.length = 0;
      change();
      frame([dataset]);
      expect(asked).toEqual(['a', 'c']);
    }
  });

  it('are asked for with the look of the row', () => {
    const { add, frame } = scene();
    const seen: unknown[] = [];
    const dataset = add({
      rows: [point('a', 'star')],
      baseStyle: { point: { pointRadius: 9 } },
      pointPictures: {
        pictureOf: (row) => {
          seen.push(row.style?.pointRadius);
          return null;
        },
        source: { resolve: () => null },
      },
    });
    frame([dataset]);
    expect(seen).toEqual([9]);
  });

  it('of one dataset change without a chunk of another built again', () => {
    const { add, frame } = scene();
    const { given, asked } = picturesIn({});
    const one = add({ id: 'one', rows: [point('a', 'star')], pointPictures: given });
    const two = add({ id: 'two', rows: [point('b', 'star')], pointPictures: given });
    const [, before] = frame([one, two]);
    asked.length = 0;
    one.setBaseStyle({ point: { pointRadius: 9 } });
    const [, after] = frame([one, two]);
    expect(after.chunk).toBe(before.chunk);
    expect(asked).toEqual(['a']);
  });

  it('go at once with their source, while the chunk before is drawn', () => {
    const { add, frame } = scene();
    const first = { name: 'first' };
    const second = { name: 'second' };
    const dataset = add({
      rows: [point('a', 'star')],
      pointPictures: picturesIn(first).given,
    });
    const [before] = frame([dataset]);
    expect(before.pictures?.atlas).toBe(first);

    // Another source: the numbers of the chunk before name the same pictures in it
    dataset.setPointPictures(picturesIn(second, 0.75).given);
    const [replaced] = frame([dataset], { settled: false });
    expect(replaced.chunk).toBe(before.chunk);
    expect(replaced.pictures).toEqual({ atlas: second, places: [[0.75, 1]] });

    // None: the atlas may be deleted by now
    dataset.setPointPictures(undefined);
    const [removed] = frame([dataset], { settled: false });
    expect(removed.chunk).toBe(before.chunk);
    expect(removed.pictures).toBeNull();
    const [built] = frame([dataset]);
    expect(built.chunk).not.toBe(before.chunk);
    expect(built.chunk.data.pictures).toBeFalsy();
  });

  it('that move in the atlas move in the chunk before too, while the next is built', () => {
    const { add, frame } = scene();
    const { given, state } = picturesIn({});
    const dataset = add({ rows: [point('a', 'star')], pointPictures: given });
    const [before] = frame([dataset]);
    dataset.setBaseStyle({ point: { pointRadius: 9 } });
    state.u0 = 0.5;
    const [giving] = frame([dataset], { settled: false });
    expect(giving.chunk).toBe(before.chunk);
    expect(giving.pictures?.places).toEqual([[0.5, 1]]);
    const [built] = frame([dataset]);
    expect(built.chunk).not.toBe(before.chunk);
    expect(built.pictures?.places).toEqual([[0.5, 1]]);
  });

  it('forget the places in an atlas that is gone', () => {
    const { add, frame } = scene();
    const { given } = picturesIn({});
    let there = true;
    const { resolve } = given.source;
    const source = { resolve: (r: PointPictureRequest) => (there ? resolve(r) : null) };
    const dataset = add({ rows: [point('a', 'star')], pointPictures: { ...given, source } });
    expect(frame([dataset])[0].pictures).not.toBeNull();
    there = false;
    expect(frame([dataset])[0].pictures).toBeNull();
  });

  it('are drawn for the points of the shape of an extension too, in the order of the rows', () => {
    const { add, frame, order } = scene({ shape: 'icon' });
    const { given } = picturesIn({});
    const dataset = add({
      rows: [line('a'), point('b', 'star'), point('c'), line('d')],
      pointPictures: given,
    });
    frame([dataset]);
    expect(order).toEqual(['rows 0-2', 'one c', 'rows 3-4']);
  });

  it('are the pictures of the rows whatever the external renderer takes', () => {
    const { add, frame, order } = scene();
    const { given } = picturesIn({});
    const external = vi.fn(() => true);
    const dataset = add({
      rows: [point('a', 'star'), point('b')],
      externalPointRender: external,
      pointPictures: given,
    });
    const [{ chunk }] = frame([dataset]);
    expect(Array.from(chunk.data.rowFirst)).toEqual([0, 1, 2]);
    expect(external).not.toHaveBeenCalled();
    // Without pictures the points are left to it again
    dataset.setPointPictures(undefined);
    frame([dataset]);
    expect(external).toHaveBeenCalledTimes(2);
    expect(order).toEqual([]);
  });

  it('that throw leave their points in their shape, and are told once', () => {
    const { add, frame } = scene();
    const told = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { given } = picturesIn({});
    const failing = {
      ...given,
      pictureOf: (row: Feature) => {
        if (row.id !== 'c') throw new Error('no name');
        return 'star';
      },
    };
    const dataset = add({
      rows: [point('a', 'star'), point('b', 'star'), point('c', 'star')],
      pointPictures: failing,
    });
    const [{ chunk, pictures }] = frame([dataset]);
    expect(Array.from(chunk.data.rowFirst)).toEqual([0, 1, 2, 3]);
    expect(pictures?.places).toHaveLength(1);
    expect(told).toHaveBeenCalledTimes(1);

    // The places: nothing of the frame has a picture, not those of the frame before either
    let result: () => PointPictureResult | null = () => {
      throw new Error('no atlas');
    };
    dataset.setPointPictures({ ...given, source: { resolve: () => result() } });
    for (let i = 0; i < 3; i++) expect(frame([dataset])[0].pictures).toBeNull();
    expect(told).toHaveBeenCalledTimes(2);
    // Too few values are an error too
    dataset.setPointPictures({ ...given, source: { resolve: () => result() } });
    result = () => ({ texture: {}, places: new Float32Array(4) });
    expect(frame([dataset])[0].pictures).toBeNull();
    expect(told).toHaveBeenCalledTimes(3);
  });

  it('hold their table on the GPU while a picture is drawn, and nothing without pictures', () => {
    const { add, frame, held } = scene();
    const rows = [point('a', 'star'), point('b')];
    const plain = add({ id: 'plain', rows });
    frame([plain]);
    const without = held();
    plain.remove();
    const { given } = picturesIn({});
    // Asked, and none has a picture: no table
    const unnamed = add({ rows: [point('a'), point('b')], pointPictures: given });
    frame([unnamed]);
    expect(held()).toEqual(without);
    unnamed.remove();

    const pictured = add({ rows, pointPictures: given });
    frame([pictured]);
    // One line of the table: 256 texels of 16 bytes
    expect(held()).toEqual({ bytes: without.bytes + 4096, objects: without.objects + 1 });
    pictured.setPointPictures(undefined);
    expect(held().objects).toBe(without.objects);
    pictured.setPointPictures(given);
    frame([pictured]);
    pictured.remove();
    expect(held().objects).toBeLessThan(without.objects);
  });
});

describe('the selected points with a picture', () => {
  it('are drawn again from their chunk, after the highlight of all, in the order of the rows', () => {
    const { add, frame, order } = scene();
    const dataset = add({
      rows: [point('a', 'star'), point('b'), line('c'), point('d', 'star')],
      pointPictures: picturesIn({}).given,
    });
    dataset.setSelectedIds(['d', 'b', 'a']);
    frame([dataset]);
    expect(order).toEqual([
      'rows 0-4',
      'halo a',
      'halo b',
      'one b',
      'halo d',
      'rows 0-1',
      'rows 3-4',
    ]);
    // The rows of the ids in the new contents
    dataset.setRows([line('c'), point('b'), point('a', 'star')]);
    frame([dataset]);
    expect(order).toEqual(['rows 0-3', 'halo b', 'one b', 'halo a', 'rows 2-3']);
  });

  it('have the highlight alone while their chunk is not built', () => {
    const { add, frame, order } = scene();
    const dataset = add({ rows: [point('a', 'star')], pointPictures: picturesIn({}).given });
    dataset.setSelectedIds(['a']);
    frame([dataset], { settled: false });
    expect(order).toEqual(['halo a']);
  });

  it('are drawn in their shape while they are thinned out', () => {
    const { add, frame, order } = scene();
    const dataset = add({
      rows: [point('a', 'star'), point('b', 'star')],
      pointPictures: picturesIn({}).given,
      collisionThinning: { enabled: true },
    });
    dataset.setSelectedIds(['a', 'b']);
    frame([dataset]);
    const [shown] = dataset.getVisibleFeatureIds() ?? [];
    const thinned = shown === 'a' ? 'b' : 'a';
    const redrawn = shown === 'a' ? 'rows 0-1' : 'rows 1-2';
    expect(order).toHaveLength(5);
    expect(order).toEqual(expect.arrayContaining([`halo ${shown}`, redrawn]));
    expect(order.indexOf(`one ${thinned}`)).toBe(order.indexOf(`halo ${thinned}`) + 1);
  });

  it('are drawn in their shape where the rows are drawn by kind', () => {
    const { add, frame, order } = scene({ oneDraw: false });
    const { given, requests } = picturesIn({});
    const dataset = add({ rows: [point('a', 'star')], pointPictures: given });
    dataset.setSelectedIds(['a']);
    frame([dataset]);
    expect(order).toEqual(['halo a', 'one a']);
    expect(requests).toEqual([]);
  });
});
