// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The heights and the measures of the positions in GeoJSON, through the functions that read and
 * write features without a drawing
 *
 * - Written: the height above the ellipsoid in the geometry, every value and the names of the axes
 *   under the key of the whole positions, rounded and oriented once for both
 * - Read: the whole positions when the geometry is the one written with them, those of the geometry
 *   otherwise, of the name `unknown`; the features a value is left out of are counted
 */

import type { Geometry } from 'geojson';
import { describe, expect, it } from 'vitest';
import type { DocumentFeature, PositionAxes } from '../../model.js';
import { featuresToGeoJSON, featureToGeoJSON, parseGeoJSON } from '../../model.js';

const KEY = 'maplibre-gl-draw:coordinatesWithAxes';
const NONE = Number.NaN;
const ELLIPSOID = 'OGC:CRS84h';

const featureOf = (
  type: Geometry['type'],
  coordinates: unknown,
  axes?: PositionAxes,
  properties: Record<string, unknown> = {},
): DocumentFeature => ({
  id: 'f',
  type,
  geometry: { type, coordinates } as Geometry,
  ...(axes && { axes }),
  layerId: 'l',
  groupId: undefined,
  properties,
  style: {},
  visible: true,
  locked: false,
});

/** A feature written, as the text of a file gives it back */
function written(feature: DocumentFeature): {
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, unknown>;
} {
  return JSON.parse(JSON.stringify(featureToGeoJSON(feature)));
}

/** Reads the geometry and the properties of one feature: the features, and the count */
async function read(
  geometry: unknown,
  properties: Record<string, unknown> = {},
  flattenMulti = false,
) {
  const input = { type: 'Feature', geometry, properties } as GeoJSON.Feature;
  const { features, skipped, valuesLeftOutCount } = await parseGeoJSON(input, { flattenMulti });
  expect(skipped).toEqual([]);
  return {
    count: valuesLeftOutCount,
    properties: features[0].properties,
    parts: features.map(({ geometry: read, axes }) => ({
      coordinates: (read as GeoJSON.Point).coordinates,
      axes,
    })) as { coordinates: unknown; axes: PositionAxes | undefined }[],
  };
}

const LINE = [
  [139.76, 35.68, 41.2],
  [139.77, 35.69, NONE],
];
const FLAT = [
  [139.76, 35.68],
  [139.77, 35.69],
];

describe('written to GeoJSON', () => {
  it('a height of another meaning than the format has is beside the geometry', () => {
    const { geometry, properties } = written(featureOf('LineString', LINE, { z: 'EPSG:6695' }));
    expect(geometry).toEqual({ type: 'LineString', coordinates: FLAT });
    expect(properties[KEY]).toEqual({
      axes: { z: 'EPSG:6695' },
      coordinates: [
        [139.76, 35.68, 41.2],
        [139.77, 35.69, null],
      ],
    });
  });

  it('a height above the ellipsoid is in the geometry too, where there is one', () => {
    const { geometry, properties } = written(featureOf('LineString', LINE, { z: ELLIPSOID }));
    expect(geometry.coordinates).toEqual([[139.76, 35.68, 41.2], FLAT[1]]);
    expect(properties[KEY]).toMatchObject({ axes: { z: ELLIPSOID } });
  });

  it('a measure is never in the geometry', () => {
    const measured = [
      [1, 2, NONE, 5],
      [3, 4, 7, 6],
    ];
    expect(
      written(featureOf('LineString', measured.slice(0, 2), { z: ELLIPSOID, m: 'km' })).geometry
        .coordinates,
    ).toEqual([
      [1, 2],
      [3, 4, 7],
    ]);
    const alone = measured.map(([x, y, , m]) => [x, y, NONE, m]);
    const { geometry, properties } = written(featureOf('LineString', alone, { m: 'km' }));
    expect(geometry.coordinates).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(properties[KEY]).toEqual({
      axes: { m: 'km' },
      coordinates: [
        [1, 2, null, 5],
        [3, 4, null, 6],
      ],
    });
  });

  it('the positions left in the properties are not written', () => {
    const left = { [KEY]: { axes: { z: 'old' }, coordinates: LINE }, name: 'a' };
    const flat = written(featureOf('LineString', FLAT, undefined, left));
    expect(flat.properties).not.toHaveProperty([KEY]);
    expect(flat.properties.name).toBe('a');
    const high = written(featureOf('LineString', LINE, { z: 'new' }, left));
    expect(high.properties[KEY]).toMatchObject({ axes: { z: 'new' } });
  });

  it('the box has the heights once one is in a geometry', () => {
    const high = featureOf('LineString', LINE, { z: 'EPSG:6695' });
    const above = featureOf('Point', [139.78, 35.7, -3], { z: ELLIPSOID });
    const box = [139.76, 35.68, 139.77, 35.69];
    expect(featuresToGeoJSON([high]).bbox).toEqual(box);
    expect(featuresToGeoJSON([high, above]).bbox).toEqual([139.76, 35.68, -3, 139.78, 35.7, -3]);
    const line = featureOf('LineString', LINE, { z: ELLIPSOID });
    expect(featuresToGeoJSON([line, above]).bbox).toEqual([139.76, 35.68, -3, 139.78, 35.7, 41.2]);
  });

  it.each([
    ['three values and no axes', LINE, undefined],
    [
      'four values and no axes',
      [
        [1, 2, 3, 4],
        [5, 6],
      ],
      undefined,
    ],
    ['two values where the axes take three', FLAT, { z: 'h' }],
    ['a position of its own number of values', [LINE[0], FLAT[1]], { z: 'h' }],
    ['axes that name nothing', FLAT, {}],
    [
      'a height its axes do not name',
      [
        [1, 2, 5, 1],
        [3, 4, NONE, 2],
      ],
      { m: 'km' },
    ],
    ['a height that is no number', [[1, 2, 'x'], LINE[1]], { z: 'h' }],
  ])('a feature of %s is refused', (_, coordinates, axes) => {
    const feature = { ...featureOf('LineString', coordinates), ...(axes && { axes }) };
    const refused = expect.objectContaining({ code: 'invalidInput' });
    expect(() => featureToGeoJSON(feature)).toThrow(refused);
    expect(() => featuresToGeoJSON([feature])).toThrow(refused);
  });
});

