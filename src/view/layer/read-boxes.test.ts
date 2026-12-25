// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Change 202: where the CPU reads the boxes a sketch moves (`read-aggregates.ts`): the handles of a
 * few and of many features under the pointer, and `draw.highlights.getBBox`, over the readback of the
 * tests (`CountedReadback` of `test-utils.ts`)
 *
 * - A sketch of an extension that moves an image alone, on a map that draws its layers from their
 *   rows and on one that does not: the box of the feature answers, and no target is made
 * - Until the first values come, and while the GPU gives none, the box is the one from before the
 *   sketch
 * - Once no sketch moves a row of the selection or of the set, the box at rest is read at once, though
 *   another sketch goes on
 * - A sketch marked as being written left on features already written: the box is where they are
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectedFeaturesAsDrawn } from '../../modes/select/hit-helpers.js';
import { DEFAULT_SELECTION_CONFIG } from '../../shared/config/selection.js';
import { applyMarginToBoundingBox, createCoordinateTransform } from '../../shared/math/index.js';
import { DRAW_PROPERTY_PREFIX, drawPropertyKey } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { MOTION_AGGREGATES_PART } from '../motion-extents/extent-targets.js';
import { computeRotateHandle } from '../ui/handles.js';
import { type BoundingBoxCoords, isLevelBox } from '../ui/selection-ui/index.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function instanceOf(table = true): Instance {
  const instance = createCountedInstance({
    defaultMode: 'select',
    ...(table ? {} : { rendering: { cacheGeometry: false } }),
  });
  instance.engine.map.getZoom = () => ZOOM;
  instances.push(instance);
  return instance;
}

/** The zoom at which a pixel of the map plane is a pixel of the stub map (100 px a degree) */
const ZOOM = Math.log2((360 * 100) / 512);

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

function create(instance: Instance, features: unknown[]): string[] {
  const made = instance.draw.features.createMany(features as never) ?? [];
  return made.map(({ id }) => id);
}

const imageAt = (x: number, y: number) => ({
  type: 'Image',
  geometry: { type: 'Point', coordinates: [x, y] },
  properties: {
    [drawPropertyKey('imageWidth')]: 60,
    [drawPropertyKey('imageHeight')]: 40,
    [drawPropertyKey('createdZoom')]: 7,
  },
});

/** A square of 0.2 degrees, its west and south side at a position */
const squareAt = (x: number, y: number) => ({
  type: 'Polygon',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [x, y],
        [x + 0.2, y],
        [x + 0.2, y + 0.2],
        [x, y + 0.2],
        [x, y],
      ],
    ],
  },
});

const by = (x: number): TransformOperation => ({ kind: 'translate', from: [0, 0], to: [x, 0] });
const turn = (counterclockwiseDegrees: number): TransformOperation => ({
  kind: 'rotate',
  center: [0, 0],
  counterclockwiseDegrees,
});

/** The ID of the sketch of the select mode (it holds a set of motion, whatever the features) */
const MOVE = `${DRAW_PROPERTY_PREFIX}move`;

/** Moves features with a sketch, of the select mode unless an ID is given */
function move(
  instance: Instance,
  target: readonly string[],
  operation: TransformOperation,
  id = MOVE,
  isBeingWritten = false,
): void {
  instance.engine.sketches.put({
    id,
    edit: { kind: 'transform', target: [...target], operation },
    isBeingWritten,
  });
}

/** The box the handles of the selection are hit on now */
function selectionBox(instance: Instance): BoundingBoxCoords | null {
  const { customLayer, context } = instance.engine;
  const many = customLayer.getManySelection();
  if (many) return many.bbox;
  const features = selectedFeaturesAsDrawn(context);
  const frames =
    customLayer.getSelectionFrames(features) ??
    context.drawn.frameBoxes(features, context.selectionScope.extensions);
  return frames.wholeOf(features);
}

function sidesOf(box: BoundingBoxCoords | null): number[] {
  if (!box) throw new Error('there is no box');
  return [box.topLeft[0], box.bottomRight[1], box.bottomRight[0], box.topLeft[1]];
}

function expectNear(read: ArrayLike<number> | null, wanted: readonly number[]): void {
  expect(read).toHaveLength(wanted.length);
  wanted.forEach((value, i) => {
    expect(read?.[i]).toBeCloseTo(value, 9);
  });
}

/** The sides of a box some degrees farther east */
const east = ([w, s, e, n]: readonly number[], x: number) => [w + x, s, e + x, n];

/** The cursor with the pointer where the rotate handle of a box stands */
function cursorAtRotateHandle(instance: Instance, box: BoundingBoxCoords): string {
  const { map } = instance.engine;
  const zoom = map.getZoom();
  const { margin } = DEFAULT_SELECTION_CONFIG.boundingBox;
  const transform = createCoordinateTransform(map, null);
  const margined = {
    ...applyMarginToBoundingBox(box, margin, transform, zoom),
    center: box.center,
  };
  const { distance } = DEFAULT_SELECTION_CONFIG.rotateHandle;
  const { position } = computeRotateHandle(margined, distance, zoom);
  instance.input.move([position[0], position[1]], { snap: false });
  return map.getCanvas().style.cursor;
}

