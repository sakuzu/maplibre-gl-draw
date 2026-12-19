// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the frames of features a `transform` sketch moves without turning them: a scaling
 * along the east alone about a center far to the west, whose axes lean against the meridians where
 * the features lie, so that the corners of their boxes moved make a quad that slants. The frame of
 * an area is the level box of the area as it is drawn, as the box of the area once written is
 * level, and so is the box of all of them; the turned box of an image, which leans by
 * its field of angle, is made again from the image moved (its position moved as one that keeps
 * its shape, its size times `sizeFactor`), as it is written. Under a rotation, the frames of the
 * areas are the quads of the corners moved; under a scaling over a rotation, the frame of an area
 * is the level box of the area as it is drawn (change 202), and the box of all of them is the level
 * box around their frames, which holds them all.
 *
 * Shapes with no position at the corners of their boxes (a diamond, a triangle, a ring of many
 * positions), in the scenes where the corners of their boxes moved swing outward (user decision 20
 * of the design of the drawing of many features moved): a move on the globe at zoom 1.5, and
 * scalings on the flat map. The frame of each, and the box of all of them, is the box written
 * within a pixel of the map plane at the zoom of the scene.
 */

import { describe, expect, it } from 'vitest';
import { drawPropertyKey } from '../../shared/properties.js';
import type { Feature, TransformOperation } from '../../store/types.js';
import { builtInFields } from '../../test-utils.js';
import {
  type BoundingBoxCoords,
  computeBoundingBox,
  computeCombinedBoundingBox,
} from '../ui/selection-ui/index.js';
import { movedFeatures } from './drawn-inverse.js';
import { createFrameReading } from './frame-boxes.js';

/** A feature of the document */
function featureOf(id: string, type: string, geometry: Feature['geometry'], properties = {}) {
  return {
    id,
    type,
    geometry,
    layerId: 'layer',
    groupId: undefined,
    visible: true,
    locked: false,
    properties,
    style: {},
  } as unknown as Feature;
}

/** A rectangle: the corners of its box are its positions */
const AREA = featureOf('area', 'Polygon', {
  type: 'Polygon',
  coordinates: [
    [
      [10, 50],
      [11.4, 50],
      [11.4, 50.8],
      [10, 50.8],
      [10, 50],
    ],
  ],
});
const IMAGE = featureOf(
  'image',
  'Image',
  { type: 'Point', coordinates: [12, 51] },
  {
    'maplibre-gl-draw:imageWidth': 40,
    'maplibre-gl-draw:imageHeight': 20,
    'maplibre-gl-draw:createdZoom': 6,
    'maplibre-gl-draw:rotation': 20,
  },
);
/** A circle, which keeps its shape */
const CIRCLE = featureOf(
  'circle',
  'Circle',
  { type: 'Point', coordinates: [11.8, 50.2] },
  { [drawPropertyKey('radiusMeters')]: 10_000 },
);
const FEATURES = new Map([AREA, IMAGE, CIRCLE].map((feature) => [feature.id, feature]));

/**
 * A scaling along the east about a center 30 degrees west: no turn (an image, which keeps its
 * shape, is moved by `sizeFactor` along both axes)
 */
const SCALING: TransformOperation = {
  kind: 'scale',
  center: [-20, 50],
  eastFactor: 1.3,
  northFactor: 1,
  sizeFactor: 1.2,
};
/** A rotation about the same center */
const ROTATION: TransformOperation = {
  kind: 'rotate',
  center: [-20, 50],
  counterclockwiseDegrees: 10,
};

/** The boxes of the frames of the two features moved by one sketch of an operation */
function framesUnder(
  operation: TransformOperation,
  under?: TransformOperation[],
  list: readonly Feature[] = [AREA, IMAGE],
) {
  const frameBoxes = createFrameReading({
    sketches: {
      empty: false,
      drawnEditOf: (id) => (FEATURES.has(id) ? { transform: operation, under } : null),
    },
    fieldsOf: builtInFields,
    isFeatureLocked: () => false,
    featureOf: (id) => FEATURES.get(id),
  }).frameBoxes;
  return frameBoxes(list);
}

/**
 * The corners and the center of a box moved by an operation, as the positions of a feature that
 * keeps its shape when `uniform` (an image: a scaling moves it by `sizeFactor`)
 */
function moved(operation: TransformOperation, box: BoundingBoxCoords, uniform = false): number[] {
  const points = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft, box.center].flat();
  const starts = new Int32Array([0, 5]);
  const keeps = uniform ? new Uint8Array([1]) : null;
  return [...movedFeatures(operation, Float64Array.from(points), starts, keeps)];
}

/** The corners and the center of a box, one pair after the other */
function pointsOf(box: BoundingBoxCoords | null): number[] {
  if (!box) throw new Error('no box');
  return [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft, box.center].flat();
}

/** Whether a box is level */
function level(box: BoundingBoxCoords | null): boolean {
  if (!box) throw new Error('no box');
  return (
    box.topLeft[1] === box.topRight[1] &&
    box.bottomLeft[1] === box.bottomRight[1] &&
    box.topLeft[0] === box.bottomLeft[0] &&
    box.topRight[0] === box.bottomRight[0]
  );
}