describe('what a feature of axes takes and does not, written to GeoJSON', () => {
  it('a ring that ends at another height is refused', () => {
    const ring = [
      [0, 0, 1],
      [1, 0, 2],
      [1, 1, 3],
      [0, 0, 9],
    ];
    expect(() => featureToGeoJSON(featureOf('Polygon', [ring], { z: 'h' }))).toThrow(
      /differ in their heights/,
    );
  });

  it('the error names the axes to give for the number of values', () => {
    expect(() => featureToGeoJSON(featureOf('Point', [1, 2, 3]))).toThrow("axes: { z: 'unknown' }");
    // Also when only a later position has more values
    expect(() =>
      featureToGeoJSON(
        featureOf('LineString', [
          [1, 2],
          [3, 4, 5],
        ]),
      ),
    ).toThrow("axes: { z: 'unknown' }");
    expect(() => featureToGeoJSON(featureOf('Point', [1, 2, 3, 4]))).toThrow(
      "axes: { z: 'unknown', m: 'unknown' }",
    );
  });

  it('the Point of no position is written as no geometry, with axes too', () => {
    expect(written(featureOf('Point', [], { z: 'h' })).geometry).toBeNull();
  });
});

describe('written to GeoJSON and read back', () => {
  /** A clockwise area with a hole, across the antimeridian, of digits past those written */
  const area = [
    [
      [179.123456789, 0, 1, 10],
      [179.123456789, 5, 2.123456789, 20],
      [182, 5, NONE, 30],
      [182, 0, 4, NONE],
      [179.123456789, 0, 1, 10],
    ],
    [
      [180, 1, 5, 50],
      [181, 1, 6, 60],
      [181, 2, NONE, NONE],
      [180, 1, 5, 50],
    ],
  ];

  it.each([[{ z: ELLIPSOID, m: 'km' }], [{ z: 'unknown', m: 'unknown' }]])(
    'each value stays with its position (%j)',
    async (axes) => {
      const { geometry, properties } = written(featureOf('Polygon', area, axes));
      const { parts, count, properties: attributes } = await read(geometry, properties);
      expect(count).toBe(0);
      expect(attributes).not.toHaveProperty([KEY]);
      expect(parts[0].axes).toEqual(axes);
      // The rings turned round, the longitudes rounded and brought back, the rest as it was
      const lng = (value: number) => {
        const rounded = Math.round(value * 1e7) / 1e7;
        return rounded > 180 ? rounded - 360 : rounded;
      };
      expect(parts[0].coordinates).toEqual(
        area.map((ring) => [...ring].reverse().map(([x, ...rest]) => [lng(x), ...rest])),
      );
    },
  );

  it('axes no position has a value of stay', async () => {
    const none = LINE.map(([x, y]) => [x, y, NONE]);
    const { geometry, properties } = written(featureOf('LineString', none, { z: 'EPSG:6695' }));
    const { parts, count } = await read(geometry, properties);
    expect(count).toBe(0);
    expect(parts).toEqual([{ coordinates: none, axes: { z: 'EPSG:6695' } }]);
  });

  it('each part of a Multi split has the names', async () => {
    const points = featureOf('MultiPoint', LINE, { z: 'EPSG:6695' });
    const { geometry, properties } = written(points);
    const { parts } = await read(geometry, properties, true);
    expect(parts).toEqual(LINE.map((coordinates) => ({ coordinates, axes: { z: 'EPSG:6695' } })));
  });
});

