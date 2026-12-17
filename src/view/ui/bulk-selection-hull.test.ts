// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of a selection of many features a sketch of a set moves without turning them, where a
 * row not along a side of the box before the move becomes extreme after it (user decision 23 of the
 * design of the drawing of many features moved): two squares near the top whose tops differ by 1e-6
 * degree, under scalings whose axes lean against the meridians. The box is the level box around
 * the vertices of the hull of the rows that can be extreme, moved, and is the box written once the
 * move is written, within a pixel of the map plane at the zoom of the scene, inward and outward.
 * Kept to the rows along the sides before the move, it fell inside the box written by 2 to 16
 * pixels. The box of the only area of the selection is so too, and so is the box of a selection
 * whose top row is a line along a parallel, whose middle a long move north bends out (its box has no
 * height, and its positions are read). An area as large as a country is framed by its simplified
 * outline, moved whole, as the box of all and the box of the only area; and so is a set spread
 * over the world, by the simplified outline of the corners of its rows (through the hull, the box
 * of nine squares over the world dragged 24 to 30 degrees north fell 4 to 7 pixels inside).
 *
 * The hull holds while the box of the set is the one it was read with and no row joined the set:
 * otherwise the corners of the box of the set are moved, as before the hull.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { TransformOperation } from '../../store/types.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { movedCorners } from './bulk-frames-motion.js';
import type { ManySelection } from './bulk-selection.js';
import { ReadBoxes } from './bulk-selection-held.js';
import { HullRows } from './bulk-selection-hull.js';
import { movedSelection } from './bulk-selection-moved.js';
import type { BoundingBoxCoords } from './selection-ui/index.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

type Point = [number, number];

/** A position in the pixels of the map plane at a zoom (x to the east, y to the north) */
function pixelOf(lng: number, lat: number, zoom: number): Point {
  const world = 512 * 2 ** zoom;
  const y = Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
  return [((lng + 180) / 360) * world, y * world];
}

/** The edges of a level box in the pixels of the map plane at a zoom: west, south, east, north */
function edgesOf(box: BoundingBoxCoords | null | undefined, zoom: number): number[] {
  if (!box) throw new Error('no box');
  return [
    ...pixelOf(box.bottomLeft[0], box.bottomLeft[1], zoom),
    ...pixelOf(box.topRight[0], box.topRight[1], zoom),
  ];
}

/** A square of a side from its south-west corner */
function squareAt(x: number, y: number, side: number) {
  const ring = [
    [x, y],
    [x + side, y],
    [x + side, y + side],
    [x, y + side],
    [x, y],
  ];
  return { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } };
}

/** A point */
function pointAt(x: number, y: number) {
  return { type: 'Point', geometry: { type: 'Point', coordinates: [x, y] } };
}

/**
 * Two squares near the top, the east one `d` degrees lower, a point at each end of the box, and
 * 1,025 points in the middle
 */
function nearTie([x, y]: Point, half: number, d: number) {
  const side = half * 0.1;
  return [
    squareAt(x - half * 0.8, y + half - side, side),
    squareAt(x + half * 0.7, y + half - side - d, side),
    pointAt(x - half * 1.2, y),
    pointAt(x + half * 1.2, y),
    ...gridPoints(1_025).map(({ geometry }) => {
      const [px, py] = geometry.coordinates;
      return pointAt(x + px * half * 0.2, y + py * half * 0.2);
    }),
  ];
}

/** A diamond, the only area, and 1,025 points in it */
function onlyDiamond([x, y]: Point, half: number) {
  const ring = [
    [x, y - half],
    [x + half, y],
    [x, y + half],
    [x - half, y],
    [x, y - half],
  ];
  return [
    { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } },
    ...gridPoints(1_025).map(({ geometry }) => {
      const [px, py] = geometry.coordinates;
      return pointAt(x + px * half * 0.2, y + py * half * 0.2);
    }),
  ];
}

/**
 * The boxes of many features during a sketch of an operation and once written, in pixels of the
 * map plane at a zoom: of all of them and of those with an area
 */
