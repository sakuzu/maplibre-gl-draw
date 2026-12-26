// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing of the rows of a dataset (`DatasetRowsDrawing`), with the renderer of the rows on the
 * GL that counts its calls: the order of the rows, the rows the thinning leaves out, the budget
 * shared by several datasets, the triangulation of huge polygons, what is drawn while the chunks
 * are built again, and the release of what is on the GPU
 */

import type { ProjectionData } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_FEATURE_STYLE_CONFIG } from '../shared/config/feature-style.js';
import { createCountingGL, type TestRowInput, toRows } from '../test-utils.js';
import { GpuLedger } from '../view/gpu-ledger.js';
import type { TableLayerSurface } from '../view/layer/row-chunk-cuts.js';
import type { PreparedRanges } from '../view/layer/row-chunks.js';
import { NEUTRAL_DRAW_FACTORS, type RetainedDrawFactors } from '../view/renderers/draw-factors.js';
import { FeatureDrawer } from '../view/renderers/drawer.js';
import type { PointShape } from '../view/renderers/point/point-shape.js';
import { buildEarcutInput } from '../view/renderers/polygon/earcut-input.js';
import type {
  RetainedPolygonBuildOptions,
  SDFPolygonBatchData,
} from '../view/renderers/polygon/sdf-polygon.js';
import type { RetainedRendererSet } from '../view/renderers/retained.js';
import { ROW_STATE_HIDDEN } from '../view/renderers/row-state.js';
import { type RowsChunk, RowsRenderer } from '../view/renderers/rows/rows-renderer.js';
import { createChunkBuildBudget } from '../view/retained/chunk-scheduler.js';
import { calculateOffsetUniforms } from '../view/shaders/helpers.js';
import { TerrainContext } from '../view/terrain/context.js';
import { INACTIVE_TERRAIN_STATE, type TerrainRenderState } from '../view/terrain/state.js';
import type { ViewRange } from '../view/viewport.js';
import { DatasetRowsDrawing, type DatasetRowsDrawingHost, rangesIn } from './rows-drawing.js';
import { FeatureArraySource } from './source.js';
import { DisplayFeatureStyler } from './style.js';
import type { DrawnRowMask } from './thinning.js';
import { TriangulationScheduler } from './triangulation.js';
import { type DatasetFrame, type DatasetPass, normalizeDisplayFeature } from './types.js';

const PROJECTION = {
  mainMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  tileMercatorCoords: [0, 0, 1, 1],
  clippingPlane: [0, 0, 0, 0],
  projectionTransition: 0,
  fallbackMatrix: new Float32Array(16),
} as unknown as ProjectionData;

const FLAT: TableLayerSurface = { kind: 'flat', draped: false };
const DRAPED: TableLayerSurface = { kind: 'terrain', draped: true };

const point = (x: number, more: Partial<TestRowInput> = {}): TestRowInput => ({
  type: 'Point',
  coordinates: [x, 0],
  ...more,
});
const line = (x: number): TestRowInput => ({
  type: 'LineString',
  coordinates: [
    [x, 0],
    [x + 1, 1],
  ],
});
/** A polygon with a ring of `count` positions */
const ring = (x: number, count = 4): TestRowInput => {
  const positions = Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * 2 * Math.PI;
    return [x + Math.cos(angle), Math.sin(angle)];
  });
  return { type: 'Polygon', coordinates: [[...positions, positions[0]]] };
};

/** The state of a terrain cut with a step (no terrain with the step 0) */
const stepped = (stepGrid: number, generation: number): TerrainRenderState => ({
  ...INACTIVE_TERRAIN_STATE,
  active: stepGrid > 0,
  stepGrid,
  stepMeters: stepGrid * 40_000_000,
  generation,
});

/** The rows in runs of `size`, with the box of each run */
function rangesOf(source: FeatureArraySource, size: number): PreparedRanges {
  const offsets = [0];
  const bounds: number[] = [];
  for (let from = 0; from < source.length; from += size) {
    const to = Math.min(source.length, from + size);
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let row = from; row < to; row++) {
      for (let i = 0; i < 4; i++) {
        box[i] = (i < 2 ? Math.min : Math.max)(box[i], source.bounds[row * 4 + i]);
      }
    }
    offsets.push(to);
    bounds.push(...box);
  }
  return { offsets, bounds };
}

