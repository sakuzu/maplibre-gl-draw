// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The candidates of the index of the shapes as they are drawn, on a real instance, against the
 * naive answer: every feature moved by the sketch (`draw.rendered.get`) and its box tested
 * against the query
 *
 * One table of the moves (a translation, beyond 30 degrees north or south too, a rotation, beyond
 * 90 degrees too, a scaling by less than one, by more than one, by other factors along the east
 * and the north), the places (the equator, 60 degrees of latitude, beyond 85, across a pole, across
 * the antimeridian) and the queries (a point, a box, a wide box), with features of the types that
 * keep their shape (circles) among the others. The candidates hold every feature of the naive
 * answer; away from the poles they are at most twice as many plus 64. The candidates hold too the
 * points drawn just inside the sides of a query whose outline, written back, bends.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { Feature, TransformOperation } from '../../index.js';
import type { BoundingBox } from '../../store/types.js';
import { createCountedInstance } from '../../test-utils.js';
import { inversePositions, movedPositions } from './drawn-inverse.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

const RADIUS = 'maplibre-gl-draw:radiusMeters';

/** The places: where the features are, and where a move beyond 30 degrees takes them */
const PLACES = {
  equator: { center: [10, 0], far: [10, 35] },
  'latitude 60': { center: [20, 60], far: [20, 25] },
  'beyond 85': { center: [0, 86], far: [0, 50] },
  'across a pole': { center: [0, 87], far: [180, 87] },
  'across the antimeridian': { center: [178, 0], far: [178, 35] },
} as const satisfies Record<string, { center: [number, number]; far: [number, number] }>;
type Place = keyof typeof PLACES;
const PLACE_NAMES = Object.keys(PLACES) as Place[];

/** The places where the candidates are not bounded (every feature the sketch names may be) */
const NEAR_A_POLE: readonly Place[] = ['beyond 85', 'across a pole'];

/** The moves, about the center of the place */
const MOVES = [
  'translation',
  'translation beyond 30 degrees',
  'rotation',
  'rotation beyond 90 degrees',
  'scaling by less than one',
  'scaling by more than one',
  'scaling by other factors',
] as const;
type Move = (typeof MOVES)[number];

/** The queries */
const QUERIES = ['point', 'box', 'wide box'] as const;
type Query = (typeof QUERIES)[number];

/** The operation of a move at a place */
function operationOf(move: Move, place: Place): TransformOperation {
  const { center, far } = PLACES[place];
  const c: [number, number] = [center[0], center[1]];
  switch (move) {
    case 'translation':
      return { kind: 'translate', from: c, to: [wrap(c[0] + 4), Math.min(89, c[1] + 1)] };
    case 'translation beyond 30 degrees':
      return { kind: 'translate', from: c, to: [far[0], far[1]] };
    case 'rotation':
      return { kind: 'rotate', center: c, counterclockwiseDegrees: 30 };
    case 'rotation beyond 90 degrees':
      return { kind: 'rotate', center: c, counterclockwiseDegrees: 135 };
    case 'scaling by less than one':
      return { kind: 'scale', center: c, eastFactor: 0.5, northFactor: 0.5, sizeFactor: 0.5 };
    case 'scaling by more than one':
      return { kind: 'scale', center: c, eastFactor: 2, northFactor: 2, sizeFactor: 2 };
    case 'scaling by other factors':
      return { kind: 'scale', center: c, eastFactor: 2, northFactor: 0.5, sizeFactor: 1.3 };
  }
}

/** A longitude within [-180, 180] */
function wrap(lng: number): number {
  return lng - 360 * Math.round(lng / 360);
}

/** The positions of the features of a place: a grid about its center, a ring about a pole */
function positionsOf(place: Place): [number, number][] {
  const out: [number, number][] = [];
  if (place === 'across a pole') {
    for (let lng = -180; lng < 180; lng += 20) {
      for (const lat of [85, 86.5, 88]) out.push([lng, lat]);
    }
    return out;
  }
  const [cx, cy] = PLACES[place].center;
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      const lat = cy + (j - 5.5) * (place === 'beyond 85' ? 0.5 : 1);
      out.push([wrap(cx + (i - 5.5)), lat]);
    }
  }
  return out;
}

/** The feature at a position: a point, a small square or a circle, in turn */
function featureAt(k: number, [x, y]: [number, number]) {
  const id = `f${k}`;
  if (k % 3 === 0)
    return {
      id,
      type: 'Point' as const,
      geometry: { type: 'Point' as const, coordinates: [x, y] },
    };
  if (k % 3 === 1) {
    return {
      id,
      type: 'Circle' as const,
      geometry: { type: 'Point' as const, coordinates: [x, y] },
      properties: { [RADIUS]: 20_000 },
    };
  }
  const h = 0.2;
  // A square that does not cross the antimeridian, nor the pole
  const x0 = Math.min(x, 180 - 2 * h);
  const y0 = Math.min(y, 89.5 - 2 * h);
  return {
    id,
    type: 'Polygon' as const,
    geometry: {
      type: 'Polygon' as const,
      coordinates: [
        [
          [x0, y0],
          [x0 + 2 * h, y0],
          [x0 + 2 * h, y0 + 2 * h],
          [x0, y0 + 2 * h],
          [x0, y0],
        ],
      ],
    },
  };
}

