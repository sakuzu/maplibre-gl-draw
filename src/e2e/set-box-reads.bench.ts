// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of many large sets as features change, run by hand
 * (`npx vitest bench --run src/e2e/set-box-reads.bench.ts`; it is here, with the tests run apart, so
 * that it is neither built nor run by `npm test`): a layer of 100,000 squares, 30 sets of 10,000 of
 * them at random, five squares in every set. For each change, the time of the write, of the frames
 * drawn after it and of the boxes read, and the boxes read whole and kept from rows read alone
 * (`readings` and `partReadings` of the boxes) are written to the console. Last, a listener reads
 * every box in each `document.changed`, as an extension drawing the boxes may: one square in every
 * set deleted, then three deleted one after another before a frame. The numbers are not checked:
 * they are read and reported by hand.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { bench, describe } from 'vitest';
import { createDrawOnEngine } from '../api/impl/create-draw.js';
import { createEngine } from '../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../api/impl/options.js';
import { createIdSet } from '../api/model.js';
import { createStore } from '../store/built-in/create-store.js';
import { createCountingGL, createDrawingMapStub, createSyntheticDrag } from '../test-utils.js';

/** The squares, the sets and the squares of each set */
const SIZE = 100_000;
const SETS = 30;
const EACH = 10_000;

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

/** Draws frames until the drawing has no work left (30 at most) */
const render = (): void => {
  map.render();
  for (let frame = 0; frame < 30 && draw.hasPendingWork(); frame++) map.render();
};
const layerId = draw.layers.list()[0]?.id ?? draw.layers.create({ name: 'a' })?.id ?? '';
const idOf = (i: number): string => `f${i.toString(36).padStart(20, '0')}`;
const side = Math.ceil(Math.sqrt(SIZE));
const step = 2 / side;
/** The square `i`, moved to the east by `shift` of the step of the grid */
const squareOf = (i: number, shift = 0) => {
  const x = -1 + ((i % side) + shift) * step;
  const y = -1 + Math.floor(i / side) * step;
  const half = step / 2;
  return {
    type: 'Polygon' as const,
    coordinates: [
      [
        [x, y],
        [x + half, y],
        [x + half, y + half],
        [x, y],
      ],
    ],
  };
};
const inputs = [];
for (let i = 0; i < SIZE; i++) {
  inputs.push({ id: idOf(i), type: 'Polygon' as const, layerId, geometry: squareOf(i) });
}
draw.features.createMany(inputs);
render();

let seed = 1;
const random = (): number => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return seed / 4294967296;
};
/** The squares in every set, and the squares of a set */
const shared = SIZE / 2;
/** Squares in every set too, deleted with a listener reading the boxes */
const sharedMore = [shared + 1, shared + 2, shared + 3, shared + 4];
const inSets = new Set<number>([shared, ...sharedMore]);
for (let s = 0; s < SETS; s++) {
  const ids = new Set<string>([shared, ...sharedMore].map(idOf));
  while (ids.size < EACH) {
    const i = Math.floor(random() * SIZE);
    ids.add(idOf(i));
    inSets.add(i);
  }
  draw.highlights.set({ id: `s${s}`, target: createIdSet([...ids]), color: '#ff0000' });
}
render();

const boxes = engine.customLayer.getSetBoxes();
const readBoxes = (): void => {
  for (let s = 0; s < SETS; s++) draw.highlights.getBBox(`s${s}`);
};
/** The boxes read whole and kept from rows read alone, over every set */
const counted = (): { whole: number; part: number } => {
  let whole = 0;
  let part = 0;
  for (let s = 0; s < SETS; s++) {
    whole += boxes?.readings.get(`s${s}`) ?? 0;
    part += boxes?.partReadings.get(`s${s}`) ?? 0;
  }
  return { whole, part };
};
readBoxes();
let outside = 0;
while (inSets.has(outside)) outside++;
let outside2 = outside + 1;
while (inSets.has(outside2)) outside2++;

