// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of features drawn one at a time while a `transform` sketch moves them, from the shape
 * they are drawn with
 *
 * The expectations come from the text of the declaration (change 202): the frame is the level box
 * around the positions where they are drawn, and, when a rotation follows the last scaling, the
 * level box around the positions moved up to that scaling, its corners moved by the rest. They are
 * worked out here from the positions, each moved by the built-in computation.
 */

import { describe, expect, it, vi } from 'vitest';
import type { Feature, TransformOperation } from '../../store/types.js';
import { builtInFields } from '../../test-utils.js';
import type { BoundingBoxCoords } from '../ui/selection-ui/index.js';
import { movedPositions } from './drawn-inverse.js';
import { createFrameReading, type FrameBoxesDeps } from './frame-boxes.js';
import { drawnFeature } from './sketch-kinds.js';
import type { DrawnEdit } from './sketches.js';

type Point = [number, number];

/** A ring with no position at the corners of its box: a star of five points */
const STAR: Point[] = Array.from({ length: 10 }, (_, k): Point => {
  const angle = (k / 10) * 2 * Math.PI + 0.2;
  const radius = k % 2 === 0 ? 3 : 1.4;
  return [10 + radius * Math.cos(angle), 50 + radius * Math.sin(angle)];
});

const SCALING: TransformOperation = {
  kind: 'scale',
  center: [-20, 50],
  eastFactor: 1.3,
  northFactor: 0.8,
  sizeFactor: 1.1,
};
const ROTATION: TransformOperation = {
  kind: 'rotate',
  center: [12, 49],
  counterclockwiseDegrees: 25,
};
const MOVE: TransformOperation = { kind: 'translate', from: [10, 50], to: [14, 58] };

function areaOf(id: string, east = 0): Feature {
  const ring = STAR.map(([x, y]) => [x + east, y]);
  return {
    id,
    type: 'Polygon',
    geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] },
    layerId: 'layer',
    groupId: undefined,
    visible: true,
    locked: false,
    properties: {},
    style: {},
  } as unknown as Feature;
}

/** Positions moved by operations, one after the other */
function through(chain: readonly TransformOperation[], points: readonly (readonly number[])[]) {
  let at: Float64Array = Float64Array.from(points.flat());
  for (const operation of chain) at = movedPositions(operation, at, false);
  return points.map((_, i): Point => [at[i * 2], at[i * 2 + 1]]);
}

const ringOf = (feature: Feature): number[][] =>
  (feature.geometry as GeoJSON.Polygon).coordinates[0];

/** The corners of the level box around positions: from the top left, clockwise */
function around(points: readonly (readonly number[])[]): Point[] {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [west, south, east, north] = [
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs),
    Math.max(...ys),
  ];
  return [
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ];
}

function expectCorners(box: BoundingBoxCoords | null, expected: readonly Point[]): void {
  if (!box) throw new Error('no box');
  [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft].forEach((corner, k) => {
    expect(corner[0], `corner ${k}`).toBeCloseTo(expected[k][0], 9);
    expect(corner[1], `corner ${k}`).toBeCloseTo(expected[k][1], 9);
  });
}

/** The reading of features drawn with an edit */
function reading(features: readonly Feature[], edit: DrawnEdit, more?: Partial<FrameBoxesDeps>) {
  const byId = new Map(features.map((feature) => [feature.id, feature]));
  return createFrameReading({
    sketches: { empty: false, drawnEditOf: (id) => (byId.has(id) ? edit : null) },
    fieldsOf: builtInFields,
    isFeatureLocked: () => false,
    featureOf: (id) => byId.get(id),
    ...more,
  });
}

/** The edit of operations stacked, the last on top */
const stacked = (chain: readonly TransformOperation[]): DrawnEdit => ({
  transform: chain[chain.length - 1],
  under: chain.slice(0, -1),
});

describe('the frame of a feature drawn one at a time while a sketch moves it (change 202)', () => {
  for (const [name, chain] of [
    ['a move', [MOVE]],
    ['a scaling', [SCALING]],
    ['a scaling over a rotation', [ROTATION, SCALING]],
    ['a move over a scaling over a rotation', [ROTATION, SCALING, MOVE]],
  ] as const) {
    it(`is the level box around its positions as drawn under ${name}`, () => {
      const area = areaOf('area');
      const frames = reading([area], stacked(chain)).frameBoxes([area]);
      expectCorners(frames.boxOf(area), around(through(chain, ringOf(area))));
      expect(frames.wholeTurns([area])).toBe(false);
    });
  }

  for (const [name, before, after] of [
    ['a rotation', [], [ROTATION]],
    ['a move over a rotation', [], [ROTATION, MOVE]],
    ['a rotation over a scaling', [SCALING], [ROTATION]],
    ['a rotation over a move over a scaling', [MOVE, SCALING], [MOVE, ROTATION]],
  ] as const) {
    it(`is the box up to the last scaling with its corners moved by the rest under ${name}`, () => {
      const areas = [areaOf('west'), areaOf('east', 5)];
      const frames = reading(areas, stacked([...before, ...after])).frameBoxes(areas);
      for (const area of areas) {
        const held = around(through(before, ringOf(area)));
        expectCorners(frames.boxOf(area), through(after, held));
        expect(frames.wholeTurns([area])).toBe(true);
      }
      // The box of both leans as they do
      const held = around(through(before, areas.flatMap(ringOf)));
      expectCorners(frames.wholeOf(areas), through(after, held));
      expect(frames.wholeTurns(areas)).toBe(true);
    });
  }

  it('makes no shape until a box is asked for, and then once for a reading', () => {
    const area = areaOf('area');
    const edit = stacked([SCALING]);
    const over = vi.fn((feature: Feature) => drawnFeature(feature, edit, builtInFields));
    const frames = reading([area], edit, { over }).frameBoxes([area]);
    expect(frames.movedAlone('area')).toBe(true);
    expect(frames.wholeTurns([area])).toBe(false);
    expect(frames.heldOf(area)).not.toBeNull();
    expect(over).not.toHaveBeenCalled();
    const box = frames.boxOf(area);
    expect(frames.wholeOf([area])).toBe(box);
    expect(frames.movedOf('area')).toBe(box);
    expect(over).toHaveBeenCalledTimes(1);
  });
});
