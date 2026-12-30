// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the tests of the frames and the boxes of the rows moved share (`motion-frames.e2e.test.ts`,
 * `motion-boxes.e2e.test.ts`): the features of their scenes, their positions moved in float64 with
 * the computation the writes move them by (`applyBuiltInTransform`), and the pixels of a picture that
 * show the color of the frames
 */

import { generateCirclePolygon } from '@sakuzu/geo-shapes/coordinates';
import type { DrawDocument, Feature, TransformOperation } from '../index.js';
import { applyBuiltInTransform } from '../shared/math/enu-transform.js';
import type { Picture } from './compare-pictures.js';

export type Position = [number, number];
/** A box `[west, south, east, north]` */
export type Box = [number, number, number, number];
/** The corners of a frame: top left, top right, bottom right, bottom left */
export type Quad = [Position, Position, Position, Position];

/**
 * Positions moved by operations one after the other as the writes move them, in float64
 *
 * @param keeps - Whether they are those of a feature that keeps its shape (a Circle)
 */
export function movedBy(
  positions: readonly number[][],
  operations: readonly TransformOperation[],
  keeps = false,
): Position[] {
  const n = positions.length;
  let coordinates = new Float64Array(positions.flatMap((position) => position.slice(0, 2)));
  for (const operation of operations) {
    const output = {
      coordinates: new Float64Array(n * 2),
      rotationDegrees: null,
      bearingDegrees: null,
      size: null,
    };
    applyBuiltInTransform(
      operation,
      {
        operationId: 1,
        featureCount: 1,
        coordinates,
        valuesPerPosition: 2,
        positionStarts: Int32Array.from([0, n]),
        rotationDegrees: null,
        bearingDegrees: null,
        size: null,
        isScaledUniformly: keeps ? Uint8Array.from([1]) : null,
      },
      output,
    );
    coordinates = output.coordinates;
  }
  return positions.map((_, i) => [coordinates[i * 2] as number, coordinates[i * 2 + 1] as number]);
}

/** The box of positions */
export function boxOf(positions: readonly number[][]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of positions as Position[]) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/** The corners of a box, in the order of a frame */
export function cornersOf([west, south, east, north]: Box): Quad {
  return [
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ];
}

/** The radius of a Circle of the document (metres) */
export function radiusOf(feature: Feature): number {
  return feature.properties['maplibre-gl-draw:radiusMeters'] as number;
}

/** The positions of the shape of a feature moved by operations as it is drawn (a Circle: its ring) */
export function drawnPositions(
  feature: Feature,
  operations: readonly TransformOperation[],
): Position[] {
  const { geometry } = feature;
  if (feature.type === 'Circle') {
    const [center] = movedBy([(geometry as GeoJSON.Point).coordinates], operations);
    const factor = operations.reduce((f, op) => (op.kind === 'scale' ? f * op.sizeFactor : f), 1);
    return generateCirclePolygon(center as Position, radiusOf(feature) * factor) as Position[];
  }
  const positions =
    geometry.type === 'Point'
      ? [geometry.coordinates]
      : geometry.type === 'LineString'
        ? geometry.coordinates
        : geometry.type === 'MultiPolygon'
          ? geometry.coordinates.flat(2)
          : (geometry as GeoJSON.Polygon).coordinates.flat();
  return movedBy(positions, operations);
}

/** A document of features in layers, in the order the layers are first named */
export function documentOf(features: readonly Feature[]): DrawDocument {
  const layerOrder = [...new Set(features.map((f) => f.layerId as string))];
  return {
    version: '3.0.0',
    metadata: { title: 'frames of the rows moved' },
    layerOrder,
    layers: layerOrder.map((id) => ({
      id,
      name: id,
      visible: true,
      locked: false,
      opacity: 1,
      styleRule: undefined,
      metadata: undefined,
      items: features.filter((f) => f.layerId === id).map((f) => f.id),
    })),
    features: [...features],
  };
}