/** The level box of an area once written: that of its positions moved */
function writtenBox(operation: TransformOperation, area = AREA): number[] {
  const ring = (area.geometry as GeoJSON.Polygon).coordinates[0];
  const at = movedFeatures(
    operation,
    Float64Array.from(ring.flat()),
    new Int32Array([0, ring.length]),
    null,
  );
  const coordinates = [Array.from({ length: ring.length }, (_, i) => [at[2 * i], at[2 * i + 1]])];
  const written = { ...area, geometry: { type: 'Polygon', coordinates } } as Feature;
  return pointsOf(computeBoundingBox(written));
}

/** Expects numbers within 1e-9 degrees of others */
function expectNear(actual: number[], expected: number[]): void {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, i) => {
    expect(Math.abs(value - expected[i]), `at ${i}`).toBeLessThan(1e-9);
  });
}

describe('the boxes of the frames of features moved by a sketch that does not turn them', () => {
  it('frame an area by the level box around its corners moved, and the box of both so', () => {
    const area = computeBoundingBox(AREA) as BoundingBoxCoords;
    const quad = moved(SCALING, area);
    // The corners moved slant: the top of the quad is not level
    expect(Math.abs(quad[1] - quad[3])).toBeGreaterThan(1e-3);
    const frames = framesUnder(SCALING);
    const frame = frames.boxOf(AREA);
    expect(level(frame)).toBe(true);
    // The box around the corners moved is the box of the area once written (its corners are the
    // corners of its box)
    expectNear(pointsOf(frame), writtenBox(SCALING));
    // The box of both features is level too, around the box of both moved
    expect(level(frames.wholeOf([AREA, IMAGE]))).toBe(true);
  });

  it('frame a turned image by the box of the image written, as it keeps its shape', () => {
    const image = computeBoundingBox(IMAGE) as BoundingBoxCoords;
    expect(level(image)).toBe(false);
    // The image written: its position moved as one that keeps its shape, its size times
    // `sizeFactor`
    const at = (IMAGE.geometry as GeoJSON.Point).coordinates;
    const position = moved(SCALING, { ...boxOfPoints([...at, ...at, ...at, ...at, ...at]) }, true);
    const properties = { ...IMAGE.properties, [drawPropertyKey('scale')]: 1.2 };
    const written = {
      ...IMAGE,
      geometry: { type: 'Point', coordinates: position.slice(0, 2) },
      properties,
    } as Feature;
    const frame = framesUnder(SCALING).boxOf(IMAGE);
    expect(level(frame)).toBe(false);
    expectNear(pointsOf(frame), pointsOf(computeBoundingBox(written)));
  });

  it('frame an area by the level box written when a scaling is over the operation that turns', () => {
    const list = [AREA, IMAGE, CIRCLE];
    const frames = framesUnder(SCALING, [ROTATION], list);
    const box = frames.boxOf(AREA);
    expect(level(box)).toBe(true);
    expectNear(pointsOf(box), writtenBox(SCALING, writtenArea(AREA, ROTATION)));
    // The box of all of them, the scaling last, is the level box around their frames moved: it
    // holds every frame, those of the image and the circle the scaling moves by `sizeFactor` too
    const whole = frames.wholeOf(list);
    expect(level(whole)).toBe(true);
    // Level, it offers its resize handles, as the box of many features does
    expect(frames.wholeTurns(list)).toBe(false);
    const [west, north] = (whole as BoundingBoxCoords).topLeft;
    const [east, south] = (whole as BoundingBoxCoords).bottomRight;
    for (const feature of list) {
      const frame = pointsOf(frames.boxOf(feature)).slice(0, 8);
      for (let i = 0; i < 8; i += 2) {
        expect(frame[i], `${feature.id} x`).toBeGreaterThanOrEqual(west - 1e-9);
        expect(frame[i], `${feature.id} x`).toBeLessThanOrEqual(east + 1e-9);
        expect(frame[i + 1], `${feature.id} y`).toBeGreaterThanOrEqual(south - 1e-9);
        expect(frame[i + 1], `${feature.id} y`).toBeLessThanOrEqual(north + 1e-9);
      }
    }
  });

  it('frame an area by its corners moved under a rotation', () => {
    const area = computeBoundingBox(AREA) as BoundingBoxCoords;
    const box = framesUnder(ROTATION).boxOf(AREA);
    expect(level(box)).toBe(false);
    expectNear(pointsOf(box), moved(ROTATION, area));
  });
});

/** A box of five points, one pair after the other */
function boxOfPoints(points: number[]): BoundingBoxCoords {
  const at = (i: number): [number, number] => [points[2 * i], points[2 * i + 1]];
  return { topLeft: at(0), topRight: at(1), bottomRight: at(2), bottomLeft: at(3), center: at(4) };
}

type Point = [number, number];