async function boxesOf(features: unknown[], operation: TransformOperation, zoom: number) {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  const { draw, engine } = instance;
  draw.options.update({ snapping: { enabled: false } });
  const made = draw.features.createMany(features as never) ?? [];
  const ids = made.map((feature) => (feature as { id: string }).id);
  settle(instance);
  draw.selection.set('feature', ids);
  settle(instance);
  const many = () => engine.customLayer.getManySelection();
  expect(many()?.count).toBe(ids.length);
  draw.sketches.add({ id: 'move', edit: { kind: 'transform', target: ids, operation } });
  settle(instance);
  const held = [1, 2, 3, 4, 5, 6, 7].filter(
    (set) => engine.sketches.motionSets.holderOf(set) === 'move',
  );
  expect(held).toHaveLength(1);
  const during = [edgesOf(many()?.bbox, zoom), edgesOf(many()?.areaBbox, zoom)];
  draw.sketches.remove('move');
  const { kind, ...values } = operation;
  if (kind === 'translate') await draw.features.translate(ids, values as never);
  else await draw.features.scale(ids, values as never);
  await draw.waitForWrites();
  settle(instance);
  const after = [edgesOf(many()?.bbox, zoom), edgesOf(many()?.areaBbox, zoom)];
  return { during, after };
}

/** Expects boxes within a pixel, edge by edge */
function expectWithinPixel(during: number[], after: number[], name: string): void {
  during.forEach((edge, k) => {
    expect(Math.abs(edge - after[k]), `${name} edge ${k}`).toBeLessThan(1);
  });
}

const SCENES: readonly [string, Point, number, TransformOperation, number][] = [
  [
    'a selection of 3 degrees resized by 1.5 about its south-west corner at zoom 7.5',
    [13, 43],
    1.5,
    { kind: 'scale', center: [11.2, 41.5], eastFactor: 1.5, northFactor: 1.5, sizeFactor: 1.5 },
    7.5,
  ],
  [
    'a selection of 3 degrees resized by 1.5 about a center 15 degrees away at zoom 5',
    [13, 43],
    1.5,
    { kind: 'scale', center: [0, 35], eastFactor: 1.5, northFactor: 1.5, sizeFactor: 1.5 },
    5,
  ],
  [
    'a selection of 0.3 degree resized by 2 about its south-west corner at zoom 10.5',
    [140.5, 36.2],
    0.15,
    { kind: 'scale', center: [140.32, 36.05], eastFactor: 2, northFactor: 2, sizeFactor: 2 },
    10.5,
  ],
];

describe('the box of many features whose two top rows differ by 1e-6 degree', () => {
  for (const [name, center, half, operation, zoom] of SCENES) {
    it(`is the box written under ${name}`, async () => {
      const { during, after } = await boxesOf(nearTie(center, half, -1e-6), operation, zoom);
      expectWithinPixel(during[0], after[0], 'all');
      expectWithinPixel(during[1], after[1], 'areas');
    }, 60_000);
  }
});

/**
 * A line of 17 positions along 37 degrees north from 8 to 12 degrees east at the top, a point at
 * each end of the box 4 degrees south, a small square in the middle, and 1,025 points about
 * `[10, 35]`: the box of the line has no height
 */
function lineAtTop() {
  const line = Array.from({ length: 17 }, (_, i) => [8 + (4 * i) / 16, 37]);
  return [
    { type: 'LineString', geometry: { type: 'LineString', coordinates: line } },
    pointAt(8, 33),
    pointAt(12, 33),
    squareAt(9.9, 34.9, 0.2),
    ...gridPoints(1_025).map(({ geometry }) => {
      const [px, py] = geometry.coordinates;
      return pointAt(10 + px * 0.2, 35 + py * 0.2);
    }),
  ];
}

describe('the box of many features whose top row is a line along a parallel', () => {
  it('is the box written of a line of 4 degrees moved from 35 to 50 degrees north at zoom 7', async () => {
    // Its middle, bent north by the move, is read with its positions
    const operation: TransformOperation = { kind: 'translate', from: [10, 35], to: [10, 50] };
    const { during, after } = await boxesOf(lineAtTop(), operation, 7);
    expectWithinPixel(during[0], after[0], 'all');
  }, 60_000);
});

