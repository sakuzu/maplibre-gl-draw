// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The script of the end-to-end test page
 *
 * It is bundled from the sources (not from dist) by the harness and loaded into headless
 * Chromium. maplibre-gl stays external and resolves to maplibre's own build through the import
 * map of the page, so the engine and the page share one maplibre.
 *
 * Besides the public entry point, the page carries the table subpath, the test terrain
 * (`dem-fixture.ts`), the few internals the terrain tests read the GPU side of the engine
 * through, the built-in Store the tests of a replaced Store fill with rows before the
 * instance, and a way to make a draw instance whose engine the page keeps
 * (`createDrawWithEngine`), for the tests that read the GPU side of the instance.
 */

import * as maplibregl from 'maplibre-gl';
import { createDrawOnEngine } from '../api/impl/create-draw.js';
import { createEngine, type Engine } from '../api/impl/engine.js';
import { geometryColumnOf, newRowFields } from '../api/impl/feature-rows.js';
import { checkDrawOptions, toEngineOptions } from '../api/impl/options.js';
import type { Feature } from '../api/model.js';
import type { DrawOptions } from '../api/options.js';
import { createDraw } from '../index.js';
import type { BoundingBoxCoords } from '../shared/types/selection-box.js';
import { createOrderKeyBetween, createStore, type Store } from '../store/index.js';
import { prepareTable } from '../table/index.js';
import {
  AGGREGATE_LINE,
  AGGREGATE_TARGET_WIDTH,
  EXTENT_FAR_DEPTH,
  EXTENT_ROWS_PER_LINE,
  EXTENT_SIDE,
  EXTENT_TARGET_WIDTH,
  extentDegreesOf,
  extentMissing,
} from '../view/motion-extents/extent-targets.js';
import { PointShapeRenderer } from '../view/renderers/point/point-shape.js';
import { RowsRenderer } from '../view/renderers/rows/rows-renderer.js';
import { StrokeRenderer } from '../view/renderers/stroke.js';
import { DemAtlas } from '../view/terrain/dem-atlas.js';
import {
  getMapTerrain,
  getRenderableTerrainTiles,
  getTerrainTileData,
} from '../view/terrain/detect.js';
import { TERRAIN_SAMPLE_GLSL } from '../view/terrain/drape/shared.js';
import { addTestTerrain, installTestDem, TEST_PEAK, testElevation } from './dem-fixture.js';

installTestDem(maplibregl);

/** Writes features of one layer to a Store as rows, one after another at the front of it */
function writeFeatureRows(store: Store, features: readonly Feature[]): boolean {
  let key: string | undefined;
  const places = features.map((feature) => {
    key = createOrderKeyBetween(key, undefined);
    return { parent: feature.groupId ?? feature.layerId, orderKey: key };
  });
  return store.createRows({
    ids: features.map((feature) => feature.id),
    fields: newRowFields(features, places),
    geometry: geometryColumnOf(
      features.map((feature) => feature.geometry),
      2,
    ),
  });
}

/**
 * Makes a draw instance on a map as `createDraw` does (from an engine and the draw on it, as
 * `createCountedInstance` of the test helpers does), and keeps its engine: what it gives reads the
 * GPU side of the instance through it (the extents of the rows moved, and what runs their pass).
 * Nothing is kept outside what it gives
 */
function createDrawWithEngine(map: maplibregl.Map, options: DrawOptions = {}) {
  checkDrawOptions(options);
  let isExternalEntry = options.isExternalEntry;
  const engine = createEngine(
    map,
    toEngineOptions(options, (id) => isExternalEntry?.(id) === true),
    { deferDefaultMode: true },
  );
  const draw = createDrawOnEngine(engine, options, (fn) => {
    isExternalEntry = fn;
  });
  engine.enterDefaultMode();
  return {
    draw,
    readMotionExtents: (layerId: string) => readMotionExtents(engine, layerId),
    /** The extents of the aggregates as the CPU read them back last, without reading the GPU */
    readBack: () => readBack(engine),
    /** The extents of the rows moved of the instance (null while it draws no rows) */
    rowExtents: () => engine.customLayer.getRowExtents(),
    /** The registry of the selection UI (the resize handles a type adds are registered in it) */
    selectionExtensions: engine.context.selectionScope.extensions,
    /** The ledger of what the instance holds on the GPU */
    gpuLedger: () => engine.customLayer.getGpuLedger(),
  };
}

/** A box `[west, south, east, north]` in degrees */
type ExtentBox = [number, number, number, number];

/**
 * The extents of the rows of a layer moved by the sketches as the GPU holds them now (a row of a
 * group with a target: its box, or null for a row without extents, a texel not written or the far
 * mark), the rows written as the far mark, A, the extents of the aggregates and the counts of the
 * passes
 */