/** A feature of a layer of a scene */
export function featureOf(
  id: string,
  layerId: string,
  geometry: Feature['geometry'],
  style: Feature['style'],
  zoom: number,
  circleRadius?: number,
): Feature {
  return {
    id,
    type: circleRadius === undefined ? geometry.type : 'Circle',
    geometry,
    layerId,
    groupId: undefined,
    visible: true,
    locked: false,
    properties: {
      'maplibre-gl-draw:createdZoom': zoom,
      ...(circleRadius !== undefined && { 'maplibre-gl-draw:radiusMeters': circleRadius }),
    },
    style,
  };
}

export const AREA: Feature['style'] = {
  fillColor: '#2050ff',
  fillOpacity: 0.5,
  strokeColor: '#2050ff',
  strokeWidth: 1,
};

/** The geometry of a diamond (no position at a corner of its box) */
export function diamond([x, y]: Position, half: number): Feature['geometry'] {
  const ring: Position[] = [
    [x - half, y],
    [x, y + half],
    [x + half, y],
    [x, y - half],
    [x - half, y],
  ];
  return { type: 'Polygon', coordinates: [ring] };
}

/** Pixels that show the color of the frames, from the bottom row */
export interface Mask {
  readonly width: number;
  readonly height: number;
  readonly on: Uint8Array;
}

/** Which pixels of a picture show the color of the frames (green over the blue of the shapes) */
export function frameMask({ width, height, pixels }: Picture): Mask {
  const on = new Uint8Array(width * height);
  for (let i = 0; i < on.length; i++) {
    const r = pixels[i * 4] as number;
    const g = pixels[i * 4 + 1] as number;
    const b = pixels[i * 4 + 2] as number;
    on[i] = g >= 64 && g > r * 2 && g > b ? 1 : 0;
  }
  return { width, height, on };
}

/** The pixels set in a mask with none at most `reach` pixels away in another */
export function pixelsWithout(a: Mask, b: Mask, reach = 1): Mask {
  const { width, height } = a;
  const on = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!a.on[y * width + x]) continue;
      let found = false;
      for (let ny = Math.max(0, y - reach); ny <= Math.min(height - 1, y + reach) && !found; ny++) {
        for (let nx = Math.max(0, x - reach); nx <= Math.min(width - 1, x + reach); nx++) {
          if (b.on[ny * width + nx]) found = true;
        }
      }
      on[y * width + x] = found ? 0 : 1;
    }
  }
  return { width, height, on };
}

/**
 * The pixels set in either mask with none at most `reach` pixels away in the other, and those set
 */
export function pixelsApart(a: Mask, b: Mask, reach = 1): { apart: number; drawn: number } {
  const count = ({ on }: Mask): number => on.reduce((sum, each) => sum + each, 0);
  return {
    apart: count(pixelsWithout(a, b, reach)) + count(pixelsWithout(b, a, reach)),
    drawn: count(a) + count(b),
  };
}

/** An area of one part or more, each a ring of positions not closed */
export function partsOf(parts: readonly (readonly Position[])[]): Feature['geometry'] {
  const rings = parts.map((ring) => [[...ring, ring[0] as Position]]);
  return rings.length === 1
    ? { type: 'Polygon', coordinates: rings[0] as Position[][] }
    : { type: 'MultiPolygon', coordinates: rings };
}

/** A random number from 0 to 1, the same for a seed */
export function randomOf(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

/** A pentagon whose top is level but for its east end, `d` degrees lower */
export function pentagon([x, y]: Position, half: number, d: number): Position[] {
  return [
    [x - half, y],
    [x - half / 2, y + half],
    [x + half / 2, y + half - d],
    [x + half, y],
    [x, y - half],
  ];
}

/** A ring of positions round on the ground, of a radius in degrees of latitude */
export function roundRing([x, y]: Position, radius: number, count: number): Position[] {
  const shortening = Math.cos((y * Math.PI) / 180);
  return Array.from({ length: count }, (_, k): Position => {
    const angle = (k / count) * 2 * Math.PI + 0.3;
    return [x + (radius * Math.cos(angle)) / shortening, y + radius * Math.sin(angle)];
  });
}

/** A square of a half side, `count` positions along each side */
export function squareRing([x, y]: Position, half: number, count: number): Position[] {
  const corners: Position[] = [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half],
  ];
  return corners.flatMap(([x0, y0], side) => {
    const [x1, y1] = corners[(side + 1) % 4] as Position;
    return Array.from({ length: count }, (_, i): Position => {
      return [x0 + ((x1 - x0) * i) / count, y0 + ((y1 - y0) * i) / count];
    });
  });
}

