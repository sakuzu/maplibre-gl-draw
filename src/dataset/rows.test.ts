// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows of a dataset as the drawing reads them (`DatasetRows`): the geometries of a mixed table
 * and of an array of features, the numbers of the styles, the rows left out, and the segments
 */

import { describe, expect, it } from 'vitest';
import { DATASET_SEGMENT_ROWS } from '../table/partition.js';
import type { Table } from '../table/types.js';
import { DatasetRows, type DatasetSegment } from './rows.js';
import { FeatureArraySource } from './source.js';
import { TableSource } from './table-source.js';
import { type DatasetRow, normalizeDisplayFeature } from './types.js';

/** The geometry of a row as it is drawn: its type and the runs of its vertices */
function drawnOf(rows: DatasetRows, segment: DatasetSegment, row: number) {
  const geometry = rows.geometryOf(segment, row);
  if (!geometry) return null;
  const { reader, at } = geometry;
  const [from, to] = [reader.vertexStart(at), reader.vertexStart(at + 1)];
  const coords: number[] = [];
  for (let v = from; v < to; v++) {
    coords.push(reader.coords[v * reader.stride], reader.coords[v * reader.stride + 1]);
  }
  return { type: reader.type, depth: reader.depth, coords, nested: reader.coordinatesOf(at) };
}

function featureRowsOf(rows: DatasetRow[]) {
  return new DatasetRows(new FeatureArraySource(rows.map(normalizeDisplayFeature)), 'data');
}

const point = (x: number, y: number, more: Partial<DatasetRow> = {}): DatasetRow => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [x, y] },
  properties: {},
  ...more,
});

/** Rows of every type, a point with an elevation first, and a row without a geometry */
const GEOMETRIES: DatasetRow['geometry'][] = [
  { type: 'Point', coordinates: [1, 2, 30] },
  {
    type: 'MultiPolygon',
    coordinates: [
      [
        [
          [0, 0],
          [4, 0],
          [4, 4],
          [0, 0],
        ],
        [
          [1, 1],
          [2, 1],
          [2, 2],
          [1, 1],
        ],
      ],
      [
        [
          [5, 5],
          [6, 5],
          [6, 6],
          [5, 5],
        ],
      ],
    ],
  },
  {
    type: 'LineString',
    coordinates: [
      [7, 7],
      [8, 9],
    ],
  },
  null,
  {
    type: 'MultiPoint',
    coordinates: [
      [3, 3],
      [4, 4],
      [5, 5],
    ],
  },
];

describe('the rows of a table', () => {
  /** A point, a line, a row without a geometry and another point, the points with elevations */
  const table: Table = {
    length: 4,
    geometry: {
      type: 'Mixed',
      types: Int8Array.of(0, 1, -1, 0),
      offsets: Int32Array.of(1, 0, 0, 0),
      children: [
        { type: 'Point', coordinates: Float64Array.of(1, 2, 30, 3, 4, 50), dimensions: 'xyz' },
        {
          type: 'LineString',
          coordinates: Float64Array.of(5, 6, 7, 8, 9, 10),
          offsets: [Int32Array.of(0, 3)],
        },
      ],
    },
    ids: ['a', 'b', 'c', 'd'],
    columns: { height: Float64Array.of(10, Number.NaN, 30, 40), name: ['p', 'q', 'r', 's'] },
  };
  const rows = new DatasetRows(new TableSource(table), 'data');
  const [segment] = rows.segments;

  it('are read from the child each is in', () => {
    expect(drawnOf(rows, segment, 0)).toEqual({
      type: 'Point',
      depth: 0,
      coords: [3, 4],
      nested: [3, 4],
    });
    expect(drawnOf(rows, segment, 1)).toMatchObject({ depth: 1, coords: [5, 6, 7, 8, 9, 10] });
    expect(drawnOf(rows, segment, 2)).toBeNull();
    expect(drawnOf(rows, segment, 3)).toMatchObject({ coords: [1, 2] });
  });

  it('read the arrays of the table, copying none', () => {
    const reader = rows.geometryOf(segment, 1)?.reader;
    expect(reader?.coords).toBe(
      (table.geometry as { children: { coordinates: unknown }[] }).children[1].coordinates,
    );
  });

  it('have their boxes, their attributes and their ids, and no style', () => {
    const box = new Float64Array(4);
    expect(rows.boxOf(segment, 1, box)).toBe(true);
    expect([...box]).toEqual([5, 6, 9, 10]);
    expect(rows.boxOf(segment, 2, box)).toBe(false);
    expect(rows.numberOf(segment, 0, 'height')).toBe(10);
    expect(rows.numberOf(segment, 1, 'height')).toBeUndefined();
    expect(rows.numberOf(segment, 0, 'name')).toBeUndefined();
    expect(rows.attributeOf(segment, 1, 'name')).toBe('q');
    expect(rows.attributeOf(segment, 1, 'missing')).toBeUndefined();
    expect(rows.featureIdOf(segment, 3)).toBe('data/d');
    expect(rows.styleNumberOf(segment, 0)).toBe(-1);
    expect(rows.styleOf(-1)).toBeUndefined();
  });
});