/** A diamond, a triangle and a ring of 64 positions, in the box of a center and a half size */
function shapesIn([x, y]: Point, half: number): Feature[] {
  const ring = Array.from({ length: 64 }, (_, k): Point => {
    const angle = (k / 64) * 2 * Math.PI + 0.3;
    return [x + half * Math.cos(angle), y + half * Math.sin(angle)];
  });
  return [
    [
      [x, y - half],
      [x + half, y],
      [x, y + half],
      [x - half, y],
    ],
    [
      [x - half, y - half],
      [x + half, y - half],
      [x, y + half],
    ],
    ring,
  ].map((positions, i) =>
    featureOf(`shape-${i}`, 'Polygon', {
      type: 'Polygon',
      coordinates: [[...positions, positions[0]]],
    }),
  );
}

/** An area as the write writes it: its positions moved */
function writtenArea(feature: Feature, operation: TransformOperation): Feature {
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

/** The side of the scene of the move on the globe, in degrees: 28 pixels at zoom 1.5 */
const UNIT = (28 * 360) / (512 * 2 ** 1.5);

/** The scenes: an operation, the center and the half size of the shapes, the zoom measured at */
const SCENES: readonly {
  name: string;
  operation: TransformOperation;
  center: Point;
  half: number;
  zoom: number;
}[] = [
  {
    name: 'a move on the globe at zoom 1.5',
    operation: {
      kind: 'translate',
      from: [-3 * UNIT, 20 - 0.8 * UNIT],
      to: [-1.5 * UNIT, 20 + 0.2 * UNIT],
    },
    center: [-3 * UNIT, 20],
    half: 2 * UNIT,
    zoom: 1.5,
  },
  {
    name: 'a resize by 1.5 of shapes of 3 degrees at zoom 5',
    operation: {
      kind: 'scale',
      center: [0, 35],
      eastFactor: 1.5,
      northFactor: 1.5,
      sizeFactor: 1.5,
    },
    center: [13, 43],
    half: 1.5,
    zoom: 5,
  },
  {
    name: 'a resize by 2 of shapes of 0.3 degrees at zoom 8',
    operation: {
      kind: 'scale',
      center: [139.5, 35.5],
      eastFactor: 2,
      northFactor: 2,
      sizeFactor: 2,
    },
    center: [140.5, 36.2],
    half: 0.15,
    zoom: 8,
  },
  {
    name: 'a scaling by 1.3 along the east of shapes of 6 degrees at zoom 4',
    operation: SCALING,
    center: [10, 50],
    half: 3,
    zoom: 4,
  },
];

describe('the frames of shapes with no position at the corners of their boxes', () => {
  for (const { name, operation, center, half, zoom } of SCENES) {
    it(`are the boxes written under ${name}, and so is the box of all of them`, () => {
      const shapes = shapesIn(center, half);
      const byId = new Map(shapes.map((shape) => [shape.id, shape]));
      const frames = createFrameReading({
        sketches: {
          empty: false,
          drawnEditOf: (id) => (byId.has(id) ? { transform: operation } : null),
        },
        fieldsOf: builtInFields,
        isFeatureLocked: () => false,
        featureOf: (id) => byId.get(id),
      }).frameBoxes(shapes);
      const written = shapes.map((shape) => writtenArea(shape, operation));
      shapes.forEach((shape, i) => {
        const frame = pixelEdges(frames.boxOf(shape), zoom);
        const after = pixelEdges(computeBoundingBox(written[i]), zoom);
        frame.forEach((edge, k) => {
          expect(Math.abs(edge - after[k]), `${shape.id} edge ${k}`).toBeLessThan(1);
        });
      });
      const whole = pixelEdges(frames.wholeOf(shapes), zoom);
      const after = pixelEdges(computeCombinedBoundingBox(written), zoom);
      whole.forEach((edge, k) => {
        expect(Math.abs(edge - after[k]), `whole edge ${k}`).toBeLessThan(1);
      });
    });
  }
});

describe('the box of shapes with no position at the corners of their boxes, turned after a scaling', () => {
  it('is the box written by the scaling, its corners moved by the rotation', () => {
    const shapes = shapesIn([10, 50], 3);
    const byId = new Map(shapes.map((shape) => [shape.id, shape]));
    const frames = createFrameReading({
      sketches: {
        empty: false,
        drawnEditOf: (id) => (byId.has(id) ? { transform: ROTATION, under: [SCALING] } : null),
      },
      fieldsOf: builtInFields,
      isFeatureLocked: () => false,
      featureOf: (id) => byId.get(id),
    }).frameBoxes(shapes);
    // Up to the scaling, the level box around the shapes as the scaling writes them (within a
    // pixel at zoom 4: a position next to an extreme one of the ring may become extreme)
    const scaled = computeCombinedBoundingBox(shapes.map((shape) => writtenArea(shape, SCALING)));
    if (!scaled) throw new Error('no box');
    const whole = pointsOf(frames.wholeOf(shapes));
    const expected = moved(ROTATION, scaled);
    for (let i = 0; i < whole.length; i += 2) {
      const [x, y] = pixelOf(whole[i], whole[i + 1], 4);
      const [ex, ey] = pixelOf(expected[i], expected[i + 1], 4);
      expect(Math.hypot(x - ex, y - ey), `point ${i / 2}`).toBeLessThan(1);
    }
  });
});
