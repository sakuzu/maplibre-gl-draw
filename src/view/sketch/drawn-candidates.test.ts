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

import { generateCirclePolygon } from '@sakuzu/geo-shapes/coordinates';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  Feature,
  FeatureInput,
  FeatureValues,
  SketchEdit,
  TransformOperation,
} from '../../index.js';
import { pixelsToDegreesLng } from '../../shared/math/distance.js';
import {
  getMetersPerPixel,
  metersToDegreesLat,
  metersToDegreesLng,
} from '../../shared/math/index.js';
import type { BoundingBox } from '../../store/types.js';
import { createCountedInstance, rowWrites, testTimeout } from '../../test-utils.js';
import { computeQuadVertices } from '../shaders/quad.js';
import { circleSizeOf, imageSizeOf, sizeOf, widthOf } from './drawn-bend.js';
import { inversePositions, inverseRegion, movedPositions } from './drawn-inverse.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

const RADIUS = 'maplibre-gl-draw:radiusMeters';
/** The keys of an image: its size in pixels, the zoom it was made at */
const IMAGE_WIDTH = 'maplibre-gl-draw:imageWidth';
const IMAGE_HEIGHT = 'maplibre-gl-draw:imageHeight';
const IMAGE_ZOOM = 'maplibre-gl-draw:createdZoom';
/** The tile size the spatial index sizes the images by */
const TILE_SIZE = 512;

/**
 * How far a probe reaches about a point on a feature drawn, in degrees: a click at a high zoom
 * (about a decimeter), about a meter, and some tens of meters
 */
const PROBES = [1e-6, 1e-5, 5e-4] as const;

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

/** A ring of positions as a polygon, for the naive answer */
function polygonOf(feature: Feature, ring: number[][]): Feature {
  return { ...feature, type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } };
}

/**
 * The four corners of an image as it is drawn (`computeQuadVertices`, as the layer draws it), its
 * pixels at a tile size
 */
function imageCornersOf(feature: Feature, tileSize = TILE_SIZE): number[][] {
  const [lng, lat] = (feature.geometry as { coordinates: number[] }).coordinates;
  const property = (key: string) => feature.properties[`maplibre-gl-draw:${key}`] as number;
  const scale = property('scale') || 1;
  const metersPerPixel = getMetersPerPixel(lat, property('createdZoom'), tileSize);
  const width = metersToDegreesLng(metersPerPixel * property('imageWidth') * scale, lat);
  const height = metersToDegreesLat(metersPerPixel * property('imageHeight') * scale);
  const rotation = ((property('rotation') || 0) * Math.PI) / 180;
  const quad = computeQuadVertices(lng, lat, width, height, rotation);
  return [quad.topLeft, quad.topRight, quad.bottomRight, quad.bottomLeft].map(([x, y]) => [x, y]);
}

/**
 * The shape the naive answer hits a feature drawn by: a circle as the polygon it is drawn as
 * (`generateCirclePolygon`, as the layer draws it), an image as the four corners it is drawn by
 * (`imageCornersOf`), any other feature as it is
 */
function naiveShapeOf(feature: Feature): Feature {
  const coordinates = (feature.geometry as { coordinates: unknown }).coordinates;
  if (feature.type === 'Circle') {
    const center = coordinates as [number, number];
    return polygonOf(feature, generateCirclePolygon(center, feature.properties[RADIUS] as number));
  }
  if (feature.type === 'Image') {
    const corners = imageCornersOf(feature);
    return polygonOf(feature, [...corners, corners[0]]);
  }
  return feature;
}

/**
 * Whether the naive answer hits a feature in a box: a point in it, a line or a ring that meets it
 * (a circle and an image by `naiveShapeOf`)
 */
