// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The bound of the bend of the long edges (`drawn-bend.ts`) against the bend measured: an edge
 * straight in longitudes and latitudes, its ends moved by the built-in computation and the edge
 * drawn straight between them, each point of the edge drawn written back by the inverse, comes no
 * farther from the box of the edge held, along the longitude and along the latitude, than the
 * bound for its size, wherever it has one
 *
 * One table of the operations (translations east, north, south and across of 1, 10, 100 and 1,000
 * km; rotations of 5, 30, 90, 135, 180 and -45 degrees; scalings by 0.5, 2 and 10, and by other
 * factors along the east and the north, the features that keep their shape and the others), the
 * latitudes (0, 35, 60 and 80 degrees), the lengths of the edges (100 m to 400 km), their bearings
 * (eight) and how far the center of the operation is from the middle of the edge (0, 100 km and
 * 1,000 km, to the north east). The moves that carry an edge over a pole are left out (its ends are
 * drawn a turn of longitude apart, which no widening covers).
 *
 * The circles likewise (`circleBendOf`): a circle is drawn about its center moved, its radius times
 * `sizeFactor` for a scaling, so each point of it drawn, written back, comes no farther from the
 * box of the circle held than the bound for its radius (1 km to 300 km), over the same operations
 * (those of the features that keep their shape), latitudes and centers.
 *
 * The images likewise (`imageBendOf`): an image is drawn about its position moved, of its size in
 * pixels at the zoom it was made at (times `sizeFactor` for a scaling), turned by a rotation, so
 * each corner of it drawn and each point of the outline of its box drawn, written back, comes no
 * farther from the box of the image held than the bound for its reach (some hundred meters to some
 * hundred kilometers), over the same operations, latitudes and centers.
 */

import { describe, expect, it } from 'vitest';
import { circleBoundingBox } from '../../geometry/circle.js';
import { destinationPoint } from '../../geometry/distance.js';
import { pixelsToDegreesLng } from '../../shared/math/distance.js';
import {
  getMetersPerPixel,
  metersToDegreesLat,
  metersToDegreesLng,
} from '../../shared/math/index.js';
import type { Feature, TransformOperation } from '../../shared/types/model.js';
import { getBoundingBox } from '../../shared/utils/feature-bbox.js';
import { computeQuadVertices } from '../shaders/quad.js';
import { bendOf, circleBendOf, imageBendOf, lengthOf, sizeOf } from './drawn-bend.js';
import { inversePositions, movedPositions } from './drawn-inverse.js';

/** Meters per degree of latitude, about */
const METERS_PER_DEGREE = 111_320;

/** The latitudes of the middles of the edges */
const LATITUDES = [0, 35, 60, 80] as const;
/** The lengths of the edges, in meters */
const LENGTHS = [100, 1_000, 10_000, 50_000, 100_000, 200_000, 400_000] as const;
/** The bearings of the edges, in degrees clockwise from the north */
const BEARINGS = [0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5] as const;
/** How far the center of the operation is from the middle of the edge, in meters */
const CENTERS = [0, 100_000, 1_000_000] as const;
/** The operations, about a center */
const OPERATIONS: readonly {
  readonly name: string;
  readonly of: (center: [number, number]) => TransformOperation;
  readonly uniform: boolean;
}[] = [
  ...[1_000, 10_000, 100_000, 1_000_000].flatMap((meters) =>
    (
      [
        ['east', 90],
        ['north', 0],
        ['south', 180],
        ['across', 45],
      ] as const
    ).map(([way, bearing]) => ({
      name: `translation ${way} by ${meters} m`,
      of: (center: [number, number]): TransformOperation => ({
        kind: 'translate',
        from: center,
        to: positionFrom(center, meters, bearing) as [number, number],
      }),
      uniform: false,
    })),
  ),
  ...[5, 30, 90, 135, 180, -45].map((degrees) => ({
    name: `rotation by ${degrees} degrees`,
    of: (center: [number, number]): TransformOperation => ({
      kind: 'rotate',
      center,
      counterclockwiseDegrees: degrees,
    }),
    uniform: false,
  })),
  ...(
    [
      [0.5, 0.5, 0.5],
      [2, 2, 2],
      [10, 10, 10],
      [2, 0.5, 1.3],
      [3, 1, 2],
    ] as const
  ).flatMap(([east, north, size]) =>
    [false, true].map((uniform) => ({
      name: `scaling by ${east}, ${north} and ${size}${uniform ? ', keeping the shape' : ''}`,
      of: (center: [number, number]): TransformOperation => ({
        kind: 'scale',
        center,
        eastFactor: east,
        northFactor: north,
        sizeFactor: size,
      }),
      uniform,
    })),
  ),
];
/** The points of each edge drawn written back */
const STEPS = 64;

