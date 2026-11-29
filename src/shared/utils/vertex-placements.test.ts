// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Vertices put at other positions, or added, on a geometry as it is, and the following of the
 * vertices across a change of their geometry
 */

import type { Geometry } from 'geojson';
import { describe, expect, it } from 'vitest';
import { placeVertices, vertexFollower, vertexPositionOf } from './vertex-placements.js';

const SQUARE: Geometry = {
  type: 'Polygon',
  coordinates: [
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ],
};

describe('placeVertices', () => {
  it('puts only the vertices named at their positions, on the geometry as it is', () => {
    const line: Geometry = {
      type: 'LineString',
      coordinates: [
        [0, 0, 7],
        [1, 1, 8],
        [2, 2, 9],
      ],
    };
    const placed = placeVertices(line, [{ vertex: { ring: 0, index: 1 }, position: [5, 6] }]);
    expect(placed).toEqual({
      type: 'LineString',
      coordinates: [
        [0, 0, 7],
        [5, 6, 8],
        [2, 2, 9],
      ],
    });
    // The vertices not placed are those of the input, which is not changed
    if (placed.type !== 'LineString' || line.type !== 'LineString') throw new Error('type');
    expect(placed.coordinates[0]).toBe(line.coordinates[0]);
    expect(line.coordinates[1]).toEqual([1, 1, 8]);
  });

  it('places the first and the last positions of a closed ring as one vertex', () => {
    const first = placeVertices(SQUARE, [{ vertex: { ring: 0, index: 0 }, position: [-1, -1] }]);
    const last = placeVertices(SQUARE, [{ vertex: { ring: 0, index: 4 }, position: [-1, -1] }]);
    const ring = [
      [-1, -1],
      [10, 0],
      [10, 10],
      [0, 10],
      [-1, -1],
    ];
    expect(first).toEqual({ type: 'Polygon', coordinates: [ring] });
    expect(last).toEqual({ type: 'Polygon', coordinates: [ring] });
  });

  it('adds a vertex just before the vertex named, after the vertices placed', () => {
    const placed = placeVertices(SQUARE, [
      { vertex: { ring: 0, index: 4 }, position: [5, -3], added: true },
      { vertex: { ring: 0, index: 1 }, position: [11, 0] },
    ]);
    expect(placed).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [11, 0],
          [10, 10],
          [0, 10],
          [5, -3],
          [0, 0],
        ],
      ],
    });
  });

  it('places the vertices of the parts and the rings named, and leaves out the others', () => {
    const multi: Geometry = {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [1, 0],
        ],
        [
          [0, 5],
          [1, 5],
        ],
      ],
    };
    const placed = placeVertices(multi, [
      { vertex: { part: 1, ring: 0, index: 0 }, position: [-1, 6] },
      { vertex: { part: 1, ring: 0, index: 1 }, position: [0.5, 4], added: true },
      { vertex: { part: 2, ring: 0, index: 0 }, position: [9, 9] },
      { vertex: { part: 0, ring: 1, index: 0 }, position: [9, 9] },
    ]);
    if (placed.type !== 'MultiLineString' || multi.type !== 'MultiLineString') {
      throw new Error('type');
    }
    expect(placed.coordinates[0]).toBe(multi.coordinates[0]);
    expect(placed.coordinates[1]).toEqual([
      [-1, 6],
      [0.5, 4],
      [1, 5],
    ]);
  });

  it('adds no vertex to a point, nor to a MultiPoint, and returns the geometry with nothing there', () => {
    const point: Geometry = { type: 'Point', coordinates: [1, 2] };
    expect(placeVertices(point, [{ vertex: { ring: 0, index: 0 }, position: [3, 4] }])).toEqual({
      type: 'Point',
      coordinates: [3, 4],
    });
    expect(
      placeVertices(point, [{ vertex: { ring: 0, index: 0 }, position: [3, 4], added: true }]),
    ).toBe(point);
    const points: Geometry = {
      type: 'MultiPoint',
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    };
    expect(
      placeVertices(points, [{ vertex: { part: 1, ring: 0, index: 0 }, position: [5, 5] }]),
    ).toEqual({
      type: 'MultiPoint',
      coordinates: [
        [0, 0],
        [5, 5],
      ],
    });
    expect(placeVertices(SQUARE, [{ vertex: { ring: 0, index: 9 }, position: [1, 1] }])).toBe(
      SQUARE,
    );
  });
});

describe('vertexFollower', () => {
  it('follows a vertex after a vertex added before it, and keeps one before it', () => {
    const before: Geometry = {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
    };
    const after: Geometry = {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [0.5, 1],
        [1, 0],
        [2, 0],
      ],
    };
    const follow = vertexFollower(before, after);
    expect(follow({ ring: 0, index: 2 })).toEqual({ ring: 0, index: 3 });
    expect(follow({ ring: 0, index: 0 })).toEqual({ ring: 0, index: 0 });
  });

  it('cannot follow a vertex deleted, nor one of a span whose length changed', () => {
    const before: Geometry = {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
    };
    const after: Geometry = {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [2, 0],
      ],
    };
    expect(vertexFollower(before, after)({ ring: 0, index: 1 })).toBeNull();
  });

  it('keeps the closing position of a ring for a vertex added before it', () => {
    const after: Geometry = {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [5, -1],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    };
    const follow = vertexFollower(SQUARE, after);
    // The closing position is the first vertex, and is followed as it
    expect(follow({ ring: 0, index: 4 })).toEqual({ ring: 0, index: 0 });
    // For a vertex added just before it, it stays the closing position of the ring
    expect(follow({ ring: 0, index: 4 }, true)).toEqual({ ring: 0, index: 5 });
  });

  it('reads the position of a vertex', () => {
    expect(vertexPositionOf(SQUARE, { ring: 0, index: 2 })).toEqual([10, 10]);
    expect(vertexPositionOf(SQUARE, { ring: 1, index: 0 })).toBeUndefined();
  });
});