/** A GL, a ledger and a renderer of the rows, and the datasets drawn with them */
function scene({ oneDraw = true, shape = 'circle' as PointShape } = {}) {
  /** The values of the last state of rows written */
  const states: number[][] = [];
  const counting = createCountingGL().gl as unknown as Record<string, unknown>;
  const gl = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop !== 'texSubImage2D') return counting[prop as string];
        return (...args: unknown[]) => {
          if (args[6] === counting.RED_INTEGER) states.push(Array.from(args[8] as Uint16Array));
        };
      },
    },
  ) as unknown as WebGL2RenderingContext;
  const ledger = new GpuLedger();
  const terrain = new TerrainContext();
  const rows = new RowsRenderer(gl, ledger, terrain);
  if (oneDraw) {
    rows.ensureShader({ variantName: 'mercator', vertexShaderPrelude: '', define: '' });
  }
  const before = ledger.snapshot();
  const drawn: string[] = [];
  const chunks: RowsChunk[] = [];
  const drawRange = rows.drawRange.bind(rows);
  vi.spyOn(rows, 'drawRange').mockImplementation((chunk, from, to, ...rest) => {
    const { rowBase } = chunk.data;
    if (!drawRange(chunk, from, to, ...rest)) return false;
    drawn.push(`rows ${rowBase + from}-${rowBase + to}`);
    chunks.push(chunk);
    return true;
  });
  const ones: { factors: RetainedDrawFactors | undefined } = { factors: undefined };
  const byKind = (kind: string) => ({
    build: (features: unknown[]) => ({ kind, count: features.length }),
    draw: (batch: { count: number }) => drawn.push(`${kind} ${batch.count}`),
  });
  const [points, lines, polygons] = ['point', 'line', 'polygon'].map(byKind);
  const { point: pointDefaults } = DEFAULT_FEATURE_STYLE_CONFIG;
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
    point: {
      buildRetained: points.build,
      drawRetained: points.draw,
      disposeRetained: () => {},
    },
    line: {
      buildRetainedBatch: lines.build,
      drawRetainedBatch: lines.draw,
      disposeRetainedBatch: () => {},
    },
    polygon: {
      // Nothing is built of polygons without triangles (they have no outline here)
      buildRetained: (all: SDFPolygonBatchData[], options?: RetainedPolygonBuildOptions) => {
        const filled = all.filter(({ coordinates, featureId, partIndex = 0 }) => {
          const input = { ...buildEarcutInput(coordinates), featureId, partIndex };
          return options?.triangulator?.triangulate(input) !== null;
        });
        return filled.length > 0 ? polygons.build(filled) : null;
      },
      drawRetained: polygons.draw,
      disposeRetained: () => {},
    },
    viewport: () => [800, 600],
  } as unknown as RetainedRendererSet;
  const target: DatasetPass['target'] = {
    beginFrame: (_projection, _zoom, _layer, factors) => {
      ones.factors = factors;
      drawn.push('begin');
    },
    processFeature: (feature) => {
      drawn.push(`one ${feature.id}`);
      return false;
    },
    endFrame: () => drawn.push('end'),
    getRetainedRenderers: () => renderers,
    getTerrain: () => terrain,
  };

  /** Adds a dataset over the rows, its chunks of `size` rows */
  const add = (
    inputs: readonly TestRowInput[],
    { size = 100, id = 'data', ...host }: AddOptions = {},
  ) => {
    const state = { drawn: null as DrawnRowMask, draped: false };
    const styler = new DisplayFeatureStyler(undefined, undefined);
    const drawing = new DatasetRowsDrawing({
      datasetId: id,
      styler,
      drawnRows: () => state.drawn,
      drapedFills: () => state.draped,
      requestRepaint: () => {},
      onPixelRatioChange: () => {},
      pixelRatio: 1,
      ...host,
    });
    const replace = (next: readonly TestRowInput[]): void => {
      const source = new FeatureArraySource(toRows(next).map(normalizeDisplayFeature));
      drawing.replace(source, rangesOf(source, size));
    };
    replace(inputs);
    return { drawing, state, styler, replace };
  };

  /** Draws one frame of datasets, and gives what it drew */
  const frame = (
    drawings: readonly DatasetRowsDrawing[],
    {
      settled = true,
      ms = Infinity,
      factors = NEUTRAL_DRAW_FACTORS,
      surface = FLAT,
      passes = [{}] as readonly Partial<DatasetPass>[],
    } = {},
  ): string[] => {
    drawn.length = 0;
    chunks.length = 0;
    rows.flushUploads();
    const begun: DatasetFrame = { gl, ledger, rows, zoom: 4, settled };
    const budget = createChunkBuildBudget(ms);
    for (const drawing of drawings) drawing.beginFrame(begun, budget);
    const pass: DatasetPass = {
      target,
      projectionData: PROJECTION,
      bounds: { minX: -10, minY: -10, maxX: 10, maxY: 10 },
      surface,
    };
    for (const fields of passes) {
      for (const drawing of drawings) drawing.draw({ ...pass, ...fields }, factors);
    }
    return [...drawn];
  };
  /** What is on the GPU beside what the renderer of the rows made for itself */
  const held = () => {
    const now = ledger.snapshot();
    return { bytes: now.bytes - before.bytes, objects: now.objects - before.objects };
  };
  return { add, frame, drawn, states, chunks, ones, held, terrain };
}

