// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Features of every axes side by side in one layer (`Feature.axes`), through the edits of an
 * instance: an area without heights, a line with heights, a line with a vertex without one, a
 * line of measures alone and an area of both
 *
 * - The moves, the rotations and the scalings move every one of them, and keep the axes, the
 *   heights and the measures
 * - The copies, the features moved to another layer, and those brought back keep them too
 * - A change of the vertices of a feature is taken back vertex by vertex whatever the axes of the
 *   other features of the change, and not at all once its axes are others, their names included
 */

import type { Geometry, LineString } from 'geojson';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { DocumentChange } from '../events.js';
import type { FeatureInput, FeatureValues, PositionAxes } from '../model.js';
import { createDraw } from './create-draw.js';

const NONE = Number.NaN;

const ring = (x: number, past: number[][]): number[][] =>
  [
    [x, 0],
    [x + 1, 0],
    [x + 1, 1],
    [x, 0],
  ].map((position, i) => [...position, ...(past[i % 3] ?? [])]);

const FEATURES: readonly (FeatureInput & { id: string })[] = [
  { id: 'flat', type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring(0, [])] } },
  {
    id: 'high',
    type: 'LineString',
    axes: { z: 'EPSG:6695' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [3, 0, 10],
        [4, 1, 20],
        [5, 0, 30],
      ],
    },
  },
  {
    id: 'part',
    type: 'LineString',
    axes: { z: 'EPSG:6695' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [6, 0, 10],
        [7, 1, NONE],
        [8, 0, 30],
      ],
    },
  },
  {
    id: 'measured',
    type: 'LineString',
    axes: { m: 'km' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [9, 0, NONE, 0],
        [10, 1, NONE, 1.5],
      ],
    },
  },
  {
    id: 'both',
    type: 'Polygon',
    axes: { z: 'unknown', m: 'km' },
    geometry: {
      type: 'Polygon',
      coordinates: [
        ring(11, [
          [1, 10],
          [2, 20],
          [3, NONE],
        ]),
      ],
    },
  },
];
const IDS = FEATURES.map((feature) => feature.id);

let store: Store;
let draw: Draw;

beforeEach(() => {
  store = createStore();
  draw = createDraw(createMapStub().map, { store });
  draw.features.createMany(FEATURES.map((feature) => ({ ...feature })));
});

afterEach(() => {
  draw.destroy();
});

/** The positions of a geometry, one after the other */
function positionsOf(geometry: Geometry | undefined): number[][] {
  if (geometry === undefined || geometry.type === 'GeometryCollection') return [];
  const out: number[][] = [];
  const walk = (value: unknown[]): void => {
    if (typeof value[0] === 'number') out.push(value as number[]);
    else for (const item of value) walk(item as unknown[]);
  };
  walk(geometry.coordinates);
  return out;
}

/** The axes of a feature, and the values of its positions past the longitude and the latitude */
const pastOf = (
  feature: { geometry: Geometry; axes?: PositionAxes | null } | null | undefined,
) => ({
  axes: feature?.axes,
  past: positionsOf(feature?.geometry).map((position) => position.slice(2)),
});
const lngLatsOf = (id: string) =>
  positionsOf(draw.features.get(id)?.geometry).map((position) => position.slice(0, 2));

/** The values of the changes made from now on */
function record(): () => FeatureValues[] {
  const changes: DocumentChange[] = [];
  draw.document.subscribe((change) => changes.push(change), { previousValues: true });
  return () => changes.flatMap((change) => (change.previousValues ? [change.previousValues] : []));
}

