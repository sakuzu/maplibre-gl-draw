// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of a few features a `transform` sketch moves without turning them, where a position
 * not extreme before the move becomes extreme after it (user decision 23 of the design of the
 * drawing of many features moved): a scaling far from its center, a move near a pole or a long move
 * north leans the axes against the meridians, so that the far end of a side nearly level (a near
 * tie, 1e-9 or 0.001 degree off) or a position along a side becomes the extreme one. The frame of
 * each is the level box around the vertices of the convex hull of its positions that can be
 * extreme, moved, and is the box written once the move is written, within a pixel of the map plane
 * at the zoom of the scene, inward and outward. Kept to the positions extreme before the move, the
 * frame fell inside the box written by 1 to 11 pixels in these scenes.
 *
 * A round shape of many positions, whose candidates are thinned, is inside the box written at
 * most by the height of the arc between two of them: under a pixel at the zoom where the shape
 * fills the screen.
 *
 * A short drag of a shape as large as a country, of thousands of positions with capes and bays, or
 * of one 90 degrees wide, leaves its frame on the box written: the range of directions the
 * candidates are taken in follows how unevenly the move leans the shape, next to nothing for a
 * short drag, and a vertex extreme over a wide turn (a cape) is never thinned out. A feature split
 * at the ±180 degree meridian keeps its frame from -180 to 180 during the drag, as its box before
 * and after, and one held past 180 degrees keeps those longitudes.
 */

import { describe, expect, it } from 'vitest';
import type { Feature, TransformOperation } from '../../store/types.js';
import { builtInFields } from '../../test-utils.js';
import { type BoundingBoxCoords, computeBoundingBox } from '../ui/selection-ui/index.js';
import { movedFeatures } from './drawn-inverse.js';
import { createFrameBoxes } from './frame-boxes.js';

type Point = [number, number];

/** An area of the document, its ring closed */
function areaOf(id: string, positions: readonly Point[]): Feature {
  return {
    id,
    type: 'Polygon',
    geometry: { type: 'Polygon', coordinates: [[...positions, positions[0]]] },
    layerId: 'layer',
    groupId: undefined,
    visible: true,
    locked: false,
    properties: {},
    style: {},
  } as unknown as Feature;
}

/** An area as the write writes it: its positions moved */
function written(feature: Feature, operation: TransformOperation): Feature {
  const ring = (feature.geometry as GeoJSON.Polygon).coordinates[0];
  const at = movedFeatures(
    operation,
    Float64Array.from(ring.flat()),
    Int32Array.of(0, ring.length),
    null,
  );
  const coordinates = [ring.map((_, i) => [at[2 * i], at[2 * i + 1]])];
  return { ...feature, geometry: { type: 'Polygon', coordinates } } as Feature;
}

/** A position in the pixels of the map plane at a zoom (x to the east, y to the north) */
function pixelOf(lng: number, lat: number, zoom: number): Point {
  const world = 512 * 2 ** zoom;
  const y = Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
  return [((lng + 180) / 360) * world, y * world];
}