type AddOptions = { size?: number; id?: string } & Partial<DatasetRowsDrawingHost>;

describe('the order of the rows', () => {
  it('is that of the rows in the chunks and between them, a draw per chunk', () => {
    const { add, frame } = scene();
    const { drawing } = add([point(0), line(0), ring(0), point(1), ring(1)], { size: 3 });
    expect(frame([drawing])).toEqual(['rows 0-3', 'rows 3-5']);
    expect(drawing.hasPendingBuild).toBe(false);
  });

  it('holds around a point drawn one at a time, which gets the factors of the frame', () => {
    // The points of a shape the rows do not draw are drawn one at a time
    const { add, frame, ones } = scene({ shape: 'other' as PointShape });
    const { drawing } = add([ring(0), point(0, { id: 'odd' }), line(0)]);
    const factors = { scale: 2, opacity: 0.5 };
    expect(frame([drawing], { factors })).toEqual([
      'rows 0-1',
      'begin',
      'one odd',
      'end',
      'rows 2-3',
    ]);
    expect(ones.factors).toBe(factors);
  });

  it('holds where the rows are drawn by kind', () => {
    const { add, frame } = scene({ oneDraw: false });
    const { drawing } = add([ring(0), point(0), point(1), ring(1), line(0)]);
    expect(frame([drawing])).toEqual(['polygon 1', 'point 2', 'polygon 1', 'line 1']);
  });
});

describe('the painting of the drape among the rows', () => {
  /** What the drape paints before the rows of the data given, recorded with the rows drawn */
  const stopsAt = (log: string[], ...rows: number[]): Partial<DatasetPass> => ({
    sections: {
      of: (id) =>
        id === 'data' ? { inside: rows.map((before, i) => ({ index: i + 1, before })) } : undefined,
      paintThrough: ({ index }) => log.push(`drape ${index}`),
    },
  });

  it('goes on before the rows it stops at, and is through with them after the last', () => {
    const { add, frame, drawn } = scene();
    const inputs = [point(0), ring(0), point(1), ring(1), ring(2)];
    const { drawing, state } = add(inputs, { size: 3 });
    state.draped = true;
    frame([drawing], { surface: DRAPED });
    const passes = [stopsAt(drawn, 1, 3)];
    expect(frame([drawing], { surface: DRAPED, passes })).toEqual([
      'rows 0-1',
      'drape 1',
      'rows 1-3',
      'drape 1',
      'drape 2',
    ]);
  });

  it('is cut again in the next frame when the polygons drawn here go in this one', () => {
    const requestRepaint = vi.fn();
    const { add, frame } = scene();
    const { drawing, state } = add([point(0), ring(0)], { requestRepaint });
    frame([drawing]);
    state.draped = true;
    frame([drawing], { settled: false, surface: DRAPED });
    requestRepaint.mockClear();
    frame([drawing], { surface: DRAPED });
    expect(drawing.drawsOwnFills).toBe(false);
    expect(requestRepaint).toHaveBeenCalled();
    expect(drawing.hasPendingBuild).toBe(true);
    requestRepaint.mockClear();
    frame([drawing], { surface: DRAPED });
    expect(requestRepaint).not.toHaveBeenCalled();
    expect(drawing.hasPendingBuild).toBe(false);
  });

  it('has nothing to cut again once it is off the GPU', () => {
    const { add, frame } = scene();
    const { drawing, state } = add([point(0), ring(0)]);
    frame([drawing]);
    state.draped = true;
    frame([drawing], { settled: false, surface: DRAPED });
    frame([drawing], { surface: DRAPED });
    expect(drawing.hasPendingBuild).toBe(true);
    drawing.releaseRetained();
    expect(drawing.hasPendingBuild).toBe(false);
  });
});