describe('features of every axes in one layer', () => {
  it.each([
    ['moved', () => draw.features.translate(IDS, { from: [0, 0], to: [1, 1] })],
    ['rotated', () => draw.features.rotate(IDS, { center: [20, 5], counterclockwiseDegrees: 30 })],
    [
      'scaled',
      () =>
        draw.features.scale(IDS, {
          center: [20, 5],
          eastFactor: 2,
          northFactor: 0.5,
          sizeFactor: 1,
        }),
    ],
  ] as const)('are all %s, keeping their axes and values, and go back', async (_, edit) => {
    const before = IDS.map(lngLatsOf);
    const values = record();
    expect(await edit()).toMatchObject({ changedCount: IDS.length });
    IDS.forEach((id, i) => {
      expect(pastOf(draw.features.get(id)), id).toEqual(pastOf(FEATURES[i]));
      for (const [k, position] of lngLatsOf(id).entries()) {
        expect(position, `${id} ${k}`).not.toEqual(before[i][k]);
        expect(position.every(Number.isFinite), `${id} ${k}`).toBe(true);
      }
    });
    await draw.features.restore(values());
    for (const feature of FEATURES) {
      expect(draw.features.get(feature.id)?.geometry).toEqual(feature.geometry);
      expect(draw.features.get(feature.id)?.axes).toEqual(feature.axes);
    }
  });

  it('are copied with their axes and values', async () => {
    const values = record();
    await draw.features.duplicate(IDS, { offset: { from: [0, 0], to: [0, 3] } } as never);
    const copies = draw.features.list().filter((feature) => !IDS.includes(feature.id));
    expect(copies).toHaveLength(IDS.length);
    const pasts = (list: Parameters<typeof pastOf>[0][]) =>
      list.map((feature) => JSON.stringify(pastOf(feature))).sort();
    expect(pasts(copies)).toEqual(pasts([...FEATURES]));
    await draw.features.restore(values());
    expect(draw.features.count()).toBe(IDS.length);
  });

  it('keep them in another layer, and brought back after they are deleted', async () => {
    const other = draw.layers.create({ name: 'other' })?.id as string;
    draw.features.moveMany(IDS, { layerId: other });
    const values = record();
    await draw.features.deleteMany(IDS);
    expect(draw.features.count()).toBe(0);
    await draw.features.restore(values());
    for (const feature of FEATURES) {
      const back = draw.features.get(feature.id);
      expect(back?.layerId).toBe(other);
      expect(back?.geometry).toEqual(feature.geometry);
      expect(back?.axes).toEqual(feature.axes);
    }
  });
});

describe('the vertices of a feature taken back', () => {
  const coords = (y: number): number[][] => [
    [0, 0],
    [1, y],
    [2, 0],
    [3, 0],
  ];
  const lineOf = (coordinates: number[][]): LineString => ({ type: 'LineString', coordinates });

  it('one by one, although a feature with a height was deleted in the same change', async () => {
    draw.features.create({ id: 'line', type: 'LineString', geometry: lineOf(coords(0)) });
    const values = record();
    draw.transact(() => {
      draw.features.delete('high');
      draw.features.update('line', { geometry: lineOf(coords(1)) });
    });
    const own = values();
    // Afterwards, another vertex moves: the first goes back alone
    const later = coords(1);
    later[3] = [3, 9];
    draw.features.update('line', { geometry: lineOf(later) });
    const counts = await draw.features.restore(own);
    expect(counts).toMatchObject({ changedCount: 2, skippedVertexCount: 0 });
    const expected = coords(0);
    expected[3] = [3, 9];
    expect(draw.features.get('line')?.geometry).toEqual(lineOf(expected));
    expect(draw.features.get('high')?.geometry).toEqual(FEATURES[1].geometry);
    expect(draw.features.get('high')?.axes).toEqual(FEATURES[1].axes);
  });

  it('with the height each had, also none', async () => {
    const values = record();
    const now = lineOf([
      [6, 0, 10],
      [7, 5, 7],
      [8, 0, 30],
    ]);
    draw.features.update('part', { geometry: now });
    await draw.features.restore(values());
    expect(draw.features.get('part')?.geometry).toEqual(FEATURES[2].geometry);
  });

  it('not at all once its axes are others, only their names too, and counts them', async () => {
    const values = record();
    const moved = lineOf([
      [3, 0, 10],
      [4, 5, 20],
      [5, 0, 30],
    ]);
    draw.features.update('high', { geometry: moved });
    const own = values();
    draw.features.update('high', { geometry: moved, axes: { z: 'other' } });
    const counts = await draw.features.restore(own);
    expect(counts?.skippedVertexCount).toBe(1);
    expect(draw.features.get('high')).toMatchObject({ geometry: moved, axes: { z: 'other' } });
  });

  it('whole when the change gave it other axes', async () => {
    const values = record();
    const flat = lineOf([
      [3, 0],
      [4, 1],
      [5, 0],
    ]);
    draw.features.update('high', { geometry: flat, axes: null });
    expect(draw.features.get('high')).not.toHaveProperty('axes');
    await draw.features.restore(values());
    expect(draw.features.get('high')?.geometry).toEqual(FEATURES[1].geometry);
    expect(draw.features.get('high')?.axes).toEqual(FEATURES[1].axes);
  });
});

describe('a document of the library with a key axes, which its format does not carry', () => {
  it.each([[null], [5], [{}], [{ foo: 1 }], [{ z: 'h' }]])(
    'is read without it (%j)',
    async (axes) => {
      const data = draw.document.toJSON() as unknown as { features: object[] };
      const features = data.features.slice(0, 1).map((feature) => ({ ...feature, axes }));
      await draw.document.load({ ...data, features } as never, { mode: 'replace' });
      expect(draw.features.list().map(({ id }) => id)).toEqual(['flat']);
      expect(draw.features.get('flat')).not.toHaveProperty('axes');
    },
  );
});