function hitIn(feature: Feature, box: BoundingBox): boolean {
  const coordinates = (feature.geometry as { coordinates: unknown }).coordinates;
  if (feature.type === 'Point') return inBox(coordinates as number[], box);
  if (feature.type === 'Circle' || feature.type === 'Image')
    return hitIn(naiveShapeOf(feature), box);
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

/** The box of the positions of a shape of the naive answer (`naiveShapeOf`), kept for each */
const shapeBoxes = new WeakMap<Feature, BoundingBox>();
function shapeBoxOf(feature: Feature): BoundingBox {
  let box = shapeBoxes.get(feature);
  if (!box) {
    const flat = [(feature.geometry as { coordinates: unknown }).coordinates].flat(3) as number[];
    const xs = flat.filter((_, i) => i % 2 === 0);
    const ys = flat.filter((_, i) => i % 2 === 1);
    box = {
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      maxX: Math.max(...xs),
      maxY: Math.max(...ys),
    };
    shapeBoxes.set(feature, box);
  }
  return box;
}

/**
 * Whether the naive answer hits a feature in a box, the box taken a turn east or west too (the
 * box of its positions read first: a shape whose box the query does not meet is not hit)
 */
function hits(feature: Feature, box: BoundingBox): boolean {
  const near = feature.type === 'Circle' || feature.type === 'Image' ? null : shapeBoxOf(feature);
  return [0, 360, -360].some((shift) => {
    const shifted = { ...box, minX: box.minX + shift, maxX: box.maxX + shift };
    if (near && !(shifted.minX <= near.maxX && shifted.maxX >= near.minX)) return false;
    if (near && !(shifted.minY <= near.maxY && shifted.maxY >= near.minY)) return false;
    return hitIn(feature, shifted);
  });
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
  const drawn = ids.map((id) => naiveShapeOf(draw.rendered.get(id) as Feature));
  const drawnBoxes = ids.map((id) => spatialIndex.boxOfFeature(draw.rendered.get(id) as Feature));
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

/**
 * The long features: lines of each length in three bearings (south west and south south east, away
 * from the pole and the antimeridian, and west along the parallel), squares of each side whose
 * north east corner is the position, a large circle south of it and an image of some tens of
 * kilometers south west of it (its size in meters changes with the latitude it is drawn at)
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
  { kind: 'image', pixels: 100, zoom: 6 },
] as const;
type LongShape = (typeof LONG_SHAPES)[number];
/**
 * The bearings of the lines, in degrees clockwise from the north: 270 is a line west along the
 * parallel of its start, whose box has no height, so that any bend of its middle drawn, written
 * back, comes out of the box (a line along a great circle bends within its box)
 */
const LINE_BEARINGS = [210, 150, 270] as const;
/** The bearing of the lines along a parallel */
const ALONG_PARALLEL = 270;
/** Where along each edge drawn a probe is, from its start to its end */
const ALONG = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1] as const;

/** A long feature of a shape at a position (the bearing for a line) */
function longFeatureAt(shape: LongShape, id: string, [cx, cy]: [number, number], bearing: number) {
  switch (shape.kind) {
    case 'line':
      return {
        id,
        type: 'LineString' as const,
        geometry: {
          type: 'LineString' as const,
          coordinates: [
            [cx, cy],
            bearing === ALONG_PARALLEL
              ? [cx - shape.meters / (111_320 * Math.cos((cy * Math.PI) / 180)), cy]
              : destination([cx, cy], shape.meters, bearing),
          ],
        },
      };
    case 'square': {
      const side = shape.degrees;
      const x0 = cx - side;
      const y0 = Math.max(-89, cy - side);
      return {
        id,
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
      };
    }
    case 'circle':
      return {
        id,
        type: 'Circle' as const,
        geometry: { type: 'Point' as const, coordinates: [cx, cy - 3] },
        properties: { [RADIUS]: shape.meters },
      };
    case 'image':
      return {
        id,
        type: 'Image' as const,
        geometry: { type: 'Point' as const, coordinates: [cx - 2, cy - 1] },
        properties: {
          'maplibre-gl-draw:imageFileId': 'file',
          [IMAGE_WIDTH]: shape.pixels,
          [IMAGE_HEIGHT]: shape.pixels,
          [IMAGE_ZOOM]: shape.zoom,
        },
      };
  }
}

/** The long features of a place, at its center: each shape, a line in each bearing */
function longFeaturesOf(place: Place) {
  const center = PLACES[place].center as unknown as [number, number];
  return LONG_SHAPES.flatMap((shape) =>
    shape.kind === 'line'
      ? LINE_BEARINGS.map((bearing) =>
          longFeatureAt(shape, `line ${shape.meters} ${bearing}`, center, bearing),
        )
      : [longFeatureAt(shape, `${shape.kind} ${Object.values(shape)[1]}`, center, 0)],
  );
}

/**
 * The probes of a feature as it is drawn: points along each edge of a line or a ring, the middle
 * included; the center of a circle and each vertex of the polygon it is drawn as; the corners and
 * the middles of the sides of an image
 */
function probesOf(feature: Feature): number[][] {
  const coordinates = (feature.geometry as { coordinates: unknown }).coordinates;
  if (feature.type === 'Circle') {
    const ring = (naiveShapeOf(feature).geometry as { coordinates: number[][][] }).coordinates[0];
    return [coordinates as number[], ...ring.slice(1)];
  }
  if (feature.type === 'Image') {
    // Its corners and the middles of its sides
    const corners = imageCornersOf(feature);
    return corners.flatMap(([x0, y0], k) => {
      const [x1, y1] = corners[(k + 1) % 4];
      return [
        [x0, y0],
        [(x0 + x1) / 2, (y0 + y1) / 2],
      ];
    });
  }
  const path =
    feature.type === 'LineString' ? (coordinates as number[][]) : (coordinates as number[][][])[0];
  const out: number[][] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const [x0, y0] = path[i];
    const [x1, y1] = path[i + 1];
    for (const t of ALONG) out.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
  }
  return out;
}

/** The steps each edge held is cut in to follow where the move carries it */
const POLE_STEPS = 64;

/**
 * Whether a move carries a line or a ring held over a pole: the points along its edges, moved, come
 * a quarter turn of longitude or more apart from one to the next (a feature drawn across the
 * antimeridian is not, its longitudes compared within a half turn)
 */
function carriedOverAPole(held: Feature, operation: TransformOperation): boolean {
  if (held.type !== 'LineString' && held.type !== 'Polygon') return false;
  const coordinates = (held.geometry as { coordinates: unknown }).coordinates;
  const path =
    held.type === 'LineString' ? (coordinates as number[][]) : (coordinates as number[][][])[0];
  const along: number[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    for (let k = 0; k <= POLE_STEPS; k++) {
      const t = k / POLE_STEPS;
      along.push(path[i][0] + (path[i + 1][0] - path[i][0]) * t);
      along.push(path[i][1] + (path[i + 1][1] - path[i][1]) * t);
    }
  }
  const moved = movedPositions(operation, Float64Array.from(along), false);
  for (let k = 2; k < moved.length; k += 2) {
    if (Math.abs(wrap(moved[k] - moved[k - 2])) >= 90) return true;
  }
  return false;
}

