// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The numbers of the automatic names while documents are opened
 *
 * - A load that replaces the document, and a document written straight into the Store after its
 *   `clear`, start the numbers after the largest one the new document holds
 * - The features without a name of a load that replaces the document are numbered in it too
 * - A load that merges starts nothing again, and the number of a name deleted is not given again
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createCountedInstance } from '../../test-utils.js';
import type { NameGenerator } from '../extension/context.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

const TYPES = ['Point', 'Layer', 'Group'] as const;

function instanceOf() {
  const instance = createCountedInstance();
  instances.push(instance);
  let names: NameGenerator | undefined;
  instance.draw.extensions.plugins.add({
    name: 'names',
    onAdd(ctx: { names: NameGenerator }) {
      names = ctx.names;
    },
  } as never);
  return {
    draw: instance.draw,
    /** The next name of a point, a layer and a group */
    next: () => TYPES.map((type) => names?.next(type)),
  };
}

const pointInput = (name?: string) => ({
  type: 'Point' as const,
  geometry: { type: 'Point' as const, coordinates: [0, 0] },
  properties: name === undefined ? {} : { name },
});

/** An instance whose layer, group and point have automatic names of a number */
function numbered(number: number) {
  const made = instanceOf();
  const { draw } = made;
  const layerId = draw.layers.create({ name: `Layer ${number}` })?.id as string;
  const [point] = draw.features.createMany([
    { ...pointInput(`Point ${number}`), layerId },
  ] as never) as unknown as Array<{ id: string }>;
  draw.groups.create({ name: `Group ${number}`, featureIds: [point.id] } as never);
  return { ...made, layerId, pointId: point.id };
}

const collection = (...names: (string | undefined)[]) => ({
  type: 'FeatureCollection' as const,
  features: names.map((name) => ({
    type: 'Feature' as const,
    geometry: { type: 'Point' as const, coordinates: [1, 1] },
    properties: name === undefined ? {} : { name },
  })),
});

const namesOf = (draw: Instance['draw']) =>
  draw.features
    .list()
    .map((feature) => feature.properties.name)
    .sort();

describe('the numbers of the automatic names', () => {
  it('start after those of the document a load replaces this one by', async () => {
    const { draw, next } = numbered(40);
    expect(next()).toEqual(['Point 41', 'Layer 41', 'Group 41']);
    await draw.document.load(numbered(5).draw.document.toJSON() as never);
    expect(next()).toEqual(['Point 6', 'Layer 6', 'Group 6']);
  });

  it('start after those of a document written into the Store', () => {
    const { draw, next } = numbered(40);
    next();
    const store = draw.getStore();
    store.transact(() => store.clear(), 'remote');
    expect(next()).toEqual(['Point 1', 'Layer 1', 'Group 1']);
  });

  it('are those of the new document for its features without a name', async () => {
    const { draw, next } = numbered(40);
    next();
    await draw.document.load(collection(undefined, undefined) as never, { mode: 'replace' });
    expect(namesOf(draw)).toEqual(['Point 1', 'Point 2']);
    expect(next()[0]).toBe('Point 3');
  });

  it('are never those of a feature further in the file', async () => {
    const { draw, next } = numbered(40);
    next();
    const file = collection(undefined, 'Point 1', 'Point 6', undefined);
    await draw.document.load(file as never, { mode: 'replace' });
    expect(namesOf(draw)).toEqual(['Point 1', 'Point 6', 'Point 7', 'Point 8']);
    const merged = collection(undefined, 'Point 9');
    await draw.document.load(merged as never, { mode: 'merge' });
    expect(namesOf(draw)).toEqual([
      'Point 1',
      'Point 10',
      'Point 6',
      'Point 7',
      'Point 8',
      'Point 9',
    ]);
  });

  it('are never those of a feature further in the file, over the parts of a load', async () => {
    const { draw, next } = numbered(40);
    next();
    const line = (_: unknown, i: number) => ({
      type: 'Feature' as const,
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      },
      properties: { name: `road ${i}` },
    });
    const file = {
      type: 'FeatureCollection' as const,
      features: [
        ...Array.from({ length: 1500 }, line),
        ...collection(undefined, 'Point 1').features,
      ],
    };
    let parts = 0;
    draw.on('document.changed', () => {
      parts++;
    });
    await draw.document.load(file as never, { mode: 'replace' });
    expect(parts).toBeGreaterThan(1);
    expect(namesOf(draw).filter((name) => String(name).startsWith('Point'))).toEqual([
      'Point 1',
      'Point 2',
    ]);
  });

  it('are not moved on by a load whose features are never written', async () => {
    const { draw } = instanceOf();
    await draw.document.loadMany([
      { source: collection('Point 100') as never, options: { mode: 'replace' } },
      { source: collection(undefined) as never, options: { mode: 'replace' } },
    ]);
    expect(namesOf(draw)).toEqual(['Point 1']);
  });

  it('go on over a load that merges', async () => {
    const { draw, next } = numbered(40);
    expect(next()[0]).toBe('Point 41');
    await draw.document.load(collection('Point 7', undefined) as never, { mode: 'merge' });
    expect(namesOf(draw)).toEqual(['Point 40', 'Point 42', 'Point 7']);
    expect(next()).toEqual(['Point 43', 'Layer 42', 'Group 42']);
  });

  it('do not come back once their names are deleted', async () => {
    const { draw, next, layerId, pointId } = numbered(40);
    draw.features.delete(pointId);
    await draw.layers.delete(layerId);
    // Nothing was generated before the deletion
    expect(next()).toEqual(['Point 41', 'Layer 41', 'Group 41']);
    const made = draw.features.create(pointInput(next()[0]) as never) as { id: string };
    draw.features.delete(made.id);
    expect(next()[0]).toBe('Point 43');
  });
});
