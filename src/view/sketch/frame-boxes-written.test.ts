// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the frames of a few features a `transform` sketch moves, against the boxes of the
 * features once the move is written (`computeBoundingBox` and `computeCombinedBoundingBox` of the
 * features written), measured in the pixels of the map plane:
 *
 * - Under a corner resize whose factor of the size differs from those along the axes, the box of
 *   several features holds the frame of each, those of a circle and an image (which keep their
 *   shape, scaled by `sizeFactor`) too, and is the box written.
 * - Under a rotation stacked over that resize, the box of several features, turned, holds them;
 *   so it does with a move under the resize, or between it and the rotation.
 * - An image moved far to the north is framed by the box of the image written: its size in degrees
 *   follows its latitude, as it is drawn. So is a circle scaled far to the north. The box of
 *   several features holds an image a rotation, or a scaling under a rotation, moves toward the
 *   equator, where it is larger than its box was on the ground.
 * - The frame of an area whose positions do not reach the corners of its box (a diamond) is the
 *   level box around the corners of its box moved, a little wider than the box written under a
 *   scaling: the limit accepted by user decision 18 of the design of the drawing of many features
 *   moved, measured here so that it stays as small as accepted.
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
import { createFrameBoxes } from './frame-boxes.js';

type Point = [number, number];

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

/** An area of a ring */
function areaOf(id: string, ring: Point[]): Feature {
  return featureOf(id, 'Polygon', { type: 'Polygon', coordinates: [ring] });
}

/** An image at a point, of 200 by 150 pixels at zoom 6, turned by `rotation` */
function imageOf(id: string, at: Point, rotation: number, scale = 1): Feature {
  return featureOf(
    id,
    'Image',
    { type: 'Point', coordinates: at },
    {
      [drawPropertyKey('imageWidth')]: 200,
      [drawPropertyKey('imageHeight')]: 150,
      [drawPropertyKey('createdZoom')]: 6,
      [drawPropertyKey('rotation')]: rotation,
      [drawPropertyKey('scale')]: scale,
    },
  );
}

/** A circle at a point */
function circleOf(id: string, at: Point, radiusMeters: number): Feature {
  return featureOf(
    id,
    'Circle',
    { type: 'Point', coordinates: at },
    { [drawPropertyKey('radiusMeters')]: radiusMeters },
  );
}

/** The boxes of the frames of features moved by one sketch of an operation */
function framesUnder(operation: TransformOperation, features: readonly Feature[]) {
  return framesStacked([operation], features);
}

/** The boxes of the frames of features moved by sketches stacked, the last on top */
function framesStacked(chain: readonly TransformOperation[], features: readonly Feature[]) {
  const byId = new Map(features.map((feature) => [feature.id, feature]));
  const transform = chain[chain.length - 1];
  const under = chain.slice(0, -1);
  return createFrameBoxes({
    sketches: {
      empty: false,
      drawnEditOf: (id) =>
        byId.has(id) ? { transform, under: under.length > 0 ? under : undefined } : null,
    },
    fieldsOf: builtInFields,
    isFeatureLocked: () => false,
    featureOf: (id) => byId.get(id),
  })(features);
}

/** Positions moved by an operation, as those of one feature (that keeps its shape when `keeps`) */
function moved(operation: TransformOperation, points: readonly Point[], keeps = false): Point[] {
  const at = movedFeatures(
    operation,
    Float64Array.from(points.flat()),
    Int32Array.of(0, points.length),
    keeps ? Uint8Array.of(1) : null,
  );
  return points.map((_, i) => [at[2 * i], at[2 * i + 1]]);
}

/**
 * A feature as the write writes it, made here from the contract of the operation: the positions of
 * an area moved; the position of an image or a circle moved as one that keeps its shape, its size
 * times `sizeFactor` and its angle turned
 */