/** A position at a distance and a bearing from another, near enough */
function positionFrom([x, y]: readonly number[], meters: number, bearing: number): number[] {
  const radians = (bearing * Math.PI) / 180;
  const north = (meters * Math.cos(radians)) / METERS_PER_DEGREE;
  const east = (meters * Math.sin(radians)) / METERS_PER_DEGREE / Math.cos((y * Math.PI) / 180);
  return [x + east, y + north];
}

/** A difference of longitudes within [-180, 180] */
function lngDifference(a: number, b: number): number {
  const d = a - b;
  return d - 360 * Math.round(d / 360);
}

/**
 * The bend of an edge of an operation, measured, and the bound at each point: the most of the
 * distances of the points written back from the box held over their bounds (above one when the
 * bound is passed), and the most of the distances; null when the edge is carried over a pole, or
 * comes beyond 85 degrees (where a query written back has no region)
 */
function measure(
  operation: TransformOperation,
  uniform: boolean,
  ends: readonly number[],
): { ratio: number; most: number; bounded: number } | null {
  const held = {
    minX: Math.min(ends[0], ends[2]),
    minY: Math.min(ends[1], ends[3]),
    maxX: Math.max(ends[0], ends[2]),
    maxY: Math.max(ends[1], ends[3]),
  };
  const length = lengthOf(sizeOf([held.minX, held.minY, held.maxX, held.maxY]));
  const moved = movedPositions(operation, Float64Array.from(ends), uniform);
  if (Math.abs(moved[2] - moved[0]) > 180) return null;
  const drawn = new Float64Array((STEPS + 1) * 2);
  for (let k = 0; k <= STEPS; k++) {
    const t = k / STEPS;
    drawn[k * 2] = moved[0] + (moved[2] - moved[0]) * t;
    drawn[k * 2 + 1] = moved[1] + (moved[3] - moved[1]) * t;
    if (Math.abs(drawn[k * 2 + 1]) > 85) return null;
  }
  const back = inversePositions(operation, drawn, uniform);
  let ratio = 0;
  let most = 0;
  let bounded = 0;
  for (let k = 0; k <= STEPS; k++) {
    const x = back[k * 2];
    const y = back[k * 2 + 1];
    if (Math.abs(y) > 85) return null;
    const middle = (held.minX + held.maxX) / 2;
    const xNear = middle + lngDifference(x, middle);
    const off = Math.max(held.minX - xNear, xNear - held.maxX, held.minY - y, y - held.maxY, 0);
    most = Math.max(most, off);
    const at = {
      minX: drawn[k * 2],
      minY: drawn[k * 2 + 1],
      maxX: drawn[k * 2],
      maxY: drawn[k * 2 + 1],
    };
    const region = { minX: xNear, minY: y, maxX: xNear, maxY: y };
    const bound = bendOf(operation, at, region, uniform, length);
    if (bound === null) continue;
    bounded++;
    ratio = Math.max(ratio, off === 0 ? 0 : off / bound);
  }
  return { ratio, most, bounded };
}

describe('the bound of the bend of the long edges', () => {
  for (const latitude of LATITUDES) {
    for (const length of LENGTHS) {
      it(`is not below the bend measured: latitude ${latitude}, edges of ${length} m`, () => {
        let worst = 0;
        let worstCase = '';
        let compared = 0;
        let bent = 0;
        for (const bearing of BEARINGS) {
          const middle = [10, latitude];
          const ends = [
            ...positionFrom(middle, length / 2, bearing + 180),
            ...positionFrom(middle, length / 2, bearing),
          ];
          for (const distance of CENTERS) {
            const center = positionFrom(middle, distance, 45) as [number, number];
            for (const { name, of, uniform } of OPERATIONS) {
              const measured = measure(of(center), uniform, ends);
              if (!measured || measured.bounded === 0) continue;
              compared++;
              if (measured.most > 1e-9) bent++;
              if (measured.ratio > worst) {
                worst = measured.ratio;
                worstCase = `${name}, bearing ${bearing}, center ${distance} m away`;
              }
            }
          }
        }
        // Many of the cases have a bound, and where most have one, the edges of 10 km and more
        // leave the box they are held by
        expect(compared).toBeGreaterThan(100);
        if (length >= 10_000 && compared >= 300) expect(bent).toBeGreaterThan(compared / 10);
        expect(worst, worstCase).toBeLessThanOrEqual(1);
      });
    }
  }
});

/** The radii of the circles, in meters */
const RADII = [1_000, 20_000, 300_000] as const;

/**
 * The circle of an operation, measured, and its bound: a circle is drawn about its center moved,
 * its radius times `sizeFactor` for a scaling, on a sphere; each point of it drawn, written back,
 * comes no farther from the box of the circle held than the bound; null as `measure` gives it
 */
