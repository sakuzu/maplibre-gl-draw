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
 * answer; they are at most twice as many plus 64 but where the query written back has no region
 * (near a pole, as the index reads it). The candidates hold too the
 * points drawn just inside the sides of a query whose outline, written back, bends.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { Feature, TransformOperation } from '../../index.js';
import type { BoundingBox } from '../../store/types.js';
import { createCountedInstance } from '../../test-utils.js';
import { circleSizeOf, sizeOf, widthOf } from './drawn-bend.js';
import { inversePositions, inverseRegion } from './drawn-inverse.js';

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

/** The radius of the earth the circles are drawn on, in meters */
const EARTH_RADIUS = 6_371_008.8;

/** The angle between two positions, in radians (the haversine) */
function angleBetween([x0, y0]: readonly number[], [x1, y1]: readonly number[]): number {
  const r = Math.PI / 180;
  const a =
    Math.sin(((y1 - y0) * r) / 2) ** 2 +
    Math.cos(y0 * r) * Math.cos(y1 * r) * Math.sin(((x1 - x0) * r) / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The position at a distance and a bearing (degrees clockwise from the north) from another */
function destination([x, y]: readonly number[], meters: number, bearing: number): number[] {
  const r = Math.PI / 180;
  const d = meters / EARTH_RADIUS;
  const lat = Math.asin(
    Math.sin(y * r) * Math.cos(d) + Math.cos(y * r) * Math.sin(d) * Math.cos(bearing * r),
  );
  const lng =
    x * r +
    Math.atan2(
      Math.sin(bearing * r) * Math.sin(d) * Math.cos(y * r),
      Math.cos(d) - Math.sin(y * r) * Math.sin(lat),
    );
  return [wrap(lng / r), lat / r];
}

/**
 * Whether the naive answer hits a feature in a box: a point in it, a line or a ring that meets it,
 * a circle whose radius (taken three percent short, so that the reading of the meters and the
 * sides of the polygon it is drawn as do not decide) comes to the point of the box nearest its
 * center in longitudes and latitudes
 */
function hitIn(feature: Feature, box: BoundingBox): boolean {
  const coordinates = (feature.geometry as { coordinates: unknown }).coordinates;
  if (feature.type === 'Point') return inBox(coordinates as number[], box);
  if (feature.type === 'Circle') {
    const [x, y] = coordinates as number[];
    const nearest = [
      Math.max(box.minX, Math.min(box.maxX, x)),
      Math.max(box.minY, Math.min(box.maxY, y)),
    ];
    const radius = (feature.properties[RADIUS] as number) * 0.97;
    return angleBetween([x, y], nearest) * EARTH_RADIUS <= radius;
  }
  const corners = [
    [box.minX, box.minY],
    [box.maxX, box.minY],
    [box.maxX, box.maxY],
    [box.minX, box.maxY],
  ];
  const path =
    feature.type === 'LineString' ? (coordinates as number[][]) : (coordinates as number[][][])[0];
  if (path.some((p) => inBox(p, box))) return true;
  if (feature.type !== 'LineString' && corners.some((p) => inRing(p, path))) return true;
  for (let i = 0; i + 1 < path.length; i++) {
    for (let j = 0; j < 4; j++) {
      if (crosses(path[i], path[i + 1], corners[j], corners[(j + 1) % 4])) return true;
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

/**
 * Whether a query is near a pole as the index reads it: the query written back by the inverse of
 * the move has no region (`inverseRegion` gives null, beyond 85 degrees or round a pole) for the
 * features that keep their shape or for the others, and every feature the sketch names is a
 * candidate then
 */
function nearAPole(operation: TransformOperation, box: BoundingBox): boolean {
  return [false, true].some((uniform) => inverseRegion(operation, box, uniform) === null);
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
            if (!nearAPole(operationOf(move, place), box)) {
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

describe('the candidates of the shapes as they are drawn, with long edges', () => {
  /**
   * The long features of each scene, at the center of its place: lines of each length in two
   * bearings (south west and south south east, away from the pole and the antimeridian), squares of each side whose
   * north east corner is the center, and a large circle south of it
   */
  const LONG_SHAPES = [
    { kind: 'line', meters: 800 },
    { kind: 'line', meters: 10_000 },
    { kind: 'line', meters: 100_000 },
    { kind: 'line', meters: 400_000 },
    { kind: 'square', degrees: 4 },
    { kind: 'square', degrees: 12 },
    { kind: 'square', degrees: 40 },
    { kind: 'circle', meters: 300_000 },
  ] as const;
  /** The bearings of the lines, in degrees clockwise from the north */
  const LINE_BEARINGS = [210, 150] as const;
  /**
   * The moves: those of the table above, and scalings about a center 100 km and 1,000 km poleward
   * of the center of the place (so that the features 100 km and 1,000 km from it are moved away
   * from the pole), by 10 and by 2
   */
  const LONG_MOVES = [
    ...MOVES,
    'scaling by 10 about a center 100 km away',
    'scaling by 2 about a center 100 km away',
    'scaling by 10 about a center 1,000 km away',
    'scaling by 2 about a center 1,000 km away',
  ] as const;
  type LongMove = (typeof LONG_MOVES)[number];
  /** Where along each edge drawn a probe is, from its start to its end */
  const ALONG = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1] as const;
  /** How far a probe reaches, in degrees (some meters) */
  const PROBE = 0.0005;

  /** The operation of a move at a place */
  function longOperationOf(move: LongMove, place: Place): TransformOperation {
    const far = /^scaling by (\d+) about a center ([\d,]+) km away$/.exec(move);
    if (!far) return operationOf(move as Move, place);
    const factor = Number(far[1]);
    const meters = Number(far[2].replace(',', '')) * 1000;
    const center = destination(PLACES[place].center, meters, 0) as [number, number];
    return { kind: 'scale', center, eastFactor: factor, northFactor: factor, sizeFactor: factor };
  }

  /** The long features of a place */
  function longFeaturesOf(place: Place) {
    const [cx, cy] = PLACES[place].center;
    const features = [];
    for (const shape of LONG_SHAPES) {
      if (shape.kind === 'line') {
        for (const bearing of LINE_BEARINGS) {
          features.push({
            id: `line ${shape.meters} ${bearing}`,
            type: 'LineString' as const,
            geometry: {
              type: 'LineString' as const,
              coordinates: [[cx, cy], destination([cx, cy], shape.meters, bearing)],
            },
          });
        }
      } else if (shape.kind === 'square') {
        const side = shape.degrees;
        const x0 = cx - side;
        const y0 = Math.max(-89, cy - side);
        features.push({
          id: `square ${side}`,
          type: 'Polygon' as const,
          geometry: {
            type: 'Polygon' as const,
            coordinates: [
              [
                [x0, y0],
                [cx, y0],
                [cx, cy],
                [x0, cy],
                [x0, y0],
              ],
            ],
          },
        });
      } else {
        features.push({
          id: `circle ${shape.meters}`,
          type: 'Circle' as const,
          geometry: { type: 'Point' as const, coordinates: [cx, cy - 3] },
          properties: { [RADIUS]: shape.meters },
        });
      }
    }
    return features;
  }

  /**
   * The probes of a feature as it is drawn: points along each edge of a line or a ring, the middle
   * included; the center of a circle and points nine tenths of its radius from it
   */
  function probesOf(feature: Feature): number[][] {
    const coordinates = (feature.geometry as { coordinates: unknown }).coordinates;
    if (feature.type === 'Circle') {
      const center = coordinates as number[];
      const reach = (feature.properties[RADIUS] as number) * 0.9;
      return [center, ...[0, 90, 180, 270].map((bearing) => destination(center, reach, bearing))];
    }
    const path =
      feature.type === 'LineString'
        ? (coordinates as number[][])
        : (coordinates as number[][][])[0];
    const out: number[][] = [];
    for (let i = 0; i + 1 < path.length; i++) {
      const [x0, y0] = path[i];
      const [x1, y1] = path[i + 1];
      for (const t of ALONG) out.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
    }
    return out;
  }

  /** Whether the drawn vertices of a feature are a turn of longitude apart (carried over a pole) */
  function overAPole(feature: Feature): boolean {
    if (feature.type === 'Circle' || feature.type === 'Point') return false;
    const coordinates = (feature.geometry as { coordinates: unknown }).coordinates;
    const path =
      feature.type === 'LineString'
        ? (coordinates as number[][])
        : (coordinates as number[][][])[0];
    for (let i = 0; i + 1 < path.length; i++) {
      if (Math.abs(path[i + 1][0] - path[i][0]) > 180) return true;
    }
    return false;
  }

  /**
   * How many of the features moved are of a size whose bend has no bound for a query, for the
   * features that keep their shape or for the others (every feature of such a size is a candidate)
   */
  function unboundedIn(
    operation: TransformOperation,
    sizes: readonly number[],
    box: BoundingBox,
  ): number {
    const regions = [false, true].map((uniform) => inverseRegion(operation, box, uniform));
    return sizes.filter((size) =>
      [false, true].some((uniform) => {
        const region = regions[Number(uniform)];
        return region !== null && widthOf(operation, box, region.box, uniform, size) === null;
      }),
    ).length;
  }

  for (const place of PLACE_NAMES) {
    for (const move of LONG_MOVES) {
      it(`hold every feature drawn by its long edges: ${move}, ${place}`, () => {
        const instance = createCountedInstance();
        instances.push(instance);
        const { draw, engine } = instance;
        const positions = positionsOf(place);
        const long = longFeaturesOf(place);
        draw.features.createMany([...positions.map((p, k) => featureAt(k, p)), ...long]);
        const ids = [...positions.map((_, k) => `f${k}`), ...long.map(({ id }) => id)];
        const operation = longOperationOf(move, place);
        draw.sketches.add({ id: 'move', edit: { kind: 'transform', target: ids, operation } });
        const { drawnIndex, spatialIndex } = engine.context;
        const drawn = ids.map((id) => draw.rendered.get(id) as Feature);
        // The size of each feature moved, by the box the document holds it by (a circle by its
        // radius)
        const sizes = ids.map((id) => {
          const held = draw.features.get(id) as Feature;
          if (held.type === 'Circle') return circleSizeOf(held.properties[RADIUS] as number);
          const box = spatialIndex.boxOfFeature(held);
          return sizeOf([box.minX, box.minY, box.maxX, box.maxY]);
        });
        // The features carried over a pole are left out: their shape drawn is broken (out of scope)
        const broken = new Set(ids.filter((_, k) => overAPole(drawn[k])));
        const queries: { box: BoundingBox; point: boolean }[] = [];
        for (const feature of drawn.slice(positions.length)) {
          if (broken.has(feature.id)) continue;
          for (const [x, y] of probesOf(feature)) {
            queries.push({
              box: { minX: x - PROBE, minY: y - PROBE, maxX: x + PROBE, maxY: y + PROBE },
              point: true,
            });
          }
        }
        const drawnBoxes = drawn.map((feature) => spatialIndex.boxOfFeature(feature));
        for (const query of QUERIES) {
          for (const box of queriesOf(query, place, drawnBoxes))
            queries.push({ box, point: false });
        }
        let probed = 0;
        for (const { box, point } of queries) {
          const naive = ids.filter((id, k) => !broken.has(id) && hits(drawn[k], box));
          const found = point
            ? drawnIndex.findNear([(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2], PROBE)
            : drawnIndex.findInBounds(box);
          const candidates = new Set(found);
          expect(candidates.size, 'each once').toBe(found.length);
          const missed = naive.filter((id) => !candidates.has(id));
          expect(missed, `missed in ${JSON.stringify(box)}`).toEqual([]);
          if (point && naive.length > 0) probed++;
          // But near a pole, at most twice the naive answer and 64, and the features of the sizes
          // whose bend has no bound
          if (!nearAPole(operation, box)) {
            expect(found.length, `candidates in ${JSON.stringify(box)}`).toBeLessThanOrEqual(
              2 * naive.length + 64 + unboundedIn(operation, sizes, box),
            );
          }
        }
        // Most of the probes hit the feature they were put on
        expect(probed).toBeGreaterThan(queries.filter(({ point }) => point).length * 0.8);
      });
    }
  }
});