describe('the box of the only area of many features', () => {
  it('is the box written of a diamond of 3 degrees resized by 1.5 at zoom 5', async () => {
    const operation: TransformOperation = {
      kind: 'scale',
      center: [0, 35],
      eastFactor: 1.5,
      northFactor: 1.5,
      sizeFactor: 1.5,
    };
    const { during, after } = await boxesOf(onlyDiamond([13, 43], 1.5), operation, 5);
    expectWithinPixel(during[1], after[1], 'the area');
    expectWithinPixel(during[0], after[0], 'all');
  }, 60_000);
});

/** A random number from 0 to 1, the same for a seed */
function randomOf(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

/**
 * A ring of positions with capes and bays filling a box of longitudes and latitudes, closed: an
 * ellipse whose radius wanders at random
 */
function countryRing(box: readonly [number, number, number, number], count: number, seed: number) {
  const random = randomOf(seed);
  const [x0, y0, x1, y1] = box;
  let radius = 0.9;
  const ring = Array.from({ length: count }, (_, k): Point => {
    radius = Math.max(0.6, Math.min(1, radius + (random() - 0.5) * 0.04));
    const angle = (k / count) * 2 * Math.PI;
    return [
      (x0 + x1) / 2 + ((x1 - x0) / 2) * radius * Math.cos(angle),
      (y0 + y1) / 2 + ((y1 - y0) / 2) * radius * Math.sin(angle),
    ];
  });
  return [...ring, ring[0]];
}

/**
 * Edges in pixels at zoom 0 scaled to the zoom where the box written (`after`, at zoom 0) fills
 * 1,000 pixels
 */
function atFillingZoom(edges: number[], after: number[]): number[] {
  const scale = 1_000 / Math.max(after[2] - after[0], after[3] - after[1]);
  return edges.map((edge) => edge * scale);
}

describe('the box of many features with a row as large as a country', () => {
  it('is the box written of an area of Russia’s size resized by 1.5 about its south-east corner, with 1,025 points in it', async () => {
    // The area is framed by its simplified outline, moved whole; it is the only area too
    const ring = countryRing([30, 42, 170, 78], 3_000, 3);
    const xs = ring.map((position) => position[0]);
    const ys = ring.map((position) => position[1]);
    const operation: TransformOperation = {
      kind: 'scale',
      center: [Math.max(...xs), Math.min(...ys)],
      eastFactor: 1.5,
      northFactor: 1.5,
      sizeFactor: 1.5,
    };
    const features = [
      { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } },
      ...gridPoints(1_025).map(({ geometry }) => {
        const [px, py] = geometry.coordinates;
        return pointAt(100 + px * 10, 60 + py * 5);
      }),
    ];
    const { during, after } = await boxesOf(features, operation, 0);
    expectWithinPixel(atFillingZoom(during[0], after[0]), atFillingZoom(after[0], after[0]), 'all');
    expectWithinPixel(
      atFillingZoom(during[1], after[1]),
      atFillingZoom(after[1], after[1]),
      'area',
    );
  }, 60_000);
});

/** Nine squares of 2 degrees over the world, and 1,025 points about `[0, 0]` */
function squaresOverTheWorld(seed: number) {
  const random = randomOf(seed);
  return [
    ...Array.from({ length: 9 }, () => squareAt(-170 + random() * 338, -60 + random() * 118, 2)),
    ...gridPoints(1_025).map(({ geometry }) => {
      const [px, py] = geometry.coordinates;
      return pointAt(px * 10, py * 10);
    }),
  ];
}