describe('a file whose geometry is not the one written with the whole positions', () => {
  const file = (axes: PositionAxes) => written(featureOf('LineString', LINE, axes));

  it.each([
    ['a height changed', [[139.76, 35.68, 50], FLAT[1]], [50, NONE]],
    ['a height taken away', FLAT, undefined],
    [
      'a height added',
      [
        [139.76, 35.68, 41.2],
        [139.77, 35.69, 7],
      ],
      [41.2, 7],
    ],
    ['a position moved', [[139.5, 35.68, 41.2], FLAT[1]], [41.2, NONE]],
    ['the positions the other way', [FLAT[1], [139.76, 35.68, 41.2]], [NONE, 41.2]],
    [
      'a position more',
      [
        [139.76, 35.68, 41.2],
        [139.77, 35.69],
        [1, 1],
      ],
      [41.2, NONE, NONE],
    ],
  ])('is read as it is, without the names, and counted: %s', async (_, coordinates, heights) => {
    const { properties } = file({ z: ELLIPSOID });
    const { parts, count } = await read({ type: 'LineString', coordinates }, properties);
    expect(count).toBe(1);
    expect(parts[0].axes).toEqual(heights && { z: 'unknown' });
    expect((parts[0].coordinates as number[][]).map((p) => p.slice(2))).toEqual(
      coordinates.map((__, i) => (heights ? [heights[i]] : [])),
    );
  });

  it.each([
    ['null', null],
    ['a text', 'x'],
    ['no axes', { coordinates: LINE }],
    ['axes of another key', { axes: { q: 'x' }, coordinates: FLAT }],
    ['no coordinates', { axes: { z: 'h' } }],
    ['fewer values than its axes', { axes: { z: 'h' }, coordinates: FLAT }],
    ['a value that is no number', { axes: { z: 'h' }, coordinates: [[...FLAT[0], 'x'], FLAT[1]] }],
  ])('is counted when the key holds %s', async (_, whole) => {
    const { parts, count } = await read(
      { type: 'LineString', coordinates: FLAT },
      { [KEY]: whole },
    );
    expect(count).toBe(1);
    expect(parts).toEqual([{ coordinates: FLAT, axes: undefined }]);
  });

  it('is counted for a GeometryCollection and for no geometry', async () => {
    const { properties } = file({ z: 'h' });
    const geometries = [{ type: 'LineString', coordinates: FLAT }];
    expect((await read({ type: 'GeometryCollection', geometries }, properties)).count).toBe(1);
    expect(
      (
        await parseGeoJSON({
          type: 'Feature',
          geometry: null,
          properties,
        })
      ).valuesLeftOutCount,
    ).toBe(1);
  });
});