describe('a dataset across the antimeridian', () => {
  it('draws each chunk on the copy of the world it is in view on, built once', () => {
    const { add, frame } = scene();
    const { drawing } = add([point(179), point(-179)], { size: 1 });
    const box = { minX: 170, minY: -10, maxX: 190, maxY: 10 };
    const range: ViewRange = {
      west: 170,
      east: 190,
      south: -10,
      north: 10,
      center: 180,
      mode: 'copies',
      box,
    };
    const baseCamera = {
      projectionData: PROJECTION,
      offsetUniforms: calculateOffsetUniforms([180, 0], PROJECTION.mainMatrix as Float32Array),
      terrainState: INACTIVE_TERRAIN_STATE,
    };
    const passes = [0, 360].map((shift) => ({
      range,
      shift,
      baseCamera,
      bounds: { ...box, minX: box.minX - shift, maxX: box.maxX - shift },
    }));
    expect(frame([drawing], { passes })).toEqual(['rows 0-1', 'rows 1-2']);
    expect(frame([drawing], { passes })).toEqual(['rows 0-1', 'rows 1-2']);
    expect(drawing.stats.chunksBuilt).toBe(2);
    expect(drawing.hasPendingBuild).toBe(false);
  });
});

describe('the ranges of a segment', () => {
  it('are numbered from its first row, with their boxes', () => {
    const ranges = { offsets: [0, 2, 5, 9, 10], bounds: Array.from({ length: 16 }, (_, i) => i) };
    const first = rangesIn({ from: 0, length: 5 }, ranges);
    expect([Array.from(first.offsets), Array.from(first.bounds)]).toEqual([
      [0, 2, 5],
      [0, 1, 2, 3, 4, 5, 6, 7],
    ]);
    const second = rangesIn({ from: 5, length: 5 }, ranges);
    expect(Array.from(second.offsets)).toEqual([0, 4, 5]);
    expect(Array.from(second.bounds)).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
  });
});

describe('the rows the thinning leaves out', () => {
  it('are marked in the state of the rows, while the camera moves too, and no chunk is built', () => {
    const { add, frame, states } = scene();
    const { drawing, state } = add([point(0), ring(0), point(1)]);
    frame([drawing]);
    const { chunksBuilt } = drawing.stats;
    state.drawn = Uint8Array.of(1, 1, 0);
    expect(frame([drawing], { settled: false })).toEqual(['rows 0-3']);
    expect(states.at(-1)?.slice(0, 3)).toEqual([0, 0, ROW_STATE_HIDDEN]);
    state.drawn = Uint8Array.of(0, 1, 1);
    frame([drawing], { settled: false });
    expect(states.at(-1)?.slice(0, 3)).toEqual([ROW_STATE_HIDDEN, 0, 0]);
    state.drawn = null;
    frame([drawing]);
    expect(states.at(-1)?.slice(0, 3)).toEqual([0, 0, 0]);
    // The state is written when it changes only
    const written = states.length;
    frame([drawing]);
    expect(states).toHaveLength(written);
    expect(drawing.stats.chunksBuilt).toBe(chunksBuilt);
  });

  it('are left out by building again the chunks drawn by kind that hold them', () => {
    const { add, frame } = scene({ oneDraw: false });
    const { drawing, state } = add([point(0), point(1), ring(0), point(2)]);
    expect(frame([drawing])).toEqual(['point 2', 'polygon 1', 'point 1']);
    const { chunksBuilt } = drawing.stats;
    state.drawn = Uint8Array.of(1, 0, 1, 1);
    expect(frame([drawing])).toEqual(['point 1', 'polygon 1', 'point 1']);
    expect(drawing.stats.chunksBuilt).toBe(chunksBuilt + 1);
  });
});

