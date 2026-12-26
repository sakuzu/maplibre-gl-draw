// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The elements a tile of the drape has, which tell the sections it is drawn for */

import { describe, expect, it } from 'vitest';
import { binTile, type DrapeElement, hasElementIn } from './binning.js';
import { buildDrapeGeometry } from './geometry.js';

/** A square area around a place */
function areaAt(lng: number, lat: number, reach: number): DrapeElement {
  const ring = [
    [lng - reach, lat - reach],
    [lng + reach, lat - reach],
    [lng + reach, lat + reach],
    [lng - reach, lat + reach],
    [lng - reach, lat - reach],
  ] as [number, number][];
  const geometry = buildDrapeGeometry([ring], true);
  const { minX, minY, maxX, maxY } = geometry;
  return {
    kind: 0,
    bounds: { minX, minY, maxX, maxY },
    geometry: () => geometry,
    fill: [1, 0, 0, 1],
    stroke: [0, 0, 0, 1],
    strokeWidthPx: 2,
    source: 0,
    widthZoom: -1,
    selectionKey: '',
  };
}

describe('the elements of a tile', () => {
  it('are those with a run in it, rising', () => {
    const elements = [areaAt(-90, 30, 5), areaAt(90, 30, 5), areaAt(0, 30, 60), areaAt(100, 40, 5)];
    // The tile of the north-east quarter of the world
    const bins = binTile(elements, { x: 1, y: 0, z: 1 });
    expect([...bins.elements]).toEqual([1, 2, 3]);
    const drawn = new Set(bins.runs.filter((_, i) => i % 4 === 0));
    expect([...drawn].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it('are found by a range', () => {
    const elements = Uint32Array.of(2, 5, 6, 11);
    for (let from = 0; from <= 12; from++) {
      for (let to = from; to <= 13; to++) {
        const some = elements.some((each) => each >= from && each < to);
        expect(hasElementIn(elements, from, to), `${from}-${to}`).toBe(some);
      }
    }
    expect(hasElementIn(new Uint32Array(0), 0, 5)).toBe(false);
  });
});
