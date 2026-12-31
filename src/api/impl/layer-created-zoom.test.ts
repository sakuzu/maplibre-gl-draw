// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The zoom the widths of a layer are measured at, when its features go to another layer: the move of
 * a user writes it to the features that had it from the layer they leave, so that their widths stay;
 * `features.restore`, given what a move changed, gives the same documents again, both ways
 */

import type { Geometry } from 'geojson';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_KEYS } from '../../shared/properties.js';
import { createStore } from '../../store/built-in/create-store.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { FeatureType, FeatureValues } from '../model.js';
import { createDraw } from './create-draw.js';

const ZOOM = DRAW_PROPERTY_KEYS.createdZoom;
const LINE: Geometry = {
  type: 'LineString',
  coordinates: [
    [0, 0],
    [1, 1],
  ],
};
const POINT: Geometry = { type: 'Point', coordinates: [0, 0] };

let draw: Draw;

/** Layers by their zoom: two of 15, one of 9, and two of none */
const LAYERS: Readonly<Record<string, number | undefined>> = {
  from15: 15,
  other15: 15,
  to9: 9,
  none: undefined,
  otherNone: undefined,
};

beforeEach(() => {
  draw = createDraw(createMapStub().map, { store: createStore(), initDefaultLayer: false });
  for (const [id, zoom] of Object.entries(LAYERS)) {
    draw.layers.create({ id, name: id, ...(zoom !== undefined && { metadata: { [ZOOM]: zoom } }) });
  }
});

afterEach(() => draw.destroy());

function add(
  id: string,
  layerId: string,
  type: FeatureType = 'LineString',
  properties: Record<string, unknown> = {},
): void {
  const geometry = type === 'LineString' ? LINE : POINT;
  draw.features.create({ id, type, layerId, geometry, properties: { name: id, ...properties } });
}

/** The zoom a feature holds of its own */
const zoomOf = (id: string): unknown => draw.features.get(id)?.properties[ZOOM];

describe('a feature moved to another layer', () => {
  it.each([
    ['from15', 'to9', 15],
    ['from15', 'none', 15],
    ['from15', 'other15', undefined],
    ['none', 'to9', undefined],
    ['none', 'otherNone', undefined],
  ])('from %s to %s holds %s', (from, to, zoom) => {
    add('a', from);
    draw.features.move('a', { layerId: to });
    expect(draw.features.get('a')?.layerId).toBe(to);
    expect(zoomOf('a')).toBe(zoom);
    expect(draw.features.get('a')?.properties.name).toBe('a');
  });

  it('keeps the zoom it has of its own', () => {
    add('a', 'from15', 'LineString', { [ZOOM]: 11 });
    draw.features.move('a', { layerId: 'to9' });
    expect(zoomOf('a')).toBe(11);
  });

  it('takes none when it is a point, or stays in its layer', () => {
    add('p', 'from15', 'Point');
    add('a', 'from15');
    add('b', 'from15');
    draw.features.move('p', { layerId: 'to9' });
    draw.features.move('b', { layerId: 'from15', index: 0 });
    expect([zoomOf('p'), zoomOf('b')]).toEqual([undefined, undefined]);
  });

  it('takes it into a group of another layer', () => {
    add('a', 'from15');
    add('b', 'to9');
    const group = draw.groups.create({ name: 'g', featureIds: ['b'] });
    draw.features.move('a', { groupId: group?.id as string });
    expect(draw.features.get('a')?.layerId).toBe('to9');
    expect([zoomOf('a'), zoomOf('b')]).toEqual([15, undefined]);
  });
});

describe('a group moved to another layer', () => {
  it.each([
    ['to9', 15],
    ['none', 15],
    ['other15', undefined],
  ])('writes the zoom of the layer it leaves to its lines (to %s: %s)', (to, zoom) => {
    add('a', 'from15');
    add('own', 'from15', 'LineString', { [ZOOM]: 11 });
    add('p', 'from15', 'Point');
    const group = draw.groups.create({ id: 'g', featureIds: ['a', 'own', 'p'] });
    draw.groups.move(group?.id as string, { layerId: to });
    expect(draw.groups.get('g')?.layerId).toBe(to);
    expect(['a', 'own', 'p'].map((id) => draw.features.get(id)?.layerId)).toEqual([to, to, to]);
    expect(['a', 'own', 'p'].map(zoomOf)).toEqual([zoom, 11, undefined]);
  });

  it('writes nothing from a layer without a zoom', () => {
    add('a', 'none');
    draw.groups.create({ id: 'g', featureIds: ['a'] });
    draw.groups.move('g', { layerId: 'to9' });
    expect(zoomOf('a')).toBeUndefined();
  });
});

describe('a move taken back, and made again', () => {
  /** The values before of the changes since the last call of `take` */
  let values: FeatureValues[];
  const take = (): FeatureValues[] => values.splice(0);
  /** The document, without the times it was read at */
  const nativeOf = () => {
    const { created: _created, modified: _modified, ...native } = draw.document.toJSON();
    return native;
  };

  beforeEach(() => {
    values = [];
    draw.document.subscribe(
      (change) => {
        if (change.previousValues) values.push(change.previousValues);
      },
      { previousValues: true },
    );
  });

  it.each([
    ['features', () => draw.features.move('a', { layerId: 'to9' })],
    ['a group', () => draw.groups.move('g', { layerId: 'to9' })],
    ['a group to a layer of the same zoom', () => draw.groups.move('g', { layerId: 'other15' })],
    ['a group to a layer of none', () => draw.groups.move('g', { layerId: 'none' })],
  ])('of %s gives the same documents again', async (_, move) => {
    add('a', 'from15');
    add('b', 'from15');
    add('c', 'from15');
    draw.groups.create({ id: 'g', featureIds: ['b', 'c'] });
    const before = nativeOf();
    take();
    expect(move()).toBe(true);
    const after = nativeOf();
    expect(after).not.toEqual(before);
    let steps = take();
    for (let round = 0; round < 2; round++) {
      await draw.features.restore(steps);
      expect(nativeOf()).toEqual(before);
      steps = take();
      await draw.features.restore(steps);
      expect(nativeOf()).toEqual(after);
      steps = take();
    }
  });
});