function measureCircle(
  operation: TransformOperation,
  center: [number, number],
  radius: number,
): { ratio: number; most: number; bounded: number } | null {
  const box = circleBoundingBox(center, radius);
  if (!box) return null;
  const [minX, minY, maxX, maxY] = box;
  const moved = movedPositions(operation, Float64Array.of(...center), true);
  const drawnRadius = operation.kind === 'scale' ? operation.sizeFactor * radius : radius;
  const drawn = new Float64Array(STEPS * 2);
  for (let k = 0; k < STEPS; k++) {
    const [x, y] = destinationPoint([moved[0], moved[1]], drawnRadius, (360 * k) / STEPS);
    drawn.set([x, y], k * 2);
    if (Math.abs(y) > 85) return null;
  }
  const back = inversePositions(operation, drawn, true);
  let ratio = 0;
  let most = 0;
  let bounded = 0;
  for (let k = 0; k < STEPS; k++) {
    const middle = (minX + maxX) / 2;
    const x = middle + lngDifference(back[k * 2], middle);
    const y = back[k * 2 + 1];
    if (Math.abs(y) > 85) return null;
    const off = Math.max(minX - x, x - maxX, minY - y, y - maxY, 0);
    most = Math.max(most, off);
    const at = {
      minX: drawn[k * 2],
      minY: drawn[k * 2 + 1],
      maxX: drawn[k * 2],
      maxY: drawn[k * 2 + 1],
    };
    const bound = circleBendOf(operation, at, { minX: x, minY: y, maxX: x, maxY: y }, true, radius);
    if (bound === null) continue;
    bounded++;
    ratio = Math.max(ratio, off === 0 ? 0 : off / bound);
  }
  return { ratio, most, bounded };
}

describe('the bound of the circles drawn', () => {
  for (const latitude of LATITUDES) {
    for (const radius of RADII) {
      it(`is not below how far they come out: latitude ${latitude}, radius ${radius} m`, () => {
        let worst = 0;
        let worstCase = '';
        let compared = 0;
        let out = 0;
        const middle: [number, number] = [10, latitude];
        for (const distance of CENTERS) {
          const center = positionFrom(middle, distance, 45) as [number, number];
          for (const { name, of, uniform } of OPERATIONS) {
            if (!uniform && of(center).kind === 'scale') continue;
            const measured = measureCircle(of(center), middle, radius);
            if (!measured || measured.bounded === 0) continue;
            compared++;
            if (measured.most > 1e-9) out++;
            if (measured.ratio > worst) {
              worst = measured.ratio;
              worstCase = `${name}, center ${distance} m away`;
            }
          }
        }
        // Many of the cases have a bound, and many circles come out of their box
        expect(compared).toBeGreaterThan(20);
        expect(out).toBeGreaterThan(compared / 10);
        expect(worst, worstCase).toBeLessThanOrEqual(1);
      });
    }
  }
});

/** The images: their size in pixels, the zoom they were made at, their scale and their turn */
const IMAGES = [
  { width: 100, height: 100, zoom: 14, scale: 1, rotation: 0 },
  { width: 400, height: 100, zoom: 9, scale: 1.5, rotation: 30 },
  { width: 100, height: 100, zoom: 4, scale: 1, rotation: 0 },
] as const;
type Image = (typeof IMAGES)[number];
/** The tile size the images are sized by */
const TILE_SIZE = 512;
/** The most meters of a degree, as the reach of an image is told in meters (`imageSizeOf`) */
const METERS_PER_DEGREE_MOST = 111_700;

/** An image feature at a position */
function imageAt(
  image: Image,
  [x, y]: readonly number[],
  scale: number,
  rotation: number,
): Feature {
  return {
    id: 'image',
    type: 'Image',
    geometry: { type: 'Point', coordinates: [x, y] },
    layerId: 'layer',
    properties: {
      'maplibre-gl-draw:imageFileId': 'file',
      'maplibre-gl-draw:imageWidth': image.width,
      'maplibre-gl-draw:imageHeight': image.height,
      'maplibre-gl-draw:createdZoom': image.zoom,
      'maplibre-gl-draw:scale': scale,
      'maplibre-gl-draw:rotation': rotation,
    },
    locked: false,
    visible: true,
    style: {},
  } as unknown as Feature;
}

/**
 * The points of an image as it is drawn: its corners (`computeQuadVertices`, as the layer draws it
 * and the hit test reads it) and points along the outline of its box (as the spatial index boxes it)
 */
