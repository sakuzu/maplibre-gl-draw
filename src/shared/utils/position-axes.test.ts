// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The axes of the positions of a feature: their rules, and the values they stand for */

import type { Geometry } from 'geojson';
import { describe, expect, it } from 'vitest';
import type { PositionAxes } from '../types/model.js';
import {
  axesProblem,
  coordinatesFitAxes,
  createSharedAxes,
  geometryWithNaN,
  heldAxes,
  isSameAxes,
  isSamePosition,
  lngLatOnly,
  valuesOfAxes,
} from './position-axes.js';

const NONE = Number.NaN;

describe('axesProblem', () => {
  it('is null for names of 1 to 256 bytes in UTF-8', () => {
    for (const name of ['a', 'EPSG:6695', 'x'.repeat(256), 'あ'.repeat(85), '😀'.repeat(64)]) {
      expect(axesProblem({ z: name }), name).toBeNull();
      expect(axesProblem({ m: name, z: undefined }), name).toBeNull();
    }
  });

  it('tells what is not axes', () => {
    for (const axes of [
      null,
      'z',
      ['z'],
      {},
      { z: undefined },
      { z: null },
      { z: 1 },
      { z: '' },
      { z: 'x'.repeat(257) },
      { m: 'あ'.repeat(86) },
      { z: 'a\ud800' },
      { z: '\udc00a' },
      { z: 'h', t: 'x' },
    ]) {
      expect(axesProblem(axes), JSON.stringify(axes)).toEqual(expect.any(String));
    }
  });
});

describe('coordinatesFitAxes', () => {
  it('asks for the values the axes take, and for no height where they name none', () => {
    const line = (past: number[]) => [
      [0, 0, ...past.map(() => NONE)],
      [1, 1, ...past],
    ];
    const cases: [number[], PositionAxes | undefined, boolean][] = [
      [[], undefined, true],
      [[5], undefined, false],
      [[5], { z: 'h' }, true],
      [[], { z: 'h' }, false],
      [[5, 1], { z: 'h', m: 'k' }, true],
      [[NONE, 1], { m: 'k' }, true],
      [[5, 1], { m: 'k' }, false],
      [[5], { m: 'k' }, false],
    ];
    for (const [past, axes, fits] of cases) {
      const told = JSON.stringify([past, axes]);
      expect(coordinatesFitAxes(line(past), axes), told).toBe(fits);
      expect(coordinatesFitAxes(line(past)[1], axes), told).toBe(fits);
    }
  });
});

describe('the values of axes', () => {
  it('are two, three with a height alone, and four with a measure', () => {
    const cases: [PositionAxes | undefined, number][] = [
      [undefined, 2],
      [{ z: 'h' }, 3],
      [{ m: 'k' }, 4],
      [{ z: 'h', m: 'k' }, 4],
    ];
    for (const [axes, values] of cases) expect(valuesOfAxes(axes)).toBe(values);
  });

  it('are the same position when one that is not there is NaN, or past the values held', () => {
    expect(isSamePosition([1, 2], 0, 2, [0, 1, 2, NONE, NONE], 1, 4)).toBe(true);
    expect(isSamePosition([1, 2, NONE], 0, 3, [1, 2, NONE], 0, 3)).toBe(true);
    expect(isSamePosition([1, 2, 3], 0, 3, [1, 2], 0, 2)).toBe(false);
    expect(isSamePosition([1, 2, 3], 0, 3, [1, 2, NONE], 0, 3)).toBe(false);
    expect(isSamePosition([NONE, 2], 0, 2, [NONE, 2], 0, 2)).toBe(false);
  });
});

describe('the objects of axes', () => {
  it('are one frozen object for the same names, however they are given', () => {
    const shared = createSharedAxes();
    const z = shared({ z: 'h' });
    expect(Object.isFrozen(z)).toBe(true);
    const both = shared({ m: 'k', z: 'h' });
    expect(shared({ z: 'h', m: undefined })).toBe(z);
    expect(shared({ z: 'h', m: 'k' })).toBe(both);
    expect(shared(undefined)).toBeUndefined();
    // Names that would run together
    expect(shared({ z: 'hk' })).not.toBe(both);
    expect(isSameAxes(shared({ m: 'h' }), z)).toBe(false);
  });

  it('are held without the keys left undefined, and as none for null', () => {
    expect(heldAxes(null)).toBeUndefined();
    expect(heldAxes({})).toBeUndefined();
    expect(Object.keys(heldAxes({ z: 'h', m: undefined }) ?? {})).toEqual(['z']);
  });
});

describe('the positions of a geometry', () => {
  it('hold NaN in place of null, a geometry without one being given back itself', () => {
    const geometry = (height: unknown) =>
      ({
        type: 'MultiPoint',
        coordinates: [
          [0, 0, 1],
          [1, 1, height],
        ],
      }) as Geometry;
    expect(geometryWithNaN(geometry(null))).toEqual(geometry(NONE));
    for (const same of [geometry(2), geometry(NONE), { type: 'Point', coordinates: [0, 0] }]) {
      expect(geometryWithNaN(same as Geometry)).toBe(same);
    }
  });

  it('are cut to the longitude and the latitude, or given back when they have no more', () => {
    expect(
      lngLatOnly([
        [
          [0, 1, 2],
          [3, 4, NONE],
        ],
      ]),
    ).toEqual([
      [
        [0, 1],
        [3, 4],
      ],
    ]);
    const flat = [[0, 1]];
    expect(lngLatOnly(flat)).toBe(flat);
  });
});
