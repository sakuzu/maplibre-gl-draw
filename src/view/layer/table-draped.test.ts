// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows of the layers on the frames the analytic drape paints (`TableLayerRenderer`), on the
 * GL that counts its calls: the points drawn from chunks of their own (the rows the drape paints
 * joined to them and drawn nothing there), the other rows drawn at once in their places, no
 * feature made and no row read in a frame, the points tested against the terrain on those frames
 * only, the chunks of both kinds of frame kept, a chunk that does not fit in the share of the
 * parts that give way drawn at once, and the chunks let go when the drape does not fit
 */

import type { CustomRenderMethodInput, Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import { createStore } from '../../store/built-in/create-store.js';
import {
  compareWork,
  countsOf,
  createCountingGL,
  createCountingStore,
  createDrawingMapStub,
  renderInput,
  workDuring,
} from '../../test-utils.js';
import { BatchManager } from '../renderers/batch-manager.js';
import { DRAPED_ROWS_PART, type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import { DrapeRenderer } from '../terrain/drape/renderer.js';
import { getTerrainDrapeDebug, setTerrainDrapeDebug } from '../terrain/state.js';
import { BulkFramesRenderer } from '../ui/bulk-frames.js';
import { DrapePlanner } from './drape-planner.js';
import type { TableDrawRecord } from './table-draw-types.js';
import {
  type TableLayerRenderer,
  TableLayerRenderer as TableLayerRendererClass,
} from './table-retained.js';

type Instance = ReturnType<typeof countedInstance>;

/**
 * A draw instance over a Store of its own, on a map stub that draws on the counting GL, whose
 * allocations succeed (the drape checks them)
 */
function countedInstance(rendering?: { timeSlicing: boolean }) {
  const counting = createCountingGL();
  const gl = new Proxy(counting.gl as object, {
    get(target, prop) {
      if (prop === 'getError') return () => Reflect.get(target, 'NO_ERROR');
      return Reflect.get(target, prop);
    },
  }) as WebGL2RenderingContext;
  const map = createDrawingMapStub(gl);
  const store = createStore();
  const drawOptions = { store: createCountingStore(store).store, rendering };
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
  return { draw, engine, store, map };
}

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** The terrain of the map stub: four DEM tiles over the area it shows */
function demTerrain() {
  const tiles = new Map<string, object>([
    ['7/63/63', { id: 'a' }],
    ['7/64/63', { id: 'b' }],
    ['7/63/64', { id: 'c' }],
    ['7/64/64', { id: 'd' }],
  ]);
  return {
    exaggeration: 1,
    meshSize: 32,
    tileManager: {
      getRenderableTiles: () =>
        [...tiles.keys()].map((key) => {
          const [z, x, y] = key.split('/').map(Number);
          return { tileID: { canonical: { x, y, z }, key, wrap: 0 } };
        }),
    },
    getTerrainData: (tileID: { key: string }) => ({
      texture: tiles.get(tileID.key),
      u_terrain_matrix: new Float64Array(16).fill(1),
      u_terrain_unpack: [6553.6, 25.6, 0.1, 10000],
      u_terrain_dim: 512,
    }),
  };
}

/**
 * An instance on the counting GL over the terrain, at a zoom the drape paints at (the zoom given
 * otherwise), destroyed at the end of the test
 */
function instanceOf(zoom = 13, rendering?: { timeSlicing: boolean }): Instance {
  const instance = countedInstance(rendering);
  instances.push(instance);
  Object.assign(instance.map.map as object, {
    terrain: demTerrain(),
    queryTerrainElevation: ([lng, lat]: [number, number]) => 100 + 40 * lng + 25 * lat,
    getZoom: () => zoom,
  });
  return instance;
}

/** The renderer of the rows of an instance */
function rendererOf(instance: Pick<Instance, 'engine'>): TableLayerRenderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

/** Draws frames until the drawing has no work left (throws past 60) */
function settle(instance: Instance, input: () => CustomRenderMethodInput = renderInput): void {
  for (let frame = 1; frame <= 60; frame++) {
    instance.map.render(input());
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** The ranges drawn in one frame */
function drawsOf(instance: Instance): TableDrawRecord[] {
  const record: TableDrawRecord[] = [];
  const renderer = rendererOf(instance);
  renderer.recordDraws(record);
  instance.map.render();
  renderer.recordDraws(null);
  return record;
}

/** Whether the drape painted the last frame */
function drapeUsed(instance: Instance): boolean {
  return getTerrainDrapeDebug(instance.engine.customLayer.getTerrainContext()).used;
}

/** What the tests read of the renderer */
interface Internals {
  readonly layers: Map<
    string,
    {
      readonly drawing: string;
      readonly groups: Map<
        number,
        {
          chunks: Array<{
            type: string;
            range: { from: number; to: number; kind: string };
            batches: RowsChunk | null;
          }> | null;
          other: { chunks: Array<{ batches: RowsChunk | null }> | null } | null;
        }
      >;
    }
  >;
}

/** The chunks drawn in one draw of the groups of the layers, on the side drawn now */
function rowsChunks(renderer: TableLayerRenderer): RowsChunk[] {
  const out: RowsChunk[] = [];
  for (const layer of (renderer as unknown as Internals).layers.values()) {
    for (const group of layer.groups.values()) {
      for (const chunk of group.chunks ?? []) {
        if (chunk.type === 'rows' && chunk.batches) out.push(chunk.batches);
      }
    }
  }
  return out;
}

/** The chunks of the side of the groups not drawn now */
function otherChunks(renderer: TableLayerRenderer): RowsChunk[] {
  const out: RowsChunk[] = [];
  for (const layer of (renderer as unknown as Internals).layers.values()) {
    for (const group of layer.groups.values()) {
      for (const chunk of group.other?.chunks ?? []) if (chunk.batches) out.push(chunk.batches);
    }
  }
  return out;
}

/** A square ring */
function square(x: number, y: number, side: number): [number, number][] {
  return [
    [x, y],
    [x + side, y],
    [x + side, y + side],
    [x, y + side],
    [x, y],
  ];
}

/** `count` features over the area the map stub shows: a point, a line and a polygon in turn */
function shapes(count: number) {
  const side = Math.ceil(Math.sqrt(count));
  const step = 1.6 / side;
  return Array.from({ length: count }, (_, i) => {
    const x = -0.8 + (i % side) * step;
    const y = -0.8 + Math.floor(i / side) * step;
    if (i % 3 === 0) return { type: 'Point', geometry: { type: 'Point', coordinates: [x, y] } };
    if (i % 3 === 1) {
      return {
        type: 'LineString',
        geometry: {
          type: 'LineString',
          coordinates: [
            [x, y],
            [x + step / 2, y + step / 3],
          ],
        },
      };
    }
    return {
      type: 'Polygon',
      geometry: { type: 'Polygon', coordinates: [square(x, y, step / 2)] },
    };
  });
}

/** Has the drape not paint the frames while `off()` is true */
function drapeWhile(off: () => boolean): void {
  const planFrame = DrapePlanner.prototype.planFrame;
  vi.spyOn(DrapePlanner.prototype, 'planFrame').mockImplementation(function (
    this: DrapePlanner,
    ...args: Parameters<DrapePlanner['planFrame']>
  ) {
    return off() ? false : planFrame.apply(this, args);
  });
}

describe('the rows on a frame the drape paints', () => {
  it('are drawn in parts where a polygon comes after a point', () => {
    const instance = instanceOf();
    const [dot, , area] = shapes(3);
    instance.draw.features.createMany([dot, area, dot, dot, area, area] as never);
    settle(instance);
    expect(drapeUsed(instance)).toBe(true);
    const parts = () => drawsOf(instance).map(({ from, to }) => `${from}-${to}`);
    expect(parts()).toEqual(['0-1', '1-4', '4-6']);
    // Past the most places inside a layer, in one part
    instance.draw.features.createMany(
      Array.from({ length: 14 }, (_, i) => (i % 2 ? area : dot)) as never,
    );
    settle(instance);
    expect(parts()).toEqual(['0-20']);
  });

  it('are among the areas in the order of the document in every frame of edits at random', () => {
    let withDelta = 0;
    for (let seed = 1; seed <= 12; seed++) {
      let state = seed;
      const random = (): number => {
        state = (state * 48271) % 2147483647;
        return state / 2147483647;
      };
      const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
      // The index of the drape is built in the frame of the edit, however busy the machine is
      const instance = instanceOf(13, { timeSlicing: false });
      const { features, layers } = instance.draw;
      const [dot, , area] = shapes(3);
      const ids = ['a', 'b'].map((name) => layers.create({ name })?.id as string);
      const make = (count: number, layerId: string): void => {
        features.createMany(
          Array.from({ length: count }, () => ({
            ...(random() < 0.5 ? dot : area),
            layerId,
          })) as never,
        );
      };
      for (const id of ids) make(5, id);
      settle(instance);
      const renderer = rendererOf(instance);
      const { rowsRead } = renderer;
      // The elements the drape paints and the points drawn, in one list
      type Painted = { from: number; to: number; tiles: Set<unknown> };
      const log: Array<Painted | TableDrawRecord> = [];
      const paint = vi
        .spyOn(DrapeRenderer.prototype, 'drawTile')
        .mockImplementation((...args: Parameters<DrapeRenderer['drawTile']>) => {
          const { paintFrom: from, paintTo: to } = args[7] ?? { paintFrom: 0, paintTo: 0 };
          const last = log.at(-1);
          const [tile] = args;
          // (once for each tile: a section painted twice is in the list twice)
          if (last && 'tiles' in last && last.from === from && !last.tiles.has(tile)) {
            last.tiles.add(tile);
          } else log.push({ from, to, tiles: new Set([tile]) });
        });
      renderer.recordDraws(log as TableDrawRecord[]);
      for (let step = 0; step < 15; step++) {
        const all = features.list();
        const one = pick(all);
        const layerId = pick(ids);
        // Fewer places than an entry is cut at
        if (all.length > 13) features.delete(one.id);
        else {
          pick([
            () => make(1, layerId),
            () => features.move(one.id, { layerId, index: Math.floor(random() * 5) }),
            () =>
              features.update(one.id, {
                style: one.type === 'Point' ? { pointRadius: 9 } : { fillColor: '#123456' },
              }),
          ])();
        }
        log.length = 0;
        instance.map.render(renderInput());

        const inOrder = layers.list().flatMap(({ id }) => features.list({ layerId: id }));
        const areas = inOrder.filter(({ type }) => type !== 'Point');
        const drawn = log.flatMap((each) => {
          if (!('kind' in each)) {
            return areas.slice(each.from, each.to).map(({ id }) => id);
          }
          const table = rowsRead.table(each.layerId);
          const insert = each.delta && rowsRead.deltaInserts(table as never);
          const group = insert
            ? insert.find(({ rows }) => rows.handle === each.group)?.rows
            : table?.group(each.group);
          if (!group) throw new Error('rows of no group are drawn');
          if (each.delta) withDelta++;
          return Array.from({ length: each.to - each.from }, (_, i) => each.from + i)
            .filter((row) => !rowsRead.notDrawn(group, row))
            .filter((row) => rowsRead.typeOf(group, row) === 'Point')
            .map((row) => rowsRead.idOf(rowsRead.refOf(group, row)));
        });
        expect(drawn, `seed ${seed}, step ${step}`).toEqual(inOrder.map(({ id }) => id));
      }
      renderer.recordDraws(null);
      paint.mockRestore();
    }
    expect(withDelta).toBeGreaterThan(0);
  });

  it('draw the points from chunks of their own, the rows the drape paints joined to them', () => {
    const instance = instanceOf();
    instance.draw.features.createMany(shapes(600) as never);
    settle(instance);
    expect(drapeUsed(instance)).toBe(true);
    const renderer = rendererOf(instance);
    expect(
      [...(renderer as unknown as Internals).layers.values()].map((layer) => layer.drawing),
    ).toEqual(['draped']);
    // The points, the lines and the polygons interleaved: one chunk, under the part that gives way
    const chunks = rowsChunks(renderer);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].part).toBe(DRAPED_ROWS_PART);
    expect(chunks[0].data.rows).toBe(600);
    // Only the points have instances in it (one each)
    expect(chunks[0].data.instanceCount).toBe(200);
    const ledger = instance.engine.customLayer.getGpuLedger();
    expect(ledger.partOf(chunks[0].instanceBuffer)).toBe(DRAPED_ROWS_PART);
    const draws = drawsOf(instance);
    expect(draws.map((draw) => [draw.kind, draw.from, draw.to])).toEqual([['rows', 0, 600]]);
  });

  describe('and what this client hides', () => {
    /** 200 points, lines and polygons, `n` their number, and an image; and what the drape holds */
    function hiding() {
      const instance = instanceOf();
      const { draw } = instance;
      const made = draw.features.createMany([
        ...shapes(600).map((shape, n) => ({ ...shape, properties: { n } })),
        {
          type: 'Image',
          geometry: { type: 'Point', coordinates: [0.6, 0.6] },
          properties: {
            n: 600,
            'maplibre-gl-draw:imageFileId': 'file',
            'maplibre-gl-draw:imageWidth': 300,
            'maplibre-gl-draw:imageHeight': 100,
          },
        },
      ] as never) as Array<{ id: string; layerId: string }>;
      const planner = vi.spyOn(DrapePlanner.prototype, 'planFrame');
      settle(instance);
      const drape = planner.mock.contexts[0] as DrapePlanner;
      const invalidated = vi.spyOn(drape, 'invalidate');
      const held = () => {
        settle(instance);
        return {
          painted: getTerrainDrapeDebug(instance.engine.customLayer.getTerrainContext())
            .featureCount,
          images: drape.breaks.filter(({ kind }) => kind === 'image').length,
        };
      };
      const filter = (isShown: (n: number) => boolean) =>
        draw.rowFilters.set(made[0].layerId, {
          propertyKeys: ['n'],
          isShown: ([n]) => isShown(n as number),
        });
      return {
        instance,
        draw,
        ids: made.map(({ id }) => id),
        layerId: made[0].layerId,
        held,
        filter,
        invalidated,
        drape,
      };
    }

    it('are collected again when a filter hides or shows lines, polygons or images', () => {
      const { draw, layerId, held, filter } = hiding();
      expect(held()).toEqual({ painted: 400, images: 1 });
      filter((n) => n !== 1 && n !== 2 && n !== 600);
      expect(held()).toEqual({ painted: 398, images: 0 });
      draw.rowFilters.remove(layerId);
      expect(held()).toEqual({ painted: 400, images: 1 });
    });

    it('keep the places of the points hidden among the lines and the polygons', () => {
      const instance = instanceOf();
      const { draw } = instance;
      const at = (x: number) => ({
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [square(x, 0, 0.1)] },
      });
      const made = draw.features.createMany(
        [
          at(-0.4),
          { type: 'Point', geometry: { type: 'Point', coordinates: [-0.2, 0] } },
          at(0),
          { type: 'Point', geometry: { type: 'Point', coordinates: [0.2, 0] } },
          at(0.4),
        ].map((shape, n) => ({ ...shape, properties: { n } })) as never,
      ) as Array<{ id: string }>;
      const [, first, middle, second, last] = made.map(({ id }) => id);
      const group = draw.groups.create({ featureIds: [second] }) as { id: string };
      const planner = vi.spyOn(DrapePlanner.prototype, 'planFrame');
      const cuts = () => {
        settle(instance);
        return (planner.mock.contexts[0] as DrapePlanner).breaks.flatMap((each) =>
          each.kind === 'cut' ? [[each.row, each.afterElements]] : [],
        );
      };
      const places = [
        [middle, 1],
        [last, 2],
      ];
      expect(cuts()).toEqual(places);
      // Collected again with the points hidden (a polygon is hidden and shown with them)
      draw.hidden.addMany([first, group.id, made[0].id]);
      expect(cuts()).toEqual([
        [middle, 0],
        [last, 1],
      ]);
      draw.hidden.remove(made[0].id);
      expect(cuts()).toEqual(places);
      // The same with a filter
      const { layerId } = draw.features.get(first) as { layerId: string };
      draw.rowFilters.set(layerId, { propertyKeys: ['n'], isShown: ([n]) => (n as number) > 1 });
      expect(cuts()).toEqual([
        [middle, 0],
        [last, 1],
      ]);
      draw.rowFilters.remove(layerId);
      expect(cuts()).toEqual(places);
      // A point whose own display is off is no row drawn
      draw.features.update(first, { visible: false } as never);
      draw.hidden.clear();
      expect(cuts()).toEqual([[last, 2]]);
    });

    it('are collected again with draw.hidden, a group included', () => {
      const { draw, ids, held } = hiding();
      const group = draw.groups.create({ featureIds: [ids[4], ids[5]] }) as { id: string };
      expect(held()).toEqual({ painted: 400, images: 1 });
      draw.hidden.addMany([ids[1], ids[600]]);
      expect(held()).toEqual({ painted: 399, images: 0 });
      draw.hidden.add(group.id);
      expect(held()).toEqual({ painted: 397, images: 0 });
      draw.hidden.clear();
      expect(held()).toEqual({ painted: 400, images: 1 });
    });

    it('are not collected again for points, nor for a filter that hides nothing', () => {
      const { draw, ids, layerId, held, filter, invalidated } = hiding();
      filter(() => true);
      held();
      filter((n) => n % 3 !== 0 || n === 600);
      held();
      draw.rowFilters.remove(layerId);
      held();
      draw.hidden.add(ids[0]);
      expect(held()).toEqual({ painted: 400, images: 1 });
      expect(invalidated).not.toHaveBeenCalled();
    });

    it('list the points shown again when the layers are drawn feature by feature', () => {
      const { draw, ids, layerId, held, filter, drape } = hiding();
      draw.options.update({ rendering: { cacheGeometry: false } });
      expect(held()).toEqual({ painted: 400, images: 1 });
      expect(drape.excluded.has(ids[0])).toBe(true);
      filter((n) => n !== 0 && n !== 2);
      expect(held()).toEqual({ painted: 399, images: 1 });
      expect(drape.excluded.has(ids[0])).toBe(false);
      draw.rowFilters.remove(layerId);
      expect(held()).toEqual({ painted: 400, images: 1 });
      expect(drape.excluded.has(ids[0])).toBe(true);
      draw.hidden.add(ids[0]);
      held();
      expect(drape.excluded.has(ids[0])).toBe(false);
      draw.hidden.clear();
      held();
      expect(drape.excluded.has(ids[0])).toBe(true);
    });

    it('take in what was hidden while the map had no terrain', () => {
      const { instance, held, filter } = hiding();
      const map = instance.map.map as unknown as { terrain: unknown };
      const terrain = map.terrain;
      map.terrain = null;
      settle(instance);
      filter((n) => n !== 1);
      settle(instance);
      map.terrain = terrain;
      expect(held()).toEqual({ painted: 399, images: 1 });
    });
  });

  it('draw no point one at a time, and make no feature, in a frame', () => {
    const instance = instanceOf();
    instance.draw.features.createMany(shapes(600) as never);
    settle(instance);
    const renderer = rendererOf(instance);
    const processed = vi.spyOn(BatchManager.prototype, 'processFeature');
    const made = renderer.stats.featuresMade;
    instance.map.render();
    expect(processed).not.toHaveBeenCalled();
    expect(renderer.stats.featuresMade).toBe(made);
  });

  it('draw a Circle, a feature of a custom type and a shape not instanced at once, in their places', () => {
    const instance = instanceOf();
    instance.draw.extensions.featureTypes.add({
      type: 'Mark',
      geometry: 'Point',
      renderer: { onAdd() {}, draw() {}, onRemove() {} },
    });
    const point = (x: number) => ({
      type: 'Point',
      geometry: { type: 'Point', coordinates: [x, 0] },
    });
    instance.draw.features.createMany([
      point(-0.5),
      {
        type: 'LineString',
        geometry: {
          type: 'LineString',
          coordinates: [
            [-0.5, 0.2],
            [0.5, 0.3],
          ],
        },
      },
      {
        type: 'Circle',
        geometry: { type: 'Point', coordinates: [0, 0] },
        properties: { 'maplibre-gl-draw:radiusMeters': 500 },
      },
      point(0.1),
      { type: 'Mark', geometry: { type: 'Point', coordinates: [0.2, 0] } },
      { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [square(0.4, 0.4, 0.1)] } },
      { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [square(0.6, 0.4, 0.1)] } },
      point(0.3),
      point(0.5),
    ] as never);
    settle(instance);
    expect(drapeUsed(instance)).toBe(true);
    const draws = drawsOf(instance);
    // The line joins the run of the points before it, whose drawing stops there while the drape
    // paints the line; the polygons after a run drawn at once make
    // a run of their own, drawn by the drape and not here
    expect(draws.map((draw) => [draw.kind, draw.from, draw.to])).toEqual([
      ['rows', 0, 1],
      ['rows', 1, 2],
      ['immediate', 2, 3],
      ['rows', 3, 4],
      ['immediate', 4, 5],
      ['rows', 7, 9],
    ]);
  });

  it('test the points against the terrain on the frames the drape paints only', () => {
    const instance = instanceOf();
    instance.draw.features.createMany(shapes(300) as never);
    let off = false;
    drapeWhile(() => off);
    settle(instance);
    const drawn = vi.spyOn(RowsRenderer.prototype, 'drawRange');
    instance.map.render();
    expect(drawn.mock.calls.length).toBeGreaterThan(0);
    expect(drawn.mock.calls.every((call) => call[7] === true)).toBe(true);
    off = true;
    settle(instance);
    drawn.mockClear();
    instance.map.render();
    expect(drawn.mock.calls.length).toBeGreaterThan(0);
    expect(drawn.mock.calls.every((call) => call[7] === false)).toBe(true);
  });

  it('keep the chunks of both kinds of frame, and cut and build nothing again going from one to the other', () => {
    const instance = instanceOf();
    instance.draw.features.createMany(shapes(600) as never);
    let off = false;
    drapeWhile(() => off);
    settle(instance);
    const renderer = rendererOf(instance);
    const draped = rowsChunks(renderer);
    off = true;
    settle(instance);
    const flat = rowsChunks(renderer);
    expect(flat[0].part).toBe('rows');
    expect(otherChunks(renderer)).toEqual(draped);
    const built = renderer.stats.chunksBuilt;
    const packed = renderer.stats.rowsPacked;
    for (const state of [false, true, false, true]) {
      off = state;
      settle(instance);
      expect(rowsChunks(renderer)).toEqual(state ? flat : draped);
      expect(otherChunks(renderer)).toEqual(state ? draped : flat);
    }
    expect(renderer.stats.chunksBuilt).toBe(built);
    expect(renderer.stats.rowsPacked).toBe(packed);
    // A point moved while the other side is drawn is drawn where it is on both
    const point = instance.draw.features.list().find((feature) => feature.type === 'Point');
    instance.draw.features.update(point?.id as string, {
      geometry: { type: 'Point', coordinates: [0.05, 0.05] },
    });
    settle(instance);
    off = false;
    settle(instance);
    expect(rowsChunks(renderer)).toEqual(draped);
    expect(renderer.stats.chunksBuilt).toBe(built);
  });

  it('draw the points from the chunks of the other frames while their chunk does not fit, and from it once it fits', () => {
    const instance = instanceOf();
    const ledger = instance.engine.customLayer.getGpuLedger();
    let room = false;
    const fits = ledger.fits.bind(ledger);
    // The chunks of the rows find no room (written, and drawn, by the layers); the drape does
    let uploading = 0;
    vi.spyOn(ledger, 'fits').mockImplementation((bytes) =>
      uploading > 0 && !room ? false : fits(bytes),
    );
    const drawLayer = TableLayerRendererClass.prototype.drawLayer;
    vi.spyOn(TableLayerRendererClass.prototype, 'drawLayer').mockImplementation(function (
      this: TableLayerRenderer,
      ...args: Parameters<TableLayerRenderer['drawLayer']>
    ) {
      uploading++;
      try {
        return drawLayer.apply(this, args);
      } finally {
        uploading--;
      }
    });
    const flush = RowsRenderer.prototype.flushUploads;
    vi.spyOn(RowsRenderer.prototype, 'flushUploads').mockImplementation(function (
      this: RowsRenderer,
    ) {
      uploading++;
      try {
        flush.call(this);
      } finally {
        uploading--;
      }
    });
    instance.draw.features.createMany(shapes(300) as never);
    settle(instance);
    expect(drapeUsed(instance)).toBe(true);
    const processed = vi.spyOn(BatchManager.prototype, 'processFeature');
    const ranges = vi.spyOn(RowsRenderer.prototype, 'drawRange');
    const refused = drawsOf(instance);
    // No point one at a time: their rows are drawn from the chunk of the other frames, its points
    // only, tested against the terrain
    expect(refused.map((draw) => [draw.kind, draw.from, draw.to])).toEqual([['rows', 0, 300]]);
    expect(processed).not.toHaveBeenCalled();
    expect(ranges.mock.calls.map((call) => [call[0].part, call[7], call[8]])).toEqual([
      ['rows', true, true],
    ]);
    // The chunk refused holds nothing on the GPU
    const [chunk] = rowsChunks(rendererOf(instance));
    expect(chunk.refused).toBeGreaterThan(0);
    expect(chunk.instanceBuffer).toBeNull();
    room = true;
    settle(instance);
    ranges.mockClear();
    const drawn = drawsOf(instance);
    expect(drawn.map((draw) => draw.kind)).toEqual(['rows']);
    expect(ranges.mock.calls.map((call) => [call[0].part, call[7], call[8] ?? false])).toEqual([
      [DRAPED_ROWS_PART, true, false],
    ]);
    expect(processed).not.toHaveBeenCalled();
  });

  it('are let go, on the side kept apart, when the drape does not fit', () => {
    const instance = instanceOf();
    instance.draw.features.createMany(shapes(600) as never);
    const context = instance.engine.customLayer.getTerrainContext();
    let refused = false;
    const planFrame = DrapePlanner.prototype.planFrame;
    vi.spyOn(DrapePlanner.prototype, 'planFrame').mockImplementation(function (
      this: DrapePlanner,
      ...args: Parameters<DrapePlanner['planFrame']>
    ) {
      if (!refused) return planFrame.apply(this, args);
      setTerrainDrapeDebug(context, {
        ...getTerrainDrapeDebug(context),
        used: false,
        reason: 'gpu-limit: the mesh of 32',
      });
      return false;
    });
    settle(instance);
    const renderer = rendererOf(instance);
    const [draped] = rowsChunks(renderer);
    const ledger = instance.engine.customLayer.getGpuLedger();
    expect(ledger.holds(draped.instanceBuffer)).toBe(true);
    refused = true;
    settle(instance);
    expect(otherChunks(renderer)).toEqual([]);
    expect(ledger.holds(draped.instanceBuffer)).toBe(false);
    expect(ledger.audit()).toBe(true);
  });

  it('draw the frames of the points selected tested against the terrain on those frames only', () => {
    const instance = instanceOf();
    const made = instance.draw.features.createMany(shapes(3_300) as never) as unknown as Array<{
      id: string;
    }>;
    let off = false;
    drapeWhile(() => off);
    settle(instance);
    instance.draw.selection.set(
      'feature',
      made.map((feature) => feature.id),
    );
    const drawn = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
    settle(instance);
    expect(drawn).toHaveBeenCalled();
    expect(drawn.mock.calls.every((call) => call[0].ghosts === true)).toBe(true);
    off = true;
    drawn.mockClear();
    settle(instance);
    expect(drawn).toHaveBeenCalled();
    expect(drawn.mock.calls[drawn.mock.calls.length - 1]?.[0].ghosts).toBe(false);
  });
});

