// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the selection frame computation
 *
 * The frame has to follow the feature it surrounds: a circle's frame contains the circle as
 * it is drawn (a geodesic circle), and the frame during a rotation drag is the box the document
 * holds the feature in, its corners and its center moved by the rotation the drag reads from the
 * pointer with the built-in computation, as the feature is (`sketch/frame-boxes.ts`).
 */

import { describe, expect, it } from 'vitest';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import { generateCirclePolygon } from '../../../geometry/coordinates.js';
import { RotateDrag } from '../../../modes/select/drag/transform.js';
import { NO_FIELDS } from '../../../shared/transform-fields.js';
import type { Coordinate, Feature, TransformOperation } from '../../../store/types.js';
import { movedPositions } from '../../sketch/drawn-inverse.js';
import { createFrameReading } from '../../sketch/frame-boxes.js';
import { computeBoundingBox } from './bounding-box.js';

function makeCircle(center: Coordinate, radiusMeters: number): Feature {
  return {
    id: 'circle-1',
    type: 'Circle',
    geometry: { type: 'Point', coordinates: center },
    layerId: 'layer-1',
    groupId: undefined,
    properties: { 'maplibre-gl-draw:radiusMeters': radiusMeters },
    locked: false,
    visible: true,
    style: {},
  };
}

describe('computeBoundingBox of a Circle', () => {
  it.each([
    [[10, 0] as Coordinate, 100_000],
    [[10, 60] as Coordinate, 100_000],
    [[10, 60] as Coordinate, 1_000_000],
    [[-120, -75] as Coordinate, 500_000],
  ])('contains the drawn circle (center %j, radius %d m)', (center, radiusMeters) => {
    const bbox = computeBoundingBox(makeCircle(center, radiusMeters));
    expect(bbox).not.toBeNull();
    if (!bbox) return;
    const minLng = bbox.topLeft[0];
    const maxLng = bbox.bottomRight[0];
    const maxLat = bbox.topLeft[1];
    const minLat = bbox.bottomRight[1];
    const epsilon = 1e-9;
    for (const [lng, lat] of generateCirclePolygon(center, radiusMeters, 1024)) {
      expect(lng).toBeGreaterThanOrEqual(minLng - epsilon);
      expect(lng).toBeLessThanOrEqual(maxLng + epsilon);
      expect(lat).toBeGreaterThanOrEqual(minLat - epsilon);
      expect(lat).toBeLessThanOrEqual(maxLat + epsilon);
    }
  });

  it('keeps the circle center as the frame center', () => {
    const bbox = computeBoundingBox(makeCircle([10, 60], 100_000));
    expect(bbox?.center).toEqual([10, 60]);
  });
});

/** The boxes of the frames of features one operation of a sketch moves */
function framesMovedBy(operation: TransformOperation, features: readonly Feature[]) {
  const byId = new Map(features.map((feature) => [feature.id, feature]));
  return createFrameReading({
    sketches: {
      empty: false,
      drawnEditOf: (id) => (byId.has(id) ? { transform: operation } : null),
    },
    fieldsOf: () => NO_FIELDS,
    isFeatureLocked: () => false,
    featureOf: (id) => byId.get(id),
  }).frameBoxes(features);
}

/** A polygon of its corners */
function polygonOf(corners: Coordinate[]): Feature {
  return {
    id: 'polygon-1',
    type: 'Polygon',
    geometry: { type: 'Polygon', coordinates: [[...corners, corners[0]]] },
    layerId: 'layer-1',
    groupId: undefined,
    properties: {},
    locked: false,
    visible: true,
    style: {},
  };
}

describe('the frame during a rotation drag', () => {
  it('is the box of the feature with its corners moved by the rotation the drag reads from the pointer, as the feature is', () => {
    const corners: Coordinate[] = [
      [0, 60],
      [20, 60],
      [20, 40],
      [0, 40],
    ];
    const polygon = polygonOf(corners);
    const bbox = computeBoundingBox(polygon);
    expect(bbox).not.toBeNull();
    if (!bbox) return;

    // The angle a rotation drag about the center reads from the pointer, from where it started
    const drag = new RotateDrag(bbox.center, { lng: 25, lat: 50 });
    const operation = drag.operationAt({ lngLat: { lng: 18, lat: 62 } } as DragNormalizedEvent);
    if (operation.kind !== 'rotate') throw new Error('not a rotation');
    // The corners of the feature moved by the built-in computation, as it is drawn and written
    const moved = movedPositions(operation, Float64Array.from(corners.flat()), false);
    const frame = framesMovedBy(operation, [polygon]).movedOf('polygon-1');
    if (!frame) throw new Error('no frame');

    const frameCorners = [frame.topLeft, frame.topRight, frame.bottomRight, frame.bottomLeft];
    for (let i = 0; i < 4; i++) {
      expect(frameCorners[i][0]).toBeCloseTo(moved[i * 2], 9);
      expect(frameCorners[i][1]).toBeCloseTo(moved[i * 2 + 1], 9);
    }
    // It leans: its top side is no longer along a parallel
    expect(Math.abs(frame.topLeft[1] - frame.topRight[1])).toBeGreaterThan(1);
  });

  it('keeps the rotation center fixed', () => {
    const polygon = polygonOf([
      [0, 40],
      [20, 40],
      [20, 60],
      [0, 60],
    ]);
    const bbox = computeBoundingBox(polygon);
    if (!bbox) throw new Error('no bbox');
    const operation: TransformOperation = {
      kind: 'rotate',
      center: bbox.center,
      counterclockwiseDegrees: (1.2 * 180) / Math.PI,
    };
    const frame = framesMovedBy(operation, [polygon]).movedOf('polygon-1');
    if (!frame) throw new Error('no frame');
    expect(frame.center[0]).toBeCloseTo(bbox.center[0], 12);
    expect(frame.center[1]).toBeCloseTo(bbox.center[1], 12);
  });
});