const lines: string[] = [];

/** A drag of 10 moves of a square, the time of each move with its frames and boxes */
const dragOf = (index: number, label: string): void => {
  const ring = squareOf(index).coordinates[0];
  const center: [number, number] = [(ring[0][0] + ring[1][0]) / 2, (ring[0][1] + ring[2][1]) / 2];
  draw.selection.set('feature', [idOf(index)]);
  render();
  readBoxes();
  const drag = createSyntheticDrag(engine);
  drag.start(center);
  render();
  const before = counted();
  const t0 = performance.now();
  for (let k = 1; k <= 10; k++) {
    drag.move([center[0] + k * step * 0.05, center[1]]);
    render();
    readBoxes();
  }
  const ms = (performance.now() - t0) / 10;
  const after = counted();
  lines.push(
    `drag of ${label}: ${ms.toFixed(1)} ms a move; boxes read whole ${after.whole - before.whole}, kept ${after.part - before.part}`,
  );
  drag.end([center[0] + 10 * step * 0.05, center[1]]);
  render();
  draw.selection.clear();
  render();
};
dragOf(outside, 'a square in no set');
dragOf(shared, 'the square in every set');

const changes: Array<[string, () => void]> = [
  [
    'a value of a square in no set',
    () => draw.features.update(idOf(outside), { properties: { n: 1 } } as never),
  ],
  [
    'a square in no set moved',
    () => draw.features.update(idOf(outside), { geometry: squareOf(outside, 0.1) } as never),
  ],
  [
    'the square in every set moved',
    () => draw.features.update(idOf(shared), { geometry: squareOf(shared, 0.1) } as never),
  ],
  [
    'the same moved again',
    () => draw.features.update(idOf(shared), { geometry: squareOf(shared, 0.2) } as never),
  ],
  ['a square in no set deleted', () => draw.features.delete(idOf(outside2))],
  ['the square in every set deleted', () => draw.features.delete(idOf(shared))],
];
for (const [label, change] of changes) {
  render();
  readBoxes();
  const before = counted();
  const t0 = performance.now();
  change();
  const t1 = performance.now();
  render();
  const t2 = performance.now();
  readBoxes();
  const t3 = performance.now();
  const after = counted();
  lines.push(
    `${label}: write ${(t1 - t0).toFixed(1)} ms, frames ${(t2 - t1).toFixed(1)} ms, boxes ${(t3 - t2).toFixed(1)} ms; boxes read whole ${after.whole - before.whole}, kept ${after.part - before.part}`,
  );
}

/** A listener that reads every box in each change of the document */
let listening = 0;
draw.on('document.changed', () => {
  const t = performance.now();
  readBoxes();
  listening += performance.now() - t;
});
/** Deletes squares one change after another, then draws the frames and reads the boxes */
const deleteWithListener = (indices: number[], label: string): void => {
  render();
  readBoxes();
  const before = counted();
  listening = 0;
  const t0 = performance.now();
  for (const index of indices) draw.features.delete(idOf(index));
  const t1 = performance.now();
  render();
  const t2 = performance.now();
  readBoxes();
  const t3 = performance.now();
  const after = counted();
  lines.push(
    `${label}, a listener reading the boxes: write ${(t1 - t0).toFixed(1)} ms (listener ${listening.toFixed(1)} ms), frames ${(t2 - t1).toFixed(1)} ms, boxes ${(t3 - t2).toFixed(1)} ms; boxes read whole ${after.whole - before.whole}, kept ${after.part - before.part}`,
  );
};
deleteWithListener([sharedMore[0]], 'a square in every set deleted');
deleteWithListener(sharedMore.slice(1), 'three squares in every set deleted one after another');
console.log(lines.join('\n'));

describe('the boxes of many large sets as features change', () => {
  // The numbers are written above, once; vitest needs a bench to run the file
  bench('nothing', () => {}, { iterations: 1, warmupIterations: 0 });
});
