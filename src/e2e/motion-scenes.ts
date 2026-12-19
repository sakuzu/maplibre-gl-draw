// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the tests of the frames and the boxes of the rows moved share (`motion-frames.e2e.test.ts`,
 * `motion-boxes.e2e.test.ts`): the features of their scenes, their positions moved in float64 with
 * the computation the writes move them by (`applyBuiltInTransform`), and the pixels of a picture that
 * show the color of the frames
 */

import { generateCirclePolygon } from '../geometry/circle.js';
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