describe('a sketch that moves an image alone', () => {
  for (const table of [true, false]) {
    it(`is answered by the box of the image, with no target made: ${table ? 'with' : 'without'} the drawing of the rows`, () => {
      const instance = instanceOf(table);
      // A point of the layer in no aggregate
      create(instance, gridPoints(4));
      const [image] = create(instance, [imageAt(0.3, 0.2)]);
      instance.draw.selection.set('feature', [image]);
      instance.draw.highlights.set({ id: 'set', target: [image], color: '#e11d48' });
      settle(instance);
      const rest = selectionBox(instance) as BoundingBoxCoords;
      const set = instance.draw.highlights.getBBox('set') as number[];
      expect(cursorAtRotateHandle(instance, rest)).toBe('grab');
      move(instance, [image], by(0.4), 'remote');
      settle(instance);
      const box = selectionBox(instance) as BoundingBoxCoords;
      expectNear(sidesOf(box), east(sidesOf(rest), 0.4));
      expectNear(instance.draw.highlights.getBBox('set'), east(set, 0.4));
      expect(cursorAtRotateHandle(instance, box)).toBe('grab');
      expect(cursorAtRotateHandle(instance, rest)).not.toBe('grab');
      const { customLayer } = instance.engine;
      const { byPart } = customLayer.getGpuLedger().snapshot();
      expect(byPart[MOTION_AGGREGATES_PART] ?? 0).toBe(0);
      expect(customLayer.getRowExtents()?.passRuns.gather ?? 0).toBe(0);
      expect(customLayer.getReadback()?.latest() ?? null).toBeNull();
    });
  }
});

for (const [label, count] of [
  ['a few', 60],
  ['many', 1_100],
] as const) {
  describe(`the boxes of ${label} features selected and of a set`, () => {
    /** Squares and points, all selected, in a set too */
    function scene() {
      const instance = instanceOf();
      const ids = [
        ...create(instance, [squareAt(-0.5, -0.5), squareAt(0.2, 0.1)]),
        ...create(instance, gridPoints(count)),
      ];
      const [other] = create(instance, [squareAt(3, 3)]);
      instance.draw.selection.set('feature', ids);
      instance.draw.highlights.set({ id: 'set', target: ids, color: '#e11d48' });
      settle(instance);
      const rest = sidesOf(selectionBox(instance));
      expectNear(instance.draw.highlights.getBBox('set'), rest);
      return { instance, ids, other, rest };
    }

    /** Expects both boxes where they were, so many degrees farther east */
    function expectEast(instance: Instance, rest: readonly number[], x: number): void {
      expectNear(sidesOf(selectionBox(instance)), east(rest, x));
      expectNear(instance.draw.highlights.getBBox('set'), east(rest, x));
    }

    it('are those from before the sketch until the first values come', () => {
      const { instance, ids, rest } = scene();
      const latest = vi.spyOn(instance.readback, 'latest').mockReturnValue(null);
      move(instance, ids, by(0.3));
      expectEast(instance, rest, 0);
      // Frames drawn while the GPU has not given them yet
      settle(instance);
      expectEast(instance, rest, 0);
      latest.mockRestore();
      expectEast(instance, rest, 0.3);
      // A new value comes with the frame that gathers it
      move(instance, ids, by(0.5));
      expectEast(instance, rest, 0.3);
      instance.map.render();
      expectEast(instance, rest, 0.5);
    });

    it('are those at rest at once when no sketch moves their rows, though another goes on', () => {
      const { instance, ids, other, rest } = scene();
      move(instance, ids, by(0.3));
      move(instance, [other], by(0.1), 'elsewhere');
      settle(instance);
      expectEast(instance, rest, 0.3);
      instance.engine.sketches.remove(MOVE);
      // The values of the run before are still held, and the other sketch still moves its feature
      expect(instance.readback.latest()).not.toBeNull();
      expectEast(instance, rest, 0);
      settle(instance);
      expectEast(instance, rest, 0);
    });

    it('lean with a rotation of all of them as it is now, and the resize handles go', () => {
      const { instance, ids } = scene();
      move(instance, ids, turn(20));
      settle(instance);
      const leaning = selectionBox(instance) as BoundingBoxCoords;
      expect(isLevelBox(leaning)).toBe(false);
      expect(cursorAtRotateHandle(instance, leaning)).toBe('grab');
      const { worked } = instance.readback;
      move(instance, ids, turn(50));
      const more = selectionBox(instance) as BoundingBoxCoords;
      const angle = (box: BoundingBoxCoords) =>
        (Math.atan2(box.topRight[1] - box.topLeft[1], box.topRight[0] - box.topLeft[0]) * 180) /
        Math.PI;
      expect(angle(more) - angle(leaning)).toBeCloseTo(30, 0);
      expect(instance.readback.worked).toBe(worked);
    });

    it('are where the features are once they are written, with the sketch left marked as written', () => {
      const { instance, ids, rest } = scene();
      move(instance, ids, by(0.3), MOVE, true);
      settle(instance);
      expectEast(instance, rest, 0.3);
      for (const id of ids) {
        const geometry = instance.draw.rendered.get(id)?.geometry;
        if (geometry) instance.draw.features.update(id, { geometry });
      }
      settle(instance);
      expect(instance.draw.sketches.list()).toHaveLength(1);
      expectEast(instance, rest, 0.3);
    });
  });
}