describe('positions read without the key', () => {
  it.each([
    [
      'a height',
      [
        [1, 2, 3],
        [4, 5, 6],
      ],
      { z: 'unknown' },
      [
        [1, 2, 3],
        [4, 5, 6],
      ],
      0,
    ],
    [
      'a height of some',
      [
        [1, 2],
        [4, 5, 6],
      ],
      { z: 'unknown' },
      [
        [1, 2, NONE],
        [4, 5, 6],
      ],
      0,
    ],
    [
      'a height null',
      [
        [1, 2, null],
        [4, 5, 6],
      ],
      { z: 'unknown' },
      [
        [1, 2, NONE],
        [4, 5, 6],
      ],
      0,
    ],
    [
      'heights all null',
      [
        [1, 2, null],
        [4, 5, null],
      ],
      undefined,
      [
        [1, 2],
        [4, 5],
      ],
      0,
    ],
    [
      'a measure alone',
      [
        [1, 2, null, 3],
        [4, 5],
      ],
      { m: 'unknown' },
      [
        [1, 2, NONE, 3],
        [4, 5, NONE, NONE],
      ],
      0,
    ],
    [
      'both',
      [
        [1, 2, 3, 4],
        [4, 5, 6],
      ],
      { z: 'unknown', m: 'unknown' },
      [
        [1, 2, 3, 4],
        [4, 5, 6, NONE],
      ],
      0,
    ],
    [
      'a fifth value',
      [
        [1, 2, 3, 4, 5],
        [4, 5],
      ],
      { z: 'unknown', m: 'unknown' },
      [
        [1, 2, 3, 4],
        [4, 5, NONE, NONE],
      ],
      1,
    ],
    [
      'a height that is no number',
      [
        [1, 2, 'x'],
        [4, 5, 6],
      ],
      { z: 'unknown' },
      [
        [1, 2, NONE],
        [4, 5, 6],
      ],
      1,
    ],
    [
      'a height without end',
      [
        [1, 2, Number.POSITIVE_INFINITY],
        [4, 5],
      ],
      undefined,
      [
        [1, 2],
        [4, 5],
      ],
      1,
    ],
  ])('%s', async (_, coordinates, axes, expected, count) => {
    const result = await read({ type: 'LineString', coordinates });
    expect(result.parts).toEqual([{ coordinates: expected, axes }]);
    expect(result.count).toBe(count);
  });

  it('a ring that ends at another height is closed at the first, and counted', async () => {
    const ring = [
      [0, 0, 1],
      [1, 0, 2],
      [1, 1, 3],
      [0, 0, 9],
    ];
    const closed = [...ring.slice(0, 3), [0, 0, 1]];
    const one = await read({ type: 'Polygon', coordinates: [ring] });
    expect(one).toMatchObject({ parts: [{ coordinates: [closed] }], count: 1 });
    const many = await read({ type: 'MultiPolygon', coordinates: [[ring], [closed]] });
    expect(many).toMatchObject({ parts: [{ coordinates: [[closed], [closed]] }], count: 1 });
  });

  it('each feature made of one has the axes of its own positions', async () => {
    const geometries = [
      { type: 'Point', coordinates: [1, 2] },
      { type: 'Point', coordinates: [3, 4, 5] },
      { type: 'LineString', coordinates: FLAT },
      {
        type: 'LineString',
        coordinates: [
          [1, 1, null, 2],
          [2, 2],
        ],
      },
      {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
    ];
    expect((await read({ type: 'GeometryCollection', geometries })).parts).toEqual([
      {
        coordinates: [
          [1, 2, NONE],
          [3, 4, 5],
        ],
        axes: { z: 'unknown' },
      },
      {
        coordinates: [
          FLAT.map((position) => [...position, NONE, NONE]),
          [
            [1, 1, NONE, 2],
            [2, 2, NONE, NONE],
          ],
        ],
        axes: { m: 'unknown' },
      },
      {
        coordinates: [
          [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0],
            ],
          ],
        ],
        axes: undefined,
      },
    ]);
    const points = {
      type: 'MultiPoint',
      coordinates: [
        [1, 2],
        [3, 4, 5],
      ],
    };
    expect((await read(points, {}, true)).parts).toEqual([
      { coordinates: [1, 2], axes: undefined },
      { coordinates: [3, 4, 5], axes: { z: 'unknown' } },
    ]);
  });

  it('axes of another program are not names, and stay as attributes', async () => {
    const attributes = {
      axes: { z: 'h' },
      coordinatesWithAxes: { axes: { z: 'h' }, coordinates: LINE },
    };
    const result = await read(
      {
        type: 'LineString',
        coordinates: [
          [1, 2, 3],
          [4, 5, 6],
        ],
        ...attributes,
      },
      attributes,
    );
    expect(result.parts[0].axes).toEqual({ z: 'unknown' });
    expect(result.properties).toEqual(attributes);
    expect(result.count).toBe(0);
  });

  it('a feature is counted once, whatever is made of it, and one left out is not', async () => {
    const points = {
      type: 'MultiPoint',
      coordinates: [
        [1, 2, 3, 4, 5],
        [1, 2, 3, 4, 5],
      ],
    };
    expect((await read(points, {}, true)).count).toBe(1);
    const input = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: [[1, 2, 'x']] },
          properties: {},
        },
      ],
    } as unknown as GeoJSON.FeatureCollection;
    const parsed = await parseGeoJSON(input);
    expect(parsed).toMatchObject({ features: [], valuesLeftOutCount: 0 });
    expect(parsed.skipped).toHaveLength(1);
  });
});