describe('the builds', () => {
  it('of five datasets share the budget of a frame, and each is drawn in the end', () => {
    const { add, frame } = scene();
    const drawings = Array.from({ length: 5 }, (_, i) => add([point(i)]).drawing);
    const built = () => drawings.reduce((sum, { stats }) => sum + stats.chunksBuilt, 0);
    let frames = 0;
    while (built() < 5) {
      const before = built();
      // Without time left a frame does one step: it looks at the rows of a chunk, or builds one
      frame(drawings, { ms: 0 });
      expect(built() - before).toBeLessThanOrEqual(1);
      expect(++frames).toBeLessThanOrEqual(10);
    }
    expect(frame(drawings, { ms: 0 })).toHaveLength(5);
    expect(drawings.some((drawing) => drawing.hasPendingBuild)).toBe(false);
  });

  it('wait while the camera moves', () => {
    const { add, frame } = scene();
    const { drawing } = add([point(0)]);
    expect(frame([drawing], { settled: false })).toEqual([]);
    expect(drawing.stats.chunksBuilt).toBe(0);
    expect(drawing.hasPendingBuild).toBe(true);
    expect(frame([drawing])).toEqual(['rows 0-1']);
  });

  it('of a new style, or of the frames the drape paints, leave the chunks before drawn', () => {
    const { add, frame, chunks } = scene();
    const { drawing, state, styler } = add([point(0), ring(0)]);
    frame([drawing]);
    const [first] = chunks;
    styler.setBase({ fill: { fillColor: '#ff0000' } });
    drawing.restyle();
    expect(frame([drawing], { settled: false })).toEqual(['rows 0-2']);
    expect(chunks[0]).toBe(first);
    frame([drawing]);
    const [second] = chunks;
    expect(second).not.toBe(first);
    expect(first.disposed).toBe(true);
    state.draped = true;
    expect(frame([drawing], { settled: false, surface: DRAPED })).toEqual(['rows 0-2']);
    expect(chunks[0]).toBe(second);
    frame([drawing], { surface: DRAPED });
    expect(chunks[0]).not.toBe(second);
    expect(second.disposed).toBe(true);
  });

  it('leave the polygons drawn here until the chunks without them are built', () => {
    for (const oneDraw of [true, false]) {
      const { add, frame } = scene({ oneDraw });
      const { drawing, state } = add([point(0), ring(0)]);
      expect(drawing.drawsOwnFills).toBe(true);
      frame([drawing]);
      expect(drawing.drawsOwnFills).toBe(true);
      // Handed over: the chunks before are drawn while the camera moves
      state.draped = true;
      expect(drawing.drawsOwnFills).toBe(true);
      frame([drawing], { settled: false, surface: DRAPED });
      expect(drawing.drawsOwnFills).toBe(true);
      frame([drawing], { surface: DRAPED });
      expect(drawing.drawsOwnFills).toBe(false);
      state.draped = false;
      expect(drawing.drawsOwnFills).toBe(true);
    }
  });

  it('follow the terrain and the globe that come and go, the chunks before drawn until then', () => {
    const { add, frame, chunks, terrain } = scene();
    const { drawing } = add([point(0), ring(0)]);
    frame([drawing]);
    let [before] = chunks;
    const surfaces: TableLayerSurface[] = [
      { kind: 'terrain', draped: false },
      { kind: 'globe', draped: false },
      FLAT,
    ];
    for (const surface of surfaces) {
      terrain.renderState = surface.kind === 'terrain' ? stepped(1 / 4096, 1) : stepped(0, 0);
      expect(frame([drawing], { settled: false, surface })).toEqual(['rows 0-2']);
      expect(chunks[0]).toBe(before);
      frame([drawing], { surface });
      expect(chunks[0]).not.toBe(before);
      expect(before.disposed).toBe(true);
      [before] = chunks;
      expect(before.data.lines.surface).toBe(surface.kind !== 'flat');
    }
  });

  it('cut for a coarser terrain tell the bias of the depth so while the camera moves', () => {
    const { add, frame, terrain } = scene();
    const { drawing } = add([ring(0)]);
    const { drawing: unfilled } = add([point(0), line(0)], { id: 'unfilled' });
    const surface: TableLayerSurface = { kind: 'terrain', draped: false };
    terrain.renderState = stepped(1 / 1024, 1);
    frame([drawing, unfilled], { surface });
    // The step gets finer twice, and the resolver tells the ratio of the last one only
    terrain.renderState = stepped(1 / 4096, 3);
    terrain.tessellationCoarsening = 2;
    // Without fills there is nothing the bias would keep out of the terrain
    expect(frame([unfilled], { surface, settled: false })).toEqual(['rows 0-2']);
    expect(terrain.tessellationCoarsening).toBe(2);
    frame([drawing], { surface, settled: false });
    expect(terrain.tessellationCoarsening).toBe(4);
    // Cut for the new step once the camera is still (built again: it takes more room)
    for (let i = 0; i < 3; i++) frame([drawing], { surface });
    expect(drawing.hasPendingBuild).toBe(false);
    terrain.tessellationCoarsening = 1;
    frame([drawing], { surface, settled: false });
    expect(terrain.tessellationCoarsening).toBe(1);
  });

  it('of new contents leave nothing drawn before', () => {
    const { add, frame } = scene();
    const { drawing, replace } = add([point(0), ring(0)]);
    frame([drawing]);
    replace([point(3)]);
    expect(drawing.hasPendingBuild).toBe(true);
    expect(frame([drawing], { settled: false })).toEqual([]);
    expect(frame([drawing])).toEqual(['rows 0-1']);
  });
});

