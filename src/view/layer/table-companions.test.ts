// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The companions of the rows drawn from the chunks (`TableCompanions`), on the GL that counts its
 * calls: each drawn once, right before the row of its feature, where the chunk draws the row and
 * nowhere else, from the feature as it is drawn, with no chunk cut or built for it; and those of
 * the rows drawn at once, as before
 */

import type { CustomRenderMethodInput } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX, drawPropertyKey } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import type { Feature } from '../../store/types.js';
import { createDrapedInstance, putDemTerrain, renderInput } from '../../test-utils.js';
import { createFeatureCompanionRegistry } from '../feature-companion.js';
import { BatchManager } from '../renderers/batch-manager.js';
import { DRAPED_ROWS_PART, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import { getTerrainDrapeDebug } from '../terrain/state.js';
import { TableCompanions, type TableCompanionsHost } from './table-companions.js';
import type { TableDrawDeps, TableDrawRecord, TableLayerFrame } from './table-draw-types.js';
import type { GroupCache, TableChunk } from './table-group-cache.js';
import {
  type TableLayerRenderer,
  TableLayerRenderer as TableLayerRendererClass,
} from './table-retained.js';

type Instance = ReturnType<typeof instanceOf>;

/** The sketch of the select mode that moves the features */
const MOVE = `${DRAW_PROPERTY_PREFIX}move`;

const destroyed: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const destroy of destroyed.splice(0)) destroy();
});

/** An instance on the counting GL, destroyed at the end of the test */
function instanceOf() {
  const instance = createDrapedInstance();
  destroyed.push(() => instance.draw.destroy());
  return instance;
}