function written(feature: Feature, operation: TransformOperation): Feature {
  const properties = { ...(feature.properties as Record<string, number>) };
  const size = operation.kind === 'scale' ? operation.sizeFactor : 1;
  if (feature.type === 'Polygon') {
    const ring = (feature.geometry as GeoJSON.Polygon).coordinates[0] as Point[];
    return {
      ...feature,
      geometry: { type: 'Polygon', coordinates: [moved(operation, ring)] },
    };
  }
  const at = (feature.geometry as GeoJSON.Point).coordinates as Point;
  if (feature.type === 'Circle') properties[drawPropertyKey('radiusMeters')] *= size;
  if (feature.type === 'Image') properties[drawPropertyKey('scale')] *= size;
  return {
    ...feature,
    geometry: { type: 'Point', coordinates: moved(operation, [at], true)[0] },
    properties,
  } as Feature;
}

/** A point of the map plane, in the pixels of a zoom (x to the east, y to the north) */
function pixelsOf([lng, lat]: readonly number[], zoom: number): Point {
  const world = 512 * 2 ** zoom;
  const y = Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  return [((lng + 180) / 360) * world, (y / (2 * Math.PI)) * world];
}

/** The edges of the level box around the corners of a box, in pixels: west, south, east, north */
function edgesOf(box: BoundingBoxCoords | null, zoom: number): number[] {
  if (!box) throw new Error('no box');
  const points = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft].map((p) =>
    pixelsOf(p, zoom),
  );
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The largest distance between the corners of two boxes, in pixels */
function cornersApart(a: BoundingBoxCoords | null, b: BoundingBoxCoords | null, zoom: number) {
  if (!a || !b) throw new Error('no box');
  const corners = (box: BoundingBoxCoords) =>
    [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft].map((p) => pixelsOf(p, zoom));
  const pa = corners(a);
  const pb = corners(b);
  return Math.max(...pa.map((p, i) => Math.hypot(p[0] - pb[i][0], p[1] - pb[i][1])));
}

/** Whether a box holds another, both read as the level boxes around their corners */
function holds(outer: number[], inner: number[], slack = 1e-6): boolean {
  return (
    outer[0] <= inner[0] + slack &&
    outer[1] <= inner[1] + slack &&
    outer[2] >= inner[2] - slack &&
    outer[3] >= inner[3] - slack
  );
}

/**
 * How far the corners of some boxes come toward each side of another (a quad of its four corners,
 * its top first), in pixels: for each side, the largest distance of a corner beyond it (negative
 * inside, by the distance of the nearest corner)
 */
function towardSides(
  outer: BoundingBoxCoords | null,
  inners: readonly (BoundingBoxCoords | null)[],
  zoom: number,
): number[] {
  if (!outer) throw new Error('no box');
  const quad = [outer.topLeft, outer.topRight, outer.bottomRight, outer.bottomLeft].map((p) =>
    pixelsOf(p, zoom),
  );
  const sides = [0, 1, 2, 3].map(() => Number.NEGATIVE_INFINITY);
  for (const inner of inners) {
    if (!inner) throw new Error('no box');
    for (const corner of [inner.topLeft, inner.topRight, inner.bottomRight, inner.bottomLeft]) {
      const [x, y] = pixelsOf(corner, zoom);
      // The corners go clockwise on the map plane (y to the north): the inside is to the right
      for (let i = 0; i < 4; i++) {
        const [ax, ay] = quad[i];
        const [bx, by] = quad[(i + 1) % 4];
        const side = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / Math.hypot(bx - ax, by - ay);
        sides[i] = Math.max(sides[i], side);
      }
    }
  }
  return sides;
}

/**
 * Expects a box to hold the frames of some features within half a pixel, and to be no larger: a
 * frame comes within a pixel of each of its sides
 */
function expectAround(
  whole: BoundingBoxCoords | null,
  frames: readonly (BoundingBoxCoords | null)[],
) {
  towardSides(whole, frames, 9).forEach((side, i) => {
    expect(side, `side ${i}`).toBeLessThan(0.5);
    expect(side, `side ${i}`).toBeGreaterThan(-1);
  });
}