describe('the triangulation of huge polygons', () => {
  /** A scheduler that slices the polygons over 10 vertices, its slices run by hand */
  function scheduler(sliceMs?: number) {
    let clock = 0;
    const queued: Array<() => void> = [];
    const triangulationScheduler = new TriangulationScheduler({
      now: () => clock++,
      schedule: (run) => queued.push(run),
      sliceMs,
      vertexThreshold: 10,
    });
    const run = (slices = Infinity): void => {
      for (let i = 0; i < slices && queued.length > 0; i++) queued.shift()?.();
    };
    return { triangulationScheduler, run };
  }

  it('draws the outline until the triangles are there, then builds their chunk again', () => {
    const { add, frame, chunks } = scene();
    const { triangulationScheduler, run } = scheduler();
    const requestRepaint = vi.fn();
    const { drawing } = add([ring(0, 40), ring(5, 4)], {
      size: 1,
      triangulationScheduler,
      requestRepaint,
    });
    frame([drawing]);
    // The edges of the one; the edges and the two triangles of the other
    expect(chunks.map(({ data }) => data.instanceCount)).toEqual([40, 6]);
    const { chunksBuilt } = drawing.stats;
    requestRepaint.mockClear();
    run();
    expect(requestRepaint).toHaveBeenCalled();
    // Drawn as it was until then
    expect(frame([drawing], { settled: false })).toEqual(['rows 0-1', 'rows 1-2']);
    frame([drawing]);
    expect(chunks.map(({ data }) => data.instanceCount)).toEqual([78, 6]);
    expect(drawing.stats.chunksBuilt).toBe(chunksBuilt + 1);
  });

  it.each([
    ['in one draw', true],
    ['by kind', false],
  ])(
    'asks for the polygon of its dataset, not that of the same id elsewhere (%s)',
    (_name, oneDraw) => {
      const { add, frame } = scene({ oneDraw });
      const { triangulationScheduler } = scheduler();
      const input = { ...ring(0, 40), id: 'same' };
      const drawings = ['a', 'b'].map((id) => add([input], { id, triangulationScheduler }).drawing);
      frame(drawings);
      expect(triangulationScheduler.pendingCount).toBe(2);
      // What a dataset removed waits for is not triangulated
      drawings[0].dispose();
      expect(triangulationScheduler.pendingCount).toBe(1);
    },
  );

  it('is cancelled for the other polygons of a chunk too, when one of them is there', () => {
    const { add, frame } = scene();
    const { triangulationScheduler, run } = scheduler(20);
    const { drawing } = add([ring(0, 40), ring(5, 400)], { triangulationScheduler });
    frame([drawing]);
    expect(triangulationScheduler.pendingCount).toBe(2);
    run(1);
    expect(triangulationScheduler.pendingCount).toBe(1);
    drawing.dispose();
    expect(triangulationScheduler.pendingCount).toBe(0);
  });

  it('is over the frames for the chunks drawn by kind too', () => {
    const { add, frame } = scene({ oneDraw: false });
    const { triangulationScheduler, run } = scheduler();
    const { drawing } = add([ring(0, 40)], { triangulationScheduler });
    expect(frame([drawing])).toEqual([]);
    // Waiting for the triangles is not a build that failed: it is not built in every frame
    frame([drawing]);
    expect(drawing.stats.chunksBuilt).toBe(1);
    run();
    expect(frame([drawing])).toEqual(['polygon 1']);
  });

  it('builds nothing again for contents that were replaced', () => {
    const { add, frame } = scene();
    const { triangulationScheduler, run } = scheduler();
    const { drawing, replace } = add([ring(0, 40)], { triangulationScheduler });
    frame([drawing]);
    replace([point(0)]);
    frame([drawing]);
    const { chunksBuilt } = drawing.stats;
    run();
    frame([drawing]);
    expect(drawing.stats.chunksBuilt).toBe(chunksBuilt);
  });
});

