// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The points of a chunk of the frames the drape paints that does not fit on the GPU, with both
 * copies of the world in view: they are drawn from the chunks of the other frames, which only the
 * passes that see such a chunk cut and build
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, expect, it, vi } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import { createStore } from '../../store/built-in/create-store.js';
import { lookAt, onTerrain, settle, type TurnsInstance } from '../../test-support/turns.js';
import { createCountingGL, createCountingStore, createDrawingMapStub } from '../../test-utils.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import { getTerrainDrapeDebug } from '../terrain/state.js';
import { TableLayerRenderer } from './table-retained.js';

const instances: TurnsInstance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** An instance on the counting GL, whose allocations succeed (the drape checks them) */
function countedInstance(): TurnsInstance {
  const gl = new Proxy(createCountingGL().gl as object, {
    get(target, prop) {
      if (prop === 'getError') return () => Reflect.get(target, 'NO_ERROR');
      return Reflect.get(target, prop);
    },
  }) as WebGL2RenderingContext;
  const map = createDrawingMapStub(gl);
  const options = { store: createCountingStore(createStore()).store };
  checkDrawOptions(options);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(options, () => false),
    { deferDefaultMode: true },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  const instance = { draw, engine, map };
  instances.push(instance);
  return instance;
}

/** Has no chunk of the rows find room on the GPU while the layers write and draw it (the drape does) */
function refuseChunks(instance: TurnsInstance): void {
  const ledger = instance.engine.customLayer.getGpuLedger();
  const fits = ledger.fits.bind(ledger);
  let depth = 0;
  vi.spyOn(ledger, 'fits').mockImplementation((bytes) => depth === 0 && fits(bytes));
  const refusing = <A extends unknown[], R>(fn: (this: never, ...args: A) => R) =>
    function (this: unknown, ...args: A): R {
      depth++;
      try {
        return fn.apply(this as never, args);
      } finally {
        depth--;
      }
    };
  const { drawLayer } = TableLayerRenderer.prototype;
  const { flushUploads } = RowsRenderer.prototype;
  vi.spyOn(TableLayerRenderer.prototype, 'drawLayer').mockImplementation(refusing(drawLayer));
  vi.spyOn(RowsRenderer.prototype, 'flushUploads').mockImplementation(refusing(flushUploads));
}

/** The chunk a frame the drape paints draws the points from, one of the other frames */
function pointsFrom(instance: TurnsInstance): RowsChunk {
  const drawn = vi.spyOn(RowsRenderer.prototype, 'drawRange');
  instance.map.render();
  const calls = drawn.mock.calls.slice();
  drawn.mockRestore();
  expect(getTerrainDrapeDebug(instance.engine.customLayer.getTerrainContext()).used).toBe(true);
  expect(calls.map(([gpu]) => gpu.part)).toEqual(['rows']);
  return calls[0][0];
}

it('are drawn from the new cut, and the work ends, with rows the other copy alone shows', () => {
  const instance = countedInstance();
  lookAt(instance, [179, 181], 13);
  onTerrain(instance);
  refuseChunks(instance);
  instance.draw.extensions.featureTypes.add({
    type: 'Mark',
    geometry: 'Point',
    renderer: { onAdd() {}, draw() {}, onRemove() {} },
  });
  const square = [
    [-179.95, 0],
    [-179.94, 0],
    [-179.94, 0.01],
    [-179.95, 0.01],
    [-179.95, 0],
  ];
  // The feature of a custom type is drawn at once and cuts the run: the polygons are of a chunk of
  // their own, which the pass that draws the points does not build, and the other pass, with no
  // point to draw, neither
  instance.draw.features.createMany([
    ...Array.from({ length: 20 }, (_, i) => ({
      type: 'Point',
      geometry: { type: 'Point', coordinates: [179.2 + i * 1e-3, 0] },
    })),
    { type: 'Mark', geometry: { type: 'Point', coordinates: [179.3, 0] } },
    ...Array.from({ length: 20 }, () => ({
      type: 'Polygon',
      geometry: { type: 'Polygon', coordinates: [square] },
    })),
  ] as never);
  settle(instance);
  const before = pointsFrom(instance);
  const [{ id }] = instance.draw.layers.list();
  instance.draw.layers.update(id, { styleRule: { kind: 'single', color: '#ff0000' } });
  settle(instance);
  expect(pointsFrom(instance)).not.toBe(before);
});