describe('the box of several features under a corner resize', () => {
  const ZOOM = 9;
  const AREA = areaOf('area', [
    [139.0, 35.0],
    [139.2, 35.0],
    [139.2, 35.2],
    [139.0, 35.2],
    [139.0, 35.0],
  ]);
  const CIRCLE = circleOf('circle', [139.9, 35.9], 5_000);
  const IMAGE = imageOf('image', [139.95, 35.4], 20);
  const FEATURES = [AREA, CIRCLE, IMAGE];
  const start = computeCombinedBoundingBox(FEATURES);
  if (!start) throw new Error('no box');
  // The north-east handle pulled to the west: the factor of the size differs from those along
  // the axes, so the circle and the image do not move as the area does
  const RESIZE: TransformOperation = {
    kind: 'scale',
    center: [start.bottomLeft[0], start.bottomLeft[1]],
    eastFactor: 0.5,
    northFactor: 1,
    sizeFactor: 0.79,
  };

  it('holds the frame of every feature, those that keep their shape too, and is the box written', () => {
    const frames = framesUnder(RESIZE, FEATURES);
    const whole = edgesOf(frames.wholeOf(FEATURES), ZOOM);
    for (const feature of FEATURES) {
      expect(holds(whole, edgesOf(frames.boxOf(feature), ZOOM)), feature.id).toBe(true);
    }
    const boxWritten = computeCombinedBoundingBox(FEATURES.map((f) => written(f, RESIZE)));
    const after = edgesOf(boxWritten, ZOOM);
    whole.forEach((edge, i) => {
      expect(Math.abs(edge - after[i]), `edge ${i}`).toBeLessThan(1);
    });
    // A resize starts from a level box: the box is not turned
    expect(frames.wholeTurns(FEATURES)).toBe(false);
  });

  // A rotation stacked over the resize (the rotate handle grabbed again while the resize is
  // written): the box of several features turns, and holds the circle and the image, which the
  // resize scaled by `sizeFactor` and not by the factors along the axes
  for (const angle of [1, 10]) {
    it(`holds the frame of every feature under a rotation of ${angle} stacked over it`, () => {
      const ROTATE: TransformOperation = {
        kind: 'rotate',
        center: [139.45, 35.45],
        counterclockwiseDegrees: angle,
      };
      const byId = new Map(FEATURES.map((feature) => [feature.id, feature]));
      const frames = createFrameBoxes({
        sketches: {
          empty: false,
          drawnEditOf: (id) => (byId.has(id) ? { transform: ROTATE, under: [RESIZE] } : null),
        },
        fieldsOf: builtInFields,
        isFeatureLocked: () => false,
        featureOf: (id) => byId.get(id),
      })(FEATURES);
      expect(frames.wholeTurns(FEATURES)).toBe(true);
      const whole = edgesOf(frames.wholeOf(FEATURES), ZOOM);
      for (const feature of FEATURES) {
        expect(holds(whole, edgesOf(frames.boxOf(feature), ZOOM), 0.5), feature.id).toBe(true);
      }
    });
  }

  // A move stacked under the resize, or between it and a rotation over it: the box of several
  // features holds the frame of each, moved by every operation
  const ROTATE: TransformOperation = {
    kind: 'rotate',
    center: [139.45, 35.45],
    counterclockwiseDegrees: 10,
  };
  const MOVE: TransformOperation = {
    kind: 'translate',
    from: [139.5, 35.5],
    to: [139.8, 35.7],
  };
  for (const [name, chain] of [
    ['over the resize over a move', [MOVE, RESIZE, ROTATE]],
    ['over a move over the resize', [RESIZE, MOVE, ROTATE]],
  ] as const) {
    it(`holds the frame of every feature under a rotation ${name}`, () => {
      const frames = framesStacked(chain, FEATURES);
      expect(frames.wholeTurns(FEATURES)).toBe(true);
      expectAround(
        frames.wholeOf(FEATURES),
        FEATURES.map((feature) => frames.boxOf(feature)),
      );
    });
  }

  it('frames the circle and the image by the boxes written', () => {
    const frames = framesUnder(RESIZE, FEATURES);
    for (const feature of [CIRCLE, IMAGE]) {
      const after = computeBoundingBox(written(feature, RESIZE));
      expect(cornersApart(frames.boxOf(feature), after, ZOOM), feature.id).toBeLessThan(1);
    }
  });
});

