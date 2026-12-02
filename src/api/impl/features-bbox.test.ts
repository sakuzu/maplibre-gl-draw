// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The bounding box of the features (`features.getBBox`)
 *
 * - It is the box of the boxes of the features `features.list` gives for the same filter, each
 *   over the extent it is drawn over (the circle of a `Circle`, the picture of an `Image`): for
 *   every built-in type, a feature without a position, hidden features, and every key of the
 *   filter; null for an empty document and when no feature matches
 * - It makes no feature for the types whose box is that of their positions (a point, a line, a
 *   polygon, a freehand line): no object for 1,000 features nor for 10,000. A type that gives its
 *   own box (a circle, an image) is given each feature to give it, so that its features are made
 *   one by one, which is not held here
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createCountedInstance, workDuring } from '../../test-utils.js';
import type { FeatureFilter, FeatureInput } from '../model.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}

/** The box of the boxes of the features `features.list` gives, as the instance draws each */
function listedBox(instance: Instance, filter?: FeatureFilter) {
  let box: [number, number, number, number] | null = null;
  for (const feature of instance.draw.features.list(filter)) {
    const own = instance.engine.context.spatialIndex.boxOfFeature(feature);
    if (![own.minX, own.minY, own.maxX, own.maxY].every(Number.isFinite)) continue;
    box = box
      ? [
          Math.min(box[0], own.minX),
          Math.min(box[1], own.minY),
          Math.max(box[2], own.maxX),
          Math.max(box[3], own.maxY),
        ]
      : [own.minX, own.minY, own.maxX, own.maxY];
  }
  return box;
}

/**
 * A document of every built-in type in two layers, a group, hidden and locked features, a
 * hidden layer, and a feature without a position; the circle and the image reach out of the box
 * of the positions
 */
function documentOf(instance: Instance) {
  const { draw, store } = instance;
  draw.layers.create({ id: 'a', name: 'a' });
  draw.layers.create({ id: 'b', name: 'b' });
  draw.features.createMany([
    { id: 'pt', type: 'Point', layerId: 'a', geometry: { type: 'Point', coordinates: [0, 0] } },
    {
      id: 'ln',
      type: 'LineString',
      layerId: 'a',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0.1, 0.1],
          [0.2, 0.3],
        ],
      },
      visible: false,
    },
    {
      id: 'pg',
      type: 'Polygon',
      layerId: 'b',
      locked: true,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-0.3, -0.3],
            [-0.2, -0.3],
            [-0.2, -0.2],
            [-0.3, -0.3],
          ],
        ],
      },
    },
    {
      id: 'ci',
      type: 'Circle',
      layerId: 'a',
      geometry: { type: 'Point', coordinates: [0.5, 0] },
      properties: { 'maplibre-gl-draw:radiusMeters': 50_000 },
    },
    {
      id: 'fh',
      type: 'Freehand',
      layerId: 'b',
      geometry: {
        type: 'LineString',
        coordinates: [
          [-0.1, 0.2],
          [-0.15, 0.25],
          [-0.12, 0.3],
        ],
      },
    },
    {
      id: 'im',
      type: 'Image',
      layerId: 'b',
      geometry: { type: 'Point', coordinates: [0, -0.5] },
      properties: {
        'maplibre-gl-draw:imageWidth': 400,
        'maplibre-gl-draw:imageHeight': 200,
        'maplibre-gl-draw:createdZoom': 8,
      },
    },
  ]);
  const group = draw.groups.create({ name: 'g', featureIds: ['pt', 'ln'] });
  if (!group) throw new Error('no group');
  // A feature without a position (a MultiPoint of no part), written to the Store directly
  store.createRows({
    ids: ['none'],
    fields: new Map([
      ['type', ['Point']],
      ['parent', ['a']],
      ['orderKey', ['zz']],
    ]),
    geometry: {
      types: Uint8Array.of(3),
      coordinates: new Float64Array(0),
      valuesPerPosition: 2,
      partStarts: Int32Array.of(0, 0),
      ringStarts: Int32Array.of(0),
      positionStarts: Int32Array.of(0),
    },
  });
  return { groupId: group.id };
}

describe('features.getBBox', () => {
  it('is null for an empty document, and when no feature matches', () => {
    const instance = instanceOf();
    expect(instance.draw.features.getBBox()).toBeNull();
    documentOf(instance);
    expect(instance.draw.features.getBBox({ type: 'Polygon', layerId: 'a' })).toBeNull();
    expect(instance.draw.features.getBBox({ bbox: [10, 10, 11, 11] })).toBeNull();
  });

  it('is the box of the boxes of the features listed, for every key of the filter', () => {
    const instance = instanceOf();
    const { groupId } = documentOf(instance);
    instance.draw.layers.update('b', { visible: false });
    expect(instance.draw.features.list().map((feature) => feature.id)).toContain('none');
    const filters: (FeatureFilter | undefined)[] = [
      undefined,
      {},
      { layerId: 'a' },
      { layerId: 'b' },
      { groupId },
      { type: 'Circle' },
      { type: 'Image' },
      { type: 'Point' },
      { visible: false },
      { visible: true },
      { shown: true },
      { shown: false },
      { locked: true },
      { locked: false },
      { bbox: [0.3, -0.1, 0.4, 0.1] },
      { bbox: [-1, -1, 1, 1], layerId: 'b', locked: false },
    ];
    for (const filter of filters) {
      expect([filter, instance.draw.features.getBBox(filter)]).toEqual([
        filter,
        listedBox(instance, filter),
      ]);
    }
    // The circle and the image reach out of the box of their positions
    const all = instance.draw.features.getBBox() as number[];
    expect(all[2]).toBeGreaterThan(0.5);
    expect(all[1]).toBeLessThan(-0.5);
  });

  it('makes no object for 10,000 features of types whose box is that of their positions', () => {
    const made: number[] = [];
    for (const size of [1_000, 10_000]) {
      const instance = instanceOf();
      const inputs: FeatureInput[] = [];
      for (let i = 0; i < size; i++) {
        const x = i * 0.0001;
        const line: [number, number][] = [
          [x, 0],
          [x, 0.001],
          [x + 0.001, 0.002],
        ];
        const ring: [number, number][] = [...line, [x, 0]];
        if (i % 4 === 0)
          inputs.push({ type: 'Point', geometry: { type: 'Point', coordinates: [x, 0] } });
        else if (i % 4 === 1)
          inputs.push({ type: 'LineString', geometry: { type: 'LineString', coordinates: line } });
        else if (i % 4 === 2)
          inputs.push({ type: 'Freehand', geometry: { type: 'LineString', coordinates: line } });
        else inputs.push({ type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } });
      }
      instance.draw.features.createMany(inputs);
      let box: unknown;
      const work = workDuring(instance.counts, () => {
        box = instance.draw.features.getBBox();
      });
      expect(box).toEqual(listedBox(instance));
      made.push(work.objectsCreated);
      instance.draw.destroy();
      instances.splice(instances.indexOf(instance), 1);
    }
    expect(made).toEqual([0, 0]);
  });
});
