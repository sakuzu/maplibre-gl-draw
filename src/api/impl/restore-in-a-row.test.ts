// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Changes of one feature taken back one after the other, the last first: each
 * `features.restore` gives the geometry before its change again, also when a later change deleted the
 * vertex the earlier one wrote, or the one next to it, and was taken back since
 */

import type { Geometry, Position } from 'geojson';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { FeatureValues } from '../model.js';
import { createDraw } from './create-draw.js';

let draw: Draw;
let id = 'f0';
/** The values before of the changes since the last call of `take` */
let values: FeatureValues[];

beforeEach(() => {
  draw = createDraw(createMapStub().map, { store: createStore() });
  values = [];
  draw.document.subscribe(
    (change) => {
      if (change.previousValues) values.push(change.previousValues);
    },
    { previousValues: true },
  );
});

afterEach(() => draw.destroy());

const take = (): FeatureValues[] => values.splice(0);

const geometryOf = (): Geometry => draw.features.get(id)?.geometry as Geometry;

const write = (geometry: Geometry): void => {
  draw.features.update(id, { geometry });
};

function create(geometry: Geometry): void {
  draw.features.create({ id, type: geometry.type as 'LineString', geometry });
  take();
}

/** Takes a change back, and gives the values that take that back */
async function restore(before: readonly FeatureValues[]): Promise<FeatureValues[]> {
  const counts = await draw.features.restore(before);
  expect(counts?.skippedVertexCount ?? 0).toBe(0);
  return take();
}

const line = (...xs: number[]): Geometry => ({
  type: 'LineString',
  coordinates: xs.map((x) => [x, x / 10]),
});

/** Writes the geometries one after the other, takes all back, and does all again, twice */
async function backAndForth(geometries: readonly Geometry[]): Promise<void> {
  create(geometries[0] as Geometry);
  let steps = geometries.slice(1).map((geometry) => {
    write(geometry);
    return take();
  });
  for (let round = 0; round < 2; round++) {
    const forth: FeatureValues[][] = [];
    for (let i = steps.length - 1; i >= 0; i--) {
      forth.push(await restore(steps[i] as FeatureValues[]));
      expect(geometryOf()).toEqual(geometries[i]);
    }
    const back: FeatureValues[][] = [];
    for (let i = 1; i < geometries.length; i++) {
      back.push(await restore(forth.pop() as FeatureValues[]));
      expect(geometryOf()).toEqual(geometries[i]);
    }
    steps = back;
  }
}

const ring = (x: number, size: number): Position[] => [
  [x, x],
  [x + size, x],
  [x + size, x + size],
  [x, x + size],
  [x, x],
];

const polygon = (...rings: Position[][]): Geometry => ({ type: 'Polygon', coordinates: rings });

describe('the changes of a geometry taken back one after the other', () => {
  const outer = ring(0, 9);
  const dented = [...outer.slice(0, 2), [12, 4], ...outer.slice(2)] as Position[];
  const scenes: Record<string, readonly Geometry[]> = {
    'vertices deleted from the first to the last': [
      line(0, 1, 2, 3, 4, 5, 6),
      line(0, 2, 3, 4, 5, 6),
      line(0, 3, 4, 5, 6),
      line(0, 4, 5, 6),
      line(0, 5, 6),
      line(0, 6),
    ],
    'vertices deleted from the last to the first': [
      line(0, 1, 2, 3, 4),
      line(0, 1, 2, 3),
      line(0, 1, 2),
      line(0, 1),
    ],
    'the first vertices deleted': [line(0, 1, 2, 3, 4), line(1, 2, 3, 4), line(2, 3, 4)],
    'a vertex added, then deleted': [line(0, 1, 3), line(0, 1, 2, 3), line(0, 1, 3)],
    'a vertex added, moved, then deleted': [
      line(0, 1, 3),
      line(0, 1, 2, 3),
      line(0, 1, 2.5, 3),
      line(0, 1, 3),
    ],
    'a vertex moved, then deleted with the next': [
      line(0, 1, 2, 3, 4),
      line(0, 1.5, 2, 3, 4),
      line(0, 3, 4),
    ],
    'a vertex added, then a hole': [
      polygon(outer),
      polygon(dented),
      polygon(dented, ring(1, 2)),
      polygon(dented, ring(1, 2), ring(5, 2)),
    ],
    'a vertex of a hole moved, then the hole deleted': [
      polygon(outer, ring(1, 2)),
      polygon(outer, [[0.5, 0.5], ...ring(1, 2).slice(1, 4), [0.5, 0.5]]),
      polygon(outer),
    ],
  };
  for (const [name, geometries] of Object.entries(scenes)) {
    it(`gives each geometry again: ${name}`, () => backAndForth(geometries));
  }

  it('gives each geometry again, whatever the changes were', async () => {
    let seed = 7;
    const nextInt = (n: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const at = (): Position => [nextInt(1000), nextInt(1000)];
    const newRing = (): Position[] => {
      const open = Array.from({ length: 4 + nextInt(4) }, at);
      return [...open, open[0] as Position];
    };
    const edited = (rings: readonly Position[][]): Position[][] => {
      const kind = nextInt(8);
      if (kind === 0) return [...rings, newRing()];
      if (kind === 1 && rings.length > 1) return rings.filter((_, i) => i !== rings.length - 1);
      const which = nextInt(rings.length);
      return rings.map((positions, i) => {
        if (i !== which) return [...positions];
        const open = positions.slice(0, -1);
        const place = nextInt(open.length);
        if (kind < 5 && open.length > 3) open.splice(place, 1);
        else if (kind < 7) open.splice(place, 0, at());
        else open[place] = at();
        return [...open, open[0] as Position];
      });
    };
    for (let run = 0; run < 30; run++) {
      const geometries = [[newRing()]];
      for (let i = 0; i < 12; i++) geometries.push(edited(geometries[i] as Position[][]));
      await backAndForth(geometries.map((rings) => polygon(...rings)));
      id = `f${run + 1}`;
    }
  });

  it('gives back the vertices deleted, with another edit of the line made between', async () => {
    create(line(0, 1, 2, 3, 4, 5, 6));
    write(line(0, 2, 3, 4, 5, 6));
    const first = take();
    write(line(0, 3, 4, 5, 6));
    const second = take();
    // Another user moves one vertex, and adds one
    write(line(0, 3, 4, 5.5, 6));
    write(line(0, 3, 4, 5.5, 5.7, 6));
    take();
    await restore(second);
    expect(geometryOf()).toEqual(line(0, 2, 3, 4, 5.5, 5.7, 6));
    // The line differs from the one the first was last seen in at the other end only
    await restore(first);
    expect(geometryOf()).toEqual(line(0, 1, 2, 3, 4, 5.5, 5.7, 6));
  });

  it('takes back two changes given at once', async () => {
    create(line(0, 1, 2, 3, 4));
    write(line(0, 2, 3, 4));
    write(line(0, 3, 4));
    await restore(take());
    expect(geometryOf()).toEqual(line(0, 1, 2, 3, 4));
  });

  it('leaves a vertex put where one was deleted as it is', async () => {
    create(line(0, 1, 2, 3));
    write(line(0, 1.5, 2, 3));
    const moved = take();
    write(line(0, 2, 3));
    write(line(0, 1.7, 2, 3));
    take();
    const counts = await draw.features.restore(moved);
    expect(counts?.skippedVertexCount).toBe(1);
    expect(geometryOf()).toEqual(line(0, 1.7, 2, 3));
  });
});