/**
 * The features each scene of long edges has carried over a pole, left out of the naive answer and
 * the probes (their shape drawn is broken, out of scope): by the move and the place, none when not
 * listed
 */
const OVER_A_POLE: Readonly<Record<string, readonly string[]>> = {
  'scaling by 10 about a center 100 km away, equator': ['square 40'],
  'scaling by 10 about a center 1,000 km away, equator': ['square 40'],
  'scaling by 10 about a center 100 km away, across the antimeridian': ['square 40'],
  'scaling by 10 about a center 1,000 km away, across the antimeridian': ['square 40'],
  'scaling by 10 about a center 100 km away, across a pole': ['f29'],
};

/**
 * The size of a feature held, worked out here from what the design says (`drawn-bend.ts` gives
 * the formulas, not the reading of the rows): by its box, a circle by its radius, an image by half
 * its width and its height in pixels at the zoom it was made at
 */
function heldSizeOf(held: Feature, box: BoundingBox): number {
  if (held.type === 'Circle') return circleSizeOf(held.properties[RADIUS] as number);
  if (held.type === 'Image') {
    const pixels =
      ((held.properties[IMAGE_WIDTH] as number) + (held.properties[IMAGE_HEIGHT] as number)) / 2;
    return imageSizeOf(
      pixelsToDegreesLng(pixels, 0, held.properties[IMAGE_ZOOM] as number, TILE_SIZE),
    );
  }
  return sizeOf([box.minX, box.minY, box.maxX, box.maxY]);
}

/**
 * The features moved of a size whose bend has no bound for a query, for the features that keep
 * their shape or for the others (every feature of such a size is a candidate)
 */
function unboundedIn(
  operation: TransformOperation,
  ids: readonly string[],
  sizes: readonly number[],
  box: BoundingBox,
): string[] {
  const regions = [false, true].map((uniform) => inverseRegion(operation, box, uniform));
  return ids.filter((_, k) =>
    [false, true].some((uniform) => {
      const region = regions[Number(uniform)];
      return region !== null && widthOf(operation, box, region.box, uniform, sizes[k]) === null;
    }),
  );
}

/**
 * The latitude within which a query and the query written back find a bound, under a translation
 * and a rotation, for every feature up to the lines of 400 km
 */
const BOUNDED_LATITUDE = 70;

/** The moves that keep the lengths: the bend of a feature has a bound wherever its latitude does */
const RIGID_MOVES: ReadonlySet<string> = new Set([
  'translation',
  'translation beyond 30 degrees',
  'rotation',
  'rotation beyond 90 degrees',
]);

/**
 * Checks the candidates of the queries of a scene against the naive answer: the probes of the
 * features of `probed`, at each reach of `PROBES`, and the queries of `QUERIES`. With `limit`, the
 * candidates are also at most twice the naive answer and 64, and the features of the sizes whose
 * bend has no bound, but near a pole; and, for a move that keeps the lengths (`limit.rigid`) and a
 * query that and whose query written back are within `BOUNDED_LATITUDE`, none of the features of
 * `limit.bounded` is of such a size (so that the features let past the limit are not told by the
 * bound under test alone)
 */
