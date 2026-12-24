// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests of the coordinate validation shared by the native and the GeoJSON import
 */

import { describe, expect, it } from 'vitest';
import type { PositionAxes } from '../../model.js';
import { describeCoordinateProblem } from './geometry-validation.js';

const SQUARE = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];

describe('describeCoordinateProblem', () => {
  it.each([
    ['Point', [0, 0]],
    ['Image', [0, 0]],
    ['Circle', [0, 0]],
    [
      'LineString',
      [
        [0, 0],
        [1, 1],
      ],
    ],
    [
      'Freehand',
      [
        [0, 0],
        [1, 1],
      ],
    ],
    ['MultiPoint', [[0, 0]]],
    ['Polygon', [SQUARE]],
    [
      'MultiLineString',
      [
        [
          [0, 0],
          [1, 1],
        ],
      ],
    ],
    ['MultiPolygon', [[SQUARE]]],
  ])('accepts well-formed %s coordinates', (type, coordinates) => {
    expect(describeCoordinateProblem(type, coordinates)).toBeNull();
  });

  it.each([
    ['Point', [], 'malformed coordinates'],
    ['Point', [0, Number.POSITIVE_INFINITY], 'malformed coordinates'],
    ['Point', [0, 0, 0, 0, 0], 'malformed coordinates'],
    ['Point', [0, null], 'malformed coordinates'],
    ['Polygon', [[0, 0]], 'coordinates that do not match the type Polygon'],
    ['Freehand', [[0, 0]], 'a line with fewer than two positions'],
    ['MultiLineString', [[[0, 0]]], 'a line with fewer than two positions'],
    ['Polygon', [SQUARE.slice(2)], 'a ring with fewer than four positions'],
    ['Polygon', [[...SQUARE.slice(0, 4), [0, 2]]], 'a ring whose first and last positions differ'],
    ['MultiPolygon', [[SQUARE], [SQUARE.slice(2)]], 'a ring with fewer than four positions'],
  ])('rejects %s %j', (type, coordinates, problem) => {
    expect(describeCoordinateProblem(type, coordinates)).toBe(problem);
  });

  it('takes the values the axes name, a height or a measure that is not there as NaN or null', () => {
    const line = (...past: unknown[][]) => past.map((values, i) => [i, 0, ...values]);
    const none = Number.NaN;
    const describe = (axes: PositionAxes | undefined, ...past: unknown[][]) =>
      describeCoordinateProblem('LineString', line(...past), axes);
    expect(describe({ z: 'h' }, [1], [none], [null])).toBeNull();
    expect(describe({ m: 'k' }, [none, 1], [null, none])).toBeNull();
    expect(describe({ z: 'h', m: 'k' }, [1, 2], [none, 3], [4, null])).toBeNull();
    // Another number of values than the axes take, the error saying how to give a height
    expect(describe(undefined, [1], [2])).toContain("{ z: 'unknown' }");
    expect(describe({ z: 'h' }, [], [])).toBe('positions of 2 values where its axes take 3');
    expect(describe({ z: 'h' }, [1, 2], [1, 2])).toBe(
      'positions of 4 values where its axes take 3',
    );
    // A height of a feature of a measure alone, an infinite one, and positions that differ
    expect(describe({ m: 'k' }, [1, 2], [none, 2])).toBe(
      'positions with a height where its axes name none (z)',
    );
    expect(describe({ z: 'h' }, [Number.POSITIVE_INFINITY], [1])).toBe('malformed coordinates');
    expect(describe({ z: 'h' }, [1], [1, 2])).toBe('positions of 4 values where its axes take 3');
    expect(describe(undefined, [], [1])).toContain("{ z: 'unknown' }");
  });

  it('refuses a ring whose first and last positions differ in their heights', () => {
    const ring = (first: unknown, last: unknown) => [
      SQUARE.map(([x, y], i) => [x, y, i === 0 ? first : i === 4 ? last : 5]),
    ];
    const problem = (first: unknown, last: unknown) =>
      describeCoordinateProblem('Polygon', ring(first, last), { z: 'h' });
    expect(problem(1, 1)).toBeNull();
    expect(problem(Number.NaN, null)).toBeNull();
    for (const [first, last] of [
      [1, 2],
      [Number.NaN, 2],
      [1, null],
    ]) {
      expect(problem(first, last)).toBe(
        'a ring whose first and last positions differ in their heights or measures',
      );
    }
  });

  it('accepts a custom type at any regular depth', () => {
    expect(describeCoordinateProblem('Ribbon', [[0, 0]])).toBeNull();
    expect(describeCoordinateProblem('Ribbon', [[[0, 0]]])).toBeNull();
    expect(describeCoordinateProblem('Ribbon', [[0, 0], [[0, 0]]])).toBe('malformed coordinates');
  });
});