function imagePoints(
  image: Image,
  at: readonly number[],
  scale: number,
  rotation: number,
): number[] {
  const [x, y] = at;
  const metersPerPixel = getMetersPerPixel(y, image.zoom, TILE_SIZE);
  const width = metersToDegreesLng(metersPerPixel * image.width * scale, y);
  const height = metersToDegreesLat(metersPerPixel * image.height * scale);
  const quad = computeQuadVertices(x, y, width, height, (rotation * Math.PI) / 180);
  const out = [quad.topLeft, quad.topRight, quad.bottomRight, quad.bottomLeft].flat();
  const box = getBoundingBox(imageAt(image, at, scale, rotation), TILE_SIZE);
  for (let k = 0; k < 16; k++) {
    const t = k / 16;
    const across = box.minX + (box.maxX - box.minX) * t;
    const up = box.minY + (box.maxY - box.minY) * t;
    out.push(across, box.minY, across, box.maxY, box.minX, up, box.maxX, up);
  }
  return out;
}

/**
 * The image of an operation, measured, and its bound: each point of it drawn (`imagePoints`),
 * written back, comes no farther from the box of the image held than the bound; null as `measure`
 * gives it. A rotation turns the image too, either way (the bound does not depend on the turn)
 */
function measureImage(
  operation: TransformOperation,
  at: [number, number],
  image: Image,
): { ratio: number; most: number; bounded: number } | null {
  const held = getBoundingBox(imageAt(image, at, image.scale, image.rotation), TILE_SIZE);
  const moved = Array.from(movedPositions(operation, Float64Array.of(...at), true));
  const scale = operation.kind === 'scale' ? image.scale * operation.sizeFactor : image.scale;
  const turns =
    operation.kind === 'rotate'
      ? [operation.counterclockwiseDegrees, -operation.counterclockwiseDegrees]
      : [0];
  const pixels = ((image.width + image.height) / 2) * image.scale;
  const reach = pixelsToDegreesLng(pixels, 0, image.zoom, TILE_SIZE) * METERS_PER_DEGREE_MOST;
  let ratio = 0;
  let most = 0;
  let bounded = 0;
  for (const turn of turns) {
    const drawn = Float64Array.from(imagePoints(image, moved, scale, image.rotation + turn));
    for (let k = 1; k < drawn.length; k += 2) if (Math.abs(drawn[k]) > 85) return null;
    const back = inversePositions(operation, drawn, true);
    for (let k = 0; k < drawn.length / 2; k++) {
      const middle = (held.minX + held.maxX) / 2;
      const x = middle + lngDifference(back[k * 2], middle);
      const y = back[k * 2 + 1];
      if (Math.abs(y) > 85) return null;
      const off = Math.max(held.minX - x, x - held.maxX, held.minY - y, y - held.maxY, 0);
      most = Math.max(most, off);
      const point = {
        minX: drawn[k * 2],
        minY: drawn[k * 2 + 1],
        maxX: drawn[k * 2],
        maxY: drawn[k * 2 + 1],
      };
      const bound = imageBendOf(
        operation,
        point,
        { minX: x, minY: y, maxX: x, maxY: y },
        true,
        reach,
      );
      if (bound === null) continue;
      bounded++;
      ratio = Math.max(ratio, off === 0 ? 0 : off / bound);
    }
  }
  return { ratio, most, bounded };
}

describe('the bound of the images drawn', () => {
  for (const latitude of LATITUDES) {
    for (const image of IMAGES) {
      it(`is not below how far they come out: latitude ${latitude}, ${image.width} by ${image.height} pixels at zoom ${image.zoom}`, () => {
        let worst = 0;
        let worstCase = '';
        let compared = 0;
        let out = 0;
        const middle: [number, number] = [10, latitude];
        for (const distance of CENTERS) {
          const center = positionFrom(middle, distance, 45) as [number, number];
          for (const { name, of, uniform } of OPERATIONS) {
            if (!uniform && of(center).kind === 'scale') continue;
            const measured = measureImage(of(center), middle, image);
            if (!measured || measured.bounded === 0) continue;
            compared++;
            if (measured.most > 1e-9) out++;
            if (measured.ratio > worst) {
              worst = measured.ratio;
              worstCase = `${name}, center ${distance} m away`;
            }
          }
        }
        // Many of the cases have a bound, and many images come out of their box; but an image that
        // reaches beyond 87 degrees has none (every image of its size is a candidate)
        const pixels = ((image.width + image.height) / 2) * image.scale;
        const reach = pixelsToDegreesLng(pixels, 0, image.zoom, TILE_SIZE) * METERS_PER_DEGREE_MOST;
        if (latitude + (2 * reach) / 110_570 > 87) {
          expect(compared, 'no bound beyond 87 degrees').toBe(0);
          return;
        }
        expect(compared).toBeGreaterThan(20);
        expect(out).toBeGreaterThan(compared / 10);
        expect(worst, worstCase).toBeLessThanOrEqual(1);
      });
    }
  }
});