function checkScene(
  place: Place,
  operation: TransformOperation,
  features: readonly (FeatureInput & { readonly id: string })[],
  probed: ReadonlySet<string>,
  overAPole: readonly string[],
  limit: { readonly rigid: boolean; readonly bounded: ReadonlySet<string> } | null,
): number {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  draw.features.createMany(features);
  const ids = features.map(({ id }) => id);
  draw.sketches.add({ id: 'move', edit: { kind: 'transform', target: ids, operation } });
  const { drawnIndex, spatialIndex } = engine.context;
  expect(spatialIndex.tileSize).toBe(TILE_SIZE);
  const rendered = ids.map((id) => draw.rendered.get(id) as Feature);
  const drawn = rendered.map(naiveShapeOf);
  const held = ids.map((id) => draw.features.get(id) as Feature);
  const sizes = held.map((feature) => heldSizeOf(feature, spatialIndex.boxOfFeature(feature)));
  // The features carried over a pole are left out: those listed, and no other
  const broken = new Set(ids.filter((_, k) => carriedOverAPole(held[k], operation)));
  expect([...broken].sort(), 'carried over a pole').toEqual([...overAPole].sort());
  const queries: { box: BoundingBox; reach: number | null }[] = [];
  for (const feature of rendered) {
    if (broken.has(feature.id) || !probed.has(feature.id)) continue;
    for (const [x, y] of probesOf(feature)) {
      for (const reach of PROBES) {
        queries.push({
          box: { minX: x - reach, minY: y - reach, maxX: x + reach, maxY: y + reach },
          reach,
        });
      }
    }
  }
  const drawnBoxes = rendered.map((feature) => spatialIndex.boxOfFeature(feature));
  for (const query of QUERIES) {
    for (const box of queriesOf(query, place, drawnBoxes)) queries.push({ box, reach: null });
  }
  let probes = 0;
  let probed0 = 0;
  let rigidChecked = 0;
  for (const { box, reach } of queries) {
    const naive = ids.filter((id, k) => !broken.has(id) && hits(drawn[k], box));
    const found =
      reach !== null
        ? drawnIndex.findNear([(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2], reach)
        : drawnIndex.findInBounds(box);
    const candidates = new Set(found);
    expect(candidates.size, 'each once').toBe(found.length);
    const missed = naive.filter((id) => !candidates.has(id));
    expect(missed, `missed in ${JSON.stringify(box)}`).toEqual([]);
    if (reach !== null) {
      probes++;
      if (naive.length > 0) probed0++;
    }
    if (!limit || nearAPole(operation, box)) continue;
    // At most twice the naive answer and 64, and the features of the sizes whose bend has no bound
    const unbounded = unboundedIn(operation, ids, sizes, box);
    expect(found.length, `candidates in ${JSON.stringify(box)}`).toBeLessThanOrEqual(
      2 * naive.length + 64 + unbounded.length,
    );
    // Those are the longest features alone, under a move that keeps the lengths away from the poles
    const within = (b: BoundingBox) =>
      Math.max(Math.abs(b.minY), Math.abs(b.maxY)) <= BOUNDED_LATITUDE;
    const written = [false, true].map((uniform) => inverseRegion(operation, box, uniform));
    if (limit.rigid && within(box) && written.every((region) => region && within(region.box))) {
      const short = unbounded.filter((id) => limit.bounded.has(id));
      expect(short, `no bound in ${JSON.stringify(box)}`).toEqual([]);
      rigidChecked++;
    }
  }
  // Most of the probes hit the feature they were put on
  expect(probed0).toBeGreaterThan(probes * 0.8);
  return rigidChecked;
}

/**
 * The moves of the scenes of long edges: those of the table above, and scalings about a center 100
 * km and 1,000 km poleward of the center of the place (so that the features 100 km and 1,000 km
 * from it are moved away from the pole), by 10 and by 2
 */
const LONG_MOVES = [
  ...MOVES,
  'scaling by 10 about a center 100 km away',
  'scaling by 2 about a center 100 km away',
  'scaling by 10 about a center 1,000 km away',
  'scaling by 2 about a center 1,000 km away',
] as const;
type LongMove = (typeof LONG_MOVES)[number];

/** The operation of a move of the scenes of long edges at a place */
function longOperationOf(move: LongMove, place: Place): TransformOperation {
  const far = /^scaling by (\d+) about a center ([\d,]+) km away$/.exec(move);
  if (!far) return operationOf(move as Move, place);
  const factor = Number(far[1]);
  const meters = Number(far[2].replace(',', '')) * 1000;
  const center = destination(PLACES[place].center, meters, 0) as [number, number];
  return { kind: 'scale', center, eastFactor: factor, northFactor: factor, sizeFactor: factor };
}

describe('the candidates of the shapes as they are drawn, with long edges', () => {
  for (const place of PLACE_NAMES) {
    for (const move of LONG_MOVES) {
      it(`hold every feature drawn by its long edges: ${move}, ${place}`, () => {
        const positions = positionsOf(place);
        const long = longFeaturesOf(place);
        const features = [...positions.map((p, k) => featureAt(k, p)), ...long];
        // The features whose bend has a bound under a move that keeps the lengths: all but the
        // long squares and the large circle (those up to the lines of 400 km)
        const longest = new Set(
          long.filter(({ type }) => type === 'Polygon' || type === 'Circle').map(({ id }) => id),
        );
        const bounded = features.filter(({ id }) => !longest.has(id));
        const checked = checkScene(
          place,
          longOperationOf(move, place),
          features,
          new Set(long.map(({ id }) => id)),
          OVER_A_POLE[`${move}, ${place}`] ?? [],
          { rigid: RIGID_MOVES.has(move), bounded: new Set(bounded.map(({ id }) => id)) },
        );
        // Under such a move, queries away from the poles are checked so
        if (RIGID_MOVES.has(move) && place !== 'beyond 85' && place !== 'across a pole') {
          expect(checked).toBeGreaterThan(0);
        }
      });
    }
  }
});

describe('the candidates of the shapes as they are drawn, half of them long', () => {
  /**
   * The places and the moves where a layer of long features is accepted to give more candidates
   * than the limit (the third exception of the design): the candidates still hold every feature
   * drawn, which alone is checked
   */
  const HALF_PLACES = ['latitude 60', 'beyond 85'] as const satisfies readonly Place[];
  const HALF_MOVES = ['scaling by other factors'] as const satisfies readonly Move[];

  for (const place of HALF_PLACES) {
    for (const move of HALF_MOVES) {
      it(`hold every feature drawn, half of them long: ${move}, ${place}`, {
        timeout: testTimeout(30_000),
      }, () => {
        // Every other position of the grid holds a long feature, of each shape in turn
        const features = positionsOf(place).map((position, k) => {
          if (k % 2 === 0) return featureAt(k, position);
          const turn = (k - 1) / 2;
          const shape = LONG_SHAPES[turn % LONG_SHAPES.length];
          const bearing =
            LINE_BEARINGS[Math.floor(turn / LONG_SHAPES.length) % LINE_BEARINGS.length];
          return longFeatureAt(shape, `f${k}`, position, bearing);
        });
        const long = features.filter((_, k) => k % 2 === 1);
        checkScene(
          place,
          operationOf(move, place),
          features,
          new Set(long.map(({ id }) => id)),
          OVER_A_POLE[`${move}, ${place}, half long`] ?? [],
          null,
        );
        // Some thousands of probes: more than the default time under load
      });
    }
  }
});

describe('the candidates of the shapes as they are drawn, after the features named change', () => {
  /** The targets of the sketch: an array of IDs, and the features of a layer */
  const CHANGE_TARGETS = ['IDs', 'layer'] as const;
  /**
   * The changes while the sketch is shown, each in the order it comes in:
   * - written long: after the sizes were counted, a write makes a short line named 400 km long (a
   *   vertex dragged and released while the sketch of an extension shows the features moved whole)
   * - written long inside a transaction: as written long, inside `draw.transact`, and probed there,
   *   before its change is told (an extension that writes, then tests a hit)
   * - written long in a nested transaction: as written long inside a transaction, in a transaction
   *   inside another; once the inner one has ended (which tells nothing), probed in a second inner
   *   one, then in the outer one (counted again once, not when an inner one opens or ends)
   * - written long in a transaction that throws: as written long inside a transaction, which then
   *   throws; what it wrote is kept and told, and probed again after it
   * - written long by a listener (of the document, of the Store of the instance, of the event of a
   *   change): while another change is told, the listener queries (the sizes are counted for the
   *   change told), writes the line long, and probes it there, before the change of its write is
   *   told (it waits for the change told to reach every listener)
   * - written long by a listener, probed in a transaction: as written long by a listener of the
   *   document, then probed inside a transaction of the instance that writes nothing (the write of
   *   the listener is still not told)
   * - written from outside the instance: as written long, written to the Store directly, not
   *   through the instance
   * - taken back long: the line was 400 km long, then written short; after the sizes were counted,
   *   the write is taken back (`features.restore` of the values before, as an extension that takes
   *   the edits back writes them)
   * - created later: after the sizes were counted, a line of 400 km is created with an ID of the
   *   target
   * - created after the rows were read: the rows the sketch names are read (a frame drew them), the
   *   line is created, then the first query counts the sizes
   * - created, then more rows written than are kept: after the sizes were counted, the line is
   *   created, then more rows of the target than the sketches keep are written
   * - created on the reference of a target deleted: after the sizes were counted, a feature of the
   *   target is deleted, and the line is created on the reference of its row
   * - written while left out: the sketch leaves the short line out (`exceptIds`) when its sizes are
   *   counted, the line is written long, then the sketch is added again naming it (a grab of the
   *   line taken back from the sketch of another program, then let go)
   * - named again after left out: the line is 400 km long from the start, left out when the sizes
   *   are counted, then named again with no write (the sizes are not counted again: the features
   *   left out are counted among the target)
   */
  const CHANGES = [
    'written long',
    'written long inside a transaction',
    'written long in a nested transaction',
    'written long in a transaction that throws',
    'written long by a listener of the document',
    'written long by a listener of the Store of the instance',
    'written long by a listener of the event of a change',
    'written long by a listener, probed in a transaction',
    'written from outside the instance',
    'taken back long',
    'created later',
    'created after the rows were read',
    'created, then more rows written than are kept',
    'created on the reference of a target deleted',
    'written while left out',
    'named again after left out',
  ] as const;
  type Change = (typeof CHANGES)[number];
  /** The changes written by a listener, and how each listens */
  const BY_LISTENER: ReadonlyMap<Change, (instance: Instance, listener: () => void) => () => void> =
    new Map<Change, (instance: Instance, listener: () => void) => () => void>([
      [
        'written long by a listener of the document',
        ({ draw }, listener) => draw.document.subscribe(listener),
      ],
      [
        'written long by a listener of the Store of the instance',
        ({ engine }, listener) => engine.context.store.subscribe(listener),
      ],
      [
        'written long by a listener of the event of a change',
        ({ draw }, listener) => draw.on('document.changed', listener),
      ],
      [
        'written long by a listener, probed in a transaction',
        ({ draw }, listener) => draw.document.subscribe(listener),
      ],
    ]);
  /** The changes that create the line */
  const CREATES: ReadonlySet<Change> = new Set<Change>([
    'created later',
    'created after the rows were read',
    'created, then more rows written than are kept',
    'created on the reference of a target deleted',
  ]);
  /** The changes that leave the line out when the sizes are counted (only a layer leaves out) */
  const LEFT_OUT: ReadonlySet<Change> = new Set<Change>([
    'written while left out',
    'named again after left out',
  ]);
  /** The changes whose line is 400 km long before the sizes are counted */
  const LONG_BEFORE: ReadonlySet<Change> = new Set<Change>([
    'taken back long',
    'named again after left out',
  ]);
  /** The rows written past those the sketches keep (`ROWS_KEPT` of `sketches.ts`, and some) */
  const PAST_KEPT = 4_100;
  /** Where the features are held, and where the move draws them (beyond 30 degrees) */
  const FROM: [number, number] = [20, 60];
  const OPERATION: TransformOperation = { kind: 'translate', from: FROM, to: [20, 25] };
  /** The meters of a degree of longitude at the latitude held, about */
  const METERS_PER_DEGREE_HELD = 111_320 * Math.cos((FROM[1] * Math.PI) / 180);

  /**
   * A line along the parallel held, of a length: its box has no height, so the middle of the line
   * drawn, written back, bends out of it (some kilometers for 400 km)
   */
  function alongParallel(id: string, meters: number) {
    return {
      id,
      type: 'LineString' as const,
      geometry: {
        type: 'LineString' as const,
        coordinates: [FROM, [FROM[0] + meters / METERS_PER_DEGREE_HELD, FROM[1]]],
      },
    };
  }

  /** Draws frames until the drawing has no work left (the rows deleted are let go of then) */
  function settle(instance: Instance): void {
    for (let frame = 0; frame < 200; frame++) {
      instance.map.render();
      if (!instance.draw.hasPendingWork()) return;
    }
    throw new Error('the drawing still has work after 200 frames');
  }

  for (const change of CHANGES) {
    for (const target of CHANGE_TARGETS) {
      // Only a target of layers leaves features out
      if (LEFT_OUT.has(change) && target !== 'layer') continue;
      // A layer names its features by their rows: a feature created later is not of the target,
      // and is drawn where it is held
      const moved = !(CREATES.has(change) && target === 'layer');
      it(`hold a line ${change} while a sketch of ${target} is shown, ${moved ? 'drawn moved' : 'drawn held'}`, async () => {
        const instance = createCountedInstance();
        instances.push(instance);
        const { draw, engine } = instance;
        const first: (FeatureInput & { readonly id: string })[] = [
          { id: 'small', type: 'Point', geometry: { type: 'Point', coordinates: [21, 61] } },
        ];
        if (change === 'created on the reference of a target deleted') {
          first.push(alongParallel('gone', 800));
        } else if (!CREATES.has(change)) {
          first.push(alongParallel('line', LONG_BEFORE.has(change) ? 400_000 : 800));
        }
        const many = change === 'created, then more rows written than are kept' ? PAST_KEPT : 0;
        for (let k = 0; k < many; k++) {
          first.push({
            id: `p${k}`,
            type: 'Point',
            geometry: { type: 'Point', coordinates: [21 + (k % 100) * 0.01, 61 + k * 1e-4] },
          });
        }
        const [small] = draw.features.createMany(first) as Feature[];
        const long = alongParallel('line', 400_000);
        // Written short, the values before kept to take the write back
        const before: FeatureValues[] = [];
        if (change === 'taken back long') {
          const stop = draw.document.subscribe(
            (told) => {
              if (told.previousValues) before.push(told.previousValues);
            },
            { previousValues: true },
          );
          draw.features.update('line', { geometry: alongParallel('line', 800).geometry });
          stop();
          expect(before.length).toBe(1);
        }
        const layerIds = [small.layerId];
        const given =
          target === 'layer'
            ? LEFT_OUT.has(change)
              ? { layerIds, exceptIds: ['line'] }
              : { layerIds }
            : ['small', 'line', ...first.slice(1).map(({ id }) => id)];
        const add = (target: Extract<SketchEdit, { kind: 'transform' }>['target']) =>
          draw.sketches.add({
            id: 'move',
            edit: { kind: 'transform', target, operation: OPERATION },
          });
        add(given);
        const { drawnIndex } = engine.context;
        // The rows named are read (by a frame), then the line is created; or the sizes are counted
        // at a first query, with the line short, not there yet or left out
        if (change === 'created after the rows were read') {
          const ref = engine.context.store.getTables().getRowRef('small') as number;
          expect(drawnIndex.drawsElsewhereRow(ref)).toBe(true);
        } else {
          drawnIndex.findInBounds({ minX: 100, minY: 0, maxX: 101, maxY: 1 });
          expect(drawnIndex.work.sizesCounted).toBe(1);
        }

        /** The middle of the line as drawn, probed at each reach: found */
        const probe = (): void => {
          const drawn = draw.rendered.get('line') as Feature;
          const path = (drawn.geometry as { coordinates: number[][] }).coordinates;
          expect(path[0][1] < 30, 'drawn moved').toBe(moved);
          expect(path[1][0] - path[0][0] > 1, 'drawn long').toBe(true);
          const middle: [number, number] = [
            (path[0][0] + path[1][0]) / 2,
            (path[0][1] + path[1][1]) / 2,
          ];
          for (const reach of PROBES) {
            const box = {
              minX: middle[0] - reach,
              minY: middle[1] - reach,
              maxX: middle[0] + reach,
              maxY: middle[1] + reach,
            };
            expect(hits(drawn, box), `drawn at ${reach}`).toBe(true);
            expect(drawnIndex.findNear(middle, reach), `found at ${reach}`).toContain('line');
          }
        };

        if (change === 'created on the reference of a target deleted') {
          const tables = engine.context.store.getTables();
          const ref = tables.getRowRef('gone');
          draw.features.delete('gone');
          // The row deleted is let go of once the change has been told and drawn
          settle(instance);
          draw.features.createMany([{ ...long, layerId: small.layerId }]);
          expect(tables.getRowRef('line'), 'on the reference of the row deleted').toBe(ref);
        } else if (CREATES.has(change)) {
          draw.features.createMany([{ ...long, layerId: small.layerId }]);
        } else if (change === 'written long inside a transaction') {
          // Probed before the change is told: the sizes are counted again once after the write
          const counted = drawnIndex.work.sizesCounted;
          draw.transact(() => {
            draw.features.update('line', { geometry: long.geometry });
            probe();
          });
          expect(drawnIndex.work.sizesCounted, 'counted once after the write inside').toBe(
            counted + 1,
          );
        } else if (change === 'written long in a nested transaction') {
          const counted = drawnIndex.work.sizesCounted;
          let told = 0;
          const stop = draw.document.subscribe(() => {
            told += 1;
          });
          draw.transact(() => {
            draw.transact(() => {
              draw.features.update('line', { geometry: long.geometry });
            });
            expect(told, 'not told when the inner transaction ends').toBe(0);
            draw.transact(() => probe());
            probe();
          });
          stop();
          expect(told, 'told once the outer transaction ends').toBe(1);
          expect(drawnIndex.work.sizesCounted, 'counted once after the write inside').toBe(
            counted + 1,
          );
        } else if (change === 'written long in a transaction that throws') {
          const counted = drawnIndex.work.sizesCounted;
          let told = 0;
          const stop = draw.document.subscribe(() => {
            told += 1;
          });
          const thrown = new Error('thrown by the transaction');
          let caught: unknown = null;
          try {
            draw.transact(() => {
              draw.features.update('line', { geometry: long.geometry });
              probe();
              throw thrown;
            });
          } catch (error) {
            caught = error;
          }
          stop();
          if (caught !== thrown) throw caught;
          expect(told, 'what it wrote told once it has thrown').toBe(1);
          expect(drawnIndex.work.sizesCounted, 'counted once after the write inside').toBe(
            counted + 1,
          );
        } else if (BY_LISTENER.has(change)) {
          // A listener of another change queries, writes, then probes before its write is told
          const listen = BY_LISTENER.get(change) as (
            instance: Instance,
            listener: () => void,
          ) => () => void;
          let listened = false;
          let failure: unknown = null;
          const stop = listen(instance, () => {
            if (listened) return;
            listened = true;
            try {
              drawnIndex.findInBounds({ minX: 100, minY: 0, maxX: 101, maxY: 1 });
              const counted = drawnIndex.work.sizesCounted;
              draw.features.update('line', { geometry: long.geometry });
              if (change === 'written long by a listener, probed in a transaction') {
                draw.transact(() => probe());
              } else {
                probe();
              }
              expect(drawnIndex.work.sizesCounted, 'counted once after the write').toBe(
                counted + 1,
              );
            } catch (error) {
              failure = error;
            }
          });
          draw.features.update('small', { properties: { note: 1 } });
          stop();
          expect(listened, 'the listener told').toBe(true);
          if (failure) throw failure;
        } else if (change === 'written from outside the instance') {
          expect(rowWrites(instance.store).updateFeature('line', { geometry: long.geometry })).toBe(
            true,
          );
        } else if (change === 'taken back long') {
          await draw.features.restore(before);
        } else if (change !== 'named again after left out') {
          draw.features.update('line', { geometry: long.geometry });
        }
        if (many > 0) {
          draw.features.updateMany(
            first.slice(1).map(({ id }) => ({ id, patch: { properties: { note: 1 } } })),
          );
        }
        if (LEFT_OUT.has(change)) add({ layerIds });
        // Probed: the sizes counted again at most once, and not by the later probes (nor at all
        // for a line named again with no write)
        const counted = drawnIndex.work.sizesCounted;
        probe();
        const after = drawnIndex.work.sizesCounted;
        if (change === 'named again after left out') {
          expect(after, 'not counted again').toBe(1);
        } else {
          expect(after - counted).toBeLessThanOrEqual(1);
        }
        probe();
        expect(drawnIndex.work.sizesCounted, 'counted again per change, not per query').toBe(after);
      });
    }
  }
});

describe('the candidates of the shapes as they are drawn, after the boxes are made again', () => {
  /** Where the features are held, and where the move draws them (beyond 30 degrees) */
  const FROM: [number, number] = [20, 60];
  const OPERATION: TransformOperation = { kind: 'translate', from: FROM, to: [20, 25] };
  /** How far the box a calculator gives a point reaches from it, in degrees */
  const CALCULATED = 0.5;
  /**
   * What makes the boxes again after the sizes were counted:
   * - tile size halved: an image near the top of its size (100 pixels at zoom 6 reach about 123
   *   km, of the size up to 131 km) reaches twice as far. The bound of an image takes its whole
   *   reach, about twice its half side, so the probes find it even from the sizes counted before:
   *   this checks the candidates, the count below checks the sizes
   * - calculator registered: the points, counted by their positions (no widening), take a box of
   *   half a degree about them, which a type of a calculator has no bound for. From the sizes
   *   counted before, the corners of that box drawn, written back, are out of the box held
   */
  const BOX_CHANGES = ['tile size halved', 'calculator registered'] as const;

  for (const change of BOX_CHANGES) {
    it(`hold the features whose boxes are made again after the sizes were counted: ${change}`, () => {
      const instance = createCountedInstance();
      instances.push(instance);
      const { draw, engine } = instance;
      const feature =
        change === 'tile size halved'
          ? longFeatureAt(LONG_SHAPES[8], 'shape', FROM, 0)
          : {
              id: 'shape',
              type: 'Point' as const,
              geometry: { type: 'Point' as const, coordinates: FROM },
            };
      draw.features.createMany([feature]);
      draw.sketches.add({
        id: 'move',
        edit: { kind: 'transform', target: ['shape'], operation: OPERATION },
      });
      const { drawnIndex, spatialIndex } = engine.context;
      drawnIndex.findInBounds({ minX: 100, minY: 0, maxX: 101, maxY: 1 });
      expect(drawnIndex.work.sizesCounted).toBe(1);
      const drawn = draw.rendered.get('shape') as Feature;
      let corners: number[][];
      if (change === 'tile size halved') {
        spatialIndex.setTileSize(TILE_SIZE / 2);
        corners = imageCornersOf(drawn, TILE_SIZE / 2);
      } else {
        spatialIndex.setCustomBoundingBoxCalculator('Point', (point) => {
          const [x, y] = (point.geometry as { coordinates: number[] }).coordinates;
          return {
            minX: x - CALCULATED,
            minY: y - CALCULATED,
            maxX: x + CALCULATED,
            maxY: y + CALCULATED,
          };
        });
        const box = spatialIndex.boxOfFeature(drawn);
        corners = [
          [box.minX, box.minY],
          [box.maxX, box.minY],
          [box.maxX, box.maxY],
          [box.minX, box.maxY],
        ];
      }
      // The corners and the middles of the sides drawn, probed at each reach
      const probes = corners.flatMap(([x0, y0], k) => {
        const [x1, y1] = corners[(k + 1) % 4];
        return [
          [x0, y0],
          [(x0 + x1) / 2, (y0 + y1) / 2],
        ];
      });
      for (const [x, y] of probes) {
        for (const reach of PROBES) {
          expect(drawnIndex.findNear([x, y], reach), `found at ${x}, ${y}, ${reach}`).toContain(
            'shape',
          );
        }
      }
      expect(drawnIndex.work.sizesCounted).toBe(2);
    });
  }
});

describe('the candidates of the shapes as they are drawn, of an image whose values are not numbers', () => {
  /** Where the image is held, and where the move draws it (beyond 30 degrees) */
  const FROM: [number, number] = [20, 60];
  const OPERATION: TransformOperation = { kind: 'translate', from: FROM, to: [20, 25] };
  /**
   * The values of an image written as strings (as a write from outside the instance may bring
   * them): each read as none, by its box and by the reach it is put in, which would hold a box made
   * larger by them otherwise
   */
  const NOT_NUMBERS = {
    [IMAGE_WIDTH]: '30000',
    [IMAGE_HEIGHT]: '30000',
    [IMAGE_ZOOM]: '2',
    'maplibre-gl-draw:scale': '9',
  };

  it('take each value as none, for its box and its reach alike', () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const plain = {
      id: 'plain',
      type: 'Image' as const,
      geometry: { type: 'Point' as const, coordinates: FROM },
      // The values the box takes when it reads none (`IMAGE_BOX_DEFAULTS`)
      properties: {
        'maplibre-gl-draw:imageFileId': 'file',
        [IMAGE_WIDTH]: 100,
        [IMAGE_HEIGHT]: 100,
        [IMAGE_ZOOM]: 14,
      },
    };
    draw.features.createMany([plain, { ...plain, id: 'strings' }]);
    // Written as rows, past the checks of the input
    const strings = draw.features.get('strings') as Feature;
    const written = rowWrites(instance.store).updateFeature('strings', {
      properties: { ...strings.properties, ...NOT_NUMBERS },
    });
    expect(written).toBe(true);
    expect(draw.features.get('strings')?.properties[IMAGE_WIDTH]).toBe('30000');
    draw.sketches.add({
      id: 'move',
      edit: { kind: 'transform', target: ['plain', 'strings'], operation: OPERATION },
    });
    const { drawnIndex, spatialIndex } = engine.context;
    const held = (id: string) => spatialIndex.boxOfFeature(draw.features.get(id) as Feature);
    expect(held('strings'), 'the box of the defaults').toEqual(held('plain'));
    // The corners drawn of the image of the values taken, probed at each reach
    const drawn = draw.rendered.get('plain') as Feature;
    for (const [x, y] of imageCornersOf(drawn)) {
      for (const reach of PROBES) {
        expect(drawnIndex.findNear([x, y], reach), `found at ${x}, ${y}, ${reach}`).toContain(
          'strings',
        );
      }
    }
  });
});