function rendererOf({ engine }: Instance): TableLayerRenderer {
  const renderer = engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

/** Draws frames until the drawing has no work left (throws past 60) */
function settle(
  instance: Instance,
  input: () => CustomRenderMethodInput = () => renderInput(),
): void {
  for (let frame = 1; frame <= 60; frame++) {
    instance.map.render(input());
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** What a provider drew: the name of the feature (`n`), and the first position it was given */
interface Drawn {
  readonly provider: string;
  readonly name: unknown;
  readonly at: readonly number[];
  readonly lead: unknown;
}

/** What was drawn, in order: a companion, or a range of rows */
type Log = Array<Drawn | TableDrawRecord>;

const logs = new WeakMap<Instance, { log: Log }>();

/** The first position of coordinates of any depth */
function firstOf(coordinates: unknown): number[] {
  const list = coordinates as unknown[];
  return typeof list[0] === 'number' ? (list as number[]) : firstOf(list[0]);
}

/** Adds a provider of the companions of the features with a `lead` */
function addProvider(instance: Instance, name = 'lead'): void {
  let held = logs.get(instance);
  if (!held) {
    held = { log: [] };
    logs.set(instance, held);
  }
  const to = held;
  instance.draw.extensions.companionProviders.add({
    name,
    has: (feature) => feature.getProperty('lead') !== undefined,
    draw(feature) {
      to.log.push({
        provider: name,
        name: feature.properties.n,
        at: firstOf((feature.geometry as { coordinates: unknown }).coordinates),
        lead: feature.properties.lead,
      });
    },
    hitTest: () => null,
  });
}

/** What one frame draws, in order */
function frameOf(
  instance: Instance,
  input: () => CustomRenderMethodInput = () => renderInput(),
): Log {
  const log: Log = [];
  const held = logs.get(instance);
  if (held) held.log = log;
  const renderer = rendererOf(instance);
  renderer.recordDraws(log as TableDrawRecord[]);
  instance.map.render(input());
  renderer.recordDraws(null);
  return log;
}

/** The order of a frame in words: `0-3` for the rows of a chunk, `>name` for a companion */
function wordsOf(log: Log): string[] {
  return log.map((each) => {
    if ('provider' in each) return `>${each.name}`;
    const rows = `${each.from}-${each.to}`;
    return `${each.kind === 'rows' ? '' : `${each.kind} `}${each.delta ? 'delta ' : ''}${rows}`;
  });
}

const companionsOf = (log: Log): Drawn[] => log.filter((each) => 'provider' in each);

/** `count` points in view, those of `leads` with a companion, each named by its number */
function points(count: number, leads: readonly number[]) {
  return Array.from({ length: count }, (_, n) => ({
    type: 'Point',
    geometry: { type: 'Point', coordinates: [-0.5 + n / count, 0] },
    properties: leads.includes(n) ? { n, lead: 1 } : { n },
  }));
}

function create(instance: Instance, features: unknown[]): string[] {
  const made = instance.draw.features.createMany(features as never) ?? [];
  return made.map(({ id }) => id);
}

/** An instance drawn, with a provider and `count` points */
function drawnPoints(count: number, leads: readonly number[]) {
  const instance = instanceOf();
  addProvider(instance);
  const ids = create(instance, points(count, leads));
  settle(instance);
  return { instance, ids };
}

function squareAt(x: number, y: number, properties: Record<string, unknown>) {
  const s = 0.1;
  const ring = [
    [x, y],
    [x + s, y],
    [x + s, y + s],
    [x, y + s],
    [x, y],
  ];
  return { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] }, properties };
}

/** Moves features with the sketch of the select mode */
function move(instance: Instance, target: string[], dx: number): void {
  instance.engine.sketches.put({
    id: MOVE,
    edit: {
      kind: 'transform',
      target,
      operation: { kind: 'translate', from: [0, 0], to: [dx, 0] },
    },
  });
}

describe('the companions of the rows of a chunk', () => {
  it('are drawn right before their rows: at the start, in the middle, two in a row, at the end', () => {
    const { instance } = drawnPoints(10, [0, 4, 5, 9]);
    expect(wordsOf(frameOf(instance))).toEqual([
      '>0',
      '0-4',
      '>4',
      '4-5',
      '>5',
      '5-9',
      '>9',
      '9-10',
    ]);
    // None is drawn at once
    const atOnce: string[] = [];
    rendererOf(instance).forEachDrawnAtOnce(({ id }) => atOnce.push(id));
    expect(atOnce).toEqual([]);
  });

  it('are drawn from the first frame that draws the chunk, the first row included', () => {
    const instance = instanceOf();
    addProvider(instance);
    create(instance, points(3, [0]));
    const seen: string[][] = [];
    for (let frame = 0; frame < 10; frame++) {
      const words = wordsOf(frameOf(instance));
      // Never one without the other
      expect(words.length === 0 || words.includes('>0')).toBe(true);
      if (words.length > 0) seen.push(words);
    }
    expect(seen.at(-1)?.[0]).toBe('>0');
  });

  it('are drawn once for a row of the delta, and once when it is in a row group', () => {
    const { instance } = drawnPoints(3_000, [7]);
    create(instance, [
      { ...points(1, [0])[0], properties: { n: 'new', lead: 1 } },
      { ...points(1, [])[0], properties: { n: 'after' } },
    ]);
    // Each is drawn once in every frame, in the delta first and in a row group in the end
    const drawnFrom: string[] = [];
    for (let frame = 0; frame < 20; frame++) {
      const log = frameOf(instance);
      expect(companionsOf(log).map(({ name }) => name)).toEqual([7, 'new']);
      const at = log.findIndex((each) => 'provider' in each && each.name === 'new');
      drawnFrom.push((log[at + 1] as TableDrawRecord).delta ? 'delta' : 'group');
    }
    expect(drawnFrom[0]).toBe('delta');
    expect(drawnFrom.at(-1)).toBe('group');
  });

  it('are not drawn for a row hidden, out of the view, without a geometry or hidden by a sketch', () => {
    const { instance, ids } = drawnPoints(6, [1, 2, 3, 4]);
    instance.draw.hidden.add(ids[1]);
    instance.draw.features.update(ids[2], { visible: false });
    instance.draw.features.update(ids[3], { geometry: { type: 'Point', coordinates: [30, 0] } });
    settle(instance);
    expect(companionsOf(frameOf(instance)).map(({ name }) => name)).toEqual([4]);
    instance.draw.sketches.add({
      id: 'gone',
      edit: { kind: 'update', featureId: ids[4], patch: { visible: false } },
    });
    expect(companionsOf(frameOf(instance))).toEqual([]);
    instance.draw.sketches.remove('gone');
    settle(instance);
    expect(companionsOf(frameOf(instance)).map(({ name }) => name)).toEqual([4]);
    // A row that lost its geometry holds nothing to draw
    const { store } = instance.engine.context;
    store.updateFeature(ids[4], { geometry: { type: 'Point', coordinates: [] } } as never);
    settle(instance);
    expect(companionsOf(frameOf(instance))).toEqual([]);
    instance.draw.hidden.clear();
    settle(instance);
    expect(companionsOf(frameOf(instance)).map(({ name }) => name)).toEqual([1]);
  });

  it('are given the feature with its new values in the next frame, in a chunk and drawn at once', () => {
    const instance = instanceOf();
    addProvider(instance);
    const image = {
      type: 'Image',
      geometry: { type: 'Point', coordinates: [0.4, 0.4] },
      properties: {
        n: 'image',
        lead: 1,
        [drawPropertyKey('imageWidth')]: 20,
        [drawPropertyKey('imageHeight')]: 10,
        [drawPropertyKey('createdZoom')]: 7,
      },
    };
    const ids = create(instance, [squareAt(0, 0, { n: 'area', lead: 1 }), image]);
    settle(instance);
    const built = rendererOf(instance).stats.chunksBuilt;
    const leads = () => companionsOf(frameOf(instance)).map(({ name, lead }) => [name, lead]);
    expect(leads()).toEqual([
      ['area', 1],
      ['image', 1],
    ]);
    for (const id of ids) instance.draw.features.update(id, { properties: { lead: 2 } });
    expect(leads()).toEqual([
      ['area', 2],
      ['image', 2],
    ]);
    // The row stays in its chunk, which is not built again
    const log = frameOf(instance);
    expect(log.some((each) => 'delta' in each)).toBe(false);
    expect(rendererOf(instance).stats.chunksBuilt).toBe(built);
  });

  it('are given the shape moved during a drag, with no chunk built, from out of the view too', () => {
    const instance = instanceOf();
    addProvider(instance);
    const far = { ...points(1, [0])[0], properties: { n: 'far', lead: 1 } };
    const [near, away] = create(instance, [
      squareAt(0, 0, { n: 'near', lead: 1 }),
      { ...far, geometry: { type: 'Point', coordinates: [30, 0] } },
      ...points(5, []),
    ]);
    settle(instance);
    expect(companionsOf(frameOf(instance)).map(({ name }) => name)).toEqual(['near']);
    instance.draw.selection.set('feature', [near, away]);
    move(instance, [near, away], -0.1);
    settle(instance);
    const { chunksBuilt } = rendererOf(instance).stats;
    move(instance, [near], -0.3);
    expect(companionsOf(frameOf(instance))).toEqual([
      expect.objectContaining({ name: 'near', at: [expect.closeTo(-0.3, 5), 0] }),
    ]);
    move(instance, [near, away], -29.8);
    settle(instance);
    expect(companionsOf(frameOf(instance))).toEqual([
      expect.objectContaining({ name: 'far', at: [expect.closeTo(0.2, 5), 0] }),
    ]);
    expect(rendererOf(instance).stats.chunksBuilt).toBe(chunksBuilt);
  });

  it('are drawn in the order the providers were added, and added with no chunk built again', () => {
    const { instance } = drawnPoints(5, [2]);
    const { chunksBuilt } = rendererOf(instance).stats;
    addProvider(instance, 'second');
    settle(instance);
    const log = frameOf(instance);
    expect(companionsOf(log).map(({ provider }) => provider)).toEqual(['lead', 'second']);
    expect(wordsOf(log)).toEqual(['0-2', '>2', '>2', '2-5']);
    instance.draw.extensions.companionProviders.remove('lead');
    settle(instance);
    expect(companionsOf(frameOf(instance)).map(({ provider }) => provider)).toEqual(['second']);
    expect(rendererOf(instance).stats.chunksBuilt).toBe(chunksBuilt);
  });

  it('are drawn once for each copy of the world a row is in view on', () => {
    const { instance, ids } = drawnPoints(3, [0, 1]);
    const place = (id: string, lng: number) =>
      instance.draw.features.update(id, { geometry: { type: 'Point', coordinates: [lng, 0] } });
    place(ids[0], 179.9);
    place(ids[1], -179.9);
    place(ids[2], 179.8);
    const west = 179.5;
    const east = 180.5;
    Object.assign(instance.map.map as object, {
      getCenter: () => ({ lng: 180, lat: 0 }),
      getBounds: () => ({
        getWest: () => west,
        getEast: () => east,
        getSouth: () => -1,
        getNorth: () => 1,
        getSouthWest: () => ({ lng: west, lat: -1 }),
        getNorthEast: () => ({ lng: east, lat: 1 }),
      }),
    });
    settle(instance);
    const names = companionsOf(frameOf(instance)).map(({ name }) => name);
    expect([...names].sort()).toEqual([0, 1]);
  });
});

describe('the rows a companion is drawn with', () => {
  it('are those the chunk draws, of the ranges it draws only', () => {
    const drawn: string[] = [];
    const feature = (n: number) =>
      ({ id: `f${n}`, type: 'Point', style: {}, properties: { n } }) as unknown as Feature;
    const group = {} as RowGroup;
    const companions = new TableCompanions({
      reader: {
        refOfId: (id) => Number(id.slice(1)),
        placeOf: (ref) => ({ group, row: ref, layerId: 'l' }),
        hasGeometry: () => true,
        typeOf: () => 'Point',
      } as TableCompanionsHost['reader'],
      chunks: {
        drawRange: (_set, _chunk, from, to) => drawn.push(`${from}-${to}`),
        // The chunk of the rows 4 to 8 of the other frames is not built yet
        rowsDrawn: () => [
          { from: 0, to: 4 },
          { from: 8, to: 10 },
        ],
      },
      over: (each) => each,
      hidden: () => false,
      inView: () => true,
    });
    const registry = createFeatureCompanionRegistry();
    registry.register({
      id: 'lead',
      has: () => true,
      draw: ({ properties }) => drawn.push(`>${properties.n}`),
      hitTest: () => null,
      onCompanionClick: () => undefined,
    });
    const holders = [3, 4, 7, 8].map(feature);
    companions.begin(
      registry,
      { featuresMatchingSample: () => holders, subscribe: () => () => {} },
      1,
    );
    companions.drawRange(
      { group } as GroupCache,
      { type: 'rows', draped: true, range: { from: 0, to: 10 } } as TableChunk,
      0,
      10,
      {} as TableLayerFrame,
      { companions: registry } as TableDrawDeps,
    );
    expect(drawn).toEqual(['0-3', '>3', '3-8', '>8', '8-10']);
  });
});

describe('the companions of the rows drawn otherwise', () => {
  /** Has the features drawn one at a time logged among the rest */
  function logOnes(instance: Instance): void {
    const process = BatchManager.prototype.processFeature;
    vi.spyOn(BatchManager.prototype, 'processFeature').mockImplementation(function (
      this: BatchManager,
      ...args: Parameters<BatchManager['processFeature']>
    ) {
      const held = logs.get(instance);
      held?.log.push({ provider: 'body', name: args[0].properties.n, at: [], lead: null });
      return process.apply(this, args);
    });
  }
  const orderOf = (log: Log) =>
    companionsOf(log).map(({ provider, name }) => (provider === 'body' ? `${name}` : `>${name}`));

  it('are drawn once right before the row by kind, where the row takes and loses them', () => {
    const { instance, ids } = drawnPoints(4, [1]);
    rendererOf(instance).setDrawingByKind(true);
    logOnes(instance);
    settle(instance);
    expect(orderOf(frameOf(instance))).toEqual(['>1', '1']);
    instance.draw.features.update(ids[2], { properties: { lead: 1 } });
    settle(instance);
    expect(orderOf(frameOf(instance))).toEqual(['>1', '1', '>2', '2']);
    // Providers that come and go classify the rows again
    instance.draw.extensions.companionProviders.remove('lead');
    settle(instance);
    expect(orderOf(frameOf(instance))).toEqual([]);
    // Added while the rows are drawn in one draw, and drawn by kind afterwards
    rendererOf(instance).setDrawingByKind(false);
    settle(instance);
    addProvider(instance);
    settle(instance);
    expect(wordsOf(frameOf(instance))).toContain('>1');
    rendererOf(instance).setDrawingByKind(true);
    settle(instance);
    expect(orderOf(frameOf(instance))).toEqual(['>1', '1', '>2', '2']);
  });

  it('are drawn once right before an image and a feature of a custom type', () => {
    const instance = instanceOf();
    addProvider(instance);
    instance.draw.extensions.featureTypes.add({
      type: 'Mark',
      geometry: 'Point',
      renderer: {
        onAdd() {},
        draw(feature) {
          logs
            .get(instance)
            ?.log.push({ provider: 'body', name: feature.properties.n, at: [], lead: null });
        },
        onRemove() {},
      },
    });
    const at = { type: 'Point', coordinates: [0, 0] };
    const size = {
      [drawPropertyKey('imageWidth')]: 20,
      [drawPropertyKey('imageHeight')]: 10,
      [drawPropertyKey('createdZoom')]: 7,
    };
    create(instance, [
      { type: 'Mark', geometry: at, properties: { n: 'mark', lead: 1 } },
      { type: 'Image', geometry: at, properties: { n: 'image', lead: 1, ...size } },
    ]);
    logOnes(instance);
    settle(instance);
    expect(orderOf(frameOf(instance))).toEqual(['>mark', 'mark', '>image', 'image']);
  });

  it('are drawn on a frame the drape paints for the points, once, and not for the areas', () => {
    const instance = instanceOf();
    putDemTerrain(instance.map);
    addProvider(instance);
    create(instance, [
      points(1, [0])[0],
      squareAt(0.2, 0.2, { n: 'area', lead: 1 }),
      { ...points(1, [0])[0], properties: { n: 'second', lead: 1 } },
    ]);
    settle(instance);
    const terrain = instance.engine.customLayer.getTerrainContext();
    expect(getTerrainDrapeDebug(terrain).used).toBe(true);
    // The points stop where the drape goes on with the area
    expect(wordsOf(frameOf(instance))).toEqual(['>0', '0-1', '1-2', '>second', '2-3']);
  });

  it('are drawn with the points of a chunk that finds no room, from the chunks of the other frames', () => {
    const instance = instanceOf();
    putDemTerrain(instance.map);
    addProvider(instance);
    const ledger = instance.engine.customLayer.getGpuLedger();
    const fits = ledger.fits.bind(ledger);
    // The chunks of the rows find no room, written in the drawing of the layers or by the queue
    let writing = 0;
    let room = false;
    vi.spyOn(ledger, 'fits').mockImplementation((bytes) => (!writing || room) && fits(bytes));
    const during = <T>(fn: () => T): T => {
      writing++;
      try {
        return fn();
      } finally {
        writing--;
      }
    };
    const { drawLayer } = TableLayerRendererClass.prototype;
    vi.spyOn(TableLayerRendererClass.prototype, 'drawLayer').mockImplementation(function (
      this: TableLayerRenderer,
      ...args: Parameters<TableLayerRenderer['drawLayer']>
    ) {
      return during(() => drawLayer.apply(this, args));
    });
    const { flushUploads } = RowsRenderer.prototype;
    vi.spyOn(RowsRenderer.prototype, 'flushUploads').mockImplementation(function (
      this: RowsRenderer,
    ) {
      during(() => flushUploads.call(this));
    });
    // An area for the drape to paint
    create(instance, [...points(6, [2, 3]), squareAt(0.6, 0.6, { n: 'area' })]);
    settle(instance);
    const terrain = instance.engine.customLayer.getTerrainContext();
    expect(getTerrainDrapeDebug(terrain).used).toBe(true);
    const ranges = vi.spyOn(RowsRenderer.prototype, 'drawRange');
    const inOrder = ['0-2', '>2', '2-3', '>3', '3-6', '6-7'];
    expect(wordsOf(frameOf(instance))).toEqual(inOrder);
    // From the chunk of the other frames
    expect(ranges.mock.calls.map(([gpu]) => gpu.part)).toEqual(['rows', 'rows', 'rows', 'rows']);
    room = true;
    settle(instance);
    ranges.mockClear();
    expect(wordsOf(frameOf(instance))).toEqual(inOrder);
    expect(new Set(ranges.mock.calls.map(([gpu]) => gpu.part))).toEqual(
      new Set([DRAPED_ROWS_PART]),
    );
  });
});