describe('the work of a frame the drape paints', () => {
  /** The work of one frame of a document of `size` features, settled, with `move` before it */
  function frameWork(size: number, move: boolean) {
    const instance = instanceOf();
    instance.draw.features.createMany(shapes(size) as never);
    settle(instance);
    expect(drapeUsed(instance)).toBe(true);
    if (move) {
      const map = instance.map.map as unknown as {
        getCenter: () => { lng: number; lat: number };
        getBounds: () => unknown;
      };
      const bounds = map.getBounds();
      map.getCenter = () => ({ lng: 0.01, lat: 0 });
      map.getBounds = () => {
        const b = bounds as Record<string, () => unknown>;
        return {
          ...b,
          getWest: () => -0.99,
          getEast: () => 1.01,
          getSouthWest: () => ({ lng: -0.99, lat: -1 }),
          getNorthEast: () => ({ lng: 1.01, lat: 1 }),
        };
      };
    }
    const renderer = rendererOf(instance);
    const made = renderer.stats.featuresMade;
    const work = workDuring(countsOf(instance.store), () => instance.map.render());
    const result = {
      rows: work.rowsTouched,
      objects: work.objectsCreated + renderer.stats.featuresMade - made,
    };
    instance.draw.destroy();
    instances.splice(instances.indexOf(instance), 1);
    return result;
  }

  for (const move of [false, true]) {
    const when = move ? 'the camera moved' : 'the camera still';
    it(`touches no row and makes no object, ${when}`, () => {
      for (const what of ['rows', 'objects'] as const) {
        const comparison = compareWork((size) => frameWork(size, move)[what], { zero: true });
        expect(comparison.ratio, what).toBeLessThan(2);
        expect([comparison.small, comparison.large], what).toEqual([0, 0]);
      }
    });
  }
});

