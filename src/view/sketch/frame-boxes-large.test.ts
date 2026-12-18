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
 * The simplified outline is built once, to a tolerance of the size of the shape, its westmost,
 * eastmost, southmost and northmost positions kept; a move moves those, whatever the number of the
 * positions of the shape. A shape of many parts along its hull (a country with hundreds of
 * islands) keeps them at that tolerance: capped at 512 positions, the outlines of those scenes fell
 * inside by 2.9 to 11 pixels. The positions just inside a long side of the hull, which a long drag
 * north bends out, are kept (the band): without them, the drags of the band scenes fall inside by
 * 14 pixels. A move that takes a pole near the shape (a position it takes to a pole within the
 * reach of the hull of the shape) moves all of its positions: through the outline, the scalings
 * that carry a shape over a pole fell inside the box written by 10 to 94 pixels.
 *
 * The outlines a sketch moves are at most `MOST_OUTLINE_POSITIONS` positions in all, those of the
 * box of a selection of many features it moves fitted with those of the features beside it, to one
 * tolerance (the box fitted first left a large feature beside it a few positions, 10 pixels inside
 * where the selection fills 1,000 pixels; the features beside it fitted on their own moved up to
 * 25,409 positions with the box): 200 outlines of countries scaled together move some 16,000
 * positions, not 59,000, simplified again to one tolerance, and each frame and the box of them all
 * are the boxes written within a pixel where the box of all fills 1,000 pixels (through a tolerance
 * doubled for each outline, a frame fell 2.4 pixels inside).
 */