function readMotionExtents(engine: Engine, layerId: string) {
  const extents = engine.customLayer.getRowExtents();
  const table = engine.customLayer.getTableRenderer();
  if (!extents || !table) return null;
  const reader = table.rowsRead;
  const anchor = extents.anchor;
  const rows: Record<string, ExtentBox | null> = {};
  const far: string[] = [];
  for (const { group, rows: count, values } of extents.readTargets(layerId)) {
    for (let row = 0; row < count; row++) {
      const id = reader.idOf(reader.refOf(group, row));
      if (id === undefined) continue;
      rows[id] = values && anchor ? extentBoxOf(values, row, anchor) : null;
      if (values && values[extentTexelOf(row, EXTENT_SIDE.west)] === EXTENT_FAR_DEPTH) far.push(id);
    }
  }
  return {
    anchor: anchor ? [anchor[0], anchor[1]] : null,
    rows,
    far,
    aggregates: readAggregates(engine),
    passRuns: { ...extents.passRuns },
    passDraws: { ...extents.passDraws },
  };
}

/**
 * The extents of the aggregates (the selection, and the sets framed in a color) as the GPU holds
 * them now, and what they are drawn with besides: the sets they lean with, and the boxes of their
 * rows no sketch moves (null while none is gathered)
 */
function readAggregates(engine: Engine) {
  const read = engine.customLayer.getRowExtents()?.readAggregates();
  const gathers = engine.customLayer.getGathers();
  if (!read || !gathers) return null;
  const { anchor, values } = read;
  const boxAt = (line: number): ExtentBox | null =>
    boxOfSides((side) => values[line * AGGREGATE_TARGET_WIDTH + side] as number, anchor);
  const { selection, sets } = gathers;
  const few = selection?.few ?? null;
  const edges = (box: BoundingBoxCoords | null): ExtentBox | null =>
    box && [box.topLeft[0], box.bottomRight[1], box.bottomRight[0], box.topLeft[1]];
  return {
    anchor: [anchor[0], anchor[1]],
    selection: selection && {
      all: boxAt(AGGREGATE_LINE.selection),
      areas: boxAt(AGGREGATE_LINE.areas),
      tilts: [...selection.tilts],
      few: few && {
        moved: few.moved.length,
        still: edges(few.still),
        stillAreas: edges(few.stillAreas),
        hasArea: few.hasArea,
      },
    },
    sets: sets.map(({ set, line, tilt, others }) => ({
      id: set.id,
      line,
      tilt,
      others: others && [...others],
      box: boxAt(line),
    })),
  };
}

/**
 * The extents of the aggregates as the CPU read them back last (null for none), and the boxes it
 * makes of them with what they do not hold (`getReadBox`). Nothing is asked of the GPU, so that a
 * frame that reads it is as one that does not
 */
function readBack(engine: Engine) {
  const { customLayer } = engine;
  const read = customLayer.getReadback()?.latest();
  if (!read) return null;
  const { anchor, selection, sets } = read.frame;
  const copy = (box: readonly number[] | null) => box && [...box];
  const boxOf = (asked: Parameters<typeof customLayer.getReadBox>[0]) => {
    const made = customLayer.getReadBox(asked);
    if (typeof made === 'string') return null;
    return { box: [...made.box], corners: made.corners && [...made.corners] };
  };
  return {
    anchor: [anchor[0], anchor[1]],
    selection: selection && {
      all: copy(read.boxAt(AGGREGATE_LINE.selection)),
      areas: copy(read.boxAt(AGGREGATE_LINE.areas)),
      tilts: [...selection.tilts],
    },
    sets: sets.map(({ set, line, tilt }) => ({
      id: set.id,
      tilt,
      box: copy(read.boxAt(line)),
      whole: boxOf(set),
    })),
    whole: boxOf('selection'),
    wholeAreas: boxOf('areas'),
  };
}

/** The place of the texel of a side of a row in the values of its target, line by line */
function extentTexelOf(row: number, side: number): number {
  const line = Math.floor(row / EXTENT_ROWS_PER_LINE) * EXTENT_TARGET_WIDTH;
  return line + side * EXTENT_ROWS_PER_LINE + (row % EXTENT_ROWS_PER_LINE);
}

/**
 * The box of a row from the texels of its target (null for a row without extents: not written, or
 * written as the far mark)
 */
function extentBoxOf(
  values: Float32Array,
  row: number,
  anchor: readonly [number, number],
): ExtentBox | null {
  return boxOfSides((side) => values[extentTexelOf(row, side)] as number, anchor);
}

/** The box four sides held stand for, from A (null for sides not written, or the far mark) */
function boxOfSides(
  at: (side: number) => number,
  anchor: readonly [number, number],
): ExtentBox | null {
  const west = at(EXTENT_SIDE.west);
  if (extentMissing(west)) return null;
  return [
    anchor[0] - extentDegreesOf(west),
    anchor[1] - extentDegreesOf(at(EXTENT_SIDE.south)),
    anchor[0] + extentDegreesOf(at(EXTENT_SIDE.east)),
    anchor[1] + extentDegreesOf(at(EXTENT_SIDE.north)),
  ];
}

(window as unknown as { e2e: unknown }).e2e = {
  maplibregl,
  createDraw,
  prepareTable,
  terrain: { addTestTerrain, TEST_PEAK, testElevation },
  internals: {
    DemAtlas,
    createStore,
    writeFeatureRows,
    getMapTerrain,
    getRenderableTerrainTiles,
    getTerrainTileData,
    TERRAIN_SAMPLE_GLSL,
    createDrawWithEngine,
    RowsRenderer,
    StrokeRenderer,
    PointShapeRenderer,
  },
};