describe('the box of many features spread over the world', () => {
  // The set is framed by the simplified outline of the corners of its rows, moved whole: through
  // the hull, the lean read at five places missed the corner extreme after the move
  for (const [to, inside] of [
    [[10, 24], 4.3],
    [[0, 30], 6.8],
  ] as const) {
    it(`is the box written of nine squares and 1,025 points dragged from [0, 0] to [${to}] (${inside} pixels inside through the hull)`, async () => {
      const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [...to] };
      const { during, after } = await boxesOf(squaresOverTheWorld(1), operation, 0);
      expectWithinPixel(
        atFillingZoom(during[0], after[0]),
        atFillingZoom(after[0], after[0]),
        'all',
      );
      expectWithinPixel(
        atFillingZoom(during[1], after[1]),
        atFillingZoom(after[1], after[1]),
        'areas',
      );
    }, 60_000);
  }
});

/** A reading of many features with no area, as the moved selection is given it */
const VALUE: ManySelection = {
  bbox: null,
  areaBbox: null,
  hasArea: false,
  allLocked: false,
  anyLocked: false,
  count: 0,
  groups: new Set(),
};

const NO_AREA = { firstAreaSet: 0, firstAreaRef: -1, areaCount: 0, areaHull: null };

/** A scaling about a center far to the west, whose axes lean where the rows are */
const SCALING: TransformOperation = {
  kind: 'scale',
  center: [-20, 35],
  eastFactor: 1.3,
  northFactor: 1.3,
  sizeFactor: 1.3,
};

/**
 * Points of set 1 in a diamond about `[10, 50]`, read as a reading reads them: their boxes, and
 * the hull of them
 */
function diamondRows() {
  const boxes = new ReadBoxes();
  const taken = new HullRows();
  const points: Point[] = [
    [10, 48],
    [12, 50],
    [10, 52],
    [8, 50],
    [10, 50],
  ];
  points.forEach(([x, y], ref) => {
    boxes.add(ref + 1, 1, x, y, x, y, false);
    taken.add(ref + 1, x, y, x, y, true, false);
  });
  const set = boxes.of(1);
  if (!set) throw new Error('no set');
  const hulls = taken.hulls(() => null, set.extents().shaped, set.slots);
  return { boxes, hulls, points };
}

/** The box of a reading moved by the scaling */
function movedBox(boxes: ReadBoxes, hulls: ReturnType<typeof diamondRows>['hulls']): number[] {
  const value = movedSelection(
    { value: VALUE, hulls: [null, hulls] },
    NO_AREA,
    boxes,
    [null, SCALING],
    [],
  );
  const box = value.bbox;
  if (!box) throw new Error('no box');
  return [box.bottomLeft[0], box.bottomLeft[1], box.topRight[0], box.topRight[1]];
}

/** The level box around the corners of a box moved by the scaling */
function cornersMoved(west: number, south: number, east: number, north: number): number[] {
  const at = movedCorners(SCALING, west, south, east, north);
  const xs = [at[0], at[2], at[4], at[6]];
  const ys = [at[1], at[3], at[5], at[7]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

describe('the hull of the rows of a set', () => {
  it('frames them while their box is the one read: the box of the points moved', () => {
    const { boxes, hulls, points } = diamondRows();
    const moved = points.map(([x, y]) => movedCorners(SCALING, x, y, x, y));
    const xs = moved.map((at) => at[0]);
    const ys = moved.map((at) => at[1]);
    const expected = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const box = movedBox(boxes, hulls);
    box.forEach((edge, k) => {
      expect(edge, `edge ${k}`).toBeCloseTo(expected[k], 9);
    });
    // Not the corners of their box moved, which swing outward
    expect(box).not.toEqual(cornersMoved(8, 48, 12, 52));
  });

  it('gives way to the corners of the box of the set once a row along its side left', () => {
    const { boxes, hulls } = diamondRows();
    // The northern point leaves: the box of the set is lower
    boxes.remove(3);
    expect(movedBox(boxes, hulls)).toEqual(cornersMoved(8, 48, 12, 50));
  });

  it('gives way to the corners of the box of the set once a row joined it, inside its box', () => {
    const { boxes, hulls } = diamondRows();
    // A row out of the hull, inside the box of the set: the box is the same, the hull is not
    boxes.add(9, 1, 11.5, 51.5, 11.5, 51.5, false);
    expect(movedBox(boxes, hulls)).toEqual(cornersMoved(8, 48, 12, 52));
  });
});