describe('a layer of many points beside the polygons, the lines, an image and a Circle, the terrain put on', () => {
  /**
   * The rows drawn at once and the features drawn one at a time, from the frame the terrain is put
   * on until the drawing has nothing left to do, for a document of `size` points beside a layer of
   * the other kinds (as the playground holds them)
   */
  function terrainOnWork(size: number): { atOnce: number; features: number; frames: number } {
    const instance = countedInstance();
    instances.push(instance);
    (instance.map.map as unknown as { getZoom: () => number }).getZoom = () => 13;
    const { draw } = instance;
    draw.features.createMany([
      { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [square(-0.6, -0.6, 0.3)] } },
      { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [square(0.2, 0.2, 0.3)] } },
      {
        type: 'LineString',
        geometry: {
          type: 'LineString',
          coordinates: [
            [-0.7, 0.5],
            [0.7, 0.6],
          ],
        },
      },
      {
        type: 'LineString',
        geometry: {
          type: 'LineString',
          coordinates: [
            [-0.7, -0.5],
            [0.7, -0.4],
          ],
        },
        style: { lineStyle: 'dashed' },
      },
      {
        type: 'Image',
        geometry: { type: 'Point', coordinates: [0.5, -0.5] },
        properties: {
          'maplibre-gl-draw:imageWidth': 100,
          'maplibre-gl-draw:imageHeight': 50,
        },
      },
      {
        type: 'Circle',
        geometry: { type: 'Point', coordinates: [0, 0] },
        properties: { 'maplibre-gl-draw:radiusMeters': 500 },
      },
    ] as never);
    const big = draw.layers.create({ name: 'points' }) as unknown as { id: string } | string;
    const layerId = typeof big === 'string' ? big : big.id;
    const side = Math.ceil(Math.sqrt(size));
    draw.features.createMany(
      Array.from({ length: size }, (_, i) => ({
        type: 'Point',
        layerId,
        geometry: {
          type: 'Point',
          coordinates: [
            -0.9 + (1.8 * (i % side)) / side,
            -0.9 + (1.8 * Math.floor(i / side)) / side,
          ],
        },
      })) as never,
    );
    settle(instance);
    // The terrain comes
    Object.assign(instance.map.map as object, {
      terrain: demTerrain(),
      queryTerrainElevation: ([lng, lat]: [number, number]) => 100 + 40 * lng + 25 * lat,
    });
    const renderer = rendererOf(instance);
    const processed = vi.spyOn(BatchManager.prototype, 'processFeature');
    let atOnce = 0;
    let frames = 0;
    for (; frames < 60; frames++) {
      const record = drawsOf(instance);
      for (const draw of record) if (draw.kind === 'immediate') atOnce += draw.to - draw.from;
      if (frames > 2 && !draw.hasPendingWork()) break;
    }
    expect(drapeUsed(instance)).toBe(true);
    const features = processed.mock.calls.length;
    processed.mockRestore();
    void renderer;
    instance.draw.destroy();
    instances.splice(instances.indexOf(instance), 1);
    return { atOnce, features, frames };
  }

  it('draws a few rows at once, whatever the number of the points', () => {
    for (const what of ['atOnce', 'features'] as const) {
      const comparison = compareWork((size) => terrainOnWork(size)[what]);
      expect(comparison.ratio, what).toBeLessThan(2);
      // The Circle, in each frame
      expect(comparison.large, what).toBeLessThan(200);
    }
  });
});
