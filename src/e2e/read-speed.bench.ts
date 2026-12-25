// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The time of the reads of many rows, run by hand (`npx vitest bench --run src/e2e/read-speed.bench.ts`;
 * it is here, with the tests run apart, so that it is neither built nor run by `npm test`): the box of
 * a selection of 50,000 features of a layer of 100,000, the IDs of its set, a set of the same IDs,
 * a set framed in a color of them and of the layer and its box, and the box of the layer.
 *
 * Each read is run three times to warm up and five times more; the median of the five is written
 * to the console. The numbers are not checked: they are read and reported by hand.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { bench, describe } from 'vitest';
import type { Draw } from '../api/draw.js';
import { createDrawOnEngine } from '../api/impl/create-draw.js';
import { createEngine } from '../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../api/impl/options.js';
import { createIdSet, type IdSet } from '../api/model.js';
import { createStore } from '../store/built-in/create-store.js';
import { createCountingGL, createDrawingMapStub } from '../test-utils.js';

/** The rows of the layer */
const SIZE = 100_000;
/** The runs to warm up, and the runs timed */
const WARM = 3;
const TIMED = 5;

/** An instance without the counting wrapper, whose Store is the built-in one itself */
function plainInstance(): { draw: Draw; render: () => void } {
  const gl = createCountingGL();
  const map = createDrawingMapStub(gl.gl);
  const options = { store: createStore() };
  checkDrawOptions(options);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(options, () => false),
    {
      deferDefaultMode: true,
    },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  return { draw, render: () => map.render() };
}

/** An ID of 21 characters, as the generated IDs are long */
const idOf = (i: number): string => `f${i.toString(36).padStart(20, '0')}`;

const { draw, render } = plainInstance();
const layerId = draw.layers.list()[0]?.id ?? draw.layers.create({ name: 'a' })?.id;
if (layerId === undefined) throw new Error('no layer');
{
  const side = Math.ceil(Math.sqrt(SIZE));
  const step = 2 / side;
  const inputs = [];
  for (let i = 0; i < SIZE; i++) {
    inputs.push({
      id: idOf(i),
      type: 'Point' as const,
      layerId,
      geometry: {
        type: 'Point' as const,
        coordinates: [-1 + (i % side) * step, -1 + Math.floor(i / side) * step],
      },
    });
  }
  draw.features.createMany(inputs);
}
/** Every other feature of the layer */
const picked: string[] = [];
for (let i = 0; i < SIZE; i += 2) picked.push(idOf(i));
// Drawn, so that the rows are read as the drawing reads them
render();
for (let frame = 0; frame < 20 && draw.hasPendingWork(); frame++) render();
draw.selection.set('feature', picked);
const selected: IdSet = draw.selection.get().ids;
const given = createIdSet(picked);

/**
 * Runs a read, timing the runs after the warm ones, and writes their median
 *
 * @param before - What is done before each run, not timed
 */
function timed(name: string, fn: () => void, before?: () => void): () => void {
  const times: number[] = [];
  return () => {
    before?.();
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
    if (times.length === WARM + TIMED) {
      const sorted = times.slice(WARM).sort((a, b) => a - b);
      console.log(`${name}: median ${sorted[TIMED >> 1].toFixed(1)} ms of ${TIMED}`);
    }
  };
}

const once = { iterations: TIMED, warmupIterations: WARM, time: 0, warmupTime: 0 };

describe('the reads of many rows', () => {
  bench(
    'selection.getBBox, 50,000 of 100,000',
    timed('selection.getBBox', () => {
      draw.selection.getBBox();
    }),
    once,
  );
  bench(
    'iterate the IDs of the selection',
    timed('selection iterate', () => {
      let count = 0;
      for (const _ of selected.iterate()) count++;
      if (count !== picked.length) throw new Error('not every ID');
    }),
    once,
  );
  bench(
    'createIdSet of 50,000 IDs',
    timed('createIdSet', () => {
      createIdSet(picked);
    }),
    once,
  );
  bench(
    'highlights.set of a set of IDs, then getBBox',
    timed(
      'highlights ids',
      () => {
        draw.highlights.set({ id: 'ids', target: given, color: '#ff0000' });
        draw.highlights.getBBox('ids');
      },
      () => {
        draw.highlights.remove('ids');
        render();
      },
    ),
    once,
  );
  bench(
    'features.getBBox of the layer',
    timed('features.getBBox layer', () => {
      draw.features.getBBox({ layerId });
    }),
    once,
  );
  bench(
    'highlights.set of the layer, then getBBox',
    timed(
      'highlights layer',
      () => {
        draw.highlights.set({ id: 'layer', target: { layerIds: [layerId] }, color: '#00ff00' });
        draw.highlights.getBBox('layer');
      },
      () => {
        draw.highlights.remove('layer');
        render();
      },
    ),
    once,
  );
});