/** Meters per degree of latitude, as the circles of this file are read */
const METERS_PER_DEGREE = 111_320;

/** Whether a position lies in a box */
function inBox([x, y]: readonly number[], box: BoundingBox): boolean {
  return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
}

/** Whether two segments cross */
function crosses(a: number[], b: number[], c: number[], d: number[]): boolean {
  const side = (p: number[], q: number[], r: number[]) =>
    Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b);
}

/** Whether a position lies in a ring (the even-odd rule) */
function inRing([x, y]: readonly number[], ring: readonly number[][]): boolean {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}

/**
 * Whether the naive answer hits a feature in a box: a point in it, a ring that meets it, a circle
 * whose radius (taken one percent short, so that the reading of the meters does not decide) comes
 * within it
 */
function hitIn(feature: Feature, box: BoundingBox): boolean {
  const coordinates = (feature.geometry as { coordinates: unknown }).coordinates;
  if (feature.type === 'Point') return inBox(coordinates as number[], box);
  if (feature.type === 'Circle') {
    const [x, y] = coordinates as number[];
    const radius = ((feature.properties[RADIUS] as number) * 0.99) / METERS_PER_DEGREE;
    const dx = Math.max(box.minX - x, 0, x - box.maxX) * Math.cos((y * Math.PI) / 180);
    const dy = Math.max(box.minY - y, 0, y - box.maxY);
    return Math.hypot(dx, dy) <= radius;
  }
  const ring = (coordinates as number[][][])[0];
  const corners = [
    [box.minX, box.minY],
    [box.maxX, box.minY],
    [box.maxX, box.maxY],
    [box.minX, box.maxY],
  ];
  if (ring.some((p) => inBox(p, box)) || corners.some((p) => inRing(p, ring))) return true;
  for (let i = 0; i + 1 < ring.length; i++) {
    for (let j = 0; j < 4; j++) {
      if (crosses(ring[i], ring[i + 1], corners[j], corners[(j + 1) % 4])) return true;
    }
  }
  return false;
}

/** Whether the naive answer hits a feature in a box, the box taken a turn east or west too */
function hits(feature: Feature, box: BoundingBox): boolean {
  return [0, 360, -360].some((shift) =>
    hitIn(feature, { ...box, minX: box.minX + shift, maxX: box.maxX + shift }),
  );
}

/** The scene of a place and a move: its features, all moved by a sketch of an extension */
function sceneOf(place: Place, move: Move) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const positions = positionsOf(place);
  draw.features.createMany(positions.map((position, k) => featureAt(k, position)));
  const ids = positions.map((_, k) => `f${k}`);
  draw.sketches.add({
    id: 'move',
    edit: { kind: 'transform', target: ids, operation: operationOf(move, place) },
  });
  const { drawnIndex, spatialIndex } = engine.context;
  /** The features as they are drawn, and their boxes */
  const drawn = ids.map((id) => draw.rendered.get(id) as Feature);
  const drawnBoxes = drawn.map((feature) => spatialIndex.boxOfFeature(feature));
  return { instance, ids, drawn, drawnIndex, drawnBoxes };
}

/** The boxes queried: about the features as they are drawn, and where the document holds them */
function queriesOf(query: Query, place: Place, drawnBoxes: readonly BoundingBox[]): BoundingBox[] {
  const centers: [number, number][] = [[...PLACES[place].center]];
  for (const k of [0, 37, 71, drawnBoxes.length - 1]) {
    const box = drawnBoxes[k % drawnBoxes.length];
    centers.push([wrap((box.minX + box.maxX) / 2), (box.minY + box.maxY) / 2]);
  }
  const [halfX, halfY] = query === 'point' ? [0.3, 0.3] : query === 'box' ? [2, 2] : [25, 12];
  return centers.map(([x, y]) => ({
    minX: x - halfX,
    minY: Math.max(-90, y - halfY),
    maxX: x + halfX,
    maxY: Math.min(90, y + halfY),
  }));
}

/** The opposite of an operation: near its inverse */
function oppositeOf(operation: TransformOperation): TransformOperation {
  switch (operation.kind) {
    case 'translate':
      return { kind: 'translate', from: operation.to, to: operation.from };
    case 'rotate':
      return { ...operation, counterclockwiseDegrees: -operation.counterclockwiseDegrees };
    case 'scale':
      return {
        ...operation,
        eastFactor: 1 / operation.eastFactor,
        northFactor: 1 / operation.northFactor,
        sizeFactor: 1 / operation.sizeFactor,
      };
  }
}

