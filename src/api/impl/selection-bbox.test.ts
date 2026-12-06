// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of the selection (`selection.getBBox`)
 *
 * - It is the box `features.getBBox` gives for the features selected, each over the extent it is
 *   drawn over (the circle of a `Circle`, the picture of an `Image`): for features, for groups
 *   (the features in them) and for layers (every feature of them); null when nothing is selected
 * - It reads the rows of the features selected only, without making a feature for the types whose
 *   box is that of their positions: the work does not grow with the features selected
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createCountedInstance, workDuring } from '../../test-utils.js';
import type { FeatureInput } from '../model.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
});

function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}

/** Points, a circle and an image in two layers, the circle and the image in a group */
function documentOf(instance: Instance): { groupId: string } {
  const { draw } = instance;
  draw.layers.create({ id: 'a', name: 'a' });
  draw.layers.create({ id: 'b', name: 'b' });
  draw.features.createMany([
    { id: 'p1', type: 'Point', layerId: 'a', geometry: { type: 'Point', coordinates: [0, 0] } },
    { id: 'p2', type: 'Point', layerId: 'b', geometry: { type: 'Point', coordinates: [0.4, 0.3] } },
    {
      id: 'ci',
      type: 'Circle',
      layerId: 'a',
      geometry: { type: 'Point', coordinates: [0.5, 0] },
      properties: { 'maplibre-gl-draw:radiusMeters': 50_000 },
    },
    {
      id: 'im',
      type: 'Image',
      layerId: 'a',
      geometry: { type: 'Point', coordinates: [0, -0.5] },
      properties: {
        'maplibre-gl-draw:imageWidth': 400,
        'maplibre-gl-draw:imageHeight': 200,
        'maplibre-gl-draw:createdZoom': 8,
      },
    },
  ]);
  const group = draw.groups.create({ name: 'g', featureIds: ['ci', 'im'] });
  if (!group) throw new Error('no group');
  return { groupId: group.id };
}

describe('selection.getBBox', () => {
  it('is null when nothing is selected', () => {
    const instance = instanceOf();
    documentOf(instance);
    expect(instance.draw.selection.getBBox()).toBeNull();
  });

  it('is the box of the features selected, as features.getBBox gives it', () => {
    const instance = instanceOf();
    const { draw } = instance;
    const { groupId } = documentOf(instance);
    draw.selection.set('feature', ['p1', 'ci', 'im']);
    const box = draw.selection.getBBox();
    // The circle and the image are the features of the group, and the point is at [0, 0]
    const group = draw.features.getBBox({ groupId }) as [number, number, number, number];
    expect(box).toEqual([
      Math.min(group[0], 0),
      Math.min(group[1], 0),
      Math.max(group[2], 0),
      Math.max(group[3], 0),
    ]);
    // The circle and the image reach out of the box of the positions
    expect(box?.[2]).toBeGreaterThan(0.5);
    expect(box?.[1]).toBeLessThan(-0.5);
    draw.selection.set('feature', ['p2']);
    expect(draw.selection.getBBox()).toEqual([0.4, 0.3, 0.4, 0.3]);
  });

  it('is the box of the features of the groups or the layers selected', () => {
    const instance = instanceOf();
    const { draw } = instance;
    const { groupId } = documentOf(instance);
    draw.selection.set('group', [groupId]);
    expect(draw.selection.getBBox()).toEqual(draw.features.getBBox({ groupId }));
    draw.selection.set('layer', ['a']);
    expect(draw.selection.getBBox()).toEqual(draw.features.getBBox({ layerId: 'a' }));
    draw.selection.set('layer', ['a', 'b']);
    expect(draw.selection.getBBox()).toEqual(draw.features.getBBox());
  });

  it('reads the features selected without work that grows with them', () => {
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
        if (i % 2 === 0)
          inputs.push({ type: 'Point', geometry: { type: 'Point', coordinates: [x, 0] } });
        else
          inputs.push({ type: 'LineString', geometry: { type: 'LineString', coordinates: line } });
      }
      instance.draw.features.createMany(inputs);
      const layerId = instance.draw.layers.list()[0].id;
      instance.draw.selection.set('feature', { layerIds: [layerId] });
      let box: unknown;
      const work = workDuring(instance.counts, () => {
        box = instance.draw.selection.getBBox();
      });
      expect(box).toEqual(instance.draw.features.getBBox());
      made.push(work.objectsCreated);
    }
    expect(made[1]).toBe(made[0]);
    expect(made[0]).toBeLessThan(10);
  });
});