describe('the candidates of the shapes as they are drawn, when the inverse does not land', () => {
  /** A scaling by so little that the inverse of a query does not converge (`inverseRegion`) */
  const CENTER: [number, number] = [10, 0];
  const OPERATION: TransformOperation = {
    kind: 'scale',
    center: CENTER,
    eastFactor: 1e-12,
    northFactor: 1e-12,
    sizeFactor: 1e-12,
  };
  /** The queries: at the center, where every feature is drawn, and away from it */
  const NO_REGION_QUERIES: readonly BoundingBox[] = [
    { minX: 10 - 1e-6, minY: -1e-6, maxX: 10 + 1e-6, maxY: 1e-6 },
    { minX: 11, minY: 1, maxX: 11.5, maxY: 1.5 },
  ];

  for (const box of NO_REGION_QUERIES) {
    it(`take every feature named as a candidate: ${JSON.stringify(box)}`, () => {
      const instance = createCountedInstance();
      instances.push(instance);
      const { draw, engine } = instance;
      const positions = positionsOf('equator');
      draw.features.createMany(positions.map((position, k) => featureAt(k, position)));
      const ids = positions.map((_, k) => `f${k}`);
      draw.sketches.add({
        id: 'move',
        edit: { kind: 'transform', target: ids, operation: OPERATION },
      });
      // The query has no region written back
      for (const uniform of [false, true])
        expect(inverseRegion(OPERATION, box, uniform)).toBeNull();
      const drawn = ids.map((id) => naiveShapeOf(draw.rendered.get(id) as Feature));
      const naive = ids.filter((_, k) => hits(drawn[k], box));
      const candidates = new Set(engine.context.drawnIndex.findInBounds(box));
      expect(naive.filter((id) => !candidates.has(id))).toEqual([]);
      // Every feature named, each once, whether drawn in the query or not
      expect([...candidates].sort()).toEqual([...ids].sort());
    });
  }
});
