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
import { createEngine } from '../api/impl/engine.js';
import { geometryColumnOf, newRowFields } from '../api/impl/feature-rows.js';
import { checkDrawOptions, toEngineOptions } from '../api/impl/options.js';
import type { Feature } from '../api/model.js';
import type { DrawOptions } from '../api/options.js';
import { createDraw } from '../index.js';
import { createOrderKeyBetween, createStore, type Store } from '../store/index.js';
import { prepareTable } from '../table/index.js';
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
 * GPU side of the instance through it. Nothing is kept outside what it gives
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
  return { draw };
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
  },
};
