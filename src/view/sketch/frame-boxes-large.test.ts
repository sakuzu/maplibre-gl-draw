// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of features as large as a country or a continent that a `transform` sketch moves
 * without turning them (user decision 24 of the design of the drawing of many features moved): a
 * scaling or a long move leans the parts of such a shape apart, so the lean read at a few places
 * of its hull misses the vertex that becomes extreme, and a long move north or south bends a long
 * side of its hull past the positions just inside it. The frame of a shape whose box is at least
 * `LARGE_SIZE` long is the level box around the positions of its simplified outline, all moved,
 * and is the box written once the move is written, within a pixel of the map plane at the zoom
 * where that box fills 1,000 pixels. Through the hull, these frames fell inside the box written by
 * 22 to 247 pixels.
 *
 * The simplified outline is built once, of at most `MOST_POSITIONS` positions, its westmost,
 * eastmost, southmost and northmost positions kept; a move moves those, whatever the number of the
 * positions of the shape. A move that takes a pole near the shape (a position it takes to a pole
 * within the reach of the hull of the shape) moves all of its positions: through the outline, the
 * scalings that carry a shape over a pole fell inside the box written by 10 to 94 pixels.
 *
 * The outlines a sketch moves are at most `MOST_OUTLINE_POSITIONS` positions in all, those of the
 * box of a selection of many features it moves taken first: 200 outlines of countries scaled
 * together move some 16,000 positions, not 59,000, simplified again to one tolerance, and each
 * frame and the box of them all are the boxes written within a pixel where the box of all fills
 * 1,000 pixels (through a tolerance doubled for each outline, a frame fell 2.4 pixels inside).
 */

import { describe, expect, it, vi } from 'vitest';
import type { Feature, TransformOperation } from '../../store/types.js';
import { builtInFields } from '../../test-utils.js';
import { type BoundingBoxCoords, computeBoundingBox } from '../ui/selection-ui/index.js';
import { isOutline } from './convex-hull.js';
import { movedFeatures } from './drawn-inverse.js';
import { createFrameBoxes } from './frame-boxes.js';
import {
  LARGE_SIZE,
  MOST_OUTLINE_POSITIONS,
  MOST_POSITIONS,
  shapeOfCoordinates,
  sizeOfBox,
} from './simplified-outline.js';

/** The positions the built-in computation has moved */
const positionsMoved = vi.hoisted(() => ({ count: 0 }));

vi.mock('../../shared/math/enu-transform.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../shared/math/enu-transform.js')>();
  return {
    ...original,
    applyBuiltInTransform: (
      ...args: Parameters<typeof original.applyBuiltInTransform>
    ): ReturnType<typeof original.applyBuiltInTransform> => {
      const [, input] = args;
      positionsMoved.count += input.coordinates.length / input.valuesPerPosition;
      return original.applyBuiltInTransform(...args);
    },
    movedFromEarthCentred: (
      ...args: Parameters<typeof original.movedFromEarthCentred>
    ): ReturnType<typeof original.movedFromEarthCentred> => {
      positionsMoved.count += args[4];
      return original.movedFromEarthCentred(...args);
    },
  };
});

type Point = [number, number];

/** An area of the document of one part or more, each ring closed */
function areaOf(id: string, parts: readonly (readonly Point[])[]): Feature {
  const rings = parts.map((positions) => [[...positions, positions[0]]]);
  const geometry =
    rings.length === 1
      ? { type: 'Polygon', coordinates: rings[0] }
      : { type: 'MultiPolygon', coordinates: rings };
  return {
    id,
    type: geometry.type,
    geometry,
    layerId: 'layer',
    groupId: undefined,
    visible: true,
    locked: false,
    properties: {},
    style: {},
  } as unknown as Feature;
}