import { describe, expect, it, vi } from 'vitest';
import type { Feature, TransformOperation } from '../../store/types.js';
import { builtInFields } from '../../test-utils.js';
import type { ManySelection } from '../ui/bulk-selection.js';
import { ReadBoxes } from '../ui/bulk-selection-held.js';
import { HullRows } from '../ui/bulk-selection-hull.js';
import { movedSelection } from '../ui/bulk-selection-moved.js';
import { type BoundingBoxCoords, computeBoundingBox } from '../ui/selection-ui/index.js';
import { type FrameShape, isOutline } from './convex-hull.js';
import { movedFeatures } from './drawn-inverse.js';
import { createFrameReading } from './frame-boxes.js';
import {
  LARGE_SIZE,
  MOST_OUTLINE_POSITIONS,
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
  return createFrameReading({
    sketches: {
      empty: false,
      drawnEditOf: (id) => (id === area.id ? { transform: operation } : null),
    },
    fieldsOf: builtInFields,
    isFeatureLocked: () => false,
    featureOf: (id) => (id === area.id ? area : undefined),
  })
    .frameBoxes([area])
    .boxOf(area);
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

/** Islands of 12 positions each in a box, of 0.2 to 1.2 times `size` across */
function islands(
  box: readonly [number, number, number, number],
  count: number,
  seed: number,
  size: number,
): Point[][] {
  const random = randomOf(seed);
  const [x0, y0, x1, y1] = box;
  return Array.from({ length: count }, () => {
    const x = x0 + random() * (x1 - x0);
    const y = y0 + random() * (y1 - y0);
    const s = size * (0.2 + random());
    return Array.from({ length: 12 }, (_, k): Point => {
      const angle = (k / 12) * 2 * Math.PI;
      const east = x + s * Math.cos(angle) * (0.6 + 0.4 * random());
      return [east, y + s * Math.sin(angle) * (0.6 + 0.4 * random())];
    });
  });
}

/** A drag from the middle of the box of positions, some degrees north */
function dragNorth(parts: readonly Point[][], degrees: number): TransformOperation {
  const [x0, y0, x1, y1] = boxOfPositions(parts.flat());
  const from: Point = [(x0 + x1) / 2, (y0 + y1) / 2];
  return { kind: 'translate', from, to: [from[0], from[1] + degrees] };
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

describe('the frame of a large shape of many parts along its hull', () => {
  const mainland = country([-140, 42, -55, 75], 3_000, 2);
  const [, south, east] = boxOfPositions(mainland);
  const scenes: readonly [string, Point[][], TransformOperation][] = [
    [
      'of Canada’s size with 600 islands resized by 0.5 about its south-east corner (11 pixels inside at 512 positions)',
      [mainland, ...islands([-120, 68, -65, 82], 600, 3, 0.8)],
      resize([east, south], 0.5),
    ],
    [
      'of 1,000 islands of Indonesia’s size dragged 40 degrees north (2.9 pixels inside)',
      islands([95, -11, 141, 6], 1_000, 11, 0.5),
      dragNorth(islands([95, -11, 141, 6], 1_000, 11, 0.5), 40),
    ],
  ];
  for (const [name, parts, operation] of scenes) {
    it(`is within a pixel of the box written where it fills 1,000 pixels: ${name}`, () => {
      expectWritten(areaOf('large', parts), operation);
    });
  }
});

describe('the frame of a large shape dragged far north with no pole near it', () => {
  const scenes: readonly [string, Point[]][] = [
    [
      'of the USA’s size dragged 25 degrees north (14 pixels inside without the band)',
      country([-125, 25, -66, 49], 3_000, 3),
    ],
    [
      'of 17 by 14 degrees dragged 40 degrees north (14 pixels inside)',
      country([129, 31, 146, 45], 3_000, 3),
    ],
  ];
  const degrees = [25, 40];
  scenes.forEach(([name, positions], k) => {
    it(`holds the positions just inside its hull and is within a pixel: ${name}`, () => {
      const area = areaOf('large', [positions]);
      const operation = dragNorth([positions], degrees[k]);
      positionsMoved.count = 0;
      frameOf(area, operation);
      // The outline moved, not all of the positions
      expect(positionsMoved.count).toBeLessThan(positions.length / 4);
      expectWritten(area, operation);
    });
  });
});

describe('the simplified outline of a large shape', () => {
  it('is of fewer positions than the shape, its extremes among them, and a move moves those alone', () => {
    const shape = shapeOfCoordinates([[...RUSSIA, RUSSIA[0]]]);
    if (!shape || !isOutline(shape)) throw new Error('no outline');
    expect(shape.count).toBeLessThan(RUSSIA.length / 4);
    const box = boxOfPositions(
      Array.from({ length: shape.count }, (_, i) => [shape.points[2 * i], shape.points[2 * i + 1]]),
    );
    expect(box).toEqual(RUSSIA_BOX);
    positionsMoved.count = 0;
    frameOf(areaOf('large', [RUSSIA]), { kind: 'translate', from: [100, 60], to: [105, 50] });
    expect(positionsMoved.count).toBe(shape.count);
  });

  it('moves all of the positions of the shape under a move that takes a pole near it', () => {
    positionsMoved.count = 0;
    frameOf(areaOf('large', [RUSSIA]), resize([100, 60], 1.2));
    expect(positionsMoved.count).toBe(RUSSIA.length + 1);
  });

  it('is within the positions of a sketch for 2,000 small parts over the world, with its extremes', () => {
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
    expect(shape.count).toBeLessThanOrEqual(MOST_OUTLINE_POSITIONS);
    const xs = Array.from({ length: shape.count }, (_, i) => shape.points[2 * i]);
    const ys = Array.from({ length: shape.count }, (_, i) => shape.points[2 * i + 1]);
    expect([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]).toEqual([
      ...shape.box,
    ]);
  });

  it('keeps one position of an island within the tolerance', () => {
    const mainland = country([-140, 42, -55, 75], 3_000, 2);
    const shape = shapeOfCoordinates(
      [mainland, ...islands([-120, 76, -65, 82], 300, 3, 0.001)].map((ring) => [
        [...ring, ring[0]],
      ]),
    );
    if (!shape || !isOutline(shape)) throw new Error('no outline');
    const { starts } = shape.once;
    const lengths = starts.slice(1).map((end, r) => end - starts[r]);
    // The mainland, and the islands taken, each one position
    expect(lengths.filter((length) => length > 1)).toHaveLength(1);
    expect(lengths.length).toBeGreaterThan(20);
  });

  it('keeps the last position of a ring, the first again, once', () => {
    for (const parts of [[RUSSIA], islands([-120, 68, -65, 82], 300, 3, 0.8)]) {
      const shape = shapeOfCoordinates(parts.map((ring) => [[...ring, ring[0]]]));
      if (!shape || !isOutline(shape)) throw new Error('no outline');
      const seen = new Set<string>();
      for (let i = 0; i < shape.count; i++) {
        seen.add(`${shape.points[2 * i]},${shape.points[2 * i + 1]}`);
      }
      expect(seen.size).toBe(shape.count);
    }
  });

  it('is built again for a sketch put after a reading with none', () => {
    const area = areaOf('large', [RUSSIA]);
    const operation: TransformOperation = { kind: 'translate', from: [100, 60], to: [105, 50] };
    const sketches = { empty: false, drawnEditOf: () => ({ transform: operation }) };
    const reading = createFrameReading({
      sketches,
      fieldsOf: builtInFields,
      isFeatureLocked: () => false,
      featureOf: () => area,
    });
    const first = reading.frameOutlines([area]).get(operation)?.[0];
    expect(first).toBeDefined();
    expect(reading.frameOutlines([area]).get(operation)?.[0]).toBe(first);
    // No sketch put: the shapes and all of the positions they keep are dropped
    sketches.empty = true;
    reading.frameBoxes([]);
    sketches.empty = false;
    expect(reading.frameOutlines([area]).get(operation)?.[0]).not.toBe(first);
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
    createFrameReading({
      sketches: { empty: false, drawnEditOf: () => ({ transform: operation }) },
      fieldsOf: builtInFields,
      isFeatureLocked: () => false,
      featureOf: (id) => byId.get(id),
    }).frameBoxes;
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
});

describe('the box of a selection of many features with 60 large rows over the world', () => {
  // 60 outlines of countries over the world and 2,000 small squares about the middle, in set 1, as
  // a reading reads them: the large rows not inside framed by their own outlines
  const random = randomOf(3);
  const boxes = new ReadBoxes();
  const taken = new HullRows();
  const shapes = new Map<number, FrameShape | null>();
  let largePositions = 0;
  for (let k = 0; k < 60; k++) {
    const w = 8 + random() * 30;
    const h = 5 + random() * 20;
    const x = -170 + random() * (340 - w);
    const y = -55 + random() * (110 - h);
    const positions = country([x, y, x + w, y + h], 3_000, k + 1);
    const shape = shapeOfCoordinates([[...positions, positions[0]]]);
    if (!shape || !isOutline(shape)) throw new Error('no outline');
    largePositions += shape.allCount;
    const [x0, y0, x1, y1] = boxOfPositions(positions);
    shapes.set(k + 1, shape);
    boxes.add(k + 1, 1, x0, y0, x1, y1, true);
    taken.add(k + 1, x0, y0, x1, y1, true, true);
  }
  for (let k = 0; k < 2_000; k++) {
    const x = -60 + random() * 120;
    const y = -30 + random() * 60;
    boxes.add(100 + k, 1, x, y, x + 0.1, y + 0.1, true);
    taken.add(100 + k, x, y, x + 0.1, y + 0.1, true, true);
  }
  const set = boxes.of(1);
  if (!set) throw new Error('no set');
  const hulls = taken.hulls((ref) => shapes.get(ref) ?? null, set.extents().shaped, set.slots);
  const value: ManySelection = {
    bbox: null,
    areaBbox: null,
    hasArea: true,
    allLocked: false,
    anyLocked: false,
    count: 2_060,
    groups: new Set(),
  };
  const noArea = { firstAreaSet: 0, firstAreaRef: -1, areaCount: 2, areaHull: null };

  for (const to of [
    [0, 5],
    [0, 10],
    [0, -5],
  ] as const) {
    it(`moves all of the positions only of the large rows near the pole, dragged from [0, 0] to [${to}]`, () => {
      const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [...to] };
      positionsMoved.count = 0;
      movedSelection({ value, hulls: [null, hulls] }, noArea, boxes, [null, operation], []);
      // Through one outline of the set, every position of the large rows not inside: 132,044
      expect(positionsMoved.count).toBeLessThan(largePositions / 8);
    });
  }

  it('moves a large row of the sets of all the rows and of the areas once', () => {
    const outlines = new Set([...(hulls.all?.shapes ?? []), ...(hulls.areas?.shapes ?? [])]);
    let positions = 0;
    for (const shape of outlines) if (isOutline(shape)) positions += shape.count;
    expect(outlines.size).toBeGreaterThan(10);
    positionsMoved.count = 0;
    const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [20, 0] };
    movedSelection({ value, hulls: [null, hulls] }, noArea, boxes, [null, operation], []);
    expect(positionsMoved.count).toBe(positions);
  });
});

describe('the box of a selection of many features with 60 large rows with islands over the world', () => {
  // 60 outlines of countries with 600 islands each over the world and 2,000 small squares about
  // the middle, in set 1, as a reading reads them: the large rows not inside keep 26,019 positions
  // of outlines
  const random = randomOf(5);
  const boxes = new ReadBoxes();
  const taken = new HullRows();
  const shapes = new Map<number, FrameShape | null>();
  const positions: Point[] = [];
  /** The large rows as features of the document */
  const rows: Feature[] = [];
  for (let k = 0; k < 60; k++) {
    const w = 8 + random() * 30;
    const h = 5 + random() * 20;
    const x = -170 + random() * (340 - w);
    const y = -55 + random() * (110 - h);
    const parts = [
      country([x, y, x + w, y + h], 3_000, k + 1),
      ...islands([x, y + h * 0.6, x + w, y + h * 1.1], 600, k + 7, Math.min(w, h) / 60),
    ];
    const shape = shapeOfCoordinates(parts.map((part) => [[...part, part[0]]]));
    if (!shape || !isOutline(shape)) throw new Error('no outline');
    const [x0, y0, x1, y1] = boxOfPositions(parts.flat());
    for (const part of parts) positions.push(...part);
    rows.push(areaOf(`row${k + 1}`, parts));
    shapes.set(k + 1, shape);
    boxes.add(k + 1, 1, x0, y0, x1, y1, true);
    taken.add(k + 1, x0, y0, x1, y1, true, true);
  }
  for (let k = 0; k < 2_000; k++) {
    const x = -60 + random() * 120;
    const y = -30 + random() * 60;
    positions.push([x, y], [x + 0.1, y + 0.1]);
    boxes.add(100 + k, 1, x, y, x + 0.1, y + 0.1, true);
    taken.add(100 + k, x, y, x + 0.1, y + 0.1, true, true);
  }
  const set = boxes.of(1);
  if (!set) throw new Error('no set');
  const hulls = taken.hulls((ref) => shapes.get(ref) ?? null, set.extents().shaped, set.slots);
  const value: ManySelection = {
    bbox: null,
    areaBbox: null,
    hasArea: true,
    allLocked: false,
    anyLocked: false,
    count: 2_060,
    groups: new Set(),
  };
  const noArea = { firstAreaSet: 0, firstAreaRef: -1, areaCount: 2, areaHull: null };
  /** The pixels where the selection fills 1,000 pixels to one pixel at zoom 0 */
  const scale = 1_000 / ((340 / 360) * 512);

  it('moves at most the positions of a sketch, and the box of all is the box written', () => {
    const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [20, 0] };
    positionsMoved.count = 0;
    const moved = movedSelection(
      { value, hulls: [null, hulls] },
      noArea,
      boxes,
      [null, operation],
      [],
    );
    expect(positionsMoved.count).toBeLessThanOrEqual(MOST_OUTLINE_POSITIONS);
    const at = movedFeatures(
      operation,
      Float64Array.from(positions.flat()),
      Int32Array.of(0, positions.length),
      null,
    );
    const written = pixelEdges(
      computeBoundingBox({
        ...areaOf('all', [[]]),
        type: 'MultiPoint',
        geometry: {
          type: 'MultiPoint',
          coordinates: positions.map((_, i) => [at[2 * i], at[2 * i + 1]]),
        },
      } as Feature),
      0,
    );
    pixelEdges(moved.bbox, 0).forEach((edge, k) => {
      expect(Math.abs(edge - written[k]) * scale, `edge ${k}`).toBeLessThan(1);
    });
  });

  it('moves at most the positions of a sketch with the features framed one at a time beside the box', () => {
    // 10 of the large rows drawn one at a time too: fitted on their own, the frames would move
    // 25,409 positions with the box
    const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [12, 2.4] };
    const beside = rows.slice(0, 10);
    const byId = new Map(beside.map((feature) => [feature.id, feature]));
    const reading = createFrameReading({
      sketches: {
        empty: false,
        drawnEditOf: (id) => (byId.has(id) ? { transform: operation } : null),
      },
      fieldsOf: builtInFields,
      isFeatureLocked: () => false,
      featureOf: (id) => byId.get(id),
    });
    const besides = reading.frameOutlines(beside);
    positionsMoved.count = 0;
    const moved = movedSelection(
      { value, hulls: [null, hulls] },
      noArea,
      boxes,
      [null, operation],
      [],
      besides,
    );
    const frames = reading.frameBoxes(beside, undefined, moved.fitted);
    expect(positionsMoved.count).toBeGreaterThan(MOST_OUTLINE_POSITIONS / 2);
    expect(positionsMoved.count).toBeLessThanOrEqual(MOST_OUTLINE_POSITIONS);
    for (const feature of beside) {
      const written = pixelEdges(writtenBox(feature, operation), 0);
      pixelEdges(frames.boxOf(feature), 0).forEach((edge, k) => {
        expect(Math.abs(edge - written[k]) * scale, `${feature.id} edge ${k}`).toBeLessThan(1);
      });
    }
  });

  it('leaves out of the fit the outline of a feature the sketch patches too, built at each reading', () => {
    // Its outline would be a new object at each reading: no fit would hold it, and the box would
    // be moved again at every reading (25,409 positions a frame with no move, for 10 of them)
    const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [12, 2.4] };
    const beside = rows.slice(0, 10);
    const byId = new Map(beside.map((feature) => [feature.id, feature]));
    const reading = createFrameReading({
      sketches: {
        empty: false,
        drawnEditOf: (id) =>
          byId.has(id) ? { transform: operation, update: { properties: { a: 1 } } } : null,
      },
      fieldsOf: builtInFields,
      isFeatureLocked: () => false,
      featureOf: (id) => byId.get(id),
    });
    expect(reading.frameOutlines(beside).size).toBe(0);
    const frames = reading.frameBoxes(beside);
    for (const feature of beside) {
      const written = pixelEdges(writtenBox(feature, operation), 0);
      pixelEdges(frames.boxOf(feature), 0).forEach((edge, k) => {
        expect(Math.abs(edge - written[k]) * scale, `${feature.id} edge ${k}`).toBeLessThan(1);
      });
    }
  });

  const mainland = country([-140, 42, -55, 75], 3_000, 2);
  const [, south, east] = boxOfPositions(mainland);
  const usa = country([-125, 25, -66, 49], 3_000, 3);
  const scenes: readonly [string, Feature, TransformOperation][] = [
    [
      'of Canada’s size with 600 islands resized by 0.5 about its south-east corner (10 pixels inside with the rest of the budget)',
      areaOf('canada', [mainland, ...islands([-120, 68, -65, 82], 600, 3, 0.8)]),
      resize([east, south], 0.5),
    ],
    [
      'of the USA’s size dragged 25 degrees north (3.4 pixels inside)',
      areaOf('usa', [usa]),
      dragNorth([usa], 25),
    ],
  ];
  for (const [name, area, operation] of scenes) {
    it(`fits the outline of a feature framed one at a time with those of the box, to one tolerance: ${name}`, () => {
      const reading = createFrameReading({
        sketches: {
          empty: false,
          drawnEditOf: (id) => (id === area.id ? { transform: operation } : null),
        },
        fieldsOf: builtInFields,
        isFeatureLocked: () => false,
        featureOf: (id) => (id === area.id ? area : undefined),
      });
      const besides = reading.frameOutlines([area]);
      positionsMoved.count = 0;
      const moved = movedSelection(
        { value, hulls: [null, hulls] },
        noArea,
        boxes,
        [null, operation],
        [],
        besides,
      );
      const frame = reading.frameBoxes([area], undefined, moved.fitted).boxOf(area);
      // The outlines of the box and of the feature within the positions of the sketch, together
      // (the positions of the large rows a move takes a pole near are moved all, not counted)
      const own = reading.frameOutlines([area]).get(operation)?.[0];
      expect(own && moved.fitted?.has(own)).toBe(true);
      const fitted = [...(moved.fitted?.values() ?? [])];
      let outlined = 0;
      for (const shape of fitted) if (isOutline(shape)) outlined += shape.count;
      expect(outlined).toBeGreaterThan(MOST_OUTLINE_POSITIONS / 2);
      expect(outlined).toBeLessThanOrEqual(MOST_OUTLINE_POSITIONS);
      const written = pixelEdges(writtenBox(area, operation), 0);
      pixelEdges(frame, 0).forEach((edge, k) => {
        expect(Math.abs(edge - written[k]) * scale, `edge ${k}`).toBeLessThan(1);
      });
    });
  }
});