describe('the chunks drawn by kind', () => {
  it('are built again when the terrain they were built for changes', () => {
    const { add, frame, terrain } = scene({ oneDraw: false });
    const { drawing } = add([point(0), ring(0)]);
    frame([drawing]);
    frame([drawing]);
    expect(drawing.stats.chunksBuilt).toBe(2);
    terrain.globeGeneration++;
    // Drawn as they were while the camera moves
    expect(frame([drawing], { settled: false })).toEqual(['point 1', 'polygon 1']);
    expect(drawing.stats.chunksBuilt).toBe(2);
    frame([drawing]);
    expect(drawing.stats.chunksBuilt).toBe(4);
    // The elevations are those of the points only
    terrain.elevationGeneration++;
    frame([drawing]);
    expect(drawing.stats.chunksBuilt).toBe(5);
  });
});

describe('what is on the GPU', () => {
  it('is made again with the state of the rows the thinning left out', () => {
    const { add, frame, states } = scene();
    const { drawing, state } = add([point(0), point(1)]);
    state.drawn = Uint8Array.of(0, 1);
    frame([drawing]);
    drawing.releaseRetained();
    states.length = 0;
    expect(frame([drawing])).toEqual(['rows 0-2']);
    expect(states.at(-1)?.slice(0, 2)).toEqual([ROW_STATE_HIDDEN, 0]);
  });

  it('goes with the contents, the layer or the dataset', () => {
    const { add, frame, held } = scene();
    const { drawing, state, replace } = add([point(0), ring(0)]);
    frame([drawing]);
    state.drawn = Uint8Array.of(0, 1);
    frame([drawing]);
    expect(held().bytes).toBeGreaterThan(0);
    replace([point(0)]);
    expect(held()).toEqual({ bytes: 0, objects: 0 });
    state.drawn = null;
    frame([drawing]);
    drawing.releaseRetained();
    expect(held()).toEqual({ bytes: 0, objects: 0 });
    // It is made again when it is next drawn
    expect(frame([drawing])).toEqual(['rows 0-1']);
    drawing.dispose();
    expect(held()).toEqual({ bytes: 0, objects: 0 });
  });
});