/** The box written of an area moved: the box of its positions moved */
function writtenBox(feature: Feature, operation: TransformOperation): BoundingBoxCoords {
  const geometry = feature.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
  const rings = (
    geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
  ).flat();
  const flat = rings.flat();
  const at = movedFeatures(
    operation,
    Float64Array.from(flat.flat()),
    Int32Array.of(0, flat.length),
    null,
  );
  const coordinates = [[flat.map((_, i) => [at[2 * i], at[2 * i + 1]])]];
  return computeBoundingBox({
    ...feature,
    type: 'Polygon',
    geometry: { type: 'Polygon', coordinates: coordinates[0] },
  } as Feature) as BoundingBoxCoords;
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

/** The frame of an area moved by a sketch */
function frameOf(area: Feature, operation: TransformOperation): BoundingBoxCoords | null {
  return createFrameBoxes({
    sketches: {
      empty: false,
      drawnEditOf: (id) => (id === area.id ? { transform: operation } : null),
    },
    fieldsOf: builtInFields,
    isFeatureLocked: () => false,
    featureOf: (id) => (id === area.id ? area : undefined),
  })([area]).boxOf(area);
}

/**
 * Expects the frame of an area within a pixel of the box written, inward and outward, at the zoom
 * where the box written fills 1,000 pixels
 */
function expectWritten(area: Feature, operation: TransformOperation): void {
  const after = writtenBox(area, operation);
  const [west, south, east, north] = pixelEdges(after, 0);
  const zoom = Math.log2(1_000 / Math.max(east - west, north - south));
  const frame = pixelEdges(frameOf(area, operation), zoom);
  const written = pixelEdges(after, zoom);
  frame.forEach((edge, k) => {
    expect(Math.abs(edge - written[k]), `edge ${k}`).toBeLessThan(1);
  });
}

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

/** The box of positions, `[minX, minY, maxX, maxY]` */
function boxOfPositions(positions: readonly Point[]): [number, number, number, number] {
  const xs = positions.map((position) => position[0]);
  const ys = positions.map((position) => position[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** A resize about a center */
function resize(center: Point, factor: number): TransformOperation {
  return { kind: 'scale', center, eastFactor: factor, northFactor: factor, sizeFactor: factor };
}

/** The outline of Russia's size, of 3,000 positions */
const RUSSIA = country([30, 42, 170, 78], 3_000, 3);
const RUSSIA_BOX = boxOfPositions(RUSSIA);

/** Nine parts spread over the world, each an outline of 300 positions */
function world(seed: number): Point[][] {
  const boxes: [number, number, number, number][] = [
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
  return boxes.map((box, k) => country(box, 300, seed * 10 + k));
}

describe('the frame of a shape as large as a country or a continent', () => {
  const blob = country([-40, 0, 75, 50], 3_000, 1);
  const blobBox = boxOfPositions(blob);
  const scenes: readonly [string, Point[][], TransformOperation][] = [
    [
      'of Russia’s size resized by 1.5 about its south-east corner (140 pixels inside through the hull)',
      [RUSSIA],
      resize([RUSSIA_BOX[2], RUSSIA_BOX[1]], 1.5),
    ],
    [
      'of Russia’s size resized by 1.5 about its south-west corner (38 pixels inside)',
      [RUSSIA],
      resize([RUSSIA_BOX[0], RUSSIA_BOX[1]], 1.5),
    ],
    [
      'of Africa’s size dragged 39 degrees north (27 pixels inside)',
      [country([-18, -35, 52, 37], 3_000, 3)],
      { kind: 'translate', from: [17, 1], to: [0.8, 40.1] },
    ],
    [
      'of China’s size dragged 24 degrees north (19 pixels inside)',
      [country([73, 18, 135, 54], 3_000, 3)],
      { kind: 'translate', from: [104, 36], to: [102.8, 60] },
    ],
    [
      'of 115 by 50 degrees resized by 1.8 about its south-east corner (22 pixels inside)',
      [blob],
      resize([blobBox[2], blobBox[1]], 1.8),
    ],
    [
      'of nine parts over the world dragged 21 degrees south (46 pixels inside)',
      world(1),
      { kind: 'translate', from: [0, 0], to: [-15, -21] },
    ],
    [
      'of nine parts over the world dragged 24 degrees north (247 pixels inside)',
      world(6),
      { kind: 'translate', from: [0, 0], to: [10, 24] },
    ],
  ];
  for (const [name, parts, operation] of scenes) {
    it(`is within a pixel of the box written where it fills 1,000 pixels: ${name}`, () => {
      expectWritten(areaOf('large', parts), operation);
    });
  }
});

describe('the simplified outline of a large shape', () => {
  it('is of at most 512 positions, its extremes among them, and a move moves those alone', () => {
    const shape = shapeOfCoordinates([[...RUSSIA, RUSSIA[0]]]);
    if (!shape || !isOutline(shape)) throw new Error('no outline');
    expect(shape.count).toBeLessThanOrEqual(MOST_POSITIONS);
    const box = boxOfPositions(
      Array.from({ length: shape.count }, (_, i) => [shape.points[2 * i], shape.points[2 * i + 1]]),
    );
    expect(box).toEqual(RUSSIA_BOX);
    positionsMoved.count = 0;
    frameOf(areaOf('large', [RUSSIA]), { kind: 'translate', from: [100, 60], to: [105, 50] });
    expect(positionsMoved.count).toBeLessThanOrEqual(MOST_POSITIONS);
  });

  it('moves all of the positions of the shape under a move that takes a pole near it', () => {
    positionsMoved.count = 0;
    frameOf(areaOf('large', [RUSSIA]), resize([100, 60], 1.2));
    expect(positionsMoved.count).toBe(RUSSIA.length + 1);
  });

  it('is of at most 512 positions for 2,000 small parts over the world, its extremes among them', () => {
    const random = randomOf(7);
    const parts = Array.from({ length: 2_000 }, () => {
      const x = -170 + random() * 340;
      const y = -60 + random() * 120;
      return [
        [x, y],
        [x + 0.1, y],
        [x + 0.1, y + 0.1],
        [x, y + 0.1],
        [x, y],
      ];
    });
    const shape = shapeOfCoordinates(parts.map((ring) => [ring]));
    if (!shape || !isOutline(shape)) throw new Error('no outline');
    expect(shape.count).toBeLessThanOrEqual(MOST_POSITIONS);
    const xs = Array.from({ length: shape.count }, (_, i) => shape.points[2 * i]);
    const ys = Array.from({ length: shape.count }, (_, i) => shape.points[2 * i + 1]);
    expect([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]).toEqual([
      ...shape.box,
    ]);
  });

  it('is not built for a shape below the size, which keeps its hull', () => {
    const small = country([10, 40, 10 + LARGE_SIZE * 0.9, 43], 3_000, 1);
    const [minX, minY, maxX, maxY] = boxOfPositions(small);
    expect(sizeOfBox(minX, minY, maxX, maxY)).toBeLessThan(LARGE_SIZE);
    const shape = shapeOfCoordinates([[...small, small[0]]]);
    expect(shape && isOutline(shape)).toBe(false);
  });
});

describe('the frame of a large shape a scaling carries over a pole', () => {
  const russia = country([30, 42, 170, 78], 3_000, 1);
  const russiaBox = boxOfPositions(russia);
  const canada = country([-140, 42, -55, 75], 3_000, 1);
  const canadaBox = boxOfPositions(canada);
  const scenes: readonly [string, Point[], TransformOperation][] = [
    [
      'of Russia’s size resized by 2.5 about its south-west corner (94 pixels inside through the outline)',
      russia,
      resize([russiaBox[0], russiaBox[1]], 2.5),
    ],
    [
      'of Canada’s size resized by 3 about its south-west corner (48 pixels inside)',
      canada,
      resize([canadaBox[0], canadaBox[1]], 3),
    ],
    [
      'of Russia’s size resized by 3 about its south-east corner (11 pixels inside)',
      russia,
      resize([russiaBox[2], russiaBox[1]], 3),
    ],
  ];
  for (const [name, positions, operation] of scenes) {
    it(`is within a pixel of the box written where it fills 1,000 pixels: ${name}`, () => {
      expectWritten(areaOf('large', [positions]), operation);
    });
  }
});

describe('the frames of 200 outlines of countries scaled together', () => {
  const random = randomOf(1);
  const areas = Array.from({ length: 200 }, (_, k) => {
    const w = 10 + random() * 40;
    const h = 5 + random() * 20;
    const x = -170 + random() * (340 - w);
    const y = -60 + random() * (120 - h);
    return areaOf(`area ${k}`, [country([x, y, x + w, y + h], 3_000, k + 1)]);
  });
  const byId = new Map(areas.map((area) => [area.id, area]));
  const operation = resize([0, 0], 1.17);
  const readerOf = () =>
    createFrameBoxes({
      sketches: { empty: false, drawnEditOf: () => ({ transform: operation }) },
      fieldsOf: builtInFields,
      isFeatureLocked: () => false,
      featureOf: (id) => byId.get(id),
    });
  // The boxes written, and the number of pixels of the map plane at zoom 0 that are one where the
  // box of them all fills 1,000 pixels
  const written = areas.map((area) => pixelEdges(writtenBox(area, operation), 0));
  const after = [
    Math.min(...written.map((edges) => edges[0])),
    Math.min(...written.map((edges) => edges[1])),
    Math.max(...written.map((edges) => edges[2])),
    Math.max(...written.map((edges) => edges[3])),
  ];
  const scale = 1_000 / Math.max(after[2] - after[0], after[3] - after[1]);

  it('move at most the positions of a sketch, and each frame and the box of all are written', () => {
    const read = readerOf();
    read(areas);
    positionsMoved.count = 0;
    const frames = read(areas);
    const whole = frames.wholeOf(areas);
    expect(positionsMoved.count).toBeLessThanOrEqual(MOST_OUTLINE_POSITIONS);
    // The budget is used, not a share of it
    expect(positionsMoved.count).toBeGreaterThan(MOST_OUTLINE_POSITIONS * 0.9);
    pixelEdges(whole, 0).forEach((edge, k) => {
      expect(Math.abs(edge - after[k]) * scale, `edge ${k}`).toBeLessThan(1);
    });
    areas.forEach((area, i) => {
      pixelEdges(frames.boxOf(area), 0).forEach((edge, k) => {
        expect(Math.abs(edge - written[i][k]) * scale, `${area.id}, edge ${k}`).toBeLessThan(1);
      });
    });
  });

  it('leave the positions a sketch moves for the box of many features to it', () => {
    const read = readerOf();
    read(areas);
    positionsMoved.count = 0;
    read(areas, undefined, new Map([[operation, 4_000]]));
    expect(positionsMoved.count).toBeLessThanOrEqual(MOST_OUTLINE_POSITIONS - 4_000);
    expect(positionsMoved.count).toBeGreaterThan((MOST_OUTLINE_POSITIONS - 4_000) * 0.9);
  });
});
