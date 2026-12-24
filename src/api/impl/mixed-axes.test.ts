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
 * - Written to a file and read back, in both formats, they are the same; the axes a document of
 *   the library names are checked before anything is written
 */

import type { Geometry, LineString } from 'geojson';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { DocumentChange } from '../events.js';
import type { FeatureInput, FeatureValues, PositionAxes } from '../model.js';
import { parseNative } from '../model.js';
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

describe('written and read back', () => {
  /** The features of the document by their IDs, with what a round trip keeps */
  const held = () =>
    draw.features
      .list()
      .map(({ id, type, geometry, axes }) => ({ id, type, geometry, axes }))
      .sort((a, b) => (a.id < b.id ? -1 : 1));

  it.each(['native', 'geojson'] as const)('as %s, with every axes and value', async (format) => {
    // A height above the ellipsoid, which GeoJSON has a place for: its box has heights then
    draw.features.update('high', {
      axes: { z: 'OGC:CRS84h' },
      geometry: FEATURES[1].geometry,
    });
    const before = held();
    let text = '';
    for await (const part of draw.document.stringify(format, { featuresPerPart: 2 })) text += part;
    const whole = format === 'native' ? draw.document.toJSON() : draw.document.toGeoJSON();
    const read = JSON.parse(text);
    expect(read.features).toEqual(JSON.parse(JSON.stringify(whole)).features);
    if (format === 'geojson') {
      expect(read.bbox).toHaveLength(6);
      expect(read.bbox).toEqual((whole as { bbox?: number[] }).bbox);
    }
    const result = await draw.document.load(text, { mode: 'replace' });
    expect(result).toMatchObject({ changedCount: IDS.length, valuesLeftOutCount: 0 });
    expect(held()).toEqual(before);
  });

  it('by parseNative, whose IDs are others, with every axes and value', async () => {
    const { features, idMap, valuesLeftOutCount } = await parseNative(draw.document.toJSON());
    expect(valuesLeftOutCount).toBe(0);
    const read = new Map(features.map((feature) => [feature.id, feature]));
    for (const { id, geometry, axes } of FEATURES) {
      const feature = read.get(idMap.features[id]);
      expect(feature?.geometry).toEqual(geometry);
      expect(feature?.axes).toEqual(axes);
    }
  });

  it('by parseNative without the names of the axes, which counts what it leaves out', async () => {
    const data = draw.document.toJSON();
    const features = data.features.map(({ axes: _, ...feature }) =>
      feature.id === 'high'
        ? {
            ...feature,
            geometry: lineAt([
              [0, 0, 1, 2, 3],
              [1, 1],
            ]),
          }
        : feature,
    );
    const parsed = await parseNative({ ...data, features });
    expect(parsed.valuesLeftOutCount).toBe(1);
    expect(parsed.features.find(({ id }) => id === parsed.idMap.features.high)?.axes).toEqual({
      z: 'unknown',
      m: 'unknown',
    });
  });

  it('with the IDs acceptsId refuses replaced', async () => {
    const data = JSON.parse(JSON.stringify(draw.document.toJSON()));
    draw.destroy();
    draw = createDraw(createMapStub().map, { acceptsId: (id: string) => id !== 'both' });
    const result = await draw.document.load(data, { mode: 'replace' });
    expect(result?.valuesLeftOutCount).toBe(0);
    expect(draw.features.get('both')).toBeUndefined();
    const { geometry, axes } = FEATURES[4];
    expect(draw.features.list().find((feature) => feature.axes?.m && feature.axes.z)).toMatchObject(
      { geometry, axes },
    );
  });

  it('goes into a layer the features of which have other axes', async () => {
    const { layerId } = draw.features.get('flat') as { layerId: string };
    const line = lineAt([
      [0, 0, 1],
      [1, 1, 2],
    ]);
    const result = await draw.document.load(line, { layerId });
    expect(result?.valuesLeftOutCount).toBe(0);
    const [id] = result?.featureIds.toArray() ?? [];
    expect(draw.features.get(id)).toMatchObject({
      layerId,
      geometry: line,
      axes: { z: 'unknown' },
    });
  });
});

const lineAt = (coordinates: (number | null)[][]): LineString =>
  ({ type: 'LineString', coordinates }) as LineString;

describe('the axes of a document of the library', () => {
  /** Loads the feature of heights alone, with its fields replaced */
  const load = (fields: Record<string, unknown>) => {
    const data = draw.document.toJSON();
    const features = data.features
      .filter(({ id }) => id === 'high')
      .map((feature) => ({ ...feature, ...fields }));
    return draw.document.load({ ...data, features } as never, { mode: 'replace' });
  };

  it.each([[null], [undefined]])('are read from its values when they are %j', async (axes) => {
    expect(await load({ axes })).toMatchObject({ valuesLeftOutCount: 0 });
    expect(draw.features.get('high')?.axes).toEqual({ z: 'unknown' });
    expect(draw.features.get('high')?.geometry).toEqual(FEATURES[1].geometry);
  });

  it('are none when its positions have two values and it names none', async () => {
    const geometry = lineAt([
      [0, 0],
      [1, 1],
    ]);
    await load({ axes: null, geometry });
    expect(draw.features.get('high')).not.toHaveProperty('axes');
  });

  it('are not kept for a feature without a geometry', async () => {
    await load({ geometry: null });
    expect(draw.features.get('high')).not.toHaveProperty('axes');
  });

  it.each([
    ['that are not an object', { axes: 5 }],
    ['that name nothing', { axes: {} }],
    ['of another key', { axes: { foo: 'x' } }],
    ['of an empty name', { axes: { z: '' } }],
    ['that take more values', { axes: { z: 'h', m: 'k' } }],
    [
      'that name no height where there is one',
      {
        axes: { m: 'k' },
        geometry: lineAt([
          [0, 0, 1, 2],
          [1, 1, 1, 2],
        ]),
      },
    ],
  ] as const)('refuse the whole document when they are ones %s', async (_, fields) => {
    const before = draw.document.toJSON().features;
    await expect(load(fields)).rejects.toMatchObject({ code: 'invalidInput' });
    expect(draw.document.toJSON().features).toEqual(before);
  });

  it.each([
    ['a height its axes do not name', { m: 'h' }, [0, 0, null, 1], [0, 0, 7, 1]],
    ['a height that is no number', { z: 'h' }, [0, 0, 1], [0, 0, 'x']],
  ])('refuse the document when a ring ends at %s', async (_, axes, first, last) => {
    const between = [
      [1, 0, null, null],
      [1, 1, null, null],
    ].map((position) => position.slice(0, first.length));
    const geometry = { type: 'Polygon', coordinates: [[first, ...between, last]] };
    await expect(load({ type: 'Polygon', axes, geometry })).rejects.toMatchObject({
      code: 'invalidInput',
    });
  });

  it('close a ring at the values it starts with, and count the feature', async () => {
    const outer = [
      [0, 0, 1],
      [1, 0, 2],
      [1, 1, 3],
      [0, 0, 9],
    ];
    const fields = { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [outer] } };
    expect(await load(fields)).toMatchObject({ valuesLeftOutCount: 1 });
    expect(draw.features.get('high')?.geometry).toEqual({
      type: 'Polygon',
      coordinates: [[...outer.slice(0, 3), [0, 0, 1]]],
    });
    expect(draw.features.get('high')?.axes).toEqual({ z: 'EPSG:6695' });
  });
});