/**
 * Whether a query is near a pole: at a place near one, or a box whose points (a grid of 9 by 9 of
 * them), moved back by the opposite of the move, come beyond 80 degrees (the features the move
 * draws in it are held near a pole then)
 */
function nearAPole(place: Place, move: Move, box: BoundingBox): boolean {
  if (NEAR_A_POLE.includes(place)) return true;
  const points: number[] = [];
  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      points.push(
        box.minX + ((box.maxX - box.minX) * i) / 8,
        box.minY + ((box.maxY - box.minY) * j) / 8,
      );
    }
  }
  for (const uniform of [false, true]) {
    const back = movedPositions(
      oppositeOf(operationOf(move, place)),
      Float64Array.from(points),
      uniform,
    );
    for (let i = 1; i < back.length; i += 2) if (Math.abs(back[i]) > 80) return true;
  }
  return false;
}

describe('the candidates of the shapes as they are drawn', () => {
  for (const place of PLACE_NAMES) {
    for (const move of MOVES) {
      for (const query of QUERIES) {
        it(`hold every feature drawn in the query: ${move}, ${place}, ${query}`, () => {
          const { ids, drawn, drawnIndex, drawnBoxes } = sceneOf(place, move);
          for (const box of queriesOf(query, place, drawnBoxes)) {
            const naive = ids.filter((_, k) => hits(drawn[k], box));
            const found =
              query === 'point'
                ? drawnIndex.findNear([(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2], 0.3)
                : drawnIndex.findInBounds(box);
            const candidates = new Set(found);
            expect(candidates.size, 'each once').toBe(found.length);
            const missed = naive.filter((id) => !candidates.has(id));
            expect(missed, `missed in ${JSON.stringify(box)}`).toEqual([]);
            if (!nearAPole(place, move, box)) {
              expect(found.length, `candidates in ${JSON.stringify(box)}`).toBeLessThanOrEqual(
                2 * naive.length + 64,
              );
            }
          }
        });
      }
    }
  }
});

describe('the candidates of the shapes as they are drawn, at the sides of a query', () => {
  /** Moves whose query, written back, bends between the points of its outline */
  const BENDING: readonly { move: Move; place: Place; query: BoundingBox }[] = [
    {
      move: 'translation beyond 30 degrees',
      place: 'latitude 60',
      query: { minX: 10, minY: 20, maxX: 30, maxY: 30 },
    },
    {
      move: 'rotation beyond 90 degrees',
      place: 'latitude 60',
      query: { minX: 12, minY: 56, maxX: 28, maxY: 64 },
    },
    {
      move: 'scaling by other factors',
      place: 'equator',
      query: { minX: 12, minY: -3, maxX: 20, maxY: 3 },
    },
  ];
  /** The points along each side of a query, and how far inside it they are, in degrees */
  const PER_SIDE = 64;
  const INSET = 1e-7;

  for (const { move, place, query } of BENDING) {
    it(`hold the features drawn just inside the sides of the query: ${move}, ${place}`, () => {
      const instance = createCountedInstance();
      instances.push(instance);
      const { draw, engine } = instance;
      const operation = operationOf(move, place);
      // Positions just inside the four sides, and where the document holds the points the move
      // draws there
      const inside: number[] = [];
      for (let k = 0; k < PER_SIDE; k++) {
        const t = (k + 0.5) / PER_SIDE;
        const x = query.minX + (query.maxX - query.minX) * t;
        const y = query.minY + (query.maxY - query.minY) * t;
        inside.push(x, query.minY + INSET, x, query.maxY - INSET);
        inside.push(query.minX + INSET, y, query.maxX - INSET, y);
      }
      const held = inversePositions(operation, Float64Array.from(inside), false);
      const ids: string[] = [];
      const inputs = [];
      for (let i = 0; i < held.length; i += 2) {
        ids.push(`p${i / 2}`);
        inputs.push({
          id: `p${i / 2}`,
          type: 'Point' as const,
          geometry: { type: 'Point' as const, coordinates: [held[i], held[i + 1]] },
        });
      }
      draw.features.createMany(inputs);
      draw.sketches.add({ id: 'move', edit: { kind: 'transform', target: ids, operation } });
      const naive = ids.filter((id) => hits(draw.rendered.get(id) as Feature, query));
      // Most of the points are drawn inside the query (the inverse is that close)
      expect(naive.length).toBeGreaterThan(ids.length * 0.9);
      const candidates = new Set(engine.context.drawnIndex.findInBounds(query));
      expect(naive.filter((id) => !candidates.has(id))).toEqual([]);
    });
  }
});