describe('the rows of an array of features', () => {
  it('have their coordinates laid out as a table holds them', () => {
    const rows = featureRowsOf(
      GEOMETRIES.map((geometry) => ({ type: 'Feature', geometry, properties: {} })),
    );
    const [segment] = rows.segments;
    const drawn = GEOMETRIES.map((_, row) => drawnOf(rows, segment, row));
    expect(drawn.map((each) => each?.type)).toEqual([
      'Point',
      'MultiPolygon',
      'LineString',
      undefined,
      'MultiPoint',
    ]);
    expect(drawn[0]?.coords).toEqual([1, 2]);
    expect(drawn[1]?.coords).toHaveLength(12 * 2);
    expect(drawn[1]?.nested).toEqual((GEOMETRIES[1] as { coordinates: unknown }).coordinates);
    expect(drawn[2]?.coords).toEqual([7, 7, 8, 9]);
    expect(drawn[4]?.coords).toEqual([3, 3, 4, 4, 5, 5]);
    // The parts of each level
    const { offsets } = rows.geometryOf(segment, 1)?.reader ?? { offsets: [] };
    expect([...offsets[0].subarray(0, 2)]).toEqual([0, 2]);
    expect([...offsets[1].subarray(0, 3)]).toEqual([0, 2, 3]);
    expect([...offsets[2].subarray(0, 4)]).toEqual([0, 4, 8, 12]);
  });

  it('keep room for a geometry larger than the ones before', () => {
    const coordinates = Array.from({ length: 1000 }, (_, i) => [i / 10, i / 20]);
    const rows = featureRowsOf([
      point(1, 1),
      { type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: {} },
    ]);
    expect(drawnOf(rows, rows.segments[0], 1)?.coords).toEqual(coordinates.flat());
    expect(drawnOf(rows, rows.segments[0], 0)?.coords).toEqual([1, 1]);
  });

  it('have one number for the styles of the same contents, and -1 for none', () => {
    const rows = featureRowsOf([
      point(0, 0),
      point(0, 0, { style: { pointRadius: 3 } }),
      point(0, 0, { style: { pointRadius: 4 } }),
      point(0, 0, { style: { pointRadius: 3 } }),
      point(0, 0, { style: {} }),
      point(0, 0, { style: { pointRadius: undefined } }),
    ]);
    const numbers = [0, 1, 2, 3, 4, 5].map((row) => rows.styleNumberOf(rows.segments[0], row));
    expect(numbers).toEqual([-1, 0, 1, 0, -1, 2]);
    expect(rows.styleOf(1)).toEqual({ pointRadius: 4 });
  });

  it('that are not visible have no geometry', () => {
    const features = [point(1, 1), point(2, 2)].map(normalizeDisplayFeature);
    features[0] = { ...features[0], visible: false };
    const rows = new DatasetRows(new FeatureArraySource(features), 'data');
    const [segment] = rows.segments;
    expect(rows.hasGeometry(segment, 0)).toBe(false);
    expect(rows.geometryOf(segment, 0)).toBeUndefined();
    expect(rows.boxOf(segment, 0, new Float64Array(4))).toBe(false);
    expect(rows.hasGeometry(segment, 1)).toBe(true);
  });
});