/** An outline with capes and bays filling a box: an ellipse whose radius wanders at random */
export function country([x0, y0, x1, y1]: Box, count: number, seed: number): Position[] {
  const random = randomOf(seed);
  let radius = 0.9;
  return Array.from({ length: count }, (_, k): Position => {
    radius = Math.max(0.6, Math.min(1, radius + (random() - 0.5) * 0.04));
    const angle = (k / count) * 2 * Math.PI;
    return [
      (x0 + x1) / 2 + ((x1 - x0) / 2) * radius * Math.cos(angle),
      (y0 + y1) / 2 + ((y1 - y0) / 2) * radius * Math.sin(angle),
    ];
  });
}

/** An outline round on the ground whose radius wanders, with three capes a quarter out */
export function capes([x, y]: Position, radius: number, count: number, seed: number): Position[] {
  const random = randomOf(seed);
  const shortening = Math.cos((y * Math.PI) / 180);
  const at = new Set(Array.from({ length: 3 }, () => Math.floor(random() * count)));
  let wander = 1;
  return Array.from({ length: count }, (_, k): Position => {
    wander = Math.max(0.5, Math.min(1.3, wander + (random() - 0.5) * 0.05));
    const out = radius * wander * (at.has(k) ? 1.25 : 1);
    const angle = (k / count) * 2 * Math.PI;
    return [x + (out * Math.cos(angle)) / shortening, y + out * Math.sin(angle)];
  });
}

/** Islands of 12 positions each in a box, of 0.2 to 1.2 times `size` across */
export function islands(
  [x0, y0, x1, y1]: Box,
  count: number,
  seed: number,
  size: number,
): Position[][] {
  const random = randomOf(seed);
  return Array.from({ length: count }, () => {
    const x = x0 + random() * (x1 - x0);
    const y = y0 + random() * (y1 - y0);
    const s = size * (0.2 + random());
    return Array.from({ length: 12 }, (_, k): Position => {
      const angle = (k / 12) * 2 * Math.PI;
      const east = x + s * Math.cos(angle) * (0.6 + 0.4 * random());
      return [east, y + s * Math.sin(angle) * (0.6 + 0.4 * random())];
    });
  });
}

/**
 * Nine parts spread over the world, each an outline of 300 positions, or over half of it with
 * their longitudes times `narrow`
 */
export function nineParts(seed: number, narrow = 1): Position[][] {
  const boxes: Box[] = [
    [-125, 25, -66, 49],
    [-74, -33, -35, 5],
    [-10, 36, 30, 58],
    [10, -30, 40, 5],
    [60, 10, 90, 35],
    [100, 20, 125, 45],
    [115, -40, 150, -15],
    [140, 32, 146, 44],
    [-170, 55, -140, 70],
  ];
  return boxes.map(([x0, y0, x1, y1], k) =>
    country([x0 * narrow, y0, x1 * narrow, y1], 300, seed * 10 + k),
  );
}

/** The edges of a box in the pixels of the map plane at a zoom: west, south, east, north */
function edgesOf([west, south, east, north]: Box, zoom: number): Box {
  const world = 512 * 2 ** zoom;
  const height = (lat: number): number =>
    (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)) * world;
  return [(west / 360) * world, height(south), (east / 360) * world, height(north)];
}

/** How far the edges of two boxes are apart at most, in the pixels of the map plane at a zoom */
export function edgesApart(a: Box, b: Box, zoom: number): number {
  const of = edgesOf(b, zoom);
  return Math.max(...edgesOf(a, zoom).map((edge, k) => Math.abs(edge - (of[k] as number))));
}

/** The zoom at which a box fills 1,000 pixels of the map plane */
export function fillingZoom(box: Box): number {
  const [west, south, east, north] = edgesOf(box, 0);
  return Math.log2(1_000 / Math.max(east - west, north - south));
}