describe('the frame of an image moved far to the north', () => {
  const ZOOM = 6;
  const MOVE: TransformOperation = {
    kind: 'translate',
    from: [139, 35],
    to: [139, 45],
  };

  for (const rotation of [0, 20]) {
    it(`is the box of the image written, its size that of its latitude (turned by ${rotation})`, () => {
      const image = imageOf('image', [139, 35], rotation);
      const frame = framesUnder(MOVE, [image]).boxOf(image);
      const after = computeBoundingBox(written(image, MOVE));
      expect(cornersApart(frame, after, ZOOM)).toBeLessThan(1);
      // Not turned, it is 200 by 150 pixels of the map plane at the zoom it was made at, wherever
      // it lies (the box of the image where it was, its corners moved, is about 32 pixels wider)
      if (rotation === 0) {
        const [west, south, east, north] = edgesOf(frame, ZOOM);
        expect(Math.abs(east - west - 200)).toBeLessThan(1);
        expect(Math.abs(north - south - 150)).toBeLessThan(1);
      }
    });
  }
});

describe('the box of an area and an image moved toward the equator', () => {
  // An image is as large in the pixels of the map plane wherever it lies: moved toward the equator
  // it is larger on the ground than its box was. The box of both, turned, holds its frame made
  // again from its position and its fields moved
  const ZOOM = 6;
  const AREA = areaOf('area', [
    [136, 47],
    [137, 47],
    [137, 48],
    [136, 48],
    [136, 47],
  ]);
  const IMAGE = imageOf('image', [139, 50], 0);
  const SCALE: TransformOperation = {
    kind: 'scale',
    center: [139, 10],
    eastFactor: 0.5,
    northFactor: 0.5,
    sizeFactor: 0.5,
  };
  for (const [name, chain] of [
    ['by a scaling under a rotation', [SCALE, rotationOf([138, 30], 1)]],
    ['by a rotation', [rotationOf([139, 85], 10)]],
  ] as const) {
    it(`holds the image moved ${name}`, () => {
      const frames = framesStacked(chain, [AREA, IMAGE]);
      expect(frames.wholeTurns([AREA, IMAGE])).toBe(true);
      const sides = towardSides(
        frames.wholeOf([AREA, IMAGE]),
        [AREA, IMAGE].map((feature) => frames.boxOf(feature)),
        ZOOM,
      );
      for (const side of sides) expect(side).toBeLessThan(0.5);
    });
  }
});

/** A rotation about a center */
function rotationOf(center: Point, counterclockwiseDegrees: number): TransformOperation {
  return { kind: 'rotate', center, counterclockwiseDegrees };
}

describe('the frame of a circle scaled far to the north', () => {
  // The box of a circle is as wide in degrees as its radius is at its latitude: scaled from 35 to
  // about 56 degrees north, its radius doubled, its corners lie about 38 pixels at zoom 6 from those
  // of its box where it was with its corners moved
  const ZOOM = 6;
  const RESIZE: TransformOperation = {
    kind: 'scale',
    center: [139, 10],
    eastFactor: 1,
    northFactor: 2,
    sizeFactor: 2,
  };

  it('is the box of the circle written, made from its position and its radius moved', () => {
    const circle = circleOf('circle', [139, 35], 50_000);
    const frame = framesUnder(RESIZE, [circle]).boxOf(circle);
    const after = computeBoundingBox(written(circle, RESIZE));
    expect(cornersApart(frame, after, ZOOM)).toBeLessThan(1);
  });
});