/** The edges of a box in the pixels of the map plane at a zoom: west, south, east, north */
function pixelEdges(box: BoundingBoxCoords | null, zoom: number): number[] {
  if (!box) throw new Error('no box');
  const corners = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft].map(([x, y]) =>
    pixelOf(x, y, zoom),
  );
  const xs = corners.map((corner) => corner[0]);
  const ys = corners.map((corner) => corner[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * How far the frame of an area moved by a sketch is outside the box written, by edge, in pixels
 * of the map plane at a zoom (west, south, east, north; below 0 inside)
 */
function outward(area: Feature, operation: TransformOperation, zoom: number): number[] {
  const frames = createFrameBoxes({
    sketches: {
      empty: false,
      drawnEditOf: (id) => (id === area.id ? { transform: operation } : null),
    },
    fieldsOf: builtInFields,
    isFeatureLocked: () => false,
    featureOf: (id) => (id === area.id ? area : undefined),
  })([area]);
  const frame = pixelEdges(frames.boxOf(area), zoom);
  const after = pixelEdges(computeBoundingBox(written(area, operation)), zoom);
  return [after[0] - frame[0], after[1] - frame[1], frame[2] - after[2], frame[3] - after[3]];
}

/** Expects the frame of an area within a pixel of the box written, inward and outward */
function expectWritten(area: Feature, operation: TransformOperation, zoom: number): void {
  outward(area, operation, zoom).forEach((gap, k) => {
    expect(Math.abs(gap), `edge ${k}`).toBeLessThan(1);
  });
}

/** A pentagon whose top is level but for its east end, `d` degrees lower */
function pentagon([x, y]: Point, h: number, d: number): Point[] {
  return [
    [x - h, y],
    [x - h / 2, y + h],
    [x + h / 2, y + h - d],
    [x + h, y],
    [x, y - h],
  ];
}

/** A ring of positions round on the ground, of a radius in degrees of latitude */
function ring([x, y]: Point, radius: number, count: number): Point[] {
  const shortening = Math.cos((y * Math.PI) / 180);
  return Array.from({ length: count }, (_, k): Point => {
    const angle = (k / count) * 2 * Math.PI + 0.3;
    return [x + (radius * Math.cos(angle)) / shortening, y + radius * Math.sin(angle)];
  });
}

/** A square of a half side, `count` positions along each side */
function square([x, y]: Point, half: number, count: number): Point[] {
  const [x0, y0, x1, y1] = [x - half, y - half, x + half, y + half];
  const out: Point[] = [];
  for (let i = 0; i < count; i++) out.push([x0 + ((x1 - x0) * i) / count, y0]);
  for (let i = 0; i < count; i++) out.push([x1, y0 + ((y1 - y0) * i) / count]);
  for (let i = 0; i < count; i++) out.push([x1 - ((x1 - x0) * i) / count, y1]);
  for (let i = 0; i < count; i++) out.push([x0, y1 - ((y1 - y0) * i) / count]);
  return out;
}

/** A resize by 1.5 about a center 15 degrees away */
const FAR_RESIZE: TransformOperation = {
  kind: 'scale',
  center: [0, 35],
  eastFactor: 1.5,
  northFactor: 1.5,
  sizeFactor: 1.5,
};
/** A resize by 2 about a center a degree away */
const NEAR_RESIZE: TransformOperation = {
  kind: 'scale',
  center: [139.5, 35.5],
  eastFactor: 2,
  northFactor: 2,
  sizeFactor: 2,
};

describe('the frame of an area whose top is level but for 1e-9 or 0.001 degree', () => {
  for (const d of [-1e-9, -0.001]) {
    it(`is the box written, d ${d}: 3 degrees resized by 1.5 at zoom 5`, () => {
      expectWritten(areaOf('pentagon', pentagon([13, 43], 1.5, d)), FAR_RESIZE, 5);
    });
    it(`is the box written, d ${d}: 0.1 degree resized by 2 at zoom 11`, () => {
      expectWritten(areaOf('pentagon', pentagon([140.5, 36.2], 0.05, d)), NEAR_RESIZE, 11);
    });
  }
});

describe('the frame of an area moved near a pole or far to the north', () => {
  it('is the box written: a ring of 64 positions of radius 2 degrees moved from 78 to 82 at zoom 5', () => {
    const operation: TransformOperation = { kind: 'translate', from: [0, 78], to: [0, 82] };
    expectWritten(areaOf('ring', ring([0, 78], 2, 64)), operation, 5);
  });

  it('is the box written: a square of 4 degrees, 16 positions a side, moved from 35 to 50 at zoom 7', () => {
    const operation: TransformOperation = { kind: 'translate', from: [10, 35], to: [10, 50] };
    expectWritten(areaOf('square', square([10, 35], 2, 16)), operation, 7);
  });

  it('is the box written: a square of 2 degrees, 16 positions a side, moved from 60 to 70 at zoom 7', () => {
    const operation: TransformOperation = { kind: 'translate', from: [10, 60], to: [10, 70] };
    expectWritten(areaOf('square', square([10, 60], 1, 16)), operation, 7);
  });
});

/** The zoom at which the box written of an area fills 1,000 pixels of the map plane */
function fillingZoom(area: Feature, operation: TransformOperation): number {
  const [west, south, east, north] = pixelEdges(computeBoundingBox(written(area, operation)), 0);
  return Math.log2(1_000 / Math.max(east - west, north - south));
}

describe('the frame of a round area of 4,096 positions, its candidates thinned', () => {
  const scenes: readonly [string, Point, number, TransformOperation][] = [
    ['resized by 1.5 about a center 15 degrees away', [13, 43], 1.5, FAR_RESIZE],
    ['resized by 2 about a center a degree away', [140.5, 36.2], 0.15, NEAR_RESIZE],
    [
      'scaled by 1.3 along the east about a center 30 degrees away',
      [10, 50],
      3,
      { kind: 'scale', center: [-20, 50], eastFactor: 1.3, northFactor: 1, sizeFactor: 1.2 },
    ],
    ['moved from 78 to 82', [0, 78], 2, { kind: 'translate', from: [0, 78], to: [0, 82] }],
  ];
  for (const [name, center, radius, operation] of scenes) {
    it(`is within a pixel of the box written where it fills the screen, ${name}`, () => {
      const area = areaOf('round', ring(center, radius, 4_096));
      const zoom = fillingZoom(area, operation);
      outward(area, operation, zoom).forEach((gap, k) => {
        // Never outside: the frame is the box of positions moved
        expect(gap, `edge ${k}`).toBeLessThanOrEqual(1e-6);
        expect(gap, `edge ${k}`).toBeGreaterThan(-1);
      });
    });
  }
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
 * An outline of positions with capes and bays filling a box of longitudes and latitudes: an
 * ellipse whose radius wanders at random
 */
function country(box: readonly [number, number, number, number], count: number, seed: number) {
  const random = randomOf(seed);
  const [x0, y0, x1, y1] = box;
  let radius = 0.9;
  return Array.from({ length: count }, (_, k): Point => {
    radius = Math.max(0.6, Math.min(1, radius + (random() - 0.5) * 0.04));
    const angle = (k / count) * 2 * Math.PI;
    return [
      (x0 + x1) / 2 + ((x1 - x0) / 2) * radius * Math.cos(angle),
      (y0 + y1) / 2 + ((y1 - y0) / 2) * radius * Math.sin(angle),
    ];
  });
}

/** An outline round on the ground whose radius wanders, with three capes a quarter out */
function capes([x, y]: Point, radius: number, count: number, seed: number): Point[] {
  const random = randomOf(seed);
  const shortening = Math.cos((y * Math.PI) / 180);
  const at = new Set(Array.from({ length: 3 }, () => Math.floor(random() * count)));
  let wander = 1;
  return Array.from({ length: count }, (_, k): Point => {
    wander = Math.max(0.5, Math.min(1.3, wander + (random() - 0.5) * 0.05));
    const out = radius * wander * (at.has(k) ? 1.25 : 1);
    const angle = (k / count) * 2 * Math.PI;
    return [x + (out * Math.cos(angle)) / shortening, y + out * Math.sin(angle)];
  });
}

describe('the frame of a shape as large as a country dragged a little', () => {
  const scenes: readonly [string, Point[], TransformOperation][] = [
    [
      'of 3,000 positions over 30 to 170 degrees east and 42 to 78 north, 0.01 degree east',
      country([30, 42, 170, 78], 3_000, 1),
      { kind: 'translate', from: [100, 60], to: [100.01, 60] },
    ],
    [
      'of 3,000 positions over 73 to 12 degrees west and 60 to 83.5 north, 0.01 degree east',
      country([-73, 60, -12, 83.5], 3_000, 2),
      { kind: 'translate', from: [-40, 72], to: [-39.99, 72] },
    ],
    [
      'of 4,000 positions with three capes, 92 degrees wide, 0.01 degree north-east',
      capes([20, 65], 15, 4_000, 5),
      { kind: 'translate', from: [20, 65], to: [20.01, 65.01] },
    ],
  ];
  for (const [name, positions, operation] of scenes) {
    it(`is within a pixel of the box written where it fills the screen, ${name}`, () => {
      const area = areaOf('country', positions);
      expectWritten(area, operation, fillingZoom(area, operation));
    });
  }
});

/** The longitudes of a box, west and east */
function longitudesOf(box: BoundingBoxCoords | null): number[] {
  if (!box) throw new Error('no box');
  return [box.bottomLeft[0], box.topRight[0]];
}

describe('the frame of a feature whose longitudes reach or pass the ±180 degree meridian', () => {
  const drag: TransformOperation = { kind: 'translate', from: [-100, 40], to: [-99.99, 40] };
  /** The frame of a feature during the drag */
  const frameOf = (feature: Feature) =>
    createFrameBoxes({
      sketches: {
        empty: false,
        drawnEditOf: (id) => (id === feature.id ? { transform: drag } : null),
      },
      fieldsOf: builtInFields,
      isFeatureLocked: () => false,
      featureOf: (id) => (id === feature.id ? feature : undefined),
    })([feature]).boxOf(feature);

  it('is the box written for parts split at the meridian, from -180 to 180', () => {
    const square = (x0: number, y0: number, x1: number, y1: number): Point[] => [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ];
    const parts = [
      square(-125, 25, -66, 49),
      square(-168, 54, -140, 71),
      square(172, 51, 180, 53),
      square(-180, 51, -170, 53),
    ];
    const feature = {
      ...areaOf('split', [[0, 0]]),
      type: 'MultiPolygon',
      geometry: { type: 'MultiPolygon', coordinates: parts.map((ring) => [ring]) },
    } as unknown as Feature;
    const flat = parts.flat();
    const at = movedFeatures(
      drag,
      Float64Array.from(flat.flat()),
      Int32Array.of(0, flat.length),
      null,
    );
    let k = 0;
    const coordinates = parts.map((ring) => [
      ring.map(() => {
        k++;
        return [at[2 * k - 2], at[2 * k - 1]];
      }),
    ]);
    const after = computeBoundingBox({
      ...feature,
      geometry: { type: 'MultiPolygon', coordinates },
    } as Feature);
    expect(longitudesOf(computeBoundingBox(feature))).toEqual([-180, 180]);
    const during = longitudesOf(frameOf(feature));
    longitudesOf(after).forEach((edge, i) => {
      expect(during[i], `edge ${i}`).toBeCloseTo(edge, 9);
    });
  });

  it('is the box written for an area held past 180 degrees, its longitudes kept', () => {
    const area = areaOf('past', [
      [179.5, 10],
      [180.5, 10],
      [180.5, 11],
      [179.5, 11],
    ]);
    const after = longitudesOf(computeBoundingBox(written(area, drag)));
    const during = longitudesOf(frameOf(area));
    expect(after[1]).toBeGreaterThan(180);
    after.forEach((edge, i) => {
      expect(during[i], `edge ${i}`).toBeCloseTo(edge, 9);
    });
  });
});
