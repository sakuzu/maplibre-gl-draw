// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the third value of a position is, as the computation set is given it
 * (`TransformInput.thirdValue`)
 *
 * - `undefined` for a layer of two values, `height` or `measure` for one of three, `height` for
 *   one of four, as the layer holds it
 * - The features of one call are of one layer: a target over layers of different values is
 *   given in one call per layer
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Draw } from '../api/draw.js';
import { createDrawOnEngine } from '../api/impl/create-draw.js';
import { createEngine } from '../api/impl/engine.js';
import { toEngineOptions } from '../api/impl/options.js';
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

/** The layers by the values of their positions, and the values after the latitude of a point */
const LAYERS = [
  { id: 'xy', valuesPerPosition: 2, thirdValue: undefined, extra: [] },
  { id: 'h', valuesPerPosition: 3, thirdValue: 'height', extra: [10] },
  { id: 'm', valuesPerPosition: 3, thirdValue: 'measure', extra: [0.5] },
  { id: 'hm', valuesPerPosition: 4, thirdValue: 'height', extra: [10, 0.5] },
] as const;

describe('TransformInput.thirdValue', () => {
  it('says what the third value of the layer is, one call per layer', async () => {
    for (const layer of LAYERS) {
      store.createLayer(
        {
          id: layer.id,
          name: layer.id,
          visible: true,
          locked: false,
          opacity: 1,
          styleRule: undefined,
          metadata: undefined,
        },
        layer.thirdValue === undefined
          ? undefined
          : { valuesPerPosition: layer.valuesPerPosition, thirdValue: layer.thirdValue },
      );
    }
    const ids: string[] = [];
    for (const layer of LAYERS) {
      for (const lon of [0, 1]) {
        const feature = draw.features.create({
          type: 'Point',
          layerId: layer.id,
          geometry: { type: 'Point', coordinates: [lon, 0, ...layer.extra] },
        });
        if (!feature) throw new Error('not created');
        ids.push(feature.id);
      }
    }
    const calls: unknown[] = [];
    draw.extensions.setTransformProvider({
      name: 'recording',
      accepts: () => true,
      apply(_operation, input, output) {
        calls.push([input.featureCount, input.valuesPerPosition, input.thirdValue]);
        output.coordinates.set(input.coordinates);
      },
    });
    await draw.features.translate(ids, { from: [0, 0], to: [1, 1] });
    expect(calls).toEqual(LAYERS.map((layer) => [2, layer.valuesPerPosition, layer.thirdValue]));
  });
});
