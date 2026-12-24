// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Features of every axes moved in one call of the computation set (`TransformInput`)
 *
 * - The features of one call are of one layer, whatever their axes: the call has the values of
 *   the feature of the most, and a value a position has not is NaN
 * - A computation gives the heights and the measures back as they are, or others for those that
 *   are there; one that makes a value where there was none, or takes one away, leaves the feature
 *   as it was, and the others are written
 * - The built-in computation keeps every value past the longitude and the latitude
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Draw } from '../api/draw.js';
import { createDrawOnEngine } from '../api/impl/create-draw.js';
import { createEngine } from '../api/impl/engine.js';
import { toEngineOptions } from '../api/impl/options.js';
import type { PositionAxes } from '../api/model.js';
import { createStore } from '../store/built-in/create-store.js';
import type { Store } from '../store/built-in/types.js';
import { createMapStub } from '../test-utils.js';

let store: Store;
let draw: Draw;

beforeEach(() => {
  store = createStore();
  const engine = createEngine(
    createMapStub().map as unknown as Parameters<typeof createEngine>[0],
    toEngineOptions({ store, initDefaultLayer: false }, () => false),
    { deferDefaultMode: true },
  );
  draw = createDrawOnEngine(engine, { store, initDefaultLayer: false });
  engine.enterDefaultMode();
});

afterEach(() => {
  draw.destroy();
});

const NONE = Number.NaN;

/** Two points of each axes: none, a height, a measure, and both; a height is missing in one */
const POINTS: { id: string; axes?: PositionAxes; extra: number[] }[] = [
  { id: 'xy0', extra: [] },
  { id: 'xy1', extra: [] },
  { id: 'z0', axes: { z: 'h' }, extra: [10] },
  { id: 'z1', axes: { z: 'h' }, extra: [NONE] },
  { id: 'm0', axes: { m: 'k' }, extra: [NONE, 0.5] },
  { id: 'm1', axes: { m: 'k' }, extra: [NONE, 1.5] },
  { id: 'zm0', axes: { z: 'h', m: 'k' }, extra: [20, 2.5] },
  { id: 'zm1', axes: { z: 'h', m: 'k' }, extra: [30, 3.5] },
];

const createLayer = (id: string) =>
  store.createLayer({
    id,
    name: id,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });

/** Creates the points of the axes in a layer at the longitudes 0, 1, 2 and so on; their IDs */
function createPoints(layerId: string): string[] {
  return POINTS.map(({ id, axes, extra }, i) => {
    const feature = draw.features.create({
      id: `${layerId}-${id}`,
      type: 'Point',
      layerId,
      axes,
      geometry: { type: 'Point', coordinates: [i, 0, ...extra] },
    });
    if (!feature) throw new Error('not created');
    return feature.id;
  });
}

const positionOf = (id: string): number[] => {
  const geometry = draw.features.get(id)?.geometry;
  if (geometry?.type !== 'Point') throw new Error(`no point ${id}`);
  return geometry.coordinates;
};

const BY = { from: [0, 0], to: [1, 1] } as { from: [number, number]; to: [number, number] };

describe('features of every axes in one move', () => {
  it('are given to the computation in one call per layer, a value a position has not NaN', async () => {
    createLayer('a');
    createLayer('b');
    const ids = [...createPoints('a'), ...createPoints('b')];
    const calls: { count: number; values: number; past: number[][] }[] = [];
    draw.extensions.setTransformProvider({
      name: 'recording',
      accepts: () => true,
      apply(_operation, input, output) {
        const { featureCount: count, valuesPerPosition: n, coordinates } = input;
        const past = Array.from({ length: count }, (_, i) => [
          ...coordinates.subarray(i * n + 2, (i + 1) * n),
        ]);
        calls.push({ count, values: n, past });
        output.coordinates.set(coordinates);
      },
    });
    await draw.features.translate(ids, BY);
    const past = POINTS.map(({ extra }) => [extra[0] ?? NONE, extra[1] ?? NONE]);
    expect(calls).toEqual([
      { count: 8, values: 4, past },
      { count: 8, values: 4, past },
    ]);
    calls.length = 0;
    await draw.features.translate(['a-xy0', 'a-xy1'], BY);
    expect(calls).toEqual([{ count: 2, values: 2, past: [[], []] }]);
  });

  it('keep their axes and every value past the latitude with the built-in computation', async () => {
    createLayer('a');
    const ids = createPoints('a');
    const counts = await draw.features.translate(ids, BY);
    expect(counts?.changedCount).toBe(8);
    POINTS.forEach(({ axes, extra }, i) => {
      const position = positionOf(ids[i]);
      expect(position.slice(2)).toEqual(extra);
      expect(position[0]).toBeCloseTo(i + 1, 1);
      expect(position[1]).toBeCloseTo(1, 1);
      expect(draw.features.get(ids[i])?.axes).toEqual(axes);
    });
  });

  it('are left as they are when the computation makes a value out of none, or none out of one', async () => {
    createLayer('a');
    const ids = createPoints('a');
    draw.extensions.setTransformProvider({
      name: 'heights',
      accepts: () => true,
      apply(_operation, input, output) {
        const n = input.valuesPerPosition;
        output.coordinates.set(input.coordinates);
        for (let at = 0; at < output.coordinates.length; at += n) {
          output.coordinates[at] += 1;
          // 5 is written to every height, and none to the measure 2.5
          output.coordinates[at + 2] = 5;
          if (output.coordinates[at + 3] === 2.5) output.coordinates[at + 3] = NONE;
        }
      },
    });
    await draw.features.translate(ids, BY);
    const moved = ids.filter((id, i) => positionOf(id)[0] === i + 1);
    expect(moved).toEqual(['a-z0', 'a-zm1']);
    expect(positionOf('a-z0')).toEqual([3, 0, 5]);
    expect(positionOf('a-zm1')).toEqual([8, 0, 5, 3.5]);
    expect(positionOf('a-zm0')).toEqual([6, 0, 20, 2.5]);
  });
});