describe('the frame of an area whose positions do not reach the corners of its box', () => {
  // User decision 18: under a move that does not turn, the frame of an area or a line is the level
  // box around the corners of its box moved, which is a little wider than the box written for a
  // shape with no position at the corners of its box. Accepted (8.1 of the design) for about 1.6
  // pixels with a shape of 0.3 degrees scaled by 2 at zoom 8 on the flat map; held under 2 pixels
  const ZOOM = 8;
  const DIAMOND = areaOf('diamond', [
    [140.35, 35.5],
    [140.5, 35.65],
    [140.65, 35.5],
    [140.5, 35.35],
    [140.35, 35.5],
  ]);
  const RESIZE: TransformOperation = {
    kind: 'scale',
    center: [139.5, 35.5],
    eastFactor: 2,
    northFactor: 2,
    sizeFactor: 2,
  };

  it('lies within 2 pixels of the box written, and holds it', () => {
    const frame = edgesOf(framesUnder(RESIZE, [DIAMOND]).boxOf(DIAMOND), ZOOM);
    const after = edgesOf(computeBoundingBox(written(DIAMOND, RESIZE)), ZOOM);
    const gaps = frame.map((edge, i) => Math.abs(edge - after[i]));
    for (const gap of gaps) expect(gap).toBeLessThan(2);
    // Not the box written: the gap of decision 18 is measured, not left out
    expect(Math.max(...gaps)).toBeGreaterThan(0.5);
    expect(holds(frame, after)).toBe(true);
  });
});

describe('the box of several features turned, read again in one frame', () => {
  const area = areaOf('area', [
    [139, 35],
    [139.3, 35],
    [139.3, 35.3],
    [139, 35.3],
    [139, 35],
  ]);
  const image = imageOf('image', [139.5, 35.2], 10);
  const circle = circleOf('circle', [139.2, 38.5], 20_000);
  const far = circleOf('far', [136.5, 35], 20_000);
  const rotation = (degrees: number): TransformOperation => ({
    kind: 'rotate',
    center: [139.25, 35.3],
    counterclockwiseDegrees: degrees,
  });

  it('is the box read first for the same features, and the box of other features for others', () => {
    const all = [area, image, circle];
    const frames = framesStacked([rotation(20)], all);
    const whole = frames.wholeOf(all);
    // The renderer and the drawer of the handles read it for the same features in one frame
    expect(frames.wholeOf(all)).toBe(whole);
    expect(frames.wholeOf([...all])).toBe(whole);
    // Other features, or the same in another order, are read for themselves
    const two = [area, image];
    expect(frames.wholeOf(two)).toEqual(framesStacked([rotation(20)], two).wholeOf(two));
    expect(frames.wholeOf(two)).not.toEqual(whole);
    expect(frames.wholeOf(all)).toEqual(whole);
    const reversed = [circle, image, area];
    expect(frames.wholeOf(reversed)).toEqual(
      framesStacked([rotation(20)], reversed).wholeOf(reversed),
    );
    // As many features, one of them another
    const another = [area, image, far];
    expect(framesStacked([rotation(20)], [...all, far]).wholeOf(another)).not.toEqual(whole);
    const four = framesStacked([rotation(20)], [...all, far]);
    expect(four.wholeOf(all)).toEqual(whole);
    expect(four.wholeOf(another)).toEqual(framesStacked([rotation(20)], another).wholeOf(another));
  });

  it('is the box of the operations of its own frame: a frame of other operations gives another box', () => {
    const all = [area, image, circle];
    const first = framesStacked([rotation(20)], all).wholeOf(all);
    const next = framesStacked([rotation(25)], all).wholeOf(all);
    expect(next).not.toEqual(first);
    expect(next).toEqual(framesStacked([rotation(25)], all).wholeOf(all));
  });
});