describe('the pictures of the points', () => {
  it('are numbered by their names, asked once for each point until they are asked again', () => {
    const asked: number[] = [];
    let names: (string | null)[] = ['star', null, 'line', 'star'];
    const rows = featureRowsOf([
      point(0, 0),
      point(1, 1),
      { ...point(0, 0), geometry: GEOMETRIES[2] },
      point(2, 2),
    ]);
    const [segment] = rows.segments;
    const numbers = () => [0, 1, 2, 3].map((row) => rows.pictureNumberOf(segment, row));
    expect(numbers()).toEqual([0, 0, 0, 0]);
    rows.askPictures((row) => {
      asked.push(row);
      return names[row];
    });
    expect(numbers()).toEqual([1, 0, 0, 1]);
    expect(numbers()).toEqual([1, 0, 0, 1]);
    // Not of the row that is no point
    expect(asked).toEqual([0, 1, 3]);
    names = ['port', 'star', null, null];
    expect(numbers()).toEqual([1, 0, 0, 1]);
    rows.askPicturesAgain();
    // A number keeps its name
    expect(numbers()).toEqual([2, 1, 0, 0]);
    expect([rows.pictureNameOf(1), rows.pictureNameOf(2)]).toEqual(['star', 'port']);
  });

  it('are not asked for a row of a MultiPoint, in an array of features or in a mixed table', () => {
    const multi = GEOMETRIES[4];
    const features = featureRowsOf([
      point(0, 0),
      { ...point(0, 0), geometry: multi },
      point(1, 1),
      { ...point(0, 0), geometry: multi },
    ]);
    const table: Table = {
      length: 4,
      geometry: {
        type: 'Mixed',
        types: Int8Array.of(0, 1, 0, 1),
        offsets: Int32Array.of(0, 0, 1, 1),
        children: [
          { type: 'Point', coordinates: Float64Array.of(0, 0, 1, 1) },
          {
            type: 'MultiPoint',
            coordinates: Float64Array.of(3, 3, 4, 4, 5, 5, 6, 6),
            offsets: [Int32Array.of(0, 2, 4)],
          },
        ],
      },
    };
    for (const rows of [features, new DatasetRows(new TableSource(table), 'data')]) {
      const asked: number[] = [];
      rows.askPictures((row) => {
        asked.push(row);
        return 'star';
      });
      const [segment] = rows.segments;
      expect([0, 1, 2, 3].map((row) => rows.pictureNumberOf(segment, row))).toEqual([1, 0, 1, 0]);
      expect(asked).toEqual([0, 2]);
      expect(drawnOf(rows, segment, 1)?.type).toBe('MultiPoint');
    }
  });
});

describe('the segments', () => {
  it('hold the rows in order, as many as an instance has room to number', () => {
    const length = DATASET_SEGMENT_ROWS + 2;
    const coords = new Float64Array(length * 2);
    coords.set([7, 8], (DATASET_SEGMENT_ROWS + 1) * 2);
    const rows = new DatasetRows(
      new TableSource({ length, geometry: { type: 'Point', coordinates: coords } }),
      'data',
    );
    expect(rows.segments).toEqual([
      { from: 0, length: DATASET_SEGMENT_ROWS },
      { from: DATASET_SEGMENT_ROWS, length: 2 },
    ]);
    expect(rows.lengthOf(rows.segments[1])).toBe(2);
    expect(drawnOf(rows, rows.segments[1], 1)?.coords).toEqual([7, 8]);
    expect(rows.featureIdOf(rows.segments[1], 1)).toBe(`data/${length - 1}`);
  });
});
